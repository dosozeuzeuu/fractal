import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeAbiParameters, decodeFunctionData, recoverAddress, sliceHex, type Address, type Hex } from 'viem';
import { keysFromSeed } from '../src/keys.js';
import { initPoseidon } from '../src/poseidon.js';
import {
  CORE_WRITER,
  callsHash,
  executeDigest,
  formatPrice,
  formatSize,
  limitOrder,
  marketLimitPrice,
  perpOwnerKey,
  signExecute,
  toWire,
  usdClassTransfer,
  usdcToEvm,
  TIF,
} from '../src/perps.js';

await initPoseidon();
const keys = keysFromSeed(new Uint8Array(32).fill(7), new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));

test('position keys are deterministic, distinct per index and valid', () => {
  const a = perpOwnerKey(keys, 0);
  assert.deepEqual(perpOwnerKey(keys, 0), a);
  const b = perpOwnerKey(keys, 1);
  assert.notEqual(a.address, b.address);
  const other = keysFromSeed(new Uint8Array(32).fill(8), new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
  assert.notEqual(perpOwnerKey(other, 0).address, a.address);
  assert.throws(() => perpOwnerKey(keys, -1));
  assert.throws(() => perpOwnerKey(keys, 1.5));
});

test('prices follow Hyperliquid tick rules', () => {
  // Hyperliquid docs examples (perps): 1234.5 ok, 1234.56 not; 0.001234 ok, 0.0012345 not.
  assert.equal(formatPrice('1234.5', 0), '1234.5');
  assert.equal(formatPrice('1234.56', 0), '1234.5');
  assert.equal(formatPrice('1234.56', 0, 'up'), '1234.6');
  assert.equal(formatPrice('0.001234', 0), '0.001234');
  assert.equal(formatPrice('0.0012345', 0), '0.001234');
  // szDecimals 1: at most 5 decimals.
  assert.equal(formatPrice('0.012345', 1), '0.01234');
  // BTC (szDecimals 5): one decimal; integers always allowed.
  assert.equal(formatPrice('97000.55', 5), '97000');
  assert.equal(formatPrice('123456', 5), '123456');
  assert.equal(formatPrice('123456.7', 5, 'up'), '123457');
  // HYPE (szDecimals 2): at most 4 decimals, 5 significant figures.
  assert.equal(formatPrice('40.123456', 2), '40.123');
  assert.equal(formatPrice('40.123456', 2, 'up'), '40.124');
  assert.equal(formatPrice('9.99995', 2, 'up'), '10');
  assert.equal(formatPrice('0.123456', 0), '0.12345');
  assert.throws(() => formatPrice('0', 2));
  assert.throws(() => formatPrice('-1', 2));
  assert.throws(() => formatPrice('1e3', 2));
});

test('sizes round down to the lot size', () => {
  assert.equal(formatSize('30', 2), '30');
  assert.equal(formatSize('1.239', 2), '1.23');
  assert.equal(formatSize('0.000230769', 5), '0.00023');
  assert.throws(() => formatSize('0.001', 2));
});

test('wire values are 10^8 fixed point', () => {
  assert.equal(toWire('41'), 41_00000000n);
  assert.equal(toWire('0.00023'), 23000n);
  assert.equal(toWire('40.123'), 4012300000n);
  assert.throws(() => toWire('0.000000001'));
  assert.throws(() => toWire('0'));
});

test('market limit prices sit on the grid, away from the mark', () => {
  assert.equal(marketLimitPrice('40', true, 100, 2), '40.4');
  assert.equal(marketLimitPrice('40', false, 100, 2), '39.6');
  assert.equal(marketLimitPrice('97123.4', true, 50, 5), '97610'); // 97609.017 -> integer grid, rounded up
  assert.equal(marketLimitPrice('97123.4', false, 50, 5), '96637'); // 96637.783 -> rounded down
});

test('limit order encoding matches CoreWriter: version 1, action 1, ABI args', () => {
  const call = limitOrder({ asset: 150, isBuy: true, limitPx: '41', sz: '30', reduceOnly: false, tif: TIF.IOC, cloid: 1n });
  assert.equal(call.to, CORE_WRITER);
  assert.equal(call.value, 0n);
  const { args } = decodeFunctionData({
    abi: [{ type: 'function', name: 'sendRawAction', inputs: [{ type: 'bytes' }], outputs: [], stateMutability: 'nonpayable' }],
    data: call.data,
  });
  const raw = args[0] as Hex;
  assert.equal(sliceHex(raw, 0, 4), '0x01000001');
  const decoded = decodeAbiParameters(
    [{ type: 'uint32' }, { type: 'bool' }, { type: 'uint64' }, { type: 'uint64' }, { type: 'bool' }, { type: 'uint8' }, { type: 'uint128' }],
    sliceHex(raw, 4),
  );
  assert.deepEqual(decoded, [150, true, 41_00000000n, 30_00000000n, false, 3, 1n]);
  assert.throws(() => limitOrder({ asset: 150, isBuy: true, limitPx: '41', sz: '30', reduceOnly: false, tif: TIF.IOC, cloid: 1n << 128n }));
});

test('usd class transfer and USDC to HyperEVM encode actions 7 and 13', () => {
  const header = (d: Hex) => sliceHex(decodeFunctionData({
    abi: [{ type: 'function', name: 'sendRawAction', inputs: [{ type: 'bytes' }], outputs: [], stateMutability: 'nonpayable' }],
    data: d,
  }).args[0] as Hex, 0, 4);
  assert.equal(header(usdClassTransfer(5_000000n, false).data), '0x01000007');
  assert.equal(header(usdcToEvm(5_00000000n).data), '0x0100000d');
});

test('batch signatures recover to the position key', async () => {
  const { privateKey, address } = perpOwnerKey(keys, 3);
  const args = {
    account: '0x1111111111111111111111111111111111111111' as Address,
    chainId: 999,
    calls: [limitOrder({ asset: 150, isBuy: false, limitPx: '43', sz: '30', reduceOnly: true, tif: TIF.IOC, cloid: 2n })],
    nonce: 1n,
    deadline: 1_900_000_000n,
    fee: 250_000n,
  };
  const sig = signExecute(privateKey, args);
  assert.equal((sig.length - 2) / 2, 65);
  assert.equal(await recoverAddress({ hash: executeDigest(args), signature: sig }), address);
  // Anything signed changes the digest.
  assert.notEqual(executeDigest({ ...args, fee: 250_001n }), executeDigest(args));
  assert.notEqual(executeDigest({ ...args, nonce: 2n }), executeDigest(args));
  assert.notEqual(executeDigest({ ...args, chainId: 998 }), executeDigest(args));
  assert.notEqual(executeDigest({ ...args, account: '0x2222222222222222222222222222222222222222' }), executeDigest(args));
  assert.notEqual(callsHash([]), callsHash(args.calls));
});
