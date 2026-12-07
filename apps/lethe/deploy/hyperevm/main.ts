// Deploys the Lethe Black Pool and the private-perps factory to HyperEVM mainnet (chain 999) from a
// browser. Built into apps/lethe/public/deploy-hyperevm.html by build.mjs.
//
// Why a throwaway deployer: the verifier and the vault are bigger than a HyperEVM small block, so the
// deploying address must switch itself to big blocks with a HyperCore "L1 action" (evmUserModify).
// L1 actions are signed for chain id 1337, which browser wallets refuse, so a key made in this page
// signs it. Your wallet only funds that key; every admin role ends up in your wallet, the deployer
// renounces its own, and its leftover HYPE is sent back.
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  encodeDeployData,
  encodeFunctionData,
  formatEther,
  formatUnits,
  getAddress,
  getContractAddress,
  http,
  isAddress,
  keccak256,
  parseEther,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { HttpTransport } from '@nktkas/hyperliquid';
import { evmUserModify } from '@nktkas/hyperliquid/api/exchange';

declare const __ART__: {
  zkTranscriptLib: Hex;
  relationsLib: Hex;
  verifier: Hex;
  verifierLinks: { zkTranscriptLib: number[]; relationsLib: number[] }; // byte offsets of the 20-byte placeholders
  poseidon2: Hex;
  sponge: Hex;
  feeCollector: Hex;
  vault: Hex;
  proxy: Hex;
  perpFactory: Hex;
  commit: string;
};
const ART = __ART__;

// ---------------------------------------------------------------- constants

const RPC = 'https://rpc.hyperliquid.xyz/evm';
const CHAIN_ID = 999;
// Checked on-chain (chain 999): USDC (6 decimals), Circle's CoreDepositWallet (the linked contract of
// HyperCore token 0), the ERC-4337 v0.8 EntryPoint the pool's private gas uses.
const USDC: Address = '0xb88339CB7199b77E23DB6E890353E22632Ba630f';
const CORE_DEPOSIT_WALLET: Address = '0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24';
const ENTRY_POINT: Address = '0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108';
const CORE_USER_EXISTS: Address = '0x0000000000000000000000000000000000000810';
const SPOT_DEX = 0xffffffff;
// Beta limits (the deploy script's defaults).
const HYPE_LARGE_EXIT = parseEther('1000');
const HYPE_CAP = parseEther('5000');
const USDC_LARGE_EXIT = 25_000n * 10n ** 6n;
const USDC_CAP = 100_000n * 10n ** 6n;
const SWAP_FEE_BPS = 30n;
// Funding for the throwaway deployer: gas for ~22M gas of deployment at HyperEVM's big-block price,
// with a wide margin, and 2 USDC to open its HyperCore account (needed to send the L1 action).
const FUND_HYPE = parseEther('0.05');
const FUND_USDC = 2n * 10n ** 6n;
const STORE = 'lethe.hyperevm.deploy.v1';

const DEFAULT_ADMIN_ROLE: Hex = '0x0000000000000000000000000000000000000000000000000000000000000000';
const UPGRADER_ROLE = keccak256(toHex('UPGRADER_ROLE'));
const GUARDIAN_ROLE = keccak256(toHex('GUARDIAN_ROLE'));

const hyperevm = defineChain({
  id: CHAIN_ID,
  name: 'HyperEVM',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});
const pub = createPublicClient({ chain: hyperevm, transport: http(RPC) });

