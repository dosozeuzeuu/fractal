import { useEffect, useMemo, useState } from 'react';
import { encodeAbiParameters, formatEther, isAddress, parseEther, type Address } from 'viem';
import { CALL_GAS_SWAP, type PrivacyClient } from '@fractal/sdk';
import { normalizeAmount, type AppConfig } from './lib/config';
import { bridgeInTransaction, claimTransaction, isParentContract, withdrawalsTo, type Withdrawal } from './lib/orbit';
import { report } from './lib/report';
import { errorText, submitMode } from './lib/session';
import { sendOnChain } from './lib/wallet';

type Dir = 'in' | 'out' | 'claim';
type Status = { kind: 'busy' | 'ok' | 'error'; text: string } | null;

const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const hype = (x: bigint, d = 6) => Number(formatEther(x)).toLocaleString(undefined, { maximumFractionDigits: d });
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const DESTS_KEY = 'lethe-bridge-destinations';

function savedDestinations(): string[] {
  try { return JSON.parse(localStorage.getItem(DESTS_KEY) || '[]'); } catch { return []; }
}
function saveDestination(a: string) {
  try {
    const list = [a, ...savedDestinations().filter((x) => x.toLowerCase() !== a.toLowerCase())].slice(0, 8);
    localStorage.setItem(DESTS_KEY, JSON.stringify(list));
  } catch { /* storage blocked */ }
}

/**
 * Private bridge over Elysium's own canonical bridge to HyperEVM: in, straight from a HyperEVM wallet
 * into a note; out, from the notes to any HyperEVM address, claimed there once the rollup confirms it.
 */
