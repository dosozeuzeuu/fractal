import { createPublicClient, createWalletClient, custom, fallback, http, type Account, type Chain, type EIP1193Provider, type PublicClient, type Transport, type WalletClient } from 'viem';
import { chainOf, type AppConfig } from './config';

declare global {
  interface Window { ethereum?: EIP1193Provider }
}

export function publicClientFor(c: AppConfig): PublicClient {
  return createPublicClient({ chain: chainOf(c), transport: c.logsUrl ? pagedLogs(c) : rpcTransport(c) }) as PublicClient;
}

/** The config's RPC, then its fallbacks: a rate-limited or failing RPC hands over to the next. */
function rpcTransport(c: AppConfig, retryCount = 2): Transport {
  const urls = [c.rpc, ...(c.rpcFallbacks ?? [])];
  return urls.length === 1 ? http(c.rpc, { retryCount, retryDelay: 400 }) : fallback(urls.map((u) => http(u, { retryCount: 1, retryDelay: 300 })), { retryCount });
}

const LOG_WINDOW = 1_000n;
type Log = { blockNumber: `0x${string}` };

/**
 * HyperEVM's RPCs answer eth_getLogs for at most 1,000 blocks, and Hyperliquid's own allows 100
 * requests a minute per IP (shared with the user's wallet). This transport serves the vault's history
 * from the site's /api/vault-logs pages (10,000 blocks each, cached by the CDN once final; the last,
 * unfinished page is read live) and only the few newest blocks from the RPC.
 */
function pagedLogs(c: AppConfig): Transport {
  const base = rpcTransport(c, 4);
  const vault = c.vault.toLowerCase();
  const LOG_PAGE = BigInt(c.logPage ?? 10_000);
  return ((opts: Parameters<Transport>[0]) => {
    const t = base(opts);
    const request = (async ({ method, params }: { method: string; params?: unknown[] }) => {
      const f = (params?.[0] ?? {}) as { address?: string; fromBlock?: string; toBlock?: string };
      if (method !== 'eth_getLogs' || String(f.address ?? '').toLowerCase() !== vault || !f.fromBlock?.startsWith('0x') || !f.toBlock?.startsWith('0x')) {
        return t.request({ method, params } as never);
      }
      const from = BigInt(f.fromBlock), to = BigInt(f.toBlock);
      const out: Log[] = [];
      let at = from;
      // A long range (the first scan) comes from the site's pages, the unfinished last one included;
      // a short one (the regular refresh) goes straight to the RPC.
      if (to - from >= LOG_WINDOW) {
        for (let page = from / LOG_PAGE; page * LOG_PAGE <= to; page++) {
          const r = await fetch(`${c.logsUrl}?page=${page}`).catch(() => null);
          if (!r?.ok) break; // the RPC reads the rest
          const body = (await r.json()) as { to: number; logs: Log[] };
          out.push(...body.logs.filter((l) => BigInt(l.blockNumber) >= at && BigInt(l.blockNumber) <= to));
          const end = BigInt(body.to);
          if (end + 1n > at) at = end + 1n;
          if (end < (page + 1n) * LOG_PAGE - 1n) break; // the page stops at the site's view of the head
        }
      }
      for (let a = at; a <= to; a += LOG_WINDOW) {
        const b = a + LOG_WINDOW - 1n > to ? to : a + LOG_WINDOW - 1n;
        out.push(...((await t.request({ method, params: [{ ...f, fromBlock: `0x${a.toString(16)}`, toBlock: `0x${b.toString(16)}` }] } as never)) as Log[]));
      }
      return out;
    }) as typeof t.request;
    return { ...t, request };
  }) as Transport;
}

/**
 * A wallet request that the wallet never answers (a prompt that didn't open, or a request still queued
 * from earlier, which MetaMask Mobile does) would leave the page waiting forever: give up with advice.
 */
function answered<T>(p: Promise<T>, advice: string, ms = 25_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(advice)), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

export async function connectWallet(c: AppConfig): Promise<WalletClient<Transport, Chain, Account>> {
  const eth = window.ethereum;
  if (!eth) throw new Error('No wallet found. Install MetaMask or Rabby, then reload this page.');
  const [address] = (await answered(
    eth.request({ method: 'eth_requestAccounts' }),
    'Your wallet didn’t answer. Open it (in MetaMask Mobile, tap the fox at the top), approve or reject any waiting request, then press Connect wallet again.',
  )) as `0x${string}`[];
  if (!address) throw new Error('The wallet did not share an account.');
  await ensureChain(c);
  return createWalletClient({ account: address, chain: chainOf(c), transport: custom(permitting(eth, c)) });
}

const NEEDS_ACCOUNT = new Set(['personal_sign', 'eth_signTypedData_v4', 'eth_sendTransaction']);

/**
 * MetaMask Mobile (8.18 and later) checks a signature or transaction against the accounts the site may
 * use on the request's chain. On a network the site added itself (Elysium, HyperEVM) the account is
 * often not on that list, and the request fails at once with -32602 "Invalid parameters: must provide
 * an Ethereum address", with no prompt. When that happens, ask the wallet to let the site use the
 * account on this network, then send the request once more.
 */
export function permitting(eth: EIP1193Provider, c: AppConfig): EIP1193Provider {
  const request = (async (args: { method: string; params?: unknown }) => {
    try {
      return await eth.request(args as never);
    } catch (e) {
      if ((e as { code?: number }).code !== -32602 || !NEEDS_ACCOUNT.has(args.method)) throw e;
      await allowOnChain(eth, c);
      return eth.request(args as never);
    }
  }) as EIP1193Provider['request'];
  return { request } as EIP1193Provider;
}

