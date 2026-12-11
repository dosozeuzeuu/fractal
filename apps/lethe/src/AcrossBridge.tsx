import { useEffect, useMemo, useState } from 'react';
import { isAddress, parseUnits, type Address } from 'viem';
import type { PrivacyClient } from '@fractal/sdk';
import { CALL_GAS_EXIT } from '@fractal/sdk/src/client';
import { normalizeAmount, type AppConfig } from './lib/config';
import { depositIn, forward, forwarderAddress, noteMessage, pendingOut, quote, routes, setPendingOut, type Pending, type Route } from './lib/across';
import { report } from './lib/report';
import { errorText, submitMode } from './lib/session';

type Dir = 'in' | 'out';
type Status = { kind: 'busy' | 'ok' | 'error'; text: string } | null;

const usd = (units: bigint | string | number) => (Number(units) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 });
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const DEFAULT_CHAIN = 42161;

/**
 * Private USDC bridge over Across, on HyperEVM. In: USDC deposited on another chain lands as a
 * private note, never touching a HyperEVM wallet. Out: private USDC leaves through a Lethe withdrawal
 * to a one-off forwarder, which Across carries to the recipient on the chosen chain.
 */
export default function AcrossBridge({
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
  const a = config.across!;
  const usdc = config.tokens.find((t) => t.symbol === 'USDC')!.address as Address;
  const [dir, setDir] = useState<Dir>('in');
  const [chains, setChains] = useState<Record<string, Route> | null>(null);
  const [chain, setChain] = useState(DEFAULT_CHAIN);
  const [amount, setAmount] = useState('');
  const [to, setTo] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending[]>(pendingOut());

  useEffect(() => {
    routes(a).then(setChains).catch((e) => setStatus({ kind: 'error', text: errorText(e) }));
  }, [a]);
  useEffect(() => { setStatus(null); }, [dir]);

  const value = useMemo(() => {
    try {
      const v = parseUnits(normalizeAmount(amount) as `${number}`, 6);
      return v > 0n ? v : null;
    } catch {
      return null;
    }
  }, [amount]);
  const options = Object.entries(chains ?? {}).filter(([, r]) => r[dir]).map(([id, r]) => ({ id: Number(id), ...r }));
  const route = chains?.[String(chain)];
  const name = route?.name ?? 'the other chain';
  const exitFee = value ? value / 100n : 0n;
  const privateUsdc = client.balance(usdc);

  useEffect(() => {
    if (options.length && !options.some((o) => o.id === chain)) setChain(options[0].id);
  }, [dir, chains]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(label: string, fn: () => Promise<string | void>) {
    report(`across-${dir}`, 'click');
    setBusy(true);
    setStatus({ kind: 'busy', text: label });
    try {
      const text = await fn();
      setStatus(text ? { kind: 'ok', text } : null);
    } catch (e) {
      report(`across-${dir}`, 'error', { message: errorText(e) });
      setStatus({ kind: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  const bridgeIn = () =>
    run('Getting an Across quote…', async () => {
      if (!value || !route?.in) return;
      // Quote with a note of the real size (Across prices the handler's gas from the message), then
      // build the note for exactly what the fill will deliver.
      const sizing = client.selfNote(value, usdc);
      const q = await quote(a, { dir: 'in', chain, amount: value, recipient: a.handler, message: noteMessage(sizing) });
      const note = client.selfNote(BigInt(q.outputAmount), usdc);
      const before = client.balance(usdc);
      const hash = await depositIn(config, client.address, chain, q, noteMessage(note), (text) => setStatus({ kind: 'busy', text }));
      report('across-in', 'deposited');
      setStatus({ kind: 'busy', text: `Deposit sent on ${name} (${hash.slice(0, 10)}…). Waiting for Across to fill it into your private balance…` });
      const until = Date.now() + 6 * 60_000;
      while (Date.now() < until && client.balance(usdc) <= before) {
        await new Promise((r) => setTimeout(r, 4000));
        await onDone();
      }
      setAmount('');
      return client.balance(usdc) > before
        ? `${usd(q.outputAmount)} USDC is in your private balance. Your wallet never acted on HyperEVM.`
        : `Still on its way. Across usually fills in seconds; refresh in a few minutes. If it is never filled, Across refunds the USDC to your wallet on ${name} after the deadline.`;
    });

  const doForward = async (p: Pending): Promise<string> => {
    for (let i = 0; i < 8; i++) {
      const r = await forward(a, p.chain, p.recipient);
      if (!r.waiting) {
        setPending((l) => { const n = l.filter((x) => x.forwarder !== p.forwarder); setPendingOut(n); return n; });
        report('across-out', 'forwarded');
        return `${usd(r.amount ?? p.amount)} USDC is on its way to ${short(p.recipient)} on ${chains?.[String(p.chain)]?.name ?? 'the other chain'}: about ${usd(r.outputAmount ?? '0')} USDC arrives, usually within a minute.`;
      }
      await new Promise((res) => setTimeout(res, 5000));
    }
    return 'Your withdrawal is in, but the forwarder has not received it yet (large withdrawals wait 24 hours). It is saved below: press Send when it is ready.';
  };

  const bridgeOut = () =>
    run('Checking…', async () => {
      if (!value || !isAddress(to) || !route?.out) return;
      if (to.toLowerCase() === client.address.toLowerCase()) {
        throw new Error('That is this wallet’s own address. Send to a fresh address so the two are not linked.');
      }
      if (value > privateUsdc) throw new Error(`You have ${usd(privateUsdc)} USDC privately.`);
      const net = value - exitFee;
      const q = await quote(a, { dir: 'out', chain, amount: net, recipient: to as Address });
      if (BigInt(q.outputAmount) * 10_000n < net * BigInt(10_000 - a.maxFeeBps)) throw new Error('Across fees are high for this amount right now. Try a larger amount or later.');
      const forwarder = await forwarderAddress(client.publicClient, a, chain, to as Address, route.usdc);
      const mode = await submitMode(config, client, privateGas, CALL_GAS_EXIT);
      setStatus({ kind: 'busy', text: 'Building your proof on this device (up to a minute); then sign in your wallet.' });
      const p = await client.prepare({ token: usdc, exit: { recipient: forwarder, amount: value }, mode });
      setStatus({ kind: 'busy', text: 'Submitting…' });
      await client.submit(p, mode);
      report('across-out', 'submitted', { message: mode.kind });
      const entry: Pending = { chain, recipient: to as Address, forwarder, amount: net.toString(), at: Date.now() };
      setPending((l) => { const n = [entry, ...l.filter((x) => x.forwarder !== forwarder)]; setPendingOut(n); return n; });
      await onDone();
      setAmount('');
      setStatus({ kind: 'busy', text: `Withdrawn privately. Handing ${usd(net)} USDC to Across for ${name}…` });
      return doForward(entry);
    });

  const retry = (p: Pending) => run('Sending to Across…', () => doForward(p));

  const ready = !!value && !!route?.[dir] && (dir === 'in' || isAddress(to));

  return (
    <div className="bridge">
      <div className="seg" role="radiogroup" aria-label="Direction">
        <button role="radio" aria-checked={dir === 'in'} onClick={() => setDir('in')}>Bring USDC in</button>
        <button role="radio" aria-checked={dir === 'out'} onClick={() => setDir('out')}>Send USDC out</button>
      </div>

      <label className="field">
        <span>{dir === 'in' ? 'From' : 'To'}</span>
        <select value={chain} onChange={(e) => setChain(Number(e.target.value))} disabled={!options.length}>
          {!options.length && <option>{chains ? 'No routes right now' : 'Loading chains…'}</option>}
          {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>

      <label className="field">
        <span>Amount (USDC){dir === 'out' ? `, ${usd(privateUsdc)} private` : ''}</span>
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" autoComplete="off" />
      </label>

      {dir === 'out' && (
        <label className="field">
          <span>Recipient on {name}: a wallet you control, ideally a fresh one</span>
          <input className="mono" value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder="0x…" spellCheck={false} autoComplete="off" />
        </label>
      )}

      {dir === 'in' ? (
        <ul className="summary">
          <li>You pay <strong>{value ? `${usd(value)} USDC on ${name}` : '–'}</strong></li>
          <li>Across fee <strong>Usually a few cents, shown in your wallet as the amount deposited</strong></li>
          <li>Arrives <strong>In your private balance, usually within a minute</strong></li>
          <li>Visible on-chain <strong>Your {name} wallet and the amount; on HyperEVM only Lethe’s bridge contract, not which note it became</strong></li>
        </ul>
      ) : (
        <ul className="summary">
          <li>Lethe exit fee <strong>1%{value ? ` (${usd(exitFee)} USDC)` : ''}</strong></li>
          <li>Across fee <strong>Usually a few cents (at most {a.maxFeeBps / 100}%)</strong></li>
          <li>Recipient gets <strong>{value ? `about ${usd(value - exitFee)} USDC on ${name}` : '–'}</strong></li>
          <li>Visible on-chain <strong>A Lethe withdrawal to a one-off forwarder, then an Across transfer to the recipient. Never your wallet.</strong></li>
        </ul>
      )}

      <button className="btn wide" onClick={dir === 'in' ? bridgeIn : bridgeOut} disabled={busy || !ready}>
        {dir === 'in' ? `Bring in from ${name}` : `Send to ${name}`}
      </button>

      {status && <p className={`status ${status.kind}`} role="status">{status.text}</p>}

      {pending.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <p className="muted" style={{ fontSize: 14, marginBottom: 6 }}>Waiting to be handed to Across</p>
          <ul className="summary">
            {pending.map((p) => (
              <li key={p.forwarder}>
                <span>{usd(p.amount)} USDC to {short(p.recipient)} on {chains?.[String(p.chain)]?.name ?? `chain ${p.chain}`}</span>
                <button className="btn ghost" onClick={() => retry(p)} disabled={busy}>Send</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="muted" style={{ fontSize: 13, marginTop: 14 }}>
        Bridged by Across. If Across never fills a transfer, it refunds the sender after the deadline: your wallet for a bridge-in, the forwarder for a bridge-out (press Send again).
      </p>
    </div>
  );
}
