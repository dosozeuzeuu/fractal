// FFI helper for the Foundry tests: real ML-DSA-44 keys, blobs and signatures from @noble/post-quantum
// and the wallet's own blob builder (apps/lethe/src/lib/pq/blob.ts).
//   pq.mts key  <seedHex>              -> abi.encode(bytes pk, bytes blob)
//   pq.mts sign <seedHex> <digestHex>  -> abi.encode(bytes sig)
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { encodeAbiParameters, hexToBytes, bytesToHex } from 'viem';
import { prepareBlob } from '../../../../apps/lethe/src/lib/pq/blob.ts';

const [cmd, seedHex, digestHex] = process.argv.slice(2);
const { publicKey, secretKey } = ml_dsa44.keygen(hexToBytes(seedHex as `0x${string}`));
if (cmd === 'key') {
  process.stdout.write(encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], [bytesToHex(publicKey), bytesToHex(prepareBlob(publicKey))]));
} else if (cmd === 'sign') {
  const sig = ml_dsa44.sign(hexToBytes(digestHex as `0x${string}`), secretKey);
  process.stdout.write(encodeAbiParameters([{ type: 'bytes' }], [bytesToHex(sig)]));
} else {
  throw new Error('usage: key|sign');
}