const erc20 = [
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const;
const cdwAbi = [{ type: 'function', name: 'deposit', stateMutability: 'nonpayable', inputs: [{ type: 'uint256' }, { type: 'uint32' }], outputs: [] }] as const;
const vaultAbi = [
  { type: 'function', name: 'initialize', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint128' }, { type: 'uint128' }, { type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'setToken', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'bool' }, { type: 'uint128' }, { type: 'uint128' }], outputs: [] },
  { type: 'function', name: 'grantRole', stateMutability: 'nonpayable', inputs: [{ type: 'bytes32' }, { type: 'address' }], outputs: [] },
  { type: 'function', name: 'renounceRole', stateMutability: 'nonpayable', inputs: [{ type: 'bytes32' }], outputs: [] },
  { type: 'function', name: 'hasRole', stateMutability: 'view', inputs: [{ type: 'bytes32' }, { type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'tokens', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }, { type: 'uint128' }, { type: 'uint128' }] },
  { type: 'function', name: 'verifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
] as const;
const ctorAbi = (inputs: { type: string }[]) => [{ type: 'constructor', stateMutability: 'nonpayable', inputs }] as const;
const factoryAbi = [{ type: 'function', name: 'implementation', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }] as const;

// ------------------------------------------------------------------- state

interface Saved {
  deployerKey: Hex;
  admin?: Address;
  team?: Address;
  startNonce?: number; // deployer nonce of the first deployment transaction
  renounced?: boolean;
  done?: boolean;
  record?: Record<string, unknown>;
}
const load = (): Saved | undefined => {
  try {
    return JSON.parse(localStorage.getItem(STORE) || 'null') ?? undefined;
  } catch {
    return undefined;
  }
};
const save = (s: Saved) => localStorage.setItem(STORE, JSON.stringify(s));

let saved: Saved = load() ?? { deployerKey: generatePrivateKey() };
save(saved);
const deployer = privateKeyToAccount(saved.deployerKey);
const deployerWallet = createWalletClient({ account: deployer, chain: hyperevm, transport: http(RPC) });
let user: Address | undefined;

// --------------------------------------------------------------------- ui

const $ = (id: string) => document.getElementById(id)!;
function log(text: string, kind: 'info' | 'ok' | 'error' = 'info') {
  const el = $('status');
  el.textContent = text;
  el.className = `status ${kind}`;
}
function setStep(id: string, state: 'busy' | 'done' | '', detail = '') {
  const dot = document.getElementById(`d-${id}`);
  if (dot) dot.className = `dot ${state}`;
  if (detail) $(`a-${id}`).textContent = detail;
}
const errText = (e: unknown) => String((e as { shortMessage?: string; message?: string })?.shortMessage ?? (e as Error)?.message ?? e).split('\n')[0];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- wallet

const eth = (window as unknown as { ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum;

async function connect() {
  if (!eth) return log('No browser wallet found. Open this page in a browser with MetaMask or Rabby.', 'error');
  const [a] = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
  user = getAddress(a);
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: toHex(CHAIN_ID) }] });
  } catch {
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [{ chainId: toHex(CHAIN_ID), chainName: 'HyperEVM', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: [RPC] }],
    });
  }
  const chain = Number(await eth.request({ method: 'eth_chainId' }));
  if (chain !== CHAIN_ID) return log('Switch your wallet to HyperEVM (chain 999) and connect again.', 'error');
  ($('admin') as HTMLInputElement).value ||= saved.admin ?? user;
  ($('team') as HTMLInputElement).value ||= saved.team ?? user;
  $('who').textContent = `Connected: ${user}`;
  await refresh();
}

function readRoles(): { admin: Address; team: Address } | undefined {
  const a = ($('admin') as HTMLInputElement).value.trim();
  const t = ($('team') as HTMLInputElement).value.trim();
  if (!isAddress(a) || !isAddress(t)) {
    log('Admin and fee addresses must be valid addresses.', 'error');
    return undefined;
  }
  return { admin: getAddress(a), team: getAddress(t) };
}

// ------------------------------------------------------------- deployer

async function coreUserExists(a: Address): Promise<boolean> {
  const r = await pub.call({ to: CORE_USER_EXISTS, data: `0x${a.slice(2).toLowerCase().padStart(64, '0')}` });
  return !!r.data && BigInt(r.data) !== 0n;
}

async function refresh() {
  const [hype, usdc, exists] = await Promise.all([
    pub.getBalance({ address: deployer.address }),
    pub.readContract({ address: USDC, abi: erc20, functionName: 'balanceOf', args: [deployer.address] }),
    coreUserExists(deployer.address).catch(() => false),
  ]);
  $('deployer').textContent = deployer.address;
  $('dbal').textContent = `${formatEther(hype)} HYPE and ${formatUnits(usdc, 6)} USDC on HyperEVM; HyperCore account: ${exists ? 'yes' : 'not yet'}`;
  ($('fund') as HTMLButtonElement).disabled = !user || saved.done === true;
  ($('activate') as HTMLButtonElement).disabled = exists || usdc < FUND_USDC || hype === 0n;
  ($('deploy') as HTMLButtonElement).disabled = !exists || hype < parseEther('0.01') || !user || saved.done === true;
  if (exists) setStep('core', 'done', 'HyperCore account open');
  return { hype, usdc, exists };
}

