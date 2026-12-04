// Lethe Wallet: the post-quantum wallet's client side.
//
// Keys: a 24-word recovery phrase holds 32 bytes of entropy, used directly as the ML-DSA-44 key
// generation seed (FIPS 204 KeyGen from a 32-byte seed). The phrase never leaves the browser; on this
// device it is stored only encrypted with the owner's password (PBKDF2-SHA256, 600k rounds, AES-GCM).
//
// Address: the wallet lives at a CREATE2 address fixed by the key (factory, key blob, keccak(pk)), so it
// can receive funds before it exists. The first send deploys it through the factory.
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { generateMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import {
  bytesToHex,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  hexToBytes,
  keccak256,
  concat,
  numberToHex,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { isDegenerate, prepareBlob } from './blob.ts';

export const ZERO: Address = '0x0000000000000000000000000000000000000000';

export interface Keys {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  blob: Uint8Array;
  pkHash: Hex;
}

export interface Call {
  to: Address;
  value: bigint;
  data: Hex;
}

// ------------------------------------------------------------------- keys

export const newPhrase = () => generateMnemonic(wordlist, 256);
export const isPhrase = (p: string) => validateMnemonic(normalizePhrase(p), wordlist);
export const normalizePhrase = (p: string) => p.trim().toLowerCase().split(/\s+/).join(' ');

export function keysFromPhrase(phrase: string): Keys {
  const seed = mnemonicToEntropy(normalizePhrase(phrase), wordlist);
  if (seed.length !== 32) throw new Error('Use a 24-word recovery phrase.');
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  if (isDegenerate(publicKey)) throw new Error('This key failed the safety check. Make a new wallet.');
  return { publicKey, secretKey, blob: prepareBlob(publicKey), pkHash: keccak256(publicKey) };
}

// --------------------------------------------------------- encrypted store

const STORE = 'lethe.vault.v1';
const ITER = 600_000;

interface Sealed {
  v: 1;
  salt: string;
  iv: string;
  ct: string;
  wallet?: Address;
}

async function aesKey(password: string, salt: Uint8Array) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: ITER },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export const hasSaved = () => {
  try {
    return !!localStorage.getItem(STORE);
  } catch {
    return false;
  }
};

export async function savePhrase(phrase: string, password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(password, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(normalizePhrase(phrase))));
  const sealed: Sealed = { v: 1, salt: bytesToHex(salt), iv: bytesToHex(iv), ct: bytesToHex(ct) };
  localStorage.setItem(STORE, JSON.stringify(sealed));
}

export async function openPhrase(password: string): Promise<string> {
  const raw = localStorage.getItem(STORE);
  if (!raw) throw new Error('No wallet on this device.');
  const s = JSON.parse(raw) as Sealed;
  const key = await aesKey(password, hexToBytes(s.salt as Hex));
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: hexToBytes(s.iv as Hex) as BufferSource }, key, hexToBytes(s.ct as Hex) as BufferSource);
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error('Wrong password.');
  }
}

export const forgetDevice = () => localStorage.removeItem(STORE);

// ------------------------------------------------------------- addresses

/** Same init code as LetheWalletFactory.blobInitCode: a 14-byte loader, then the blob. */
export function blobInitCode(blob: Uint8Array): Hex {
  const len = blob.length.toString(16).padStart(4, '0');
  return concat([`0x61${len}80600e6000396000f30000`, bytesToHex(blob)]);
}

export function blobAddress(factory: Address, blob: Uint8Array): Address {
  return getContractAddress({ opcode: 'CREATE2', from: factory, salt: numberToHex(0, { size: 32 }), bytecodeHash: keccak256(blobInitCode(blob)) });
}

export const factoryAbi = [
  { type: 'function', name: 'walletAddress', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'address' }] },
  {
    type: 'function', name: 'createAndExecute', stateMutability: 'nonpayable', outputs: [{ type: 'address' }],
    inputs: [
      { name: 'blob', type: 'bytes' }, { name: 'pkHash', type: 'bytes32' }, { name: 'cosigner', type: 'address' }, { name: 'index', type: 'uint256' },
      { name: 'calls', type: 'tuple[]', components: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }] },
      { name: 'deadline', type: 'uint256' }, { name: 'fee', type: 'uint256' }, { name: 'pqSig', type: 'bytes' }, { name: 'cosig', type: 'bytes' },
    ],
  },
] as const;

export const walletAbi = [
  { type: 'function', name: 'nonce', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'pkBlob', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'pkHash', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'cosigner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'verifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  {
    type: 'function', name: 'executeDigest', stateMutability: 'view', outputs: [{ type: 'bytes32' }],
    inputs: [
      { name: 'calls', type: 'tuple[]', components: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }] },
      { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'fee', type: 'uint256' },
    ],
  },
  {
    type: 'function', name: 'execute', stateMutability: 'nonpayable', outputs: [{ type: 'bytes[]' }],
    inputs: [
      { name: 'calls', type: 'tuple[]', components: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }] },
      { name: 'deadline', type: 'uint256' }, { name: 'fee', type: 'uint256' }, { name: 'pqSig', type: 'bytes' }, { name: 'cosig', type: 'bytes' },
    ],
  },
] as const;

export const erc20Abi = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
] as const;

