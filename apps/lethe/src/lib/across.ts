// Private USDC bridge over Across (HyperEVM). In: a deposit on another chain whose recipient is
// AcrossTokenDepositHandler, carrying a note's stub and ciphertext, becomes a private note here.
// Out: a private withdrawal to the destination's AcrossExitForwarder, which /api/across then
// deposits into Across. See contracts/src/AcrossTokenDepositHandler.sol and AcrossExitForwarder.sol.
import { encodeAbiParameters, encodeFunctionData, type Address, type Hex, type PublicClient } from 'viem';
import type { AcrossConfig, AppConfig } from './config';
import { CHAIN_PARAMS, ensureChain } from './wallet';

export type Route = { name: string; usdc: Address; in: boolean; out: boolean };
export type Quote = {
  inputToken: Address;
  outputToken: Address;
  inputAmount: string;
  outputAmount: string;
  spokePool: Address;
  exclusiveRelayer: Address;
  quoteTimestamp: number;
  fillDeadline: number;
  exclusivityDeadline: number;
  estimatedFillTimeSec: number;
  maxDeposit: string;
};

const HYPEREVM = 999;
const ZERO = '0x0000000000000000000000000000000000000000';

async function api<T>(a: AcrossConfig, init?: { query?: Record<string, string>; body?: unknown }): Promise<T> {
  const url = init?.query ? `${a.apiUrl}?${new URLSearchParams(init.query)}` : a.apiUrl;
  const r = await fetch(url, init?.body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) } : undefined);
  const j = await r.json().catch(() => ({ error: `Bridge service: HTTP ${r.status}` }));
  if (j.error) throw new Error(j.error);
  return j as T;
}

export const routes = (a: AcrossConfig) =>
  api<{ routes: Record<string, Route> }>(a, { query: { op: 'routes' } }).then((r) => r.routes);

export const quote = (a: AcrossConfig, q: { dir: 'in' | 'out'; chain: number; amount: bigint; recipient?: Address; message?: Hex }) =>
  api<Quote>(a, {
    query: {
      op: 'quote', dir: q.dir, chain: String(q.chain), amount: q.amount.toString(),
      ...(q.recipient ? { recipient: q.recipient } : {}), ...(q.message ? { message: q.message } : {}),
    },
  });

export type ForwardResult = { forwarder: Address; waiting?: boolean; transactionHash?: Hex; pending?: boolean; amount?: string; outputAmount?: string; estimatedFillTimeSec?: number };
export const forward = (a: AcrossConfig, chain: number, recipient: Address) =>
  api<ForwardResult>(a, { body: { op: 'forward', chain, recipient, maxFeeBps: a.maxFeeBps } });

/** The note's stub and ciphertext as the message Across hands the deposit handler. */
export const noteMessage = (n: { stub: bigint; ciphertext: Hex }) =>
  encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [n.stub, n.ciphertext]);

/** Where a private withdrawal must go for Across to carry it to `recipient` on `chain`. */
export async function forwarderAddress(pub: PublicClient, a: AcrossConfig, chain: number, recipient: Address, outputToken: Address): Promise<Address> {
  return pub.readContract({
    address: a.forwarderFactory,
    abi: [{ type: 'function', name: 'forwarderAddress', stateMutability: 'view', inputs: [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'address' }] }],
    functionName: 'forwarderAddress',
    args: [BigInt(chain), recipient, outputToken, BigInt(a.maxFeeBps)],
  });
}

