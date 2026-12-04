import { defineChain, formatUnits, parseUnits, type Address, type Chain } from 'viem';

export interface TokenInfo {
  address: Address; // 0x0…0 = HYPE (native)
  symbol: string;
  decimals: number;
}

export interface SwapConfig {
  adapter: Address;
  /** 'mock' = the local fixed-price DEX; 'uniswap-v3' = Uniswap v3 through UniswapV3Adapter */
  kind: 'mock' | 'uniswap-v3';
  feeTier?: number; // Uniswap v3 pool fee, e.g. 3000 = 0.3%
  quoter?: Address; // Uniswap QuoterV2
  weth?: Address;
}

export interface BridgeConfig {
  /** AcrossBridgeAdapter: private bridge out */
  adapter: Address;
  /** AcrossDepositHandler: private bridge in */
  depositHandler: Address;
  /** WETH on this chain (the adapter's) */
  weth: Address;
  /** Across suggested-fees endpoint ('' = quotes unavailable, e.g. the local chain) */
  acrossApi: string;
}

/** A DEX the terminal can route through, and the vault adapter for it. */
export type RouteKind = 'uniswap-v3' | 'uniswap-v4' | 'ramses-v3';
export interface RouteConfig {
  adapter: Address;
  /** Uniswap QuoterV2 / V4Quoter / Ramses QuoterV2 */
  quoter: Address;
  /** Uniswap v4 only: the PoolManager, whose Initialize events give a pool's key */
  poolManager?: Address;
}

/** Elysium's canonical bridge to HyperEVM (an Arbitrum Orbit bridge). */
export interface OrbitConfig {
  /** OrbitBridgeAdapter on Elysium: private bridge out */
  adapter: Address;
  parentChainId: number;
  parentName: string;
  parentRpc: string;
  parentExplorer: string;
  /** On the parent chain */
  inbox: Address;
  outbox: Address;
  rollup: Address;
}

export interface AppConfig {
  chainId: number;
  name: string;
  rpc: string;
  explorer: string;
  vault: Address;
  entryPoint: Address;
  feeCollector: Address;
  startBlock: string;
  devVerifier: boolean;
  bundlerUrl: string;
  tokens: TokenInfo[];
  swap?: SwapConfig;
  swapFeeBps: number;
  bridge?: BridgeConfig;
  /** Unlisted tokens can be bought privately (listed on first buy) */
  autoList?: boolean;
  /** DexScreener chain id for the terminal's market data ('' = none, e.g. the local chain) */
  dexscreener?: string;
  /** Wrapped native token (WHYPE) */
  weth?: Address;
  /** Terminal routes by DEX */
  routes?: Partial<Record<RouteKind, RouteConfig>>;
  /** Private bridge to and from the parent chain */
  orbit?: OrbitConfig;
  /** Lethe Wallet, the post-quantum wallet (absent until its contracts are deployed on this chain) */
  qwallet?: QWalletConfig;
}

export interface QWalletConfig {
  /** LetheWalletFactory */
  factory: Address;
  /** MLDSA44Verifier */
  verifier: Address;
  /** relayer endpoint (this site's /api/qwallet) */
  relayUrl: string;
}

let cached: Promise<AppConfig> | undefined;
export function loadConfig(): Promise<AppConfig> {
  cached ??= fetch('/config.json').then((r) => {
    if (!r.ok) throw new Error('config.json is missing: run `npm -w @fractal/lethe run config`');
    return r.json();
  });
  return cached;
}

export function chainOf(c: AppConfig): Chain {
  return defineChain({
    id: c.chainId,
    name: c.name,
    nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 },
    rpcUrls: { default: { http: [c.rpc] } },
    blockExplorers: c.explorer ? { default: { name: 'Explorer', url: c.explorer } } : undefined,
  });
}

export const fmt = (amount: bigint, t: TokenInfo, digits = 6) =>
  Number(formatUnits(amount, t.decimals)).toLocaleString(undefined, { maximumFractionDigits: digits });

/** Accepts "0.01" and "0,01" (comma decimals), with optional spaces. */
export const normalizeAmount = (s: string) => s.trim().replace(/\s/g, '').replace(',', '.');

export function parseAmount(s: string, t: TokenInfo): bigint | null {
  try {
    const v = parseUnits(normalizeAmount(s) as `${number}`, t.decimals);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}