export interface WalletState {
  address: Address;
  blob: Address;
  deployed: boolean;
  nonce: bigint;
  /** set when the deployed wallet does not match this key (never sign for it) */
  mismatch?: string;
}

/** Where the wallet lives, whether it exists yet, and whether its on-chain key matches ours. */
export async function walletState(client: PublicClient, factory: Address, keys: Keys): Promise<WalletState> {
  const blob = blobAddress(factory, keys.blob);
  const address = (await client.readContract({ address: factory, abi: factoryAbi, functionName: 'walletAddress', args: [blob, keys.pkHash, ZERO, 0n] })) as Address;
  const code = await client.getCode({ address });
  if (!code || code === '0x') return { address, blob, deployed: false, nonce: 0n };
  const [nonce, onBlob, onHash] = await Promise.all([
    client.readContract({ address, abi: walletAbi, functionName: 'nonce' }),
    client.readContract({ address, abi: walletAbi, functionName: 'pkBlob' }),
    client.readContract({ address, abi: walletAbi, functionName: 'pkHash' }),
  ]);
  let mismatch: string | undefined;
  if ((onBlob as string).toLowerCase() !== blob.toLowerCase() || onHash !== keys.pkHash) {
    mismatch = 'This wallet now uses a different key than your recovery phrase.';
  } else {
    // SAFETY.md 3.1 (1): the deployed blob must be exactly prepare(pk) of our key.
    const blobCode = await client.getCode({ address: blob });
    if (!blobCode || keccak256(blobCode) !== keccak256(keys.blob)) mismatch = 'The key stored on-chain does not match your key.';
  }
  return { address, blob, deployed: true, nonce: nonce as bigint, mismatch };
}

// --------------------------------------------------------------- signing

const EXECUTE_TYPEHASH = keccak256(
  new TextEncoder().encode('LetheQuantumWallet.Execute(uint256 chainId,address wallet,uint256 nonce,uint256 deadline,uint256 fee,bytes32 callsHash)'),
);

export function hashCalls(calls: Call[]): Hex {
  const hs = calls.map((c) => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }], [c.to, c.value, keccak256(c.data)])));
  return keccak256(hs.length ? concat(hs) : '0x');
}

/** Same as LetheQuantumWallet.executeDigest. */
export function executeDigest(chainId: number, wallet: Address, nonce: bigint, deadline: bigint, fee: bigint, calls: Call[]): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes32' }],
      [EXECUTE_TYPEHASH, BigInt(chainId), wallet, nonce, deadline, fee, hashCalls(calls)],
    ),
  );
}

export const signDigest = (keys: Keys, digest: Hex): Hex => bytesToHex(ml_dsa44.sign(hexToBytes(digest), keys.secretKey));

export interface SignedAction {
  wallet: Address;
  deploy?: { blob: Hex; pkHash: Hex; cosigner: Address; index: string };
  calls: { to: Address; value: string; data: Hex }[];
  deadline: string;
  fee: string;
  pqSig: Hex;
  cosig: Hex;
}

export function signAction(keys: Keys, chainId: number, state: WalletState, calls: Call[], fee: bigint, deadline: bigint): SignedAction {
  const digest = executeDigest(chainId, state.address, state.nonce, deadline, fee, calls);
  return {
    wallet: state.address,
    deploy: state.deployed ? undefined : { blob: bytesToHex(keys.blob), pkHash: keys.pkHash, cosigner: ZERO, index: '0' },
    calls: calls.map((c) => ({ to: c.to, value: c.value.toString(), data: c.data })),
    deadline: deadline.toString(),
    fee: fee.toString(),
    pqSig: signDigest(keys, digest),
    cosig: '0x',
  };
}

/** The transfer a send makes: native HYPE, or an ERC-20 transfer. */
export function transferCall(token: Address, to: Address, amount: bigint): Call {
  if (token === ZERO) return { to, value: amount, data: '0x' };
  return { to: token, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, amount] }) };
}

// ----------------------------------------------------------------- relay

export interface RelayReply {
  ok: boolean;
  hash?: Hex;
  needFee?: string;
  error?: string;
}

export async function relay(url: string, action: SignedAction): Promise<RelayReply> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action) });
  const body = (await r.json().catch(() => ({ ok: false, error: `relayer answered ${r.status}` }))) as RelayReply;
  return body;
}

/**
 * Sign and relay, re-signing once with the relayer's quoted fee if the first guess was too low.
 * The fee is part of what the owner signs, so the relayer can never take more than was signed.
 */
export async function send(
  url: string,
  keys: Keys,
  chainId: number,
  state: WalletState,
  calls: Call[],
  firstFee: bigint,
  maxFee: bigint,
): Promise<{ hash: Hex; fee: bigint }> {
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 15 * 60);
  let fee = firstFee;
  for (let attempt = 0; attempt < 3; attempt++) {
    const reply = await relay(url, signAction(keys, chainId, state, calls, fee, deadline));
    if (reply.ok && reply.hash) return { hash: reply.hash, fee };
    if (reply.needFee) {
      const need = BigInt(reply.needFee);
      if (need > maxFee) throw new Error('The network fee is higher than the limit you set. Try again later.');
      fee = need;
      continue;
    }
    throw new Error(reply.error || 'The relayer refused this transaction.');
  }
  throw new Error('Could not agree a fee with the relayer. Try again.');
}

export { hexToBytes, bytesToHex };
