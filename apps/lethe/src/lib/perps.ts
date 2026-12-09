// Private perps on HyperEVM: finding the user's position accounts, reading their state from HyperEVM
// and Hyperliquid, and building, signing and relaying their batches. The contracts and the HyperCore
// call encodings are in contracts/src/perps and packages/sdk/src/perps.ts.
import { erc20Abi, getAddress, type Address, type Hex, type PublicClient } from 'viem';
import type { PrivacyClient } from '@fractal/sdk';
import {
  depositToPerp, formatSize, hypeToCore, limitOrder, marketLimitPrice, perpOwnerKey, shieldBack, signExecute, TIF,
  usdClassTransfer, usdcToEvm, type PerpCall,
} from '@fractal/sdk/src/perps';
import type { AppConfig, PerpsConfig } from './config';

/** USDC fee per relayed batch, and with HYPE fronted by the relayer (api/perps-relay.js). */
export const BATCH_FEE = 50_000n;
export const FIRST_BATCH_FEE = 100_000n;
/** HYPE the relayer fronts to the account's HyperCore spot for later withdrawal gas. */
export const CORE_HYPE = 300_000_000_000_000n; // 0.0003 HYPE
/** USDC kept on the account on HyperEVM to pay the relayer for the batches after opening. */
export const RESERVE = 400_000n; // 0.40 USDC
/**
 * USDC left on the account's HyperCore spot balance when moving it to HyperEVM. Hyperliquid takes
 * its HyperCore -> HyperEVM bridge fee (~0.001 USDC, measured on mainnet) from the spot balance
 * before the transfer, and silently drops a sendAsset that the balance can't cover with its fees.
 */
export const SPOT_BRIDGE_RESERVE = 0.02;
/**
 * Hyperliquid's one-time activation fee: every new HyperCore account pays 1 USDC on its first
 * outbound transfer (Circle's CCTP-on-HyperCore docs). Each position account is new, so its first
 * move to HyperEVM must leave this on spot too, or HyperCore drops the transfer without an error.
 */
export const ACTIVATION_FEE = 1;
/** Whole cents of spot USDC that can be moved to HyperEVM. */
export const movableCents = (spotUsdc: number, activated: boolean): bigint => {
  const c = Math.floor((spotUsdc - SPOT_BRIDGE_RESERVE - (activated ? 0 : ACTIVATION_FEE)) * 100 + 1e-6);
  return c > 0 ? BigInt(c) : 0n;
};
/**
 * True once the account has sent anything out of HyperCore, so Hyperliquid has taken its activation
 * fee. Hyperliquid doesn't expose the flag; an outbound entry in the account's ledger implies it.
 */
export const OUTBOUND = new Set(['send', 'spotTransfer', 'withdraw', 'internalTransfer', 'subAccountTransfer']);
export const isActivated = (account: string, ledger: { delta?: { type?: string; user?: string } }[]) =>
  ledger.some((x) => OUTBOUND.has(x.delta?.type ?? '') && x.delta?.user?.toLowerCase() === account.toLowerCase());
export const SLIPPAGE_BPS = 100; // 1% for market-like IOC orders
export const MIN_NOTIONAL = 10; // Hyperliquid's minimum order value, USD
export const MAX_LEVERAGE = 3; // below any HyperCore default leverage

const factoryAbi = [{ type: 'function', name: 'accountAddress', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'address' }] }] as const;
const accountAbi = [{ type: 'function', name: 'nonce', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }] as const;

// ------------------------------------------------------------ market data

export interface Market { asset: number; name: string; szDecimals: number; maxLeverage: number; mark: string }