/** Your wallet sends the throwaway deployer 0.05 HYPE and 2 USDC on HyperEVM (two transactions). */
async function fund() {
  if (!user || !eth) return;
  const w = createWalletClient({ account: user, chain: hyperevm, transport: custom(eth) });
  try {
    const { hype, usdc } = await refresh();
    if (hype < FUND_HYPE) {
      log('Confirm sending 0.05 HYPE to the deployer in your wallet…');
      const h = await w.sendTransaction({ to: deployer.address, value: FUND_HYPE - hype });
      await pub.waitForTransactionReceipt({ hash: h });
    }
    if (usdc < FUND_USDC) {
      log('Confirm sending 2 USDC to the deployer in your wallet…');
      const h = await w.writeContract({ address: USDC, abi: erc20, functionName: 'transfer', args: [deployer.address, FUND_USDC - usdc] });
      await pub.waitForTransactionReceipt({ hash: h });
    }
    setStep('fund', 'done', 'Deployer funded');
    log('Deployer funded. Next: open its HyperCore account.', 'ok');
  } catch (e) {
    log(`Funding stopped: ${errText(e)}`, 'error');
  }
  await refresh();
}

/** The deployer moves its 2 USDC to HyperCore spot through Circle's CoreDepositWallet, which opens its
 *  HyperCore account (HyperCore only accepts L1 actions from existing accounts). */
async function activate() {
  try {
    setStep('core', 'busy');
    log('Opening the deployer’s HyperCore account…');
    const bal = await pub.readContract({ address: USDC, abi: erc20, functionName: 'balanceOf', args: [deployer.address] });
    let h = await deployerWallet.writeContract({ address: USDC, abi: erc20, functionName: 'approve', args: [CORE_DEPOSIT_WALLET, bal] });
    await pub.waitForTransactionReceipt({ hash: h });
    h = await deployerWallet.writeContract({ address: CORE_DEPOSIT_WALLET, abi: cdwAbi, functionName: 'deposit', args: [bal, SPOT_DEX] });
    const r = await pub.waitForTransactionReceipt({ hash: h });
    if (r.status !== 'success') throw new Error('the USDC deposit reverted');
    for (let i = 0; i < 40; i++) {
      if (await coreUserExists(deployer.address)) {
        setStep('core', 'done', 'HyperCore account open');
        log('HyperCore account open. Ready to deploy.', 'ok');
        return void (await refresh());
      }
      await sleep(3000);
    }
    log(
      `The deposit went through but HyperCore hasn't shown the account yet. Wait a minute and press Refresh, or send 2 USDC to ${deployer.address} from the Hyperliquid app (Send), then Refresh.`,
      'error',
    );
  } catch (e) {
    log(`Couldn’t open the HyperCore account: ${errText(e)}`, 'error');
  }
  await refresh();
}

// -------------------------------------------------------------- deploy plan

function linkVerifier(zk: Address, rel: Address): Hex {
  let code = ART.verifier.slice(2);
  const put = (offsets: number[], a: Address) => {
    for (const o of offsets) code = code.slice(0, o * 2) + a.slice(2).toLowerCase() + code.slice(o * 2 + 40);
  };
  put(ART.verifierLinks.zkTranscriptLib, zk);
  put(ART.verifierLinks.relationsLib, rel);
  if (code.includes('__$')) throw new Error('verifier bytecode still has an unlinked library');
  return `0x${code}`;
}

interface Tx {
  label: string;
  to?: Address;
  data: Hex;
  gas: bigint;
  value?: bigint;
  creates?: Address;
}

/** Every deployment transaction, by nonce. Contract addresses follow from the deployer's nonces, so
 *  the plan is fixed once the first nonce is known (and can be resumed after a reload). */
