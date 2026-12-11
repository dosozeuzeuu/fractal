// MetaMask Mobile 8.18+: a signature on a network the site added fails with -32602 until the site may
// use the account there. The wallet transport asks for that permission once, then retries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { permitting } from '../src/lib/wallet';

const c = { chainId: 999 } as never;
const err = (code: number, message = 'x') => Object.assign(new Error(message), { code });

function fake(script: Record<string, Array<() => unknown>>) {
  const calls: { method: string; params?: unknown }[] = [];
  const eth = {
    request: async (a: { method: string; params?: unknown }) => {
      calls.push(a);
      const step = script[a.method]?.shift();
      if (!step) throw new Error(`unexpected ${a.method}`);
      return step();
    },
  };
  return { eth: eth as never, calls };
}

test('refused signature → permission for this network → signed', async () => {
  const { eth, calls } = fake({
    personal_sign: [() => { throw err(-32602, 'Invalid parameters: must provide an Ethereum address.'); }, () => '0xsig'],
    wallet_requestPermissions: [() => [{}]],
  });
  assert.equal(await permitting(eth, c).request({ method: 'personal_sign', params: ['0x00', '0xabc'] } as never), '0xsig');
  assert.deepEqual(calls.map((x) => x.method), ['personal_sign', 'wallet_requestPermissions', 'personal_sign']);
  const asked = (calls[1].params as Record<string, any>[])[0];
  assert.deepEqual(asked['endowment:permitted-chains'].caveats[0].value, ['0x3e7']);
});

test('a wallet without the network permission falls back to accounts only', async () => {
  const { eth, calls } = fake({
    eth_signTypedData_v4: [() => { throw err(-32602); }, () => '0xsig'],
    wallet_requestPermissions: [() => { throw err(-32602, 'unknown permission'); }, () => [{}]],
  });
  assert.equal(await permitting(eth, c).request({ method: 'eth_signTypedData_v4', params: [] } as never), '0xsig');
  assert.deepEqual(Object.keys((calls[3 - 1].params as Record<string, unknown>[])[0]), ['eth_accounts']);
});

test('declining the permission is reported as declined, and other errors pass through untouched', async () => {
  const a = fake({ personal_sign: [() => { throw err(-32602); }], wallet_requestPermissions: [() => { throw err(4001, 'User rejected the request.'); }] });
  await assert.rejects(permitting(a.eth, c).request({ method: 'personal_sign', params: [] } as never), (e: any) => e.code === 4001);
  const b = fake({ personal_sign: [() => { throw err(4001, 'User rejected'); }] });
  await assert.rejects(permitting(b.eth, c).request({ method: 'personal_sign', params: [] } as never), (e: any) => e.code === 4001);
  assert.equal(b.calls.length, 1);
  const d = fake({ eth_call: [() => { throw err(-32602); }] });
  await assert.rejects(permitting(d.eth, c).request({ method: 'eth_call', params: [] } as never), (e: any) => e.code === -32602);
  assert.equal(d.calls.length, 1);
});
