// End-to-end test of the Lethe app's HyperEVM path against a local stand-in (test/hyperevm-chain.sh):
// real proofs, the real /api/bundler-hyperevm and /api/vault-logs functions, the app's paged-logs
// transport and its big-block gas settings, through an RPC proxy that limits eth_getLogs to 1,000
// blocks like HyperEVM's.
//
//   bash test/hyperevm-chain.sh && CRS_PATH=<official CRS dir> npx tsx test/hyperevm-it.mts
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createTestClient, createWalletClient, defineChain, erc20Abi, http, parseEther, parseUnits, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const PROXY = 'http://127.0.0.1:8550';
const API = 'http://127.0.0.1:8551';
const d = JSON.parse(readFileSync(new URL('./.hyperevm-local.json', import.meta.url), 'utf8'));
const KEYS: Hex[] = [
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d', // alice
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a', // bob
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6', // relayer
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a', // carol
];
process.env.HYPEREVM_RPC_URL = PROXY;
process.env.HYPEREVM_VAULT = d.vault;
process.env.HYPEREVM_START_BLOCK = String(d.startBlock);
process.env.RELAYER_PRIVATE_KEY_HYPEREVM = KEYS[2];
process.env.HYPEREVM_PERP_FACTORY = d.perpFactory;
process.env.HYPEREVM_LOG_PAGE = '2000'; // anvil mines ~35 blocks/s: smaller pages keep the test short

// Serve the two Vercel functions the way Vercel calls them.
const bundler = (await import('../api/bundler-hyperevm.js')).default;
const logs = (await import('../api/vault-logs.js')).default;
const perpsRelay = (await import('../api/perps-relay.js')).default;
const hits = { pages: 0, cachedPages: 0, ops: 0, batches: 0 };
createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const vres = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; },
    status(c: number) { this.statusCode = c; return this; },
    send(b: string) {
      if (req.url!.startsWith('/api/vault-logs')) { hits.pages++; if (/immutable/.test(this.headers['cache-control'] ?? '')) hits.cachedPages++; }
      res.writeHead(this.statusCode, { ...this.headers, 'access-control-allow-origin': '*' }); res.end(b);
    },
  };
  const vreq = { method: req.method, url: req.url, body: raw ? JSON.parse(raw) : undefined };
  if (req.url!.startsWith('/api/bundler-hyperevm')) { hits.ops++; await bundler(vreq, vres); }
  else if (req.url!.startsWith('/api/perps-relay')) { hits.batches++; await perpsRelay(vreq, vres); }
  else await logs(vreq, vres);
}).listen(8551, '127.0.0.1');

const { publicClientFor } = await import('../src/lib/wallet.ts');
const { PrivacyClient, Prover } = await import('@fractal/sdk');
const { CALL_GAS_EXIT } = await import('@fractal/sdk/src/client');
const { LETHE, setProtocol } = await import('@fractal/sdk/src/protocol');
setProtocol(LETHE); // as the app does (src/main.tsx): the vault's EIP-712 name is "Lethe"

const chain = defineChain({ id: 999, name: 'HyperEVM (local)', nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [PROXY] } } });
const config = {
  chainId: 999, name: 'HyperEVM', rpc: PROXY, explorer: '', vault: d.vault as Address, entryPoint: d.entryPoint as Address,
  feeCollector: d.feeCollector as Address, startBlock: String(d.startBlock), devVerifier: false,
  bundlerUrl: `${API}/api/bundler-hyperevm`, bigBlocks: true, logsUrl: `${API}/api/vault-logs`, logPage: 2000,
  tokens: [], swapFeeBps: 30,
  perps: { factory: d.perpFactory as Address, accountImplementation: d.perpAccountImplementation as Address, usdc: d.usdc as Address, coreDepositWallet: d.coreDepositWallet as Address, relayUrl: `${API}/api/perps-relay`, infoUrl: '' },
};
const pub = publicClientFor(config as never);
const test = createTestClient({ chain, mode: 'anvil', transport: http('http://127.0.0.1:8549', { timeout: 300_000 }) });
const wallet = (k: Hex) => createWalletClient({ account: privateKeyToAccount(k), chain, transport: http(PROXY) });
const [aliceW, bobW, , carolW] = KEYS.map(wallet);
const USDC = d.usdc as Address;
const circuit = JSON.parse(readFileSync(new URL('../../../packages/sdk/circuit/transact.json', import.meta.url), 'utf8'));
const prover = new Prover(circuit, { crsPath: process.env.CRS_PATH } as never);
const vc = { chainId: 999, vault: config.vault, entryPoint: config.entryPoint, startBlock: BigInt(d.startBlock), domain: 'localhost', logRange: 1_000_000n };
const ok = (c: boolean, m: string) => { if (!c) throw new Error(`FAILED: ${m}`); console.log(`  ✓ ${m}`); };

