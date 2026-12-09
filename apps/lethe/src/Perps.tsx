import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatUnits, parseUnits } from 'viem';
import type { PrivacyClient } from '@fractal/sdk';
import { CALL_GAS_EXIT } from '@fractal/sdk/src/client';
import { normalizeAmount, type AppConfig } from './lib/config';
import {
  BATCH_FEE, CORE_HYPE, FIRST_BATCH_FEE, MAX_LEVERAGE, MIN_NOTIONAL, RESERVE, fundCalls, homeCalls, markets, marketOrder,
  movableCents, relay, scanAccounts, sizeFor, toEvmCalls, toSpotCalls, usd6, type AccountState, type Market,
} from './lib/perps';
import { report } from './lib/report';
import { errorText, submitMode } from './lib/session';

type Status = { kind: 'busy' | 'ok' | 'error'; text: string } | null;
const usdc = (x: bigint) => Number(formatUnits(x, 6)).toLocaleString(undefined, { maximumFractionDigits: 2 });
const usd = (x: number) => x.toLocaleString(undefined, { maximumFractionDigits: 2 });
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * Private perps on Hyperliquid. Each position lives in a fresh one-time account funded by a private
 * withdrawal from the pool; the account trades on HyperCore under its own address and its proceeds
 * come back into the pool as a new note. Every step after the withdrawal is a batch signed by the
 * position's one-time key and submitted by Lethe's relayer, so the wallet never touches the account.
 */