async function info<T>(p: PerpsConfig, body: unknown): Promise<T> {
  const r = await fetch(p.infoUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Hyperliquid API: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

export async function markets(p: PerpsConfig): Promise<Market[]> {
  const [meta, ctxs] = await info<[{ universe: { name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }[] }, { markPx: string }[]]>(p, { type: 'metaAndAssetCtxs' });
  return meta.universe
    .map((u, asset) => ({ asset, name: u.name, szDecimals: u.szDecimals, maxLeverage: u.maxLeverage, mark: ctxs[asset]?.markPx, delisted: u.isDelisted }))
    .filter((m) => !m.delisted && m.mark)
    .map(({ delisted: _d, ...m }) => m as Market);
}

// ---------------------------------------------------------- account state

export interface Position { asset: number; coin: string; szi: string; entryPx: string; unrealizedPnl: string; liquidationPx: string | null; marginUsed: string }

export interface AccountState {
  n: number;
  owner: { privateKey: Hex; address: Address };
  account: Address;
  exists: boolean;
  /** USDC on the account on HyperEVM (6 decimals) */
  evmUsdc: bigint;
  /** HyperCore perp account value and withdrawable, USD */
  accountValue: number;
  withdrawable: number;
  /** HyperCore spot USDC and HYPE */
  spotUsdc: number;
  spotHype: number;
  /** Hyperliquid has taken the account's one-time activation fee (see ACTIVATION_FEE) */
  activated: boolean;
  positions: Position[];
}

interface ClearinghouseState {
  marginSummary: { accountValue: string };
  withdrawable: string;
  assetPositions: { position: { coin: string; szi: string; entryPx: string; unrealizedPnl: string; liquidationPx: string | null; marginUsed: string } }[];
}

export async function accountState(c: AppConfig, pub: PublicClient, client: PrivacyClient, n: number, coins: Map<string, number>): Promise<AccountState> {
  const p = c.perps!;
  const owner = perpOwnerKey(client.keys!, n);
  const account = getAddress(await pub.readContract({ address: p.factory, abi: factoryAbi, functionName: 'accountAddress', args: [owner.address] }));
  const [code, evmUsdc, perp, spot, ledger] = await Promise.all([
    pub.getCode({ address: account }),
    pub.readContract({ address: p.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
    info<ClearinghouseState>(p, { type: 'clearinghouseState', user: account }),
    info<{ balances: { coin: string; total: string }[] }>(p, { type: 'spotClearinghouseState', user: account }),
    info<{ delta?: { type?: string; user?: string } }[]>(p, { type: 'userNonFundingLedgerUpdates', user: account, startTime: 0 }).catch(() => []),
  ]);
  const bal = (coin: string) => Number(spot.balances?.find((x) => x.coin === coin)?.total ?? 0);
  return {
    n, owner, account, exists: Boolean(code && code.length > 2), evmUsdc,
    accountValue: Number(perp.marginSummary?.accountValue ?? 0),
    withdrawable: Number(perp.withdrawable ?? 0),
    spotUsdc: bal('USDC'), spotHype: bal('HYPE'), activated: isActivated(account, Array.isArray(ledger) ? ledger : []),
    positions: (perp.assetPositions ?? []).map(({ position: x }) => ({ ...x, asset: coins.get(x.coin) ?? -1 })).filter((x) => Number(x.szi) !== 0),
  };
}

/** True when an account holds nothing anywhere (never used, or fully emptied). */
export const isEmpty = (s: AccountState) =>
  s.evmUsdc === 0n && s.accountValue < 0.01 && s.spotUsdc < 0.01 && s.positions.length === 0;

/** The user's accounts: n = 0, 1, … until the first never-created, empty one (the next free index). */
export async function scanAccounts(c: AppConfig, pub: PublicClient, client: PrivacyClient, coins: Map<string, number>): Promise<{ accounts: AccountState[]; next: AccountState }> {
  const accounts: AccountState[] = [];
  for (let n = 0; n < 100; n++) {
    const s = await accountState(c, pub, client, n, coins);
    if (!s.exists && isEmpty(s)) return { accounts, next: s };
    accounts.push(s);
  }
  throw new Error('too many position accounts');
}

// --------------------------------------------------------------- batches

/** Signs a batch with the position's one-time key and hands it to the relayer. Returns the tx hash. */
export async function relay(c: AppConfig, pub: PublicClient, s: AccountState, calls: PerpCall[], fee: bigint, value = 0n): Promise<Hex> {
  const nonce = s.exists ? await pub.readContract({ address: s.account, abi: accountAbi, functionName: 'nonce' }) : 0n;
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 15 * 60);
  const signature = signExecute(s.owner.privateKey, { account: s.account, chainId: c.chainId, calls, nonce, deadline, fee });
  const r = await fetch(c.perps!.relayUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      account: s.account, owner: s.exists ? undefined : s.owner.address,
      calls: calls.map((x) => ({ to: x.to, value: x.value.toString(), data: x.data })),
      deadline: deadline.toString(), fee: fee.toString(), value: value.toString(), signature,
    }),
  });
  const body = (await r.json()) as { transactionHash?: Hex; error?: string };
  if (!body.transactionHash) throw new Error(`relayer: ${body.error ?? 'no answer'}`);
  const receipt = await pub.waitForTransactionReceipt({ hash: body.transactionHash, timeout: 300_000 });
  if (receipt.status !== 'success') throw new Error('the batch reverted');
  return body.transactionHash;
}

/** First batch: margin to the HyperCore perp balance, HYPE to HyperCore spot (fronted by the relayer). */
export function fundCalls(p: PerpsConfig, margin: bigint): PerpCall[] {
  return [...depositToPerp(p.usdc, p.coreDepositWallet, margin), hypeToCore(CORE_HYPE)];
}

/** A market-like IOC order: mark ± 1% on the price grid; `sz` on the lot grid. */
export function marketOrder(m: Market, isBuy: boolean, sz: string, reduceOnly: boolean): PerpCall {
  return limitOrder({
    asset: m.asset, isBuy, limitPx: marketLimitPrice(m.mark, isBuy, SLIPPAGE_BPS, m.szDecimals),
    sz: formatSize(sz, m.szDecimals), reduceOnly, tif: TIF.IOC, cloid: 0n,
  });
}

/** Size for a notional in USD at the mark, on the lot grid. */
export function sizeFor(m: Market, notionalUsd: number): string {
  return formatSize((notionalUsd / Number(m.mark)).toFixed(m.szDecimals + 2), m.szDecimals);
}

/** HyperCore perp → spot (USD, 6 decimals). */
export const toSpotCalls = (usd6: bigint): PerpCall[] => [usdClassTransfer(usd6, false)];

/** HyperCore spot USDC → the account on HyperEVM (HyperCore USDC has 8 decimals). */
export const toEvmCalls = (usdc8: bigint): PerpCall[] => [usdcToEvm(usdc8)];

/** The account's USDC on HyperEVM back into the pool as a new note for this wallet. */
export function homeCalls(c: AppConfig, client: PrivacyClient, amount: bigint): PerpCall[] {
  const { stub, ciphertext } = client.selfNote(amount, c.perps!.usdc);
  return shieldBack(c.vault, c.perps!.usdc, amount, stub, ciphertext);
}

/** Whole cents of a USD float, as 6-decimal units, rounded down. */
export const usd6 = (x: number) => BigInt(Math.floor(x * 100)) * 10_000n;
