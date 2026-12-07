/**
 * Lethe private perps (HyperEVM): one-time position keys, the calls a position account runs
 * (HyperCore actions through CoreWriter, the USDC deposit to HyperCore, the deposit back into the
 * pool) and the EIP-712 signature over a batch. See contracts/src/perps/LethePerpAccount.sol.
 *
 * Prices and sizes are handled as decimal strings and bigints only: an order whose price is off
 * Hyperliquid's tick grid is rejected by HyperCore without an error on the EVM side.
 */
import { sha256 } from '@noble/hashes/sha2';
import { secp256k1 } from '@noble/curves/secp256k1';
import {
  bytesToHex,
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  hashTypedData,
  hexToBytes,
  keccak256,
  numberToHex,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { toBytes32 } from './field.js';
import type { PrivacyKeys } from './keys.js';
import { protocol } from './protocol.js';

export const CORE_WRITER: Address = '0x3333333333333333333333333333333333333333';
/** HyperCore token 0 (USDC) system address: a sendAsset to it moves USDC to HyperEVM. */
export const USDC_SYSTEM: Address = '0x2000000000000000000000000000000000000000';
/** Sending native HYPE here on HyperEVM credits the sender's HyperCore spot HYPE. */
export const HYPE_SYSTEM: Address = '0x2222222222222222222222222222222222222222';
/** HyperCore dex ids for sendAsset and CoreDepositWallet: 0 = default perp dex, max = spot. */
export const PERP_DEX = 0;
export const SPOT_DEX = 0xffffffff;
export const TIF = { ALO: 1, GTC: 2, IOC: 3 } as const;
/** CoreWriter action ids (Hyperliquid docs, "Interacting with HyperCore"). */
export const ACTION = { LIMIT_ORDER: 1, SPOT_SEND: 6, USD_CLASS_TRANSFER: 7, CANCEL_BY_CLOID: 11, SEND_ASSET: 13 } as const;

export interface PerpCall {
  to: Address;
  value: bigint;
  data: Hex;
}

const enc = new TextEncoder();
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

// ------------------------------------------------------------------ keys

/**
 * The one-time owner key of position `n`. Deterministic from the user's root secret, so every
 * position can be found again from the Lethe keys alone (scan n = 0, 1, 2, ... until an unused
 * account), and never reused: one key, one account, one position.
 */
export function perpOwnerKey(keys: PrivacyKeys, n: number): { privateKey: Hex; address: Address } {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('position index must be a non-negative integer');
  const tag = enc.encode(`${protocol().tag}/v1/perp-owner/${n}`);
  const k = (BigInt(bytesToHex(sha256(new Uint8Array([...tag, ...toBytes32(keys.sk)])))) % (SECP256K1_N - 1n)) + 1n;
  const privateKey = `0x${k.toString(16).padStart(64, '0')}` as Hex;
  return { privateKey, address: privateKeyToAccount(privateKey).address };
}

// ---------------------------------------------------------- decimal maths

interface Dec {
  int: bigint; // value * 10^scale
  scale: number;
}

function parseDec(s: string): Dec {
  const t = s.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`not a positive decimal: ${s}`);
  const [a, b = ''] = t.split('.');
  return { int: BigInt(a + b), scale: b.length };
}

function toScale(d: Dec, scale: number, mode: 'down' | 'up'): bigint {
  if (scale >= d.scale) return d.int * 10n ** BigInt(scale - d.scale);
  const f = 10n ** BigInt(d.scale - scale);
  const q = d.int / f;
  return mode === 'up' && q * f !== d.int ? q + 1n : q;
}

function fmt(int: bigint, scale: number): string {
  if (scale === 0) return int.toString();
  const s = int.toString().padStart(scale + 1, '0');
  const out = `${s.slice(0, -scale)}.${s.slice(-scale)}`.replace(/0+$/, '').replace(/\.$/, '');
  return out;
}

/**
 * A perp price on Hyperliquid's grid: at most 5 significant figures and at most 6 - szDecimals
 * decimals; integers are always allowed. `mode` says which way to round onto the grid (a buy
 * limit rounds up so it still fills, a sell limit rounds down).
 */