function plan(start: number, admin: Address, team: Address): { txs: Tx[]; at: Record<string, Address> } {
  const at = (i: number) => getContractAddress({ from: deployer.address, nonce: BigInt(start + i) });
  const a = {
    zk: at(0), rel: at(1), verifier: at(2), poseidon2: at(3), sponge: at(4), collector: at(5), impl: at(6), vault: at(7), perpFactory: at(12),
  };
  const init = encodeFunctionData({ abi: vaultAbi, functionName: 'initialize', args: [deployer.address, a.collector, HYPE_LARGE_EXIT, HYPE_CAP, SWAP_FEE_BPS] });
  const call = (label: string, data: Hex, gas: bigint): Tx => ({ label, to: a.vault, data, gas });
  // Gas limits: measured on a local chain-999 dry run, plus 30%.
  const txs: Tx[] = [
    { label: 'Proof library 1 (transcript)', data: ART.zkTranscriptLib, gas: 1_800_000n, creates: a.zk },
    { label: 'Proof library 2 (relations)', data: ART.relationsLib, gas: 2_400_000n, creates: a.rel },
    { label: 'UltraHonk proof verifier', data: linkVerifier(a.zk, a.rel), gas: 5_100_000n, creates: a.verifier },
    { label: 'Poseidon2 hasher', data: ART.poseidon2, gas: 3_300_000n, creates: a.poseidon2 },
    { label: 'Poseidon2 sponge', data: ART.sponge, gas: 3_400_000n, creates: a.sponge },
    {
      label: 'Fee collector',
      data: encodeDeployData({ abi: ctorAbi([{ type: 'address' }, { type: 'address' }, { type: 'address' }]), bytecode: ART.feeCollector, args: [admin, team, team] }),
      gas: 750_000n,
      creates: a.collector,
    },
    {
      label: 'Black Pool (implementation)',
      data: encodeDeployData({
        abi: ctorAbi([{ type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'string' }]),
        bytecode: ART.vault,
        args: [a.verifier, a.poseidon2, a.sponge, ENTRY_POINT, 'Lethe'],
      }),
      gas: 7_000_000n,
      creates: a.impl,
    },
    {
      label: 'Black Pool (proxy, initialized)',
      data: encodeDeployData({ abi: ctorAbi([{ type: 'address' }, { type: 'bytes' }]), bytecode: ART.proxy, args: [a.impl, init] }),
      gas: 2_700_000n,
      creates: a.vault,
    },
    call('List USDC (beta caps)', encodeFunctionData({ abi: vaultAbi, functionName: 'setToken', args: [USDC, true, USDC_LARGE_EXIT, USDC_CAP] }), 120_000n),
    call('Admin role → your wallet', encodeFunctionData({ abi: vaultAbi, functionName: 'grantRole', args: [DEFAULT_ADMIN_ROLE, admin] }), 90_000n),
    call('Upgrader role → your wallet', encodeFunctionData({ abi: vaultAbi, functionName: 'grantRole', args: [UPGRADER_ROLE, admin] }), 90_000n),
    call('Guardian role → your wallet', encodeFunctionData({ abi: vaultAbi, functionName: 'grantRole', args: [GUARDIAN_ROLE, admin] }), 90_000n),
    {
      label: 'Perps account factory',
      data: encodeDeployData({ abi: ctorAbi([{ type: 'address' }]), bytecode: ART.perpFactory, args: [USDC] }),
      gas: 1_600_000n,
      creates: a.perpFactory,
    },
  ];
  return { txs, at: a };
}

async function bigGasPrice(): Promise<bigint> {
  const p = BigInt((await pub.request({ method: 'eth_bigBlockGasPrice' as 'eth_gasPrice' })) as Hex);
  return p * 2n;
}

async function send(t: Tx, nonce: number, gasPrice: bigint): Promise<Hex> {
  // A contract creation has no `to`.
  return deployerWallet.sendTransaction({ ...(t.to ? { to: t.to } : {}), data: t.data, value: t.value ?? 0n, gas: t.gas, gasPrice, nonce, type: 'legacy' } as never);
}

async function waitMined(nonce: number, hash: Hex | undefined, label: string) {
  for (let i = 0; i < 120; i++) {
    const count = await pub.getTransactionCount({ address: deployer.address, blockTag: 'latest' });
    if (count > nonce) {
      if (hash) {
        const r = await pub.getTransactionReceipt({ hash });
        if (r.status !== 'success') throw new Error(`${label} reverted (tx ${hash})`);
      }
      return;
    }
    await sleep(5000);
  }
  throw new Error(`${label} wasn't included after 10 minutes. Big blocks may not be enabled for the deployer; press Deploy again to retry.`);
}

