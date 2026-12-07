// FFI helper for test/perps: builds and signs a position-account batch with the Lethe SDK
// (packages/sdk/src/perps.ts), exactly as the app does.
//   perps.mts <chainId> <factory-predicted account> <deadline> <fee>
//     -> abi.encode(address owner, (address,uint256,bytes)[] calls, bytes signature)
import { encodeAbiParameters, type Address } from 'viem';
import { initPoseidon } from '../../../../packages/sdk/src/poseidon.ts';
import { keysFromSeed } from '../../../../packages/sdk/src/keys.ts';
import { TIF, limitOrder, marketLimitPrice, formatSize, perpOwnerKey, signExecute } from '../../../../packages/sdk/src/perps.ts';

const [chainId, account, deadline, fee] = process.argv.slice(2);
await initPoseidon();
const keys = keysFromSeed(new Uint8Array(32).fill(9), new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
const { privateKey, address } = perpOwnerKey(keys, 0);
// A market-like buy of 30 HYPE (szDecimals 2) with 1% slippage from a $40 mark.
const calls = [
  limitOrder({ asset: 150, isBuy: true, limitPx: marketLimitPrice('40', true, 100, 2), sz: formatSize('30', 2), reduceOnly: false, tif: TIF.IOC, cloid: 7n }),
];
const signature = signExecute(privateKey, {
  account: account as Address,
  chainId: Number(chainId),
  calls,
  nonce: 0n,
  deadline: BigInt(deadline),
  fee: BigInt(fee),
});
process.stdout.write(
  encodeAbiParameters(
    [{ type: 'address' }, { type: 'tuple[]', components: [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes' }] }, { type: 'bytes' }],
    [address, calls.map((c) => [c.to, c.value, c.data] as const), signature],
  ),
);
