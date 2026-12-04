// End-to-end check of Lethe Vault on a local chain, through the real client code and the real relayer:
//   anvil (8545) + contracts/pq-wallet deployed + scripts/api-dev.mjs (8788) with the relayer env.
// Creates a wallet from a fresh phrase, funds its counterfactual address, makes the first send (which
// deploys the blob and wallet) and a second send, and checks balances and fees.
import { createPublicClient, createWalletClient, http, parseEther, formatEther, defineChain, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { newPhrase, keysFromPhrase, walletState, send, transferCall, executeDigest, walletAbi } from '../src/lib/pq/wallet.ts';
import { readFileSync } from 'node:fs';

const RPC = 'http://127.0.0.1:8545';
const API = 'http://127.0.0.1:8788/api/qwallet';
const d = JSON.parse(readFileSync(new URL('../../../contracts/pq-wallet/deployments/31337.json', import.meta.url), 'utf8'));
const chain = defineChain({ id: 31337, name: 'local', nativeCurrency: { name: 'H', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const client = createPublicClient({ chain, transport: http(RPC) });
const funder = createWalletClient({ chain, transport: http(RPC), account: privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d') });
const relayerAddr = privateKeyToAccount(process.env.RELAYER_PRIVATE_KEY as `0x${string}`).address;
const bob = privateKeyToAccount(`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}`).address as Address;
const check = (cond: unknown, msg: string) => { if (!cond) { console.error('FAIL:', msg); process.exit(1); } console.log('ok  ', msg); };

const phrase = newPhrase();
let t = Date.now();
const keys = keysFromPhrase(phrase);
console.log(`keys + blob from phrase in ${Date.now() - t} ms`);
let s = await walletState(client, d.factory, keys);
check(!s.deployed, `counterfactual wallet ${s.address}`);

await client.waitForTransactionReceipt({ hash: await funder.sendTransaction({ to: s.address, value: parseEther('2') }) });
check((await client.getBalance({ address: s.address })) === parseEther('2'), 'funded before it exists');

const gp = await client.getGasPrice();
const r0 = await client.getBalance({ address: relayerAddr });
t = Date.now();
const first = await send(API, keys, 31337, s, [transferCall('0x0000000000000000000000000000000000000000', bob, parseEther('0.5'))], 1n, parseEther('1'));
const rc1 = await client.waitForTransactionReceipt({ hash: first.hash });
console.log(`first send: gas ${rc1.gasUsed}, fee ${formatEther(first.fee)} HYPE, ${Date.now() - t} ms (incl. fee re-quote)`);
check(rc1.status === 'success', 'first send deployed the wallet and sent');
check((await client.getBalance({ address: bob })) === parseEther('0.5'), 'bob got 0.5');
s = await walletState(client, d.factory, keys);
check(s.deployed && !s.mismatch && s.nonce === 1n, 'wallet deployed, key matches, nonce 1');
const r1 = await client.getBalance({ address: relayerAddr });
check(r1 >= r0, `relayer was repaid (net ${formatEther(r1 - r0)} HYPE)`);

// client digest == contract digest
const calls = [transferCall('0x0000000000000000000000000000000000000000', bob, parseEther('0.25'))];
const onchain = await client.readContract({ address: s.address, abi: walletAbi, functionName: 'executeDigest', args: [calls, s.nonce, 123n, 456n] });
check(onchain === executeDigest(31337, s.address, s.nonce, 123n, 456n, calls), 'client digest matches the contract');

const second = await send(API, keys, 31337, s, calls, (gp * 1_700_000n * 13n) / 10n, parseEther('1'));
const rc2 = await client.waitForTransactionReceipt({ hash: second.hash });
console.log(`second send: gas ${rc2.gasUsed}, fee ${formatEther(second.fee)} HYPE`);
check(rc2.status === 'success' && (await client.getBalance({ address: bob })) === parseEther('0.75'), 'second send went through');

// a different key must not be able to move these funds
const thief = keysFromPhrase(newPhrase());
const forged = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
  wallet: s.address, calls: [{ to: bob, value: parseEther('1').toString(), data: '0x' }], deadline: String(Math.floor(Date.now() / 1000) + 600), fee: '0',
  pqSig: (await import('../src/lib/pq/wallet.ts')).signDigest(thief, executeDigest(31337, s.address, 2n, BigInt(Math.floor(Date.now() / 1000) + 600), 0n, [{ to: bob, value: parseEther('1'), data: '0x' }])), cosig: '0x',
}) }).then((r) => r.json());
check(!forged.ok, `relayer refuses a signature from another key (${forged.error})`);
check((await client.getBalance({ address: bob })) === parseEther('0.75'), 'funds untouched');
console.log('\nE2E passed.');