async function deploy() {
  const roles = readRoles();
  if (!roles) return;
  const btn = $('deploy') as HTMLButtonElement;
  btn.disabled = true;
  try {
    // Big blocks for the deployer (an L1 action signed by the page's key).
    setStep('big', 'busy');
    log('Switching the deployer to HyperEVM big blocks…');
    await evmUserModify({ transport: new HttpTransport(), wallet: deployer }, { usingBigBlocks: true });
    setStep('big', 'done', 'Big blocks on');

    if (saved.startNonce === undefined || saved.admin !== roles.admin || saved.team !== roles.team) {
      if (saved.startNonce !== undefined && (saved.admin !== roles.admin || saved.team !== roles.team)) {
        throw new Error('A deployment already started with other addresses. Keep the same admin and fee address to resume.');
      }
      saved = { ...saved, ...roles, startNonce: await pub.getTransactionCount({ address: deployer.address, blockTag: 'pending' }) };
      save(saved);
    }
    const { txs, at } = plan(saved.startNonce!, roles.admin, roles.team);
    const gasPrice = await bigGasPrice();
    const need = txs.reduce((s, t) => s + t.gas, 0n) * gasPrice;
    const have = await pub.getBalance({ address: deployer.address });
    if (have < need) throw new Error(`The deployer needs ${formatEther(need)} HYPE for gas and has ${formatEther(have)}. Fund it again.`);

    // Send what hasn't been sent yet, in nonce order, then wait for each in order.
    const pending = await pub.getTransactionCount({ address: deployer.address, blockTag: 'pending' });
    const hashes: (Hex | undefined)[] = [];
    for (let i = 0; i < txs.length; i++) {
      const n = saved.startNonce! + i;
      setStep(`t${i}`, 'busy');
      hashes[i] = n >= pending ? await send(txs[i], n, gasPrice) : undefined;
    }
    log('All deployment transactions sent. Big blocks come about once a minute; this takes a few minutes.');
    for (let i = 0; i < txs.length; i++) {
      await waitMined(saved.startNonce! + i, hashes[i], txs[i].label);
      const c = txs[i].creates;
      if (c) {
        const code = await pub.getCode({ address: c });
        if (!code || code.length <= 2) throw new Error(`${txs[i].label}: no code at ${c}`);
      }
      setStep(`t${i}`, 'done', c ?? 'done');
    }

    // Hand over: only after your wallet provably holds every role does the deployer renounce its own.
    const vault = at.vault;
    for (const role of [DEFAULT_ADMIN_ROLE, UPGRADER_ROLE, GUARDIAN_ROLE]) {
      if (!(await pub.readContract({ address: vault, abi: vaultAbi, functionName: 'hasRole', args: [role, roles.admin] }))) {
        throw new Error('Your wallet does not hold every role yet; the deployer keeps its roles. Press Deploy to retry.');
      }
    }
    if (!saved.renounced) {
      setStep('renounce', 'busy');
      log('Your wallet holds every role. The deployer is now giving up its own…');
      const start = await pub.getTransactionCount({ address: deployer.address, blockTag: 'pending' });
      const order = [GUARDIAN_ROLE, UPGRADER_ROLE, DEFAULT_ADMIN_ROLE];
      const hs: Hex[] = [];
      for (let i = 0; i < order.length; i++) {
        hs.push(await send({ label: 'renounce', to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: 'renounceRole', args: [order[i]] }), gas: 60_000n }, start + i, gasPrice));
      }
      for (let i = 0; i < hs.length; i++) await waitMined(start + i, hs[i], 'Renounce role');
      saved.renounced = true;
      save(saved);
    }
    for (const role of [DEFAULT_ADMIN_ROLE, UPGRADER_ROLE, GUARDIAN_ROLE]) {
      if (await pub.readContract({ address: vault, abi: vaultAbi, functionName: 'hasRole', args: [role, deployer.address] })) {
        throw new Error('The deployer still holds a role. Press Deploy to retry.');
      }
    }
    setStep('renounce', 'done', 'Only your wallet controls the pool');

    // Checks, then the deployment record.
    const [listed, impl, verifier] = await Promise.all([
      pub.readContract({ address: vault, abi: vaultAbi, functionName: 'tokens', args: [USDC] }),
      pub.readContract({ address: at.perpFactory, abi: factoryAbi, functionName: 'implementation' }),
      pub.readContract({ address: vault, abi: vaultAbi, functionName: 'verifier' }),
    ]);
    if (!listed[0] || getAddress(verifier) !== getAddress(at.verifier)) throw new Error('Post-deploy check failed (USDC listing or verifier).');
    const record = {
      chainId: CHAIN_ID,
      commit: ART.commit,
      vault,
      implementation: at.impl,
      verifier: at.verifier,
      verifierLibraries: { ZKTranscriptLib: at.zk, RelationsLib: at.rel },
      poseidon2: at.poseidon2,
      sponge: at.sponge,
      feeCollector: at.collector,
      entryPoint: ENTRY_POINT,
      usdc: USDC,
      coreDepositWallet: CORE_DEPOSIT_WALLET,
      perpFactory: at.perpFactory,
      perpAccountImplementation: impl,
      admin: roles.admin,
      team: roles.team,
      deployer: deployer.address,
    };
    $('record').textContent = JSON.stringify(record, null, 2);
    $('done').hidden = false;

    saved.done = true;
    saved.record = record;
    save(saved);
    showRelayer();
    await refund();
  } catch (e) {
    log(errText(e), 'error');
    btn.disabled = false;
  }
  await refresh().catch(() => undefined);
}

