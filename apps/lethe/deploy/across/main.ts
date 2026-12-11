// Deploys Lethe's private USDC bridge over Across to HyperEVM mainnet from a browser wallet.
// Built into apps/lethe/public/deploy-across.html by build.mjs. Nothing deployed here has an owner.
import { createPublicClient, encodeAbiParameters, getAddress, http, defineChain, type Address, type Hex } from 'viem';

declare const __ART__: { handler: Hex; factory: Hex; commit: string };
const ART = __ART__;
const CHAIN_ID = 999;
const RPC = 'https://rpc.hyperliquid.xyz/evm';
// HyperEVM mainnet, checked on-chain: Across SpokePool (proxy), native USDC, the Lethe vault (proxy).
const SPOKE_POOL = '0x35E63eA3eb0fb7A3bc543C71FB66412e1F6B0E04' as Address;
const USDC = '0xb88339CB7199b77E23DB6E890353E22632Ba630f' as Address;
const VAULT = '0xaf03156847Be838B3f8Bf56c21f4723a89c8385b' as Address;
const KEY = 'lethe-deploy-across';

const chain = defineChain({ id: CHAIN_ID, name: 'HyperEVM', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain, transport: http(RPC) });
const $ = (id: string) => document.getElementById(id)!;
type Eth = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };
const eth = () => (window as unknown as { ethereum?: Eth }).ethereum;
let user: Address | undefined;
const saved: { handler?: Address; factory?: Address } = (() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } })();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* storage blocked */ } };

function log(text: string, kind: 'info' | 'ok' | 'error' = 'info') {
  const el = $('status'); el.hidden = false; el.className = `status ${kind === 'info' ? '' : kind}`; el.textContent = text;
}
function step(id: string, state: 'busy' | 'done', detail?: string) {
  $(`d-${id}`).className = `dot ${state}`;
  if (detail) $(`a-${id}`).textContent = detail;
}
async function connect() {
  const e = eth(); if (!e) throw new Error('No browser wallet found.');
  const [a] = (await e.request({ method: 'eth_requestAccounts' })) as string[];
  user = getAddress(a);
  try { await e.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x3e7' }] }); }
  catch (err) {
    if ((err as { code?: number }).code !== 4902) throw err;
    await e.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x3e7', chainName: 'HyperEVM', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: [RPC], blockExplorerUrls: ['https://hyperevmscan.io'] }] });
  }
  if (Number(await e.request({ method: 'eth_chainId' })) !== CHAIN_ID) throw new Error('Switch your wallet to HyperEVM (chain 999).');
  $('who').textContent = `Connected: ${user}`;
  ($('deploy') as HTMLButtonElement).disabled = false;
}
async function deployOne(id: 'handler' | 'factory', code: Hex, args: Hex): Promise<Address> {
  if (saved[id] && (await pub.getCode({ address: saved[id]! }))?.length) { step(id, 'done', saved[id]); return saved[id]!; }
  step(id, 'busy');
  log(`Confirm the ${id === 'handler' ? 'first' : 'second'} deployment in your wallet…`);
  const hash = (await eth()!.request({ method: 'eth_sendTransaction', params: [{ from: user, data: (code + args.slice(2)) as Hex }] })) as Hex;
  log('Waiting for HyperEVM…');
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== 'success' || !r.contractAddress) throw new Error(`Deployment failed: ${hash}`);
  saved[id] = getAddress(r.contractAddress); save();
  step(id, 'done', saved[id]);
  return saved[id]!;
}
const read = (address: Address, fn: string) => pub.readContract({ address, abi: [{ type: 'function', name: fn, stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }], functionName: fn }) as Promise<Address>;
async function deploy() {
  if (!user) throw new Error('Connect first.');
  if (Number(await eth()!.request({ method: 'eth_chainId' })) !== CHAIN_ID) throw new Error('Switch your wallet to HyperEVM (chain 999).');
  const handler = await deployOne('handler', ART.handler, encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'address' }], [SPOKE_POOL, USDC, VAULT]));
  const factory = await deployOne('factory', ART.factory, encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [SPOKE_POOL, USDC]));
  // Check what was deployed is wired to the right contracts before handing it over.
  const ok = (await read(handler, 'spokePool')) === SPOKE_POOL && (await read(handler, 'token')) === USDC && (await read(handler, 'vault')) === VAULT
    && (await read(factory, 'spokePool')) === SPOKE_POOL && (await read(factory, 'token')) === USDC;
  if (!ok) throw new Error('A deployed contract points at the wrong address. Do not use it.');
  $('json').textContent = JSON.stringify({ acrossSpokePool: SPOKE_POOL, acrossHandler: handler, acrossForwarderFactory: factory }, null, 2);
  $('result').hidden = false;
  log('Both contracts are deployed and checked.', 'ok');
}
const guard = (f: () => Promise<void>) => () => f().catch((e) => log((e as Error).message?.split('\n')[0] ?? String(e), 'error'));
$('connect').onclick = guard(connect);
$('deploy').onclick = guard(deploy);
$('copy').onclick = () => navigator.clipboard.writeText($('json').textContent || '').then(() => log('Copied.', 'ok'));
$('commit').textContent = ART.commit;
if (saved.handler) step('handler', 'done', saved.handler);
if (saved.factory) step('factory', 'done', saved.factory);