async function allowOnChain(eth: EIP1193Provider, c: AppConfig): Promise<void> {
  const chainId = `0x${c.chainId.toString(16)}`;
  const advice = `Your wallet didn’t answer. Open it, approve or reject any waiting request, then try again.`;
  const ask = (permissions: Record<string, unknown>) =>
    answered(eth.request({ method: 'wallet_requestPermissions', params: [permissions] } as never), advice, 120_000);
  try {
    await ask({ eth_accounts: {}, 'endowment:permitted-chains': { caveats: [{ type: 'restrictNetworkSwitching', value: [chainId] }] } });
  } catch (e) {
    if ((e as { code?: number }).code === 4001 || (e instanceof Error && e.message === advice)) throw e;
    await ask({ eth_accounts: {} }); // a wallet that doesn't know the network permission
  }
}

export async function ensureChain(c: AppConfig): Promise<void> {
  const eth = window.ethereum!;
  const current = Number(await eth.request({ method: 'eth_chainId' }));
  if (current === c.chainId) return;
  const chainId = `0x${c.chainId.toString(16)}` as const;
  const advice = `Your wallet didn’t switch to ${c.name}. Switch the network to ${c.name} in your wallet yourself (in MetaMask Mobile, tap the network icon at the top of the browser), reload this page, then press Connect wallet.`;
  try {
    await answered(eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] }), advice);
  } catch (e) {
    if (e instanceof Error && e.message === advice) throw e;
    await answered(eth.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId,
        chainName: c.name,
        nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 },
        rpcUrls: [c.rpc, ...(c.rpcFallbacks ?? [])],
        blockExplorerUrls: c.explorer ? [c.explorer] : undefined,
      }],
    }), advice);
  }
  // Some wallets answer the switch a moment before they move: give them a few seconds, then check.
  for (let i = 0; i < 8; i++) {
    if (Number(await eth.request({ method: 'eth_chainId' })) === c.chainId) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(advice);
}

type NativeCurrency = { name: string; symbol: string; decimals: number };
const ETH_NATIVE: NativeCurrency = { name: 'Ether', symbol: 'ETH', decimals: 18 };
export const CHAIN_PARAMS: Record<number, { chainName: string; rpcUrls: string[]; blockExplorerUrls: string[]; nativeCurrency: NativeCurrency }> = {
  1: { chainName: 'Ethereum', rpcUrls: ['https://eth.llamarpc.com', 'https://ethereum-rpc.publicnode.com'], blockExplorerUrls: ['https://etherscan.io'], nativeCurrency: ETH_NATIVE },
  10: { chainName: 'OP Mainnet', rpcUrls: ['https://mainnet.optimism.io'], blockExplorerUrls: ['https://optimistic.etherscan.io'], nativeCurrency: ETH_NATIVE },
  130: { chainName: 'Unichain', rpcUrls: ['https://mainnet.unichain.org'], blockExplorerUrls: ['https://uniscan.xyz'], nativeCurrency: ETH_NATIVE },
  137: { chainName: 'Polygon', rpcUrls: ['https://polygon-rpc.com', 'https://polygon-bor-rpc.publicnode.com'], blockExplorerUrls: ['https://polygonscan.com'], nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 } },
  8453: { chainName: 'Base', rpcUrls: ['https://mainnet.base.org'], blockExplorerUrls: ['https://basescan.org'], nativeCurrency: ETH_NATIVE },
  42161: { chainName: 'Arbitrum One', rpcUrls: ['https://arb1.arbitrum.io/rpc'], blockExplorerUrls: ['https://arbiscan.io'], nativeCurrency: ETH_NATIVE },
  43114: { chainName: 'Avalanche C-Chain', rpcUrls: ['https://api.avax.network/ext/bc/C/rpc'], blockExplorerUrls: ['https://snowtrace.io'], nativeCurrency: { name: 'Avalanche', symbol: 'AVAX', decimals: 18 } },
  59144: { chainName: 'Linea', rpcUrls: ['https://rpc.linea.build'], blockExplorerUrls: ['https://lineascan.build'], nativeCurrency: ETH_NATIVE },
  999: { chainName: 'HyperEVM', rpcUrls: ['https://rpc.hypurrscan.io', 'https://rpc.hyperliquid.xyz/evm'], blockExplorerUrls: ['https://hyperevmscan.io'], nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 } },
};

/**
 * Sends one transaction from the connected wallet on another chain (a HyperEVM bridge deposit or
 * claim), then switches the wallet back to Elysium. Returns the transaction hash.
 */
export async function sendOnChain(
  c: AppConfig,
  from: `0x${string}`,
  tx: { chainId: number; to: `0x${string}`; data: `0x${string}`; value: bigint },
  opts: { stay?: boolean } = {},
): Promise<`0x${string}`> {
  const eth = window.ethereum;
  if (!eth) throw new Error('No wallet found.');
  const chainId = `0x${tx.chainId.toString(16)}` as const;
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (e) {
    const p = CHAIN_PARAMS[tx.chainId];
    if (!p || (e as { code?: number }).code !== 4902) throw e;
    await eth.request({ method: 'wallet_addEthereumChain', params: [{ chainId, ...p }] });
  }
  try {
    const current = Number(await eth.request({ method: 'eth_chainId' }));
    if (current !== tx.chainId) throw new Error('The wallet did not switch networks.');
    return (await eth.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: tx.to, data: tx.data, value: `0x${tx.value.toString(16)}` }],
    })) as `0x${string}`;
  } finally {
    // `stay` keeps the wallet on that chain for a follow-up transaction (an approval, then a deposit).
    if (!opts.stay) await ensureChain(c).catch(() => undefined);
  }
}
