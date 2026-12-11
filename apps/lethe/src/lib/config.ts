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

/** Private USDC bridge over Across (HyperEVM): AcrossTokenDepositHandler in, AcrossExitForwarder out. */
export interface AcrossConfig {
  spokePool: Address;
  handler: Address;
  forwarderFactory: Address;
  /** Same-origin proxy for Across quotes and the relayed forward step */
  apiUrl: string;
  /** Most of a bridge-out Across may keep as its fee, in basis points (part of the forwarder's address) */
  maxFeeBps: number;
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
  /** Further RPCs, tried when `rpc` fails or rate-limits */
  rpcFallbacks?: string[];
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
  /** Private USDC bridge to and from other chains over Across (HyperEVM only) */
  across?: AcrossConfig;
  /** Lethe Wallet, the post-quantum wallet (absent until its contracts are deployed on this chain) */
  qwallet?: QWalletConfig;
  /** Network key in the app ('elysium' | 'hyperevm') */
  network?: NetworkKey;
  /** Private transactions need HyperEVM big blocks: gas is priced at eth_bigBlockGasPrice and only
   *  the relayer (whose address is in big-block mode) can submit them. */
  bigBlocks?: boolean;
  /** Same-origin endpoint serving the vault's logs in cached 10,000-block pages (HyperEVM's RPC
   *  allows 1,000-block log queries and rate-limits them). */
  logsUrl?: string;
  /** Blocks per page of logsUrl (default 10,000; smaller only in the local test) */
  logPage?: number;
  /** Hyperliquid perps through Lethe perp accounts (HyperEVM only) */
  perps?: PerpsConfig;
}

export interface PerpsConfig {
  factory: Address;
  accountImplementation: Address;
  usdc: Address;
  coreDepositWallet: Address;
  relayUrl: string;
  /** Hyperliquid info API */
  infoUrl: string;
}

export type NetworkKey = 'elysium' | 'hyperevm';
export const NETWORKS: { key: NetworkKey; name: string; file: string }[] = [
  { key: 'elysium', name: 'Elysium', file: '/config.json' },
  { key: 'hyperevm', name: 'HyperEVM', file: '/config-hyperevm.json' },
];
const STORE = 'lethe.network';

/** The network this page runs on: ?net= in the URL first (shared links carry it), then the last choice. */
export function currentNetwork(): NetworkKey {
  try {
    const q = new URLSearchParams(location.search).get('net');
    if (q && NETWORKS.some((n) => n.key === q)) return q as NetworkKey;
    const s = localStorage.getItem(STORE);
    if (s && NETWORKS.some((n) => n.key === s)) return s as NetworkKey;
  } catch { /* storage blocked */ }
  return 'elysium';
}

/** Switches network and reloads (each network has its own vault, notes and private address). */
export function switchNetwork(n: NetworkKey) {
  try { localStorage.setItem(STORE, n); } catch { /* storage blocked */ }
  const u = new URL(location.href);
  u.searchParams.delete('net');
  location.replace(u.toString());
}

/** A link to one of this site's pages that opens on the same network (claim links, receipts). */
export function appLink(path: string, hash: string, c?: AppConfig): string {
  const net = c?.network && c.network !== 'elysium' ? `?net=${c.network}` : '';
  return `${location.origin}${path}${net}#${hash}`;
}

export interface QWalletConfig {
  /** LetheWalletFactory */
  factory: Address;
  /** MLDSA44Verifier */
  verifier: Address;
  /** relayer endpoint (this site's /api/qwallet) */
  relayUrl: string;
}

const cached = new Map<NetworkKey, Promise<AppConfig>>();
/** Loads a network's config: the current network by default. Pages that only exist on Elysium (the
 *  terminal, the post-quantum wallet) ask for 'elysium'. */
export function loadConfig(net: NetworkKey = currentNetwork()): Promise<AppConfig> {
  let p = cached.get(net);
  if (!p) {
    const n = NETWORKS.find((x) => x.key === net)!;
    p = fetch(n.file).then(async (r) => {
      if (!r.ok) throw new Error(`${n.file} is missing: run \`npm -w @fractal/lethe run config\``);
      return { network: net, ...(await r.json()) } as AppConfig;
    });
    p.catch(() => cached.delete(net));
    cached.set(net, p);
  }
  return p;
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