/** Sends the deployer's leftover HYPE back to your wallet. Runs after a deploy, and again from the
 *  button if it did not go through. */
async function refund() {
  const btn = $('refund') as HTMLButtonElement;
  btn.disabled = true;
  try {
    if (!user) throw new Error('Connect your wallet first.');
    const gasPrice = await bigGasPrice();
    const left = await pub.getBalance({ address: deployer.address });
    const fee = 21_000n * gasPrice;
    if (left > fee * 2n) {
      log('Deployed. Sending the deployer’s leftover HYPE back to your wallet…');
      const nonce = await pub.getTransactionCount({ address: deployer.address, blockTag: 'pending' });
      const h = await send({ label: 'refund', to: user, data: '0x', gas: 21_000n, value: left - fee }, nonce, gasPrice);
      const r = await pub.waitForTransactionReceipt({ hash: h, timeout: 600_000 });
      if (r.status !== 'success') throw new Error('the refund transaction reverted');
    }
    log('Deployed. Copy the record below and send it over so the app can be wired to it.', 'ok');
  } catch (e) {
    log(`Deployed. Copy the record below. Sending the leftover HYPE back did not go through (${errText(e)}). Press “Send leftover HYPE back” to try again.`, 'error');
    btn.hidden = false;
    btn.disabled = false;
  }
  await refresh().catch(() => undefined);
}

// ----------------------------------------------------------------- wire up

$('connect').addEventListener('click', () => connect().catch((e) => log(errText(e), 'error')));
$('fund').addEventListener('click', fund);
$('activate').addEventListener('click', activate);
$('deploy').addEventListener('click', deploy);
$('refresh').addEventListener('click', () => refresh().catch((e) => log(errText(e), 'error')));
$('refund').addEventListener('click', refund);
$('copy').addEventListener('click', () => navigator.clipboard.writeText($('record').textContent ?? ''));
$('commit').textContent = ART.commit;
const steps = plan(0, deployer.address, deployer.address).txs;
$('txs').innerHTML = steps
  .map((t, i) => `<li><span class="dot" id="d-t${i}"></span><span class="step-title">${t.label}</span><span class="addr" id="a-t${i}"></span></li>`)
  .join('');
function showRelayer() {
  $('relayer').hidden = false;
  $('relayer-addr').textContent = deployer.address;
}
$('show-key').addEventListener('click', () => {
  $('relayer-key').textContent = saved.deployerKey;
  $('relayer-key').hidden = false;
  ($('copy-key') as HTMLButtonElement).hidden = false;
  ($('show-key') as HTMLButtonElement).hidden = true;
});
$('copy-key').addEventListener('click', () => navigator.clipboard.writeText(saved.deployerKey));
if (saved.record) {
  $('record').textContent = JSON.stringify(saved.record, null, 2);
  $('done').hidden = false;
  ($('refund') as HTMLButtonElement).hidden = false;
  showRelayer();
}
refresh().catch(() => undefined);
