// Cross-checks src/lib/pq/blob.ts against the reference prepare.py on random ML-DSA-44 keys.
// Usage: node scripts/pq-blob-check.mts /path/to/evm-ml-dsa-verifier [count]
import { execFileSync } from 'node:child_process';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { randomBytes } from 'node:crypto';
import { prepareBlob, isDegenerate } from '../src/lib/pq/blob.ts';

const repo = process.argv[2];
const count = Number(process.argv[3] ?? 5);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
for (let n = 0; n < count; n++) {
  const { publicKey } = ml_dsa44.keygen(randomBytes(32));
  const ours = hex(prepareBlob(publicKey));
  const ref = execFileSync('python3', [`${repo}/prepare/prepare.py`], { input: hex(publicKey) }).toString().trim();
  if (ours !== ref) { console.error(`MISMATCH on key ${n}`); process.exit(1); }
  if (isDegenerate(publicKey)) { console.error(`genuine key ${n} flagged degenerate`); process.exit(1); }
}
const zero = new Uint8Array(1312); const ff = new Uint8Array(1312).fill(0xff);
if (!isDegenerate(zero) || !isDegenerate(ff)) { console.error('degenerate keys not caught'); process.exit(1); }
console.log(`ok: ${count} keys match prepare.py byte for byte; degenerate keys refused`);
