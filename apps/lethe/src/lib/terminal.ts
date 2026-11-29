import { encodeAbiParameters, erc20Abi, parseAbiItem, type Address, type Hex, type PublicClient } from 'viem';
import type { AppConfig, RouteConfig, RouteKind } from './config';

const ZERO = '0x0000000000000000000000000000000000000000' as Address;

/** A market the terminal can show. `tradable` = the vault can route it privately through `route`. */
export interface Market {
  pair: Address; // pool address, or the pool id for Uniswap v4 ('' for the local mock DEX)
  token: Address;
  symbol: string;
  name: string;
  priceUsd?: number;
  change24h?: number;
  volume24h?: number;
  liquidityUsd?: number;
  marketCap?: number;
  imageUrl?: string;
  dex: string;
  route?: RouteKind | 'mock';
  tradable: boolean;
  why?: string; // why it isn't tradable privately yet
}

interface DsPair {
  chainId: string;
  dexId: string;
  pairAddress: string;
  labels?: string[];
  baseToken: { address: string; name: string; symbol: string };
  quoteToken: { address: string; name: string; symbol: string };
  priceUsd?: string;
  volume?: { h24?: number };
  priceChange?: { h24?: number };
  liquidity?: { usd?: number };
  marketCap?: number;
  fdv?: number;
  info?: { imageUrl?: string };
}

const DS = 'https://api.dexscreener.com';
const DEX_NAMES: Record<RouteKind, string> = { 'uniswap-v3': 'Uniswap v3', 'uniswap-v4': 'Uniswap v4', 'ramses-v3': 'Ramses' };

function routeOf(p: DsPair): RouteKind | undefined {
  const labels = (p.labels ?? []).map((l) => l.toLowerCase());
  if (p.dexId === 'uniswap' && labels.includes('v4')) return 'uniswap-v4';
  if (p.dexId === 'uniswap' && labels.includes('v3')) return 'uniswap-v3';
  if (p.dexId === 'ramses' && (labels.includes('v3') || labels.includes('cl'))) return 'ramses-v3';
  return undefined;
}

function toMarket(c: AppConfig, p: DsPair): Market | null {
  const w = (c.weth ?? ZERO).toLowerCase();
  const isHype = (a: string) => a.toLowerCase() === w || a.toLowerCase() === ZERO;
  const baseIsHype = isHype(p.baseToken.address);
  const quoteIsHype = isHype(p.quoteToken.address);
  const t = baseIsHype ? p.quoteToken : p.baseToken;
  if (isHype(t.address)) return null;
  const route = routeOf(p);
  // Native HYPE pools only exist on Uniswap v4; elsewhere HYPE trades as WHYPE.
  const nativeOk = route === 'uniswap-v4' || !(p.baseToken.address === ZERO || p.quoteToken.address === ZERO);
  const tradable = !!route && !!c.routes?.[route] && (baseIsHype || quoteIsHype) && nativeOk;
  return {
    pair: p.pairAddress as Address,
    token: t.address as Address,
    symbol: t.symbol,
    name: t.name,
    priceUsd: baseIsHype ? undefined : p.priceUsd ? Number(p.priceUsd) : undefined,
    change24h: baseIsHype ? undefined : p.priceChange?.h24,
    volume24h: p.volume?.h24,
    liquidityUsd: p.liquidity?.usd,
    marketCap: p.marketCap ?? p.fdv,
    imageUrl: p.info?.imageUrl,
    dex: route ? DEX_NAMES[route] : `${p.dexId}${p.labels?.length ? ` ${p.labels.join('/')}` : ''}`,
    route,
    tradable,
    why: tradable ? undefined : !(baseIsHype || quoteIsHype) ? 'not paired with HYPE' : `${p.dexId} pools are not supported yet`,
  };
}

/** One market per token: the deepest tradable pool, else the deepest pool. */
function dedupe(ms: Market[]): Market[] {
  const best = new Map<string, Market>();
  for (const m of ms) {
    const k = m.token.toLowerCase();
    const cur = best.get(k);
    const score = (x: Market) => (x.tradable ? 1e15 : 0) + (x.liquidityUsd ?? 0);
    if (!cur || score(m) > score(cur)) best.set(k, m);
  }
  return [...best.values()];
}

async function pairsFor(c: AppConfig, token: string): Promise<DsPair[]> {
  const r = await fetch(`${DS}/token-pairs/v1/${c.dexscreener}/${token}`);
  if (!r.ok) throw new Error('Market data is unavailable right now.');
  return (await r.json()) as DsPair[];
}

export async function trending(c: AppConfig): Promise<Market[]> {
  if (!c.dexscreener) return localMarkets(c);
  // Uniswap v4 pools quote native HYPE (0x0); the rest quote WHYPE.
  const [wrapped, native] = await Promise.all([pairsFor(c, c.weth!), pairsFor(c, ZERO).catch(() => [])]);
  return dedupe([...wrapped, ...native].filter((p) => p.chainId === c.dexscreener).map((p) => toMarket(c, p)).filter((m): m is Market => !!m))
    .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0))
    .slice(0, 40);
}