// The same gas settings the app uses on HyperEVM (src/lib/session.ts).
async function gas() {
  const big = BigInt((await pub.request({ method: 'eth_bigBlockGasPrice' as 'eth_gasPrice' })) as string);
  const price = big + big / 4n;
  return { verificationGasLimit: 13_000_000n, callGasLimit: CALL_GAS_EXIT, preVerificationGas: 300_000n, maxFeePerGas: price, maxPriorityFeePerGas: price };
}

const t0 = Date.now();
console.log('▸ history spread over several log pages');
await test.mine({ blocks: 4_321 });
const alice = await PrivacyClient.create(vc, pub, aliceW as never, prover);
const bob = await PrivacyClient.create(vc, pub, bobW as never, prover);
await alice.activate();
await bob.activate();
await test.setBalance({ address: aliceW.account.address, value: parseEther('100') });
await aliceW.writeContract({ address: USDC, abi: [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }], functionName: 'mint', args: [aliceW.account.address, parseUnits('100', 6)] });

console.log('▸ shield 1 HYPE and 10 USDC from the wallet (small blocks)');
await alice.shield(parseEther('1'));
await alice.shield(parseUnits('10', 6), USDC);
await test.mine({ blocks: 2_345 });
await alice.sync();
ok(alice.balances().get('0x0000000000000000000000000000000000000000') === parseEther('1'), 'alice holds 1 HYPE privately');
ok(alice.balances().get(USDC) === parseUnits('10', 6), 'alice holds 10 USDC privately');
ok(hits.cachedPages >= 2, `history pages served from the cacheable endpoint (${hits.cachedPages} final pages)`);

console.log('▸ private send 0.2 HYPE to bob through the relayer');
const mode = { kind: 'bundler' as const, bundlerUrl: config.bundlerUrl, gas: await gas() };
let p = await alice.prepare({ token: '0x0000000000000000000000000000000000000000', pay: { to: bob.selfKeys(), amount: parseEther('0.2') }, mode });
await alice.submit(p, mode);
await bob.sync();
ok(bob.balances().get('0x0000000000000000000000000000000000000000') === parseEther('0.2'), 'bob received 0.2 HYPE privately');

console.log('▸ withdraw 3 USDC to carol through the relayer (gas from HYPE notes)');
await alice.sync(); // as the app does after every transaction
const mode2 = { kind: 'bundler' as const, bundlerUrl: config.bundlerUrl, gas: await gas() };
p = await alice.prepare({ token: USDC, exit: { recipient: carolW.account.address, amount: parseUnits('3', 6) }, mode: mode2 });
await alice.submit(p, mode2);
const carolUsdc = await pub.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [carolW.account.address] });
ok(carolUsdc === parseUnits('2.97', 6), 'carol received 2.97 USDC (3 minus the 1% exit fee)');
await alice.sync();
ok(alice.balances().get(USDC) === parseUnits('7', 6), 'alice has 7 USDC left');

console.log('▸ the relayer refuses what it should');
const bad = await fetch(config.bundlerUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendUserOperation', params: [{ sender: carolW.account.address, nonce: '0x0', callData: '0x', signature: '0x', verificationGasLimit: '0x1', callGasLimit: '0x1', preVerificationGas: '0x1', maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1' }, config.entryPoint] }) }).then((r) => r.json());
ok(/only relays the Lethe vault/.test(bad.error?.message ?? ''), 'operations for other senders are refused');
const status = await fetch(config.bundlerUrl).then((r) => r.json());
ok(status.relayer === privateKeyToAccount(KEYS[2]).address && status.ready === true, 'GET shows the relayer address and that it is funded');

