// Public-key preparation for the on-chain ML-DSA-44 verifier.
//
// A TypeScript port of prepare/prepare.py and prepare/mldsa_min.py from
// fireblocks-labs/evm-ml-dsa-verifier (MIT). The verifier never expands a key on-chain: it reads a
// 20,545-byte "blob" (tr, NTT(2^d * t1), ExpandA(rho)) from a data contract. The wallet builds that
// blob here, in the owner's browser, from the owner's own public key (deployment shape (b) in the
// verifier's SAFETY.md section 3.1), and refuses degenerate keys before anything is deployed.
//
// This file must stay byte-for-byte compatible with prepare.py: scripts/pq-blob-check.mts compares
// the two on random keys.
import { shake128, shake256 } from '@noble/hashes/sha3.js';

export const Q = 8380417;
const N = 256;
const D = 13;
const K = 4;
const L = 4;
const GAMMA2 = (Q - 1) / 88;
const ZETA = 1753n;

export const PK_BYTES = 1312;
export const SIG_BYTES = 2420;
export const BLOB_BYTES = 20545;

const brv8 = (i: number) => parseInt(i.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
const powmod = (b: bigint, e: number, m: bigint) => {
  let r = 1n;
  let x = b % m;
  let k = e;
  while (k > 0) {
    if (k & 1) r = (r * x) % m;
    x = (x * x) % m;
    k >>= 1;
  }
  return r;
};
const ZETAS: number[] = Array.from({ length: 256 }, (_, i) => Number(powmod(ZETA, brv8(i), BigInt(Q))));

// (a * b) mod Q without losing precision: both are < 2^23, so the product needs 46 bits.
const mulmod = (a: number, b: number) => Number((BigInt(a) * BigInt(b)) % BigInt(Q));
const mod = (x: number) => ((x % Q) + Q) % Q;

/** FIPS 204 Algorithm 41, standard coefficient order (same as mldsa_min.ntt). */
export function ntt(a: number[]): number[] {
  const w = a.slice();
  let m = 0;
  for (let len = 128; len >= 1; len >>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      m += 1;
      const z = ZETAS[m];
      for (let j = start; j < start + len; j++) {
        const t = mulmod(z, w[j + len]);
        w[j + len] = mod(w[j] - t);
        w[j] = mod(w[j] + t);
      }
    }
  }
  return w;
}

/** FIPS 204 Algorithm 30: rejection sampling in the NTT domain. */
function rejNttPoly(seed: Uint8Array): number[] {
  let want = 3 * N + 96;
  for (;;) {
    const buf = shake128(seed, { dkLen: want });
    const out: number[] = [];
    for (let i = 0; i + 3 <= buf.length && out.length < N; i += 3) {
      const v = buf[i] | (buf[i + 1] << 8) | ((buf[i + 2] & 0x7f) << 16);
      if (v < Q) out.push(v);
    }
    if (out.length === N) return out;
    want *= 2;
  }
}

/** A_hat[i][j] = RejNTTPoly(rho || j || i). */
function expandA(rho: Uint8Array): number[][][] {
  const rows: number[][][] = [];
  for (let i = 0; i < K; i++) {
    const row: number[][] = [];
    for (let j = 0; j < L; j++) {
      const seed = new Uint8Array(34);
      seed.set(rho);
      seed[32] = j;
      seed[33] = i;
      row.push(rejNttPoly(seed));
    }
    rows.push(row);
  }
  return rows;
}

/** pkDecode: (rho, t1) with t1 coefficients in [0, 2^10). */
export function pkDecode(pk: Uint8Array): { rho: Uint8Array; t1: number[][] } {
  if (pk.length !== PK_BYTES) throw new Error(`ML-DSA-44 public key must be ${PK_BYTES} bytes, got ${pk.length}`);
  const rho = pk.slice(0, 32);
  const t1: number[][] = [];
  for (let r = 0; r < K; r++) {
    const chunk = pk.subarray(32 + 320 * r, 32 + 320 * (r + 1));
    const row: number[] = [];
    for (let i = 0; i < N; i++) {
      const bit = 10 * i;
      const byte = bit >> 3;
      const shift = bit & 7;
      const v = (chunk[byte] | (chunk[byte + 1] << 8) | ((chunk[byte + 2] ?? 0) << 16)) >> shift;
      row.push(v & 0x3ff);
    }
    t1.push(row);
  }
  return { rho, t1 };
}

/**
 * The degenerate-key floor from SAFETY.md section 3.1 (2)(i): refuse a key unless at least half of
 * the t1 coefficients have a centred lift larger than gamma2. A genuine key passes with a huge
 * margin; t1 = 0, t1 = 1023 and other planted keys do not.
 */
export function isDegenerate(pk: Uint8Array): boolean {
  const { t1 } = pkDecode(pk);
  let big = 0;
  for (const row of t1) {
    for (const v of row) {
      const t = (v * 2 ** D) % Q;
      const lift = t > Math.floor(Q / 2) ? t - Q : t;
      if (Math.abs(lift) > GAMMA2) big++;
    }
  }
  return big < (K * N) / 2;
}

function compact32(coeffs: number[], out: Uint8Array, off: number) {
  // word w holds coefficients 8w..8w+7, coefficient (8w+s) at bit offset 32s, serialised big-endian
  for (let w = 0; w < 32; w++) {
    for (let s = 0; s < 8; s++) {
      const v = coeffs[8 * w + s] >>> 0;
      const base = off + 32 * w + (31 - 4 * s); // least significant byte of the field
      out[base] = v & 0xff;
      out[base - 1] = (v >>> 8) & 0xff;
      out[base - 2] = (v >>> 16) & 0xff;
      out[base - 3] = (v >>> 24) & 0xff;
    }
  }
}

/** The 20,545-byte blob prepare.py writes: 0x00 || tr || t1hat || Ahat. */
export function prepareBlob(pk: Uint8Array): Uint8Array {
  const { rho, t1 } = pkDecode(pk);
  const aHat = expandA(rho);
  const t1Hat = t1.map((row) => ntt(row.map((c) => (c * 2 ** D) % Q)));
  const blob = new Uint8Array(BLOB_BYTES);
  blob[0] = 0;
  blob.set(shake256(pk, { dkLen: 64 }), 1);
  let off = 65;
  for (let i = 0; i < K; i++, off += 1024) compact32(t1Hat[i], blob, off);
  for (let i = 0; i < K; i++) for (let j = 0; j < L; j++, off += 1024) compact32(aHat[i][j], blob, off);
  if (off !== BLOB_BYTES) throw new Error('blob layout');
  return blob;
}