export default function OrbitBridge({
  config,
  client,
  privateGas,
  onDone,
}: {
  config: AppConfig;
  client: PrivacyClient;
  privateGas: boolean;
  onDone: () => Promise<void>;
}) {
  const o = config.orbit!;
  const parent = o.parentName;
  const [dir, setDir] = useState<Dir>('in');
  const [amount, setAmount] = useState('');
  const [to, setTo] = useState('');
  const [claimFor, setClaimFor] = useState(savedDestinations()[0] ?? '');
  const [list, setList] = useState<Withdrawal[] | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const value = useMemo(() => {
    try {
      const v = parseEther(normalizeAmount(amount) as `${number}`);
      return v > 0n ? v : null;
    } catch {
      return null;
    }
  }, [amount]);
  const fee = value ? (value * 100n) / 10_000n : 0n;

  useEffect(() => { setStatus(null); }, [dir]);

  async function run(label: string, fn: () => Promise<string | void>) {
    report(`orbit-${dir}`, 'click');
    setBusy(true);
    setStatus({ kind: 'busy', text: label });
    try {
      const text = await fn();
      setStatus(text ? { kind: 'ok', text } : null);
    } catch (e) {
      report(`orbit-${dir}`, 'error', { message: errorText(e) });
      setStatus({ kind: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  const bridgeIn = () =>
    run('Preparing the deposit…', async () => {
      if (!value) return;
      const shield = client.shieldArgs(value);
      const tx = await bridgeInTransaction(config, client.publicClient, value, shield, client.address);
      setStatus({ kind: 'busy', text: `Confirm the deposit on ${parent} in your wallet. It switches networks for this one transaction, then back.` });
      const hash = await sendOnChain(config, client.address, { chainId: o.parentChainId, to: tx.to, data: tx.data, value: tx.value });
      setStatus({ kind: 'busy', text: `Deposit sent on ${parent} (${hash.slice(0, 10)}…). Waiting for it to land in your private balance…` });
      const before = client.balance();
      const until = Date.now() + 5 * 60_000;
      while (Date.now() < until && client.balance() <= before) {
        await new Promise((r) => setTimeout(r, 4000));
        await onDone();
      }
      setAmount('');
      return client.balance() > before
        ? `${hype(value)} HYPE is in your private balance. Your wallet never acted on Elysium.`
        : `Still on its way. Elysium usually credits ${parent} deposits within minutes; refresh in a little while.`;
    });

  const bridgeOut = () =>
    run('Checking the recipient…', async () => {
      if (!value || !isAddress(to)) return;
      if (to.toLowerCase() === client.address.toLowerCase()) {
        throw new Error(`That is this wallet’s own address. Send to a fresh ${parent} address so the two are not linked.`);
      }
      if (await isParentContract(config, to as Address)) {
        throw new Error(`That address is a contract on ${parent} and might refuse the payout. Use a wallet address.`);
      }
      const mode = await submitMode(config, client, privateGas, CALL_GAS_SWAP);
      setStatus({ kind: 'busy', text: `Building your proof on this device${globalThis.crossOriginIsolated ? '' : ' (single-threaded here, up to a minute)'}; then sign in your wallet.` });
      const p = await client.prepare({
        token: ZERO,
        swap: {
          tokenOut: ZERO,
          amountIn: value,
          minOut: 0n,
          adapter: o.adapter,
          data: encodeAbiParameters([{ type: 'address' }], [to as Address]),
          memoTo: to as Address,
          bridge: true,
        },
        mode,
      });
      setStatus({ kind: 'busy', text: 'Submitting…' });
      await client.submit(p, mode);
      report('orbit-out', 'submitted', { message: mode.kind });
      saveDestination(to);
      setClaimFor(to);
      await new Promise((r) => setTimeout(r, mode.kind === 'bundler' ? 4000 : 0));
      await onDone();
      setAmount('');
      return `Sent ${hype(value - fee)} HYPE toward ${short(to)} on ${parent}. It can be claimed there once Elysium’s rollup confirms it, usually within a day or two: check the Claim tab.`;
    });

  const find = () =>
    run('Looking for withdrawals…', async () => {
      if (!isAddress(claimFor)) throw new Error(`Enter the ${parent} address the HYPE was sent to.`);
      const found = await withdrawalsTo(config, client.publicClient, claimFor as Address);
      setList(found);
      if (!found.length) return `No Lethe withdrawals to ${short(claimFor)} yet.`;
    });

  const claim = (w: Withdrawal) =>
    run('Building the claim…', async () => {
      const tx = await claimTransaction(config, client.publicClient, w);
      setStatus({ kind: 'busy', text: `Confirm the claim on ${parent} in your wallet. Anyone may send it; the HYPE always goes to ${short(w.destination)}.` });
      const hash = await sendOnChain(config, client.address, { chainId: o.parentChainId, ...tx });
      setList((l) => l?.map((x) => (x.position === w.position ? { ...x, status: 'claimed' } : x)) ?? null);
      return `Claimed (${hash.slice(0, 10)}…). ${hype(w.value)} HYPE is on its way to ${short(w.destination)} on ${parent}.`;
    });

  const ready = dir === 'in' ? !!value : dir === 'out' ? !!value && isAddress(to) : true;

  return (
    <div className="bridge">
      <div className="seg" role="radiogroup" aria-label="Direction">
        <button role="radio" aria-checked={dir === 'in'} onClick={() => setDir('in')}>Bridge in</button>
        <button role="radio" aria-checked={dir === 'out'} onClick={() => setDir('out')}>Bridge out</button>
        <button role="radio" aria-checked={dir === 'claim'} onClick={() => setDir('claim')}>Claim</button>
      </div>

      {dir !== 'claim' && (
        <label className="field">
          <span>Amount (HYPE)</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" autoComplete="off" />
        </label>
      )}

      {dir === 'out' && (
        <label className="field">
          <span>Recipient on {parent}: a fresh wallet address works best</span>
          <input className="mono" value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder="0x…" spellCheck={false} autoComplete="off" />
        </label>
      )}

      {dir === 'claim' && (
        <label className="field">
          <span>{parent} address the HYPE was sent to</span>
          <input className="mono" value={claimFor} onChange={(e) => setClaimFor(e.target.value.trim())} placeholder="0x…" spellCheck={false} autoComplete="off" />
        </label>
      )}

      {dir === 'in' && (
        <ul className="summary">
          <li>You receive privately <strong>{value ? `${hype(value)} HYPE` : '–'}</strong></li>
          <li>Network fees <strong>Well under 0.01 HYPE, paid on {parent}; unused fees are refunded on Elysium</strong></li>
          <li>Arrives in <strong>Usually under a minute</strong></li>
          <li>Visible on-chain <strong>Your {parent} wallet and the amount, not which note it became</strong></li>
        </ul>
      )}
      {dir === 'out' && (
        <ul className="summary">
          <li>Exit fee <strong>1%{value ? ` (${hype(fee)} HYPE)` : ''}</strong></li>
          <li>Recipient gets <strong>{value ? `${hype(value - fee)} HYPE on ${parent}` : '–'}</strong></li>
          <li>Ready to claim <strong>When Elysium’s rollup confirms it, usually within a day or two</strong></li>
          <li>Visible on-chain <strong>Lethe’s bridge adapter paying the recipient, never your wallet</strong></li>
        </ul>
      )}

      {dir === 'claim' ? (
        <>
          <button className="btn wide" onClick={find} disabled={busy || !isAddress(claimFor)}>Find withdrawals</button>
          {list && list.length > 0 && (
            <ul className="claims">
              {list.map((w) => (
                <li key={w.position.toString()}>
                  <span><strong>{hype(w.value)} HYPE</strong> to {short(w.destination)}</span>
                  <span className={`claim-state ${w.status}`}>
                    {w.status === 'claimed' ? 'Claimed' : w.status === 'ready' ? 'Ready' : 'Waiting for the rollup'}
                  </span>
                  {w.status === 'ready' && <button className="btn ghost" onClick={() => claim(w)} disabled={busy}>Claim</button>}
                </li>
              ))}
            </ul>
          )}
          <p className="muted" style={{ fontSize: 14, marginTop: 14 }}>
            Sending the claim from this wallet links it to the payout on {parent}. For the most privacy, open this page with the
            receiving wallet (or any unrelated wallet) and claim from there: anyone may claim, and the HYPE only ever goes to
            the recipient.
          </p>
        </>
      ) : (
        <button className="btn wide" onClick={dir === 'in' ? bridgeIn : bridgeOut} disabled={busy || !ready}>
          {dir === 'in' ? `Bridge in privately from ${parent}` : `Bridge out privately to ${parent}`}
        </button>
      )}

      {!busy && !status && dir !== 'claim' && !ready && (
        <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
          {!value
            ? amount.trim() ? 'That amount isn’t valid: use a dot for decimals, like 0.5.' : 'Enter an amount to continue.'
            : `Enter the full 0x address that should receive the HYPE on ${parent}.`}
        </p>
      )}
      {status && <p className={`status ${status.kind}`} role="status">{status.text}</p>}
      {dir !== 'claim' && (
        <p className="muted" style={{ fontSize: 14, marginTop: 14 }}>
          Through Elysium’s own bridge to {parent}: no third party holds the funds. Leave time between bridging in and moving
          funds out, and vary amounts: the same amount in and out minutes apart is easy to match.
        </p>
      )}
    </div>
  );
}