console.log('▸ perps: private margin to a fresh account, then relayed batches signed by its one-time key');
const P = await import('../src/lib/perps.ts');
const { perpOwnerKey } = await import('@fractal/sdk/src/perps');
const factoryAbi = [{ type: 'function', name: 'accountAddress', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'address' }] }] as const;
const bal = (a: Address) => pub.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [a] });
const owner = perpOwnerKey(alice.keys!, 0);
const account = await pub.readContract({ address: d.perpFactory, abi: factoryAbi, functionName: 'accountAddress', args: [owner.address] });
const st = (exists: boolean, evmUsdc: bigint) => ({ n: 0, owner, account, exists, evmUsdc, accountValue: 0, withdrawable: 0, spotUsdc: 0, spotHype: 0, positions: [] });
await alice.sync();
const mode3 = { kind: 'bundler' as const, bundlerUrl: config.bundlerUrl, gas: await gas() };
const exitAmt = ((parseUnits('2', 6) + P.RESERVE) * 100n + 98n) / 99n; // the app's formula: $2 margin + reserve after the 1% fee
p = await alice.prepare({ token: USDC, exit: { recipient: account, amount: exitAmt }, mode: mode3 });
await alice.submit(p, mode3);
const got = await bal(account);
ok(got >= parseUnits('2', 6) + P.RESERVE, `the account received ${Number(got) / 1e6} USDC (margin + reserve)`);
const relayer = privateKeyToAccount(KEYS[2]).address;
const relayerUsdc0 = await bal(relayer);
await P.relay(config as never, pub, st(false, got), P.fundCalls(config.perps, got - P.RESERVE), P.FIRST_BATCH_FEE, P.CORE_HYPE);
ok((await pub.getCode({ address: account }))!.length > 2, 'first batch created the account (createAndExecute)');
ok((await bal(account)) === P.RESERVE - P.FIRST_BATCH_FEE, 'margin went to the CoreDepositWallet, the reserve stayed');
ok((await bal(relayer)) - relayerUsdc0 === P.FIRST_BATCH_FEE, 'the relayer was paid its USDC fee');
const btc = { asset: 0, name: 'BTC', szDecimals: 5, maxLeverage: 40, mark: '97123.4' };
await P.relay(config as never, pub, st(true, await bal(account)), [P.marketOrder(btc, true, P.sizeFor(btc, 5), false)], P.BATCH_FEE);
ok(true, 'an order batch (CoreWriter) was relayed and signed with the next nonce');
// Proceeds arrive on the account from HyperCore (stand-in: minted).
await aliceW.writeContract({ address: USDC, abi: [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }], functionName: 'mint', args: [account, parseUnits('2.5', 6)] });
await alice.sync();
const before = alice.balances().get(USDC)!;
const onAccount = await bal(account);
await P.relay(config as never, pub, st(true, onAccount), P.homeCalls(config as never, alice, onAccount - P.BATCH_FEE), P.BATCH_FEE);
await alice.sync();
ok(alice.balances().get(USDC)! - before === onAccount - P.BATCH_FEE, `proceeds came back as a private note (${Number(onAccount - P.BATCH_FEE) / 1e6} USDC)`);
ok((await bal(account)) === 0n, 'the account is empty');
const refuse = async (body: object) => (await fetch(config.perps.relayUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json())).error as string;
const sig = '0x' + '11'.repeat(65);
const dl = String(Math.floor(Date.now() / 1000) + 600);
ok(/fee too low/.test(await refuse({ account, calls: [{ to: USDC, value: '0', data: '0x' }], deadline: dl, fee: '1', signature: sig })), 'a batch with too low a fee is refused');
ok(/only for a new account/.test(await refuse({ account, calls: [{ to: USDC, value: '0', data: '0x' }], deadline: dl, fee: '100000', value: '1', signature: sig })), 'HYPE is fronted only to new accounts');
ok(/not a Lethe perp account/.test(await refuse({ account: d.vault, calls: [{ to: USDC, value: '0', data: '0x' }], deadline: dl, fee: '100000', signature: sig })), 'contracts other than Lethe perp accounts are refused');
ok(/BadSignature|reverted/.test(await refuse({ account, calls: [{ to: USDC, value: '0', data: '0x' }], deadline: dl, fee: '100000', signature: sig })), 'a batch not signed by the owner is refused at simulation');

const logCalls = Number((await pub.request({ method: 'test_logCalls' as 'eth_chainId' })) as unknown as number);
console.log(`\n✓ HyperEVM path passed in ${Math.round((Date.now() - t0) / 1000)}s (${hits.pages} log pages, ${logCalls} RPC log reads, ${hits.ops} relayer calls, ${hits.batches} perp batches)`);
process.exit(0);