export default function Perps({ config, client, usdcBalance, onDone }: { config: AppConfig; client: PrivacyClient; usdcBalance: bigint; onDone: () => void }) {
  const p = config.perps!;
  const pub = client.publicClient;
  const [mkts, setMkts] = useState<Market[]>([]);
  const [accounts, setAccounts] = useState<AccountState[]>();
  const [next, setNext] = useState<AccountState>();
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [margin, setMargin] = useState('');
  const [coin, setCoin] = useState('BTC');
  const [isLong, setIsLong] = useState(true);
  const [notional, setNotional] = useState('');

  const coins = useMemo(() => new Map(mkts.map((m) => [m.name, m.asset])), [mkts]);
  const market = mkts.find((m) => m.name === coin);

  const load = useCallback(async () => {
    const m = await markets(p);
    setMkts(m);
    const r = await scanAccounts(config, pub, client, new Map(m.map((x) => [x.name, x.asset])));
    setAccounts(r.accounts);
    setNext(r.next);
  }, [p, config, pub, client]);

  useEffect(() => {
    load().catch((e) => setStatus({ kind: 'error', text: errorText(e) }));
    const id = setInterval(() => load().catch(() => undefined), 20_000);
    return () => clearInterval(id);
  }, [load]);

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(true);
    setStatus({ kind: 'busy', text: label });
    try {
      const done = await fn();
      setStatus({ kind: 'ok', text: done });
    } catch (e) {
      report('perps', 'error', { message: errorText(e) });
      setStatus({ kind: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
      load().catch(() => undefined);
    }
  }

  // ------------------------------------------------------------ open flow

  const m = (() => { try { return parseUnits(normalizeAmount(margin) as `${number}`, 6); } catch { return 0n; } })();
  // The account must receive the margin plus the relayer reserve after the pool's 1% exit fee.
  const exitAmount = m > 0n ? ((m + RESERVE) * 100n + 98n) / 99n : 0n;

  const fund = (s: AccountState) =>
    relay(config, pub, s, s.exists ? fundCalls(p, s.evmUsdc - RESERVE).slice(0, 2) : fundCalls(p, s.evmUsdc - RESERVE), s.exists ? BATCH_FEE : FIRST_BATCH_FEE, s.exists ? 0n : CORE_HYPE);

  const start = () =>
    run('Moving the margin privately to a fresh account. Building your proof on this device, then confirm the signature in your wallet…', async () => {
      if (!next || exitAmount === 0n) throw new Error('Enter the margin in USDC.');
      if (exitAmount > usdcBalance) throw new Error('Your private USDC balance is too low for this margin plus fees.');
      const mode = await submitMode(config, client, true, CALL_GAS_EXIT);
      const prep = await client.prepare({ token: p.usdc, exit: { recipient: next.account, amount: exitAmount }, mode });
      setStatus({ kind: 'busy', text: 'Submitting the private withdrawal (up to a minute)…' });
      await client.submit(prep, mode);
      onDone();
      setStatus({ kind: 'busy', text: 'Funding the account’s Hyperliquid margin (up to a minute)…' });
      const s = { ...next, evmUsdc: exitAmount - exitAmount / 100n };
      await fund(s);
      setMargin('');
      return 'Margin is on Hyperliquid. Place your order below once it shows up (a few seconds).';
    });

  // ---------------------------------------------------------- account actions

  const open = (s: AccountState) =>
    run('Placing the order (up to a minute)…', async () => {
      if (!market) throw new Error('Pick a market.');
      const n = Number(normalizeAmount(notional));
      if (!(n >= MIN_NOTIONAL)) throw new Error(`Hyperliquid’s minimum order is $${MIN_NOTIONAL}.`);
      if (n > s.withdrawable * MAX_LEVERAGE) throw new Error(`That’s above ${MAX_LEVERAGE}× this account’s margin ($${usd(s.withdrawable * MAX_LEVERAGE)} max).`);
      await relay(config, pub, s, [marketOrder(market, isLong, sizeFor(market, n), false)], BATCH_FEE);
      await new Promise((r) => setTimeout(r, 4000));
      return `Order sent: ${isLong ? 'long' : 'short'} $${usd(n)} of ${market.name}. If it doesn’t appear, the price moved more than 1%: the margin stays in the account.`;
    });

  const close = (s: AccountState, i: number) =>
    run('Closing the position (up to a minute)…', async () => {
      const pos = s.positions[i];
      const mk = mkts.find((x) => x.asset === pos.asset);
      if (!mk) throw new Error('Market data for this position did not load.');
      const sz = pos.szi.replace('-', '');
      await relay(config, pub, s, [marketOrder(mk, Number(pos.szi) < 0, sz, true)], BATCH_FEE);
      await new Promise((r) => setTimeout(r, 4000));
      return `Close order sent for ${sz} ${pos.coin}.`;
    });

  const toSpot = (s: AccountState) =>
    run('Moving the margin out of the perp account (up to a minute)…', async () => {
      const amt = usd6(s.withdrawable);
      if (amt === 0n) throw new Error('Nothing to withdraw yet.');
      await relay(config, pub, s, toSpotCalls(amt), BATCH_FEE);
      return 'Moved to the account’s Hyperliquid spot balance. Next: move it to HyperEVM.';
    });

  const toEvm = (s: AccountState) =>
    run('Moving USDC from Hyperliquid to HyperEVM (up to a minute)…', async () => {
      // Hyperliquid's bridge fee, and on the account's first transfer out its 1 USDC activation fee,
      // come off the spot balance first: a transfer that leaves too little for them is dropped.
      const cents = movableCents(s.spotUsdc, s.activated);
      report('perps', 'to-evm start', { message: `activated ${s.activated} spot ${s.spotUsdc} cents ${cents}` });
      if (cents === 0n) throw new Error('Nothing to move.');
      const before = s.evmUsdc;
      // With no USDC on HyperEVM to pay the relayer, it moves the money out for free (api/perps-relay.js).
      const fee = before >= BATCH_FEE ? BATCH_FEE : 0n;
      await relay(config, pub, s, toEvmCalls(cents * 1_000_000n), fee);
      report('perps', 'to-evm relayed', { message: `fee ${fee}` });
      // HyperCore credits HyperEVM in a later block, and drops a transfer it can't do without an
      // error on HyperEVM: watch the account's USDC instead of assuming it arrived.
      const expect = before - fee + cents * 10_000n;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const now = await pub.readContract({ address: p.usdc, abi: [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const, functionName: 'balanceOf', args: [s.account] });
        if (now >= expect) { report('perps', 'to-evm arrived'); return `${usd(Number(cents) / 100)} USDC arrived on HyperEVM. Next: send it back into your private balance.`; }
      }
      report('perps', 'to-evm not arrived');
      throw new Error('Hyperliquid hasn’t completed the transfer yet. Nothing is lost: the USDC is still on this account’s Hyperliquid spot balance. Refresh in a few minutes before trying again.');
    });

  const home = (s: AccountState) =>
    run('Depositing the account’s USDC back into your private balance (up to a minute)…', async () => {
      const amt = s.evmUsdc - BATCH_FEE;
      if (amt <= 0n) throw new Error('Not enough USDC on the account to cover the relayer fee.');
      await relay(config, pub, s, homeCalls(config, client, amt), BATCH_FEE);
      onDone();
      return `${usdc(amt)} USDC is back in your private balance.`;
    });

  // ------------------------------------------------------------------ view

  return (
    <div className="perps">
      <p className="muted" style={{ fontSize: 14 }}>
        Trade Hyperliquid perps from your private USDC. Each position gets a fresh one-time account: the trade is public on Hyperliquid, who owns it isn’t.
        Every step goes through Lethe’s relayer and can take up to a minute. Hyperliquid charges each new account a one-time 1 USDC fee when money first leaves it. Beta: start small.
      </p>

      <h3>New position</h3>
      <label className="field">
        <span>Margin in USDC (from your private balance: {usdc(usdcBalance)} USDC)</span>
        <input inputMode="decimal" value={margin} onChange={(e) => setMargin(e.target.value)} placeholder="20" autoComplete="off" />
      </label>
      <ul className="summary">
        <li>Private withdrawal <strong>{exitAmount ? `${usdc(exitAmount)} USDC` : '—'}</strong></li>
        <li>Pool exit fee (1%) and relayer reserve <strong>{exitAmount ? `${usdc(exitAmount - m)} USDC` : '—'}</strong></li>
        <li>Hyperliquid new-account fee <strong>1 USDC, taken when money first leaves the account</strong></li>
        <li>Hyperliquid minimum order <strong>${MIN_NOTIONAL}, up to {MAX_LEVERAGE}× margin here (so at least 5 USDC margin)</strong></li>
      </ul>
      <p className="muted" style={{ fontSize: 13 }}>Round amounts and a pause after depositing make it harder to link this margin to your deposit.</p>
      <button className="btn wide" onClick={start} disabled={busy || !next || exitAmount === 0n || exitAmount > usdcBalance}>Move margin privately</button>
      {exitAmount > usdcBalance && <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>That’s more than your private USDC. Shield USDC first.</p>}

      {status && <p className={`status ${status.kind}`} role="status">{status.text}</p>}

      <h3 style={{ marginTop: 28 }}>Your accounts</h3>
      {!accounts && <p className="muted">Loading…</p>}
      {accounts && accounts.length === 0 && <p className="empty">No positions yet.</p>}
      {accounts?.map((s) => (
        <div className="perp-account" key={s.n}>
          <div className="perp-head">
            <strong>Account {s.n + 1}</strong>
            <a className="mono muted" href={`https://app.hyperliquid.xyz/explorer/address/${s.account}`} target="_blank" rel="noreferrer">{short(s.account)}</a>
          </div>
          <ul className="summary">
            <li>On Hyperliquid (perp) <strong>${usd(s.accountValue)}{s.withdrawable < s.accountValue ? ` · $${usd(s.withdrawable)} free` : ''}</strong></li>
            {s.spotUsdc >= 0.01 && <li>On Hyperliquid (spot) <strong>{usd(s.spotUsdc)} USDC</strong></li>}
            {s.evmUsdc > 0n && <li>On HyperEVM <strong>{usdc(s.evmUsdc)} USDC</strong></li>}
          </ul>

          {s.positions.map((pos, i) => (
            <div className="perp-pos" key={pos.coin}>
              <span>{Number(pos.szi) > 0 ? 'Long' : 'Short'} {pos.szi.replace('-', '')} {pos.coin} @ {pos.entryPx}</span>
              <span className={Number(pos.unrealizedPnl) >= 0 ? 'amt in' : 'amt'}>{Number(pos.unrealizedPnl) >= 0 ? '+' : ''}{usd(Number(pos.unrealizedPnl))} USD</span>
              {pos.liquidationPx && <span className="muted">Liquidation {pos.liquidationPx}</span>}
              <button className="btn ghost" onClick={() => close(s, i)} disabled={busy}>Close</button>
            </div>
          ))}

          {s.positions.length === 0 && s.withdrawable >= 1 && (
            <>
              <div className="row2">
                <label className="field">
                  <span>Market</span>
                  <select value={coin} onChange={(e) => setCoin(e.target.value)}>
                    {mkts.map((x) => <option key={x.asset} value={x.name}>{x.name} · {x.mark}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span>Side</span>
                  <select value={isLong ? 'long' : 'short'} onChange={(e) => setIsLong(e.target.value === 'long')}>
                    <option value="long">Long</option>
                    <option value="short">Short</option>
                  </select>
                </label>
              </div>
              <label className="field">
                <span>Position size in USD (up to ${usd(s.withdrawable * MAX_LEVERAGE)})</span>
                <input inputMode="decimal" value={notional} onChange={(e) => setNotional(e.target.value)} placeholder={String(MIN_NOTIONAL)} autoComplete="off" />
              </label>
              <div className="row2">
                <button className="btn" onClick={() => open(s)} disabled={busy || !notional}>Open {isLong ? 'long' : 'short'}</button>
                <button className="btn ghost" onClick={() => toSpot(s)} disabled={busy}>Withdraw margin</button>
              </div>
            </>
          )}
          {s.positions.length === 0 && s.withdrawable > 0.01 && s.withdrawable < 1 && (
            <button className="btn ghost wide" onClick={() => toSpot(s)} disabled={busy}>Withdraw ${usd(s.withdrawable)}</button>
          )}
          {movableCents(s.spotUsdc, s.activated) > 0n && <>
            {!s.activated && <p className="muted" style={{ fontSize: 13 }}>Hyperliquid takes a one-time 1 USDC fee from every new account on its first transfer out, so 1 USDC stays behind.</p>}
            <button className="btn ghost wide" onClick={() => toEvm(s)} disabled={busy}>Move {usd(Number(movableCents(s.spotUsdc, s.activated)) / 100)} USDC to HyperEVM</button>
          </>}
          {s.evmUsdc > BATCH_FEE && s.accountValue < 0.01 && s.positions.length === 0 && (
            <div className="row2">
              {s.evmUsdc > RESERVE + 1_000_000n && <button className="btn" onClick={() => run('Funding the account’s Hyperliquid margin (up to a minute)…', async () => { await fund(s); return 'Margin is on Hyperliquid.'; })} disabled={busy}>Fund margin</button>}
              <button className="btn ghost" onClick={() => home(s)} disabled={busy}>Back to my private balance</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