export function formatPrice(px: string, szDecimals: number, mode: 'down' | 'up' = 'down'): string {
  if (!Number.isInteger(szDecimals) || szDecimals < 0 || szDecimals > 6) throw new Error('bad szDecimals');
  const d = parseDec(px);
  if (d.int === 0n) throw new Error('price must be above zero');
  const maxDecimals = 6 - szDecimals;
  const intPart = d.int / 10n ** BigInt(d.scale);
  let decimals: number;
  if (intPart > 0n) {
    decimals = Math.max(0, 5 - intPart.toString().length);
  } else {
    const frac = d.int.toString().padStart(d.scale, '0'); // the digits after the point
    const leadingZeros = frac.length - frac.replace(/^0+/, '').length;
    decimals = leadingZeros + 5;
  }
  decimals = Math.min(decimals, maxDecimals);
  // Rounding up can only carry into a new digit when every kept digit is 9 (9.9999 -> 10.000), and
  // then the result is a power of ten with trailing zeros, so it stays within 5 significant figures.
  const v = toScale(d, decimals, mode);
  if (v === 0n) throw new Error(`price ${px} is below the smallest tick`);
  return fmt(v, decimals);
}

/** A size on the lot grid (szDecimals decimals), rounded down. */
export function formatSize(sz: string, szDecimals: number): string {
  const v = toScale(parseDec(sz), szDecimals, 'down');
  if (v === 0n) throw new Error(`size ${sz} is below the lot size`);
  return fmt(v, szDecimals);
}

/** CoreWriter wire format for limitPx and sz: the human value times 10^8, as a uint64. */
export function toWire(value: string): bigint {
  const v = toScale(parseDec(value), 8, 'down');
  if (toScale(parseDec(value), 8, 'up') !== v) throw new Error(`${value} has more than 8 decimals`);
  if (v <= 0n || v >= 1n << 64n) throw new Error(`${value} is out of range`);
  return v;
}

/**
 * The limit price for a market-like IOC order: mark +/- slippage, on the grid, rounded away from
 * the mark so the order still fills at the edge of the allowed slippage.
 */
export function marketLimitPrice(mark: string, isBuy: boolean, slippageBps: number, szDecimals: number): string {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) throw new Error('bad slippage');
  const m = parseDec(mark);
  const scale = m.scale + 4;
  const v = m.int * BigInt(isBuy ? 10_000 + slippageBps : 10_000 - slippageBps); // value * 10^(scale)
  return formatPrice(fmt(v, scale), szDecimals, isBuy ? 'up' : 'down');
}

// ----------------------------------------------------------------- calls

const coreWriterAbi = [
  { type: 'function', name: 'sendRawAction', stateMutability: 'nonpayable', inputs: [{ name: 'data', type: 'bytes' }], outputs: [] },
] as const;
const erc20Abi = [
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
] as const;
const coreDepositWalletAbi = [
  { type: 'function', name: 'deposit', stateMutability: 'nonpayable', inputs: [{ type: 'uint256' }, { type: 'uint32' }], outputs: [] },
] as const;
const vaultShieldAbi = [
  {
    type: 'function',
    name: 'shieldToken',
    stateMutability: 'nonpayable',
    inputs: [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }],
    outputs: [],
  },
] as const;

/** A CoreWriter action: version byte 1, 3-byte big-endian action id, ABI-encoded arguments. */
export function coreAction(id: number, args: Hex): PerpCall {
  if (!Number.isInteger(id) || id <= 0 || id >= 1 << 24) throw new Error('bad action id');
  const data = concat(['0x01', numberToHex(id, { size: 3 }), args]);
  return { to: CORE_WRITER, value: 0n, data: encodeFunctionData({ abi: coreWriterAbi, functionName: 'sendRawAction', args: [data] }) };
}

export interface LimitOrder {
  asset: number; // perp asset index
  isBuy: boolean;
  limitPx: string; // already on the price grid (formatPrice / marketLimitPrice)
  sz: string; // already on the lot grid (formatSize)
  reduceOnly: boolean;
  tif: (typeof TIF)[keyof typeof TIF];
  cloid: bigint; // client order id, 0 = none
}

export function limitOrder(o: LimitOrder): PerpCall {
  if (o.cloid < 0n || o.cloid >= 1n << 128n) throw new Error('cloid must fit in 128 bits');
  const args = encodeAbiParameters(
    [{ type: 'uint32' }, { type: 'bool' }, { type: 'uint64' }, { type: 'uint64' }, { type: 'bool' }, { type: 'uint8' }, { type: 'uint128' }],
    [o.asset, o.isBuy, toWire(o.limitPx), toWire(o.sz), o.reduceOnly, o.tif, o.cloid],
  );
  return coreAction(ACTION.LIMIT_ORDER, args);
}

