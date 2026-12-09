// Moving perp USDC from HyperCore to HyperEVM: what the app asks for and what the relayer accepts free.
// Run: npx tsx --test test/perps-bridge.test.mts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usdcToEvm, usdClassTransfer, coreAction, ACTION, PERP_DEX } from '@fractal/sdk/src/perps';
import { encodeAbiParameters } from 'viem';
import { isActivated, movableCents } from '../src/lib/perps';
import { usdcToEvmAmount } from '../api/perps-relay.js';

const ACCOUNT = '0xb0b7480d1abf16c5e1a0fa78216b537737032528';
// The mainnet ledger of that account on 2026-12-09: funded and moved perp -> spot, never sent out.
const LEDGER = [
  { delta: { type: 'spotTransfer', user: '0x2222222222222222222222222222222222222222', destination: ACCOUNT } },
  { delta: { type: 'send', user: '0x6b9e773128f453f5c2c60935ee2de2cbc5390a24', destination: ACCOUNT } },
  { delta: { type: 'accountClassTransfer', usdc: '10.0', toPerp: false } },
];

test('a new account keeps the 1 USDC activation fee and the bridge fee on spot', () => {
  assert.equal(isActivated(ACCOUNT, LEDGER), false);
  assert.equal(movableCents(10, false), 898n); // 10 - 1 - 0.02
  assert.equal(movableCents(10, true), 998n);
  assert.equal(movableCents(1.02, false), 0n);
  assert.equal(movableCents(0.5, true), 48n);
});

test('an outbound entry sent by the account means the activation fee is paid', () => {
  assert.equal(isActivated(ACCOUNT, [...LEDGER, { delta: { type: 'send', user: ACCOUNT.toUpperCase().replace('0X', '0x') } }]), true);
  assert.equal(isActivated(ACCOUNT, [{ delta: { type: 'send', user: '0x0000000000000000000000000000000000000001' } }]), false);
});

test('the relayer recognises exactly a spot USDC -> HyperEVM sendAsset', () => {
  const call = usdcToEvm(898_000_000n);
  assert.equal(usdcToEvmAmount(call), 898_000_000n);
  assert.equal(usdcToEvmAmount({ ...call, value: 1n }), null);
  assert.equal(usdcToEvmAmount(usdcToEvm(5n, PERP_DEX)), null); // from the perp balance
  assert.equal(usdcToEvmAmount(usdClassTransfer(1_000_000n, false)), null);
  const toSomeoneElse = coreAction(ACTION.SEND_ASSET, encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'uint32' }, { type: 'uint32' }, { type: 'uint64' }, { type: 'uint64' }],
    ['0x00000000000000000000000000000000000000aa', '0x0000000000000000000000000000000000000000', 0xffffffff, 0xffffffff, 0n, 5n]));
  assert.equal(usdcToEvmAmount(toSomeoneElse), null);
  assert.equal(usdcToEvmAmount({ to: '0x0000000000000000000000000000000000000001', value: 0n, data: call.data }), null);
});