export async function search(c: AppConfig, q: string): Promise<Market[]> {
  q = q.trim();
  if (!q) return trending(c);
  if (!c.dexscreener) {
    const s = q.toLowerCase();
    return localMarkets(c).filter((m) => m.symbol.toLowerCase().includes(s) || m.token.toLowerCase() === s);
  }
  const url = /^0x[0-9a-fA-F]{40}$/.test(q)
    ? `${DS}/token-pairs/v1/${c.dexscreener}/${q}`
    : `${DS}/latest/dex/search?q=${encodeURIComponent(q)}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error('Search is unavailable right now.');
  const j = await r.json();
  const pairs = (Array.isArray(j) ? j : j.pairs ?? []) as DsPair[];
  return dedupe(pairs.filter((p) => p.chainId === c.dexscreener).map((p) => toMarket(c, p)).filter((m): m is Market => !!m))
    .sort((a, b) => Number(b.tradable) - Number(a.tradable) || (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))
    .slice(0, 40);
}

/** Local chain: the config's test tokens on the fixed-price mock DEX. */
function localMarkets(c: AppConfig): Market[] {
  return c.tokens
    .filter((t) => t.address !== ZERO)
    .map((t) => ({ pair: '' as Address, token: t.address, symbol: t.symbol, name: t.symbol, dex: 'mock DEX', route: 'mock' as const, tradable: true }));
}

export function chartUrl(c: AppConfig, m: Market): string | null {
  if (!c.dexscreener || !m.pair) return null;
  const params = 'embed=1&loadChartSettings=0&trades=0&tabs=0&info=0&chartLeftToolbar=0&chartTheme=dark&theme=dark&chartStyle=1&chartType=usd&interval=15';
  return `https://dexscreener.com/${c.dexscreener}/${m.pair}?${params}`;
}

// ---------------------------------------------------------------- on-chain

const mockAbi = [{ type: 'function', name: 'price', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] }] as const;
const poolFeeAbi = [{ type: 'function', name: 'fee', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint24' }] }] as const;
const tickSpacingAbi = [{ type: 'function', name: 'tickSpacing', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] }] as const;
const v3QuoterAbi = [{
  type: 'function', name: 'quoteExactInputSingle', stateMutability: 'nonpayable',
  inputs: [{ type: 'tuple', components: [
    { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'amountIn', type: 'uint256' },
    { name: 'fee', type: 'uint24' }, { name: 'sqrtPriceLimitX96', type: 'uint160' },
  ] }],
  outputs: [{ name: 'amountOut', type: 'uint256' }, { type: 'uint160' }, { type: 'uint32' }, { type: 'uint256' }],
}] as const;
// Ramses QuoterV2: Uniswap's, with tick spacing in place of the fee (selector 0x9e7defe6, checked on Elysium).
const ramsesQuoterAbi = [{
  type: 'function', name: 'quoteExactInputSingle', stateMutability: 'nonpayable',
  inputs: [{ type: 'tuple', components: [
    { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'amountIn', type: 'uint256' },
    { name: 'tickSpacing', type: 'int24' }, { name: 'sqrtPriceLimitX96', type: 'uint160' },
  ] }],
  outputs: [{ name: 'amountOut', type: 'uint256' }, { type: 'uint160' }, { type: 'uint32' }, { type: 'uint256' }],
}] as const;
const poolKeyType = { type: 'tuple', components: [
  { name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' }, { name: 'fee', type: 'uint24' },
  { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' },
] } as const;
const v4QuoterAbi = [{
  type: 'function', name: 'quoteExactInputSingle', stateMutability: 'nonpayable',
  inputs: [{ type: 'tuple', name: 'params', components: [
    { name: 'poolKey', ...poolKeyType }, { name: 'zeroForOne', type: 'bool' }, { name: 'exactAmount', type: 'uint128' }, { name: 'hookData', type: 'bytes' },
  ] }],
  outputs: [{ name: 'amountOut', type: 'uint256' }, { name: 'gasEstimate', type: 'uint256' }],
}] as const;
const initializeEvent = parseAbiItem(
  'event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)',
);

export interface PoolKey { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address }

const infoCache = new Map<string, number | PoolKey>();
/** Uniswap v3 fee tier, Ramses tick spacing, or Uniswap v4 pool key (from the pool's Initialize event). */
async function poolInfo(pc: PublicClient, r: RouteConfig, m: Market): Promise<number | PoolKey> {
  const k = `${m.route}:${m.pair.toLowerCase()}`;
  if (!infoCache.has(k)) {
    if (m.route === 'uniswap-v3') {
      infoCache.set(k, Number(await pc.readContract({ address: m.pair, abi: poolFeeAbi, functionName: 'fee' })));
    } else if (m.route === 'ramses-v3') {
      infoCache.set(k, Number(await pc.readContract({ address: m.pair, abi: tickSpacingAbi, functionName: 'tickSpacing' })));
    } else if (m.route === 'uniswap-v4') {
      const logs = await pc.getLogs({ address: r.poolManager!, event: initializeEvent, args: { id: m.pair as Hex }, fromBlock: 0n, toBlock: 'latest' });
      const a = logs[0]?.args;
      if (!a) throw new Error('This Uniswap v4 pool was not found on-chain.');
      infoCache.set(k, { currency0: a.currency0!, currency1: a.currency1!, fee: Number(a.fee), tickSpacing: Number(a.tickSpacing), hooks: a.hooks! });
    }
  }
  return infoCache.get(k)!;
}

/** For a v4 pool: the pool currency that carries the vault's token (native HYPE is 0x0 or WHYPE). */
function v4Currency(c: AppConfig, key: PoolKey, token: Address): Address {
  if (token !== ZERO) return token;
  return key.currency0 === ZERO ? ZERO : (c.weth as Address);
}

const metaCache = new Map<string, { symbol: string; decimals: number }>();
export async function tokenMeta(pc: PublicClient, c: AppConfig, token: Address, fallbackSymbol = 'TOKEN') {
  const known = c.tokens.find((t) => t.address.toLowerCase() === token.toLowerCase());
  if (known) return { symbol: known.symbol, decimals: known.decimals };
  const k = token.toLowerCase();
  if (!metaCache.has(k)) {
    const [decimals, symbol] = await Promise.all([
      pc.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }),
      pc.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }).catch(() => fallbackSymbol),
    ]);
    metaCache.set(k, { symbol, decimals: Number(decimals) });
  }
  return metaCache.get(k)!;
}