export function cancelByCloid(asset: number, cloid: bigint): PerpCall {
  return coreAction(ACTION.CANCEL_BY_CLOID, encodeAbiParameters([{ type: 'uint32' }, { type: 'uint128' }], [asset, cloid]));
}

/** Moves USDC between the perp balance and the spot balance. `ntl` has 6 decimals (perp USD units). */
export function usdClassTransfer(ntl: bigint, toPerp: boolean): PerpCall {
  return coreAction(ACTION.USD_CLASS_TRANSFER, encodeAbiParameters([{ type: 'uint64' }, { type: 'bool' }], [ntl, toPerp]));
}

/**
 * Moves USDC from HyperCore to this account on HyperEVM (a sendAsset to the USDC system address).
 * `amountWei` uses HyperCore's 8 decimals for USDC. HyperCore charges the EVM transfer's gas in
 * HYPE from the account's HyperCore spot balance, so the account must hold a little HYPE there.
 */
export function usdcToEvm(amountWei: bigint, sourceDex = SPOT_DEX): PerpCall {
  const zero: Address = '0x0000000000000000000000000000000000000000';
  return coreAction(
    ACTION.SEND_ASSET,
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint32' }, { type: 'uint32' }, { type: 'uint64' }, { type: 'uint64' }],
      [USDC_SYSTEM, zero, sourceDex, SPOT_DEX, 0n, amountWei],
    ),
  );
}

/** Funds the account's HyperCore perp balance from its HyperEVM USDC through Circle's CoreDepositWallet. */
export function depositToPerp(usdc: Address, coreDepositWallet: Address, amount: bigint): PerpCall[] {
  return [
    { to: usdc, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [coreDepositWallet, amount] }) },
    { to: coreDepositWallet, value: 0n, data: encodeFunctionData({ abi: coreDepositWalletAbi, functionName: 'deposit', args: [amount, PERP_DEX] }) },
  ];
}

/** Sends native HYPE to HyperCore spot (for HyperCore's withdrawal gas). */
export function hypeToCore(amount: bigint): PerpCall {
  return { to: HYPE_SYSTEM, value: amount, data: '0x' };
}

/** Deposits the account's USDC back into the Black Pool as a new note (stub from the user's keys). */
export function shieldBack(vault: Address, usdc: Address, amount: bigint, stub: bigint, ciphertext: Hex): PerpCall[] {
  return [
    { to: usdc, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [vault, amount] }) },
    { to: vault, value: 0n, data: encodeFunctionData({ abi: vaultShieldAbi, functionName: 'shieldToken', args: [usdc, amount, stub, ciphertext] }) },
  ];
}

// -------------------------------------------------------------- signing

export interface ExecuteArgs {
  account: Address;
  chainId: number;
  calls: PerpCall[];
  nonce: bigint;
  deadline: bigint;
  fee: bigint; // USDC (6 decimals) paid to whoever submits the batch
}

/** keccak256(abi.encode(calls)) for Call[] = (address to, uint256 value, bytes data)[]. */
export function callsHash(calls: PerpCall[]): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'tuple[]', components: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }] }],
      [calls],
    ),
  );
}

/** The EIP-712 digest LethePerpAccount.executeDigest computes. */
export function executeDigest(a: ExecuteArgs): Hex {
  return hashTypedData({
    domain: { name: 'Lethe Perp Account', version: '1', chainId: a.chainId, verifyingContract: a.account },
    types: {
      Execute: [
        { name: 'callsHash', type: 'bytes32' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
        { name: 'fee', type: 'uint256' },
      ],
    },
    primaryType: 'Execute',
    message: { callsHash: callsHash(a.calls), nonce: a.nonce, deadline: a.deadline, fee: a.fee },
  });
}

/** Signs a batch with the position's one-time key: 65 bytes r || s || v, low-s. */
export function signExecute(privateKey: Hex, a: ExecuteArgs): Hex {
  const sig = secp256k1.sign(hexToBytes(executeDigest(a)), hexToBytes(privateKey), { lowS: true });
  return concat([numberToHex(sig.r, { size: 32 }), numberToHex(sig.s, { size: 32 }), numberToHex(sig.recovery + 27, { size: 1 })]);
}
