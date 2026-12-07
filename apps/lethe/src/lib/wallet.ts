import { createPublicClient, createWalletClient, custom, http, type Account, type Chain, type EIP1193Provider, type PublicClient, type Transport, type WalletClient } from 'viem';
import { chainOf, type AppConfig } from './config';

declare global {
  interface Window { ethereum?: EIP1193Provider }
}

export function publicClientFor(c: AppConfig): PublicClient {
  return createPublicClient({ chain: chainOf(c), transport: c.logsUrl ? pagedLogs(c) : http(c.rpc) }) as PublicClient;
}

const LOG_WINDOW = 1_000n;
type Log = { blockNumber: `0x${string}` };

/**
 * HyperEVM's RPC answers eth_getLogs for at most 1,000 blocks and rate-limits it. This transport
 * serves the vault's history from the site's /api/vault-logs pages (10,000 blocks each, cached by the
 * CDN once final) and only reads the last stretch from the RPC, in 1,000-block steps.
 */
function pagedLogs(c: AppConfig): Transport {
  const base = http(c.rpc, { retryCount: 6, retryDelay: 500 });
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
      // Whole pages that ended at least a window before `to` come from the cache.
      for (let page = from / LOG_PAGE; (page + 1n) * LOG_PAGE - 1n < to - LOG_WINDOW; page++) {
        const r = await fetch(`${c.logsUrl}?page=${page}`);
        if (!r.ok) break; // fall back to the RPC for the rest
        const body = (await r.json()) as { to: number; logs: Log[] };
        if (BigInt(body.to) < (page + 1n) * LOG_PAGE - 1n) break;
        out.push(...body.logs.filter((l) => BigInt(l.blockNumber) >= from && BigInt(l.blockNumber) <= to));
        at = (page + 1n) * LOG_PAGE;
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

export async function connectWallet(c: AppConfig): Promise<WalletClient<Transport, Chain, Account>> {
  const eth = window.ethereum;
  if (!eth) throw new Error('No wallet found. Install MetaMask or Rabby, then reload this page.');
  const [address] = (await eth.request({ method: 'eth_requestAccounts' })) as `0x${string}`[];
  if (!address) throw new Error('The wallet did not share an account.');
  await ensureChain(c);
  return createWalletClient({ account: address, chain: chainOf(c), transport: custom(eth) });
}

export async function ensureChain(c: AppConfig): Promise<void> {
  const eth = window.ethereum!;
  const current = Number(await eth.request({ method: 'eth_chainId' }));
  if (current === c.chainId) return;
  const chainId = `0x${c.chainId.toString(16)}` as const;
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch {
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId,
        chainName: c.name,
        nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 },
        rpcUrls: [c.rpc],
        blockExplorerUrls: c.explorer ? [c.explorer] : undefined,
      }],
    });
  }
}

const CHAIN_PARAMS: Record<number, { chainName: string; rpcUrls: string[]; blockExplorerUrls: string[] }> = {
  1: { chainName: 'Ethereum', rpcUrls: ['https://eth.llamarpc.com'], blockExplorerUrls: ['https://etherscan.io'] },
  10: { chainName: 'OP Mainnet', rpcUrls: ['https://mainnet.optimism.io'], blockExplorerUrls: ['https://optimistic.etherscan.io'] },
  8453: { chainName: 'Base', rpcUrls: ['https://mainnet.base.org'], blockExplorerUrls: ['https://basescan.org'] },
  42161: { chainName: 'Arbitrum One', rpcUrls: ['https://arb1.arbitrum.io/rpc'], blockExplorerUrls: ['https://arbiscan.io'] },
  999: { chainName: 'HyperEVM', rpcUrls: ['https://rpc.hyperliquid.xyz/evm'], blockExplorerUrls: ['https://hyperevmscan.io'] },
};

/**
 * Sends one transaction from the connected wallet on another chain (a HyperEVM bridge deposit or
 * claim), then switches the wallet back to Elysium. Returns the transaction hash.
 */
export async function sendOnChain(
  c: AppConfig,
  from: `0x${string}`,
  tx: { chainId: number; to: `0x${string}`; data: `0x${string}`; value: bigint },
): Promise<`0x${string}`> {
  const eth = window.ethereum;
  if (!eth) throw new Error('No wallet found.');
  const chainId = `0x${tx.chainId.toString(16)}` as const;
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (e) {
    const p = CHAIN_PARAMS[tx.chainId];
    if (!p || (e as { code?: number }).code !== 4902) throw e;
    await eth.request({ method: 'wallet_addEthereumChain', params: [{ chainId, nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 }, ...p }] });
  }
  try {
    const current = Number(await eth.request({ method: 'eth_chainId' }));
    if (current !== tx.chainId) throw new Error('The wallet did not switch networks.');
    return (await eth.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: tx.to, data: tx.data, value: `0x${tx.value.toString(16)}` }],
    })) as `0x${string}`;
  } finally {
    await ensureChain(c).catch(() => undefined);
  }
}