const erc20 = [
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const;
const spokeAbi = [{
  type: 'function', name: 'depositV3', stateMutability: 'payable',
  inputs: [
    { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' },
    { type: 'uint256' }, { type: 'address' }, { type: 'uint32' }, { type: 'uint32' }, { type: 'uint32' }, { type: 'bytes' },
  ],
  outputs: [],
}] as const;

type Eth = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };
const eth = (): Eth => {
  const e = (window as unknown as { ethereum?: Eth }).ethereum;
  if (!e) throw new Error('No wallet found.');
  return e;
};

async function switchTo(chainId: number) {
  const id = `0x${chainId.toString(16)}`;
  try {
    await eth().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: id }] });
  } catch (e) {
    const p = CHAIN_PARAMS[chainId];
    if (!p || (e as { code?: number }).code !== 4902) throw e;
    await eth().request({ method: 'wallet_addEthereumChain', params: [{ chainId: id, ...p }] });
  }
  for (let i = 0; i < 8; i++) {
    if (Number(await eth().request({ method: 'eth_chainId' })) === chainId) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Switch your wallet to ${CHAIN_PARAMS[chainId]?.chainName ?? `chain ${chainId}`} and try again.`);
}

const call = async (to: Address, data: Hex) => BigInt((await eth().request({ method: 'eth_call', params: [{ to, data }, 'latest'] })) as string);

async function send(from: Address, to: Address, data: Hex): Promise<Hex> {
  const hash = (await eth().request({ method: 'eth_sendTransaction', params: [{ from, to, data, value: '0x0' }] })) as Hex;
  // Wait through the wallet's own RPC, so no other endpoint is needed for that chain.
  for (let i = 0; i < 120; i++) {
    const r = (await eth().request({ method: 'eth_getTransactionReceipt', params: [hash] })) as { status?: string } | null;
    if (r?.status === '0x1') return hash;
    if (r?.status === '0x0') throw new Error(`The transaction failed on ${hash.slice(0, 10)}…`);
    await new Promise((res) => setTimeout(res, 2500));
  }
  throw new Error(`Still waiting for ${hash.slice(0, 10)}… to confirm. Check your wallet, then refresh.`);
}

/**
 * Bridge in: on the origin chain, approves the SpokePool if needed and makes the Across deposit to the
 * Lethe handler, then switches the wallet back. Returns the deposit's hash.
 */
export async function depositIn(
  c: AppConfig,
  from: Address,
  chain: number,
  q: Quote,
  message: Hex,
  onStep: (text: string) => void,
): Promise<Hex> {
  const a = c.across!;
  const amount = BigInt(q.inputAmount);
  const name = CHAIN_PARAMS[chain]?.chainName ?? `chain ${chain}`;
  try {
    onStep(`Switch your wallet to ${name} when it asks.`);
    await switchTo(chain);
    const balance = await call(q.inputToken, encodeFunctionData({ abi: erc20, functionName: 'balanceOf', args: [from] }));
    if (balance < amount) throw new Error(`This wallet has ${Number(balance) / 1e6} USDC on ${name}, less than ${Number(amount) / 1e6}.`);
    const allowance = await call(q.inputToken, encodeFunctionData({ abi: erc20, functionName: 'allowance', args: [from, q.spokePool] }));
    if (allowance < amount) {
      onStep(`Approve ${Number(amount) / 1e6} USDC for Across on ${name} in your wallet…`);
      await send(from, q.inputToken, encodeFunctionData({ abi: erc20, functionName: 'approve', args: [q.spokePool, amount] }));
    }
    onStep(`Confirm the Across deposit on ${name} in your wallet…`);
    return await send(from, q.spokePool, encodeFunctionData({
      abi: spokeAbi,
      functionName: 'depositV3',
      args: [
        from, a.handler, q.inputToken, q.outputToken, amount, BigInt(q.outputAmount), BigInt(HYPEREVM),
        q.exclusiveRelayer ?? ZERO, q.quoteTimestamp, q.fillDeadline, q.exclusivityDeadline, message,
      ],
    }));
  } finally {
    await ensureChain(c).catch(() => undefined);
  }
}

// Bridge-outs waiting for (or retrying) the forward step, kept in this browser.
const PENDING = 'lethe-across-pending';
export type Pending = { chain: number; recipient: Address; forwarder: Address; amount: string; at: number };
export function pendingOut(): Pending[] {
  try { return JSON.parse(localStorage.getItem(PENDING) || '[]'); } catch { return []; }
}
export function setPendingOut(list: Pending[]) {
  try { localStorage.setItem(PENDING, JSON.stringify(list.slice(0, 10))); } catch { /* storage blocked */ }
}