function routeCfg(c: AppConfig, m: Market): RouteConfig {
  const r = m.route && m.route !== 'mock' ? c.routes?.[m.route] : undefined;
  if (!r) throw new Error('This market cannot be traded privately yet.');
  return r;
}

/** Output for `amountIn` after the vault's swap fee, through the market's pool (or the mock DEX). */
export async function terminalQuote(
  pc: PublicClient,
  c: AppConfig,
  m: Market,
  side: 'buy' | 'sell',
  amountIn: bigint,
): Promise<bigint> {
  const net = amountIn - (amountIn * BigInt(c.swapFeeBps)) / 10_000n;
  const tokenIn = side === 'buy' ? ZERO : m.token;
  const tokenOut = side === 'buy' ? m.token : ZERO;
  if (m.route === 'mock') {
    const s = c.swap!;
    const [num, den] = await Promise.all([0n, 1n].map((i) =>
      pc.readContract({ address: s.adapter, abi: mockAbi, functionName: 'price', args: [tokenIn, tokenOut, i] }),
    ));
    if (den === 0n) throw new Error('No market for this token on the local DEX.');
    return (net * num) / den;
  }
  const r = routeCfg(c, m);
  const info = await poolInfo(pc, r, m);
  const w = (a: Address) => (a === ZERO ? (c.weth as Address) : a);
  if (m.route === 'uniswap-v3') {
    const { result } = await pc.simulateContract({
      address: r.quoter, abi: v3QuoterAbi, functionName: 'quoteExactInputSingle',
      args: [{ tokenIn: w(tokenIn), tokenOut: w(tokenOut), amountIn: net, fee: info as number, sqrtPriceLimitX96: 0n }],
    });
    return result[0];
  }
  if (m.route === 'ramses-v3') {
    const { result } = await pc.simulateContract({
      address: r.quoter, abi: ramsesQuoterAbi, functionName: 'quoteExactInputSingle',
      args: [{ tokenIn: w(tokenIn), tokenOut: w(tokenOut), amountIn: net, tickSpacing: info as number, sqrtPriceLimitX96: 0n }],
    });
    return result[0];
  }
  const key = info as PoolKey;
  const cin = v4Currency(c, key, tokenIn);
  const { result } = await pc.simulateContract({
    address: r.quoter, abi: v4QuoterAbi, functionName: 'quoteExactInputSingle',
    args: [{ poolKey: key, zeroForOne: cin.toLowerCase() === key.currency0.toLowerCase(), exactAmount: net, hookData: '0x' }],
  });
  return result[0];
}

/** The vault adapter and its route data for this market. */
export async function terminalRoute(pc: PublicClient, c: AppConfig, m: Market): Promise<{ adapter: Address; data: Hex }> {
  if (m.route === 'mock') return { adapter: c.swap!.adapter, data: '0x' };
  const r = routeCfg(c, m);
  const info = await poolInfo(pc, r, m);
  if (m.route === 'uniswap-v3') return { adapter: r.adapter, data: encodeAbiParameters([{ type: 'uint24' }], [info as number]) };
  if (m.route === 'ramses-v3') return { adapter: r.adapter, data: encodeAbiParameters([{ type: 'int24' }], [info as number]) };
  return { adapter: r.adapter, data: encodeAbiParameters([poolKeyType], [info as PoolKey]) };
}

export const usd = (n?: number) =>
  n === undefined ? '–' : n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : n >= 1 ? `$${n.toFixed(2)}` : `$${n.toPrecision(3)}`;
