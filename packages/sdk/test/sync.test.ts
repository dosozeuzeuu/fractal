import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PrivacyClient } from '../src/client.js';

// A stand-in RPC that refuses eth_getLogs ranges over `limit` blocks, like many public RPCs.
function fakeRpc(latest: bigint, limit: bigint) {
  const calls: [bigint, bigint, boolean][] = [];
  let client: PrivacyClient;
  const pub = {
    getBlockNumber: async () => latest,
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      const ok = toBlock - fromBlock + 1n <= limit;
      calls.push([fromBlock, toBlock, ok]);
      if (!ok) throw new Error('query exceeds max block range');
      return [];
    },
    readContract: async () => (client as unknown as { tree: { root(): bigint } }).tree.root(),
  };
  return { pub, calls, bind: (c: PrivacyClient) => (client = c) };
}
const wallet = { signTypedData: async () => '0x', account: { address: '0x0000000000000000000000000000000000000001' } };
const cfg = (logRange?: bigint) => ({ chainId: 1, vault: '0x00000000000000000000000000000000000000aa', entryPoint: '0x00000000000000000000000000000000000000bb', startBlock: 1_000n, domain: 't', ...(logRange ? { logRange } : {}) }) as never;

test('sync reads the whole history in one window when the RPC allows it', async () => {
  const r = fakeRpc(6_800_000n, 10_000_000n);
  const c = await PrivacyClient.create(cfg(5_000_000n), r.pub as never, wallet as never, {} as never);
  r.bind(c);
  await c.sync();
  assert.equal(r.calls.length, 2); // 5M + the rest, instead of 680 windows of 10k
  assert.deepEqual(r.calls.map((x) => x[2]), [true, true]);
  assert.equal(r.calls.at(-1)![1], 6_800_000n);
});

test('sync narrows refused windows and still covers every block exactly once', async () => {
  const r = fakeRpc(2_000_000n, 50_000n);
  const c = await PrivacyClient.create(cfg(5_000_000n), r.pub as never, wallet as never, {} as never);
  r.bind(c);
  await c.sync();
  const served = r.calls.filter((x) => x[2]);
  assert.equal(served[0][0], 1_000n);
  for (let i = 1; i < served.length; i++) assert.equal(served[i][0], served[i - 1][1] + 1n, 'no gaps, no overlaps');
  assert.equal(served.at(-1)![1], 2_000_000n);
  assert.ok(r.calls.filter((x) => !x[2]).length <= 6, 'only a few refusals while narrowing');
});

test('sync gives up below 1,000 blocks rather than looping', async () => {
  const r = fakeRpc(100_000n, 500n);
  const c = await PrivacyClient.create(cfg(5_000_000n), r.pub as never, wallet as never, {} as never);
  r.bind(c);
  await assert.rejects(c.sync(), /max block range/);
});
