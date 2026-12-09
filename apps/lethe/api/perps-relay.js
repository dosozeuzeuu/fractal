// Relays signed batches for Lethe perp accounts on HyperEVM, at /api/perps-relay.
//
// A perp account (contracts/src/perps/LethePerpAccount.sol) runs a batch of calls signed by its
// one-time owner key and pays the submitter a USDC fee from its own balance. This endpoint submits
// those batches from the relayer key, so the user's wallet never touches the account. It only relays
// for accounts of Lethe's factory, simulates first (a failing batch costs nothing) and checks the fee.
//
// The first batch of an account may ask the relayer to front a little native HYPE (`value`): the
// account forwards it to HyperCore spot, where HyperCore takes the gas of later USDC withdrawals to
// HyperEVM. The batch's USDC fee repays it.
//
// One batch may go without a fee: moving the account's USDC from HyperCore spot to HyperEVM when
// the account has less than MIN_FEE on HyperEVM to pay with (the money only arrives after the batch).
// The relayer checks on Hyperliquid that the spot balance covers the transfer and its fees, so a
// free batch is not one HyperCore would drop, and once it lands the account pays for the next one.
//
// POST { account, owner?, calls: [{ to, value, data }], deadline, fee, signature, value? }
//   owner given  -> factory.createAndExecute(owner, …)  (account must be accountAddress(owner), not yet created)
//   owner absent -> account.execute(…)                  (account must be one of the factory's)
// → { transactionHash, pending }
//
// Env: RELAYER_PRIVATE_KEY_HYPEREVM (the same relayer as /api/bundler-hyperevm), HYPEREVM_RPC_URL.
import { createPublicClient, createWalletClient, decodeAbiParameters, decodeFunctionData, defineChain, getAddress, isAddress, isHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { relayerKey } from './_key.js';
import { hyperevmTransport, RPC_URLS } from './_hyperevm.js';

// contracts/deployments/999.json (the env override is for the local integration test only)
const FACTORY = getAddress(process.env.HYPEREVM_PERP_FACTORY || '0x832Bd6b9766560E28F9C7c777a72De77Ac18e294');
const MIN_FEE = 50_000n; // 0.05 USDC per batch
const MIN_FEE_WITH_HYPE = 100_000n; // 0.10 USDC when the relayer fronts HYPE
const MAX_VALUE = 500_000_000_000_000n; // 0.0005 HYPE
const MAX_CALLS = 8;
const USDC = getAddress(process.env.HYPEREVM_PERP_USDC || '0xb88339CB7199b77E23DB6E890353E22632Ba630f');
const CORE_WRITER = '0x3333333333333333333333333333333333333333';
const USDC_SYSTEM = '0x2000000000000000000000000000000000000000';
const SPOT_DEX = 0xffffffff;
const HL_INFO = 'https://api.hyperliquid.xyz/info';
const ACTIVATION_FEE = 1; // USDC, Hyperliquid's one-time fee on a new account's first transfer out
const BRIDGE_MARGIN = 0.01; // USDC, above Hyperliquid's ~0.001 bridge fee
const OUTBOUND = new Set(['send', 'spotTransfer', 'withdraw', 'internalTransfer', 'subAccountTransfer']);
const coreWriterAbi = [{ type: 'function', name: 'sendRawAction', stateMutability: 'nonpayable', inputs: [{ name: 'data', type: 'bytes' }], outputs: [] }];
const erc20Abi = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }];

/** The USDC amount (HyperCore units, 8 decimals) when `call` is a sendAsset of spot USDC to HyperEVM, else null. */
export function usdcToEvmAmount(call) {
  if (call.to.toLowerCase() !== CORE_WRITER || call.value !== 0n) return null;
  try {
    const { args } = decodeFunctionData({ abi: coreWriterAbi, data: call.data });
    const raw = args[0];
    if (raw.length < 10 || raw.slice(0, 10).toLowerCase() !== '0x0100000d') return null; // version 1, action 13 (sendAsset)
    const [dest, sub, srcDex, dstDex, token, amount] = decodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint32' }, { type: 'uint32' }, { type: 'uint64' }, { type: 'uint64' }], `0x${raw.slice(10)}`);
    if (dest.toLowerCase() !== USDC_SYSTEM || BigInt(sub) !== 0n || srcDex !== SPOT_DEX || dstDex !== SPOT_DEX || token !== 0n) return null;
    return amount;
  } catch { return null; }
}

async function hlInfo(body) {
  const r = await fetch(HL_INFO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Hyperliquid API: HTTP ${r.status}`);
  return r.json();
}

/** Whether a fee-free bridge-out batch is allowed: see the note at the top. Throws with the reason when not. */
async function checkFreeBridgeOut(publicClient, account, amount) {
  if (amount < 100_000_000n) throw new Error('fee too low (a free transfer to HyperEVM must be at least 1 USDC)');
  const evm = await publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [account] });
  if (evm >= MIN_FEE) throw new Error('fee too low (the account can pay the fee on HyperEVM)');
  const [spot, ledger] = await Promise.all([
    hlInfo({ type: 'spotClearinghouseState', user: account }),
    hlInfo({ type: 'userNonFundingLedgerUpdates', user: account, startTime: 0 }).catch(() => []),
  ]);
  const usdc = Number(spot?.balances?.find((x) => x.coin === 'USDC')?.total ?? 0);
  const activated = Array.isArray(ledger) && ledger.some((x) => OUTBOUND.has(x?.delta?.type) && String(x?.delta?.user).toLowerCase() === account.toLowerCase());
  const needed = Number(amount) / 1e8 + BRIDGE_MARGIN + (activated ? 0 : ACTIVATION_FEE);
  if (usdc + 1e-9 < needed) throw new Error(`Hyperliquid would drop this transfer: the account's spot balance (${usdc} USDC) doesn't cover it and its fees (${needed.toFixed(3)} USDC)`);
}
const hyperevm = defineChain({ id: 999, name: 'HyperEVM', nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: RPC_URLS } } });

const callTuple = { type: 'tuple[]', components: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }] };
const factoryAbi = [
  { type: 'function', name: 'accountAddress', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'createAndExecute', stateMutability: 'payable', inputs: [{ name: 'owner', type: 'address' }, { name: 'calls', ...callTuple }, { name: 'deadline', type: 'uint256' }, { name: 'fee', type: 'uint256' }, { name: 'signature', type: 'bytes' }], outputs: [{ type: 'address' }] },
];
const accountAbi = [
  { type: 'function', name: 'factory', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'execute', stateMutability: 'payable', inputs: [{ name: 'calls', ...callTuple }, { name: 'deadline', type: 'uint256' }, { name: 'fee', type: 'uint256' }, { name: 'signature', type: 'bytes' }], outputs: [] },
  { type: 'error', name: 'CallFailed', inputs: [{ name: 'index', type: 'uint256' }, { name: 'reason', type: 'bytes' }] },
  { type: 'error', name: 'BadSignature', inputs: [] },
  { type: 'error', name: 'Expired', inputs: [] },
];

const uint = (x, what) => {
  if (typeof x !== 'string' || !/^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/.test(x)) throw new Error(`bad ${what}`);
  return BigInt(x);
};

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).send(JSON.stringify({ error: 'POST only' }));
  const fail = (m) => res.status(200).send(JSON.stringify({ error: m }));
  try {
    const key = relayerKey('RELAYER_PRIVATE_KEY_HYPEREVM');
    if (!key) return fail('perps are not switched on yet (no relayer key)');
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    if (!isAddress(b.account)) throw new Error('bad account');
    if (!Array.isArray(b.calls) || b.calls.length === 0 || b.calls.length > MAX_CALLS) throw new Error('bad calls');
    const calls = b.calls.map((c) => {
      if (!isAddress(c.to) || !isHex(c.data)) throw new Error('bad call');
      return { to: getAddress(c.to), value: uint(c.value ?? '0', 'call value'), data: c.data };
    });
    const deadline = uint(b.deadline, 'deadline');
    const fee = uint(b.fee, 'fee');
    const value = uint(b.value ?? '0', 'value');
    if (!isHex(b.signature) || b.signature.length !== 132) throw new Error('bad signature');
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (deadline < now + 60n || deadline > now + 3600n) throw new Error('deadline must be 1–60 minutes ahead');
    if (value > MAX_VALUE) throw new Error('too much HYPE asked of the relayer');
    const bridgeOut = !b.owner && value === 0n && calls.length === 1 ? usdcToEvmAmount(calls[0]) : null;
    const freeBridgeOut = fee === 0n && bridgeOut !== null;
    if (!freeBridgeOut && fee < (value > 0n ? MIN_FEE_WITH_HYPE : MIN_FEE)) throw new Error('fee too low');
    if (value > 0n && !b.owner) throw new Error('the relayer fronts HYPE only for a new account');

    const publicClient = createPublicClient({ chain: hyperevm, transport: hyperevmTransport() });
    const account = getAddress(b.account);
    let tx;
    if (b.owner) {
      if (!isAddress(b.owner)) throw new Error('bad owner');
      const expected = await publicClient.readContract({ address: FACTORY, abi: factoryAbi, functionName: 'accountAddress', args: [b.owner] });
      if (getAddress(expected) !== account) throw new Error('account is not the factory address of this owner');
      if ((await publicClient.getCode({ address: account }))?.length > 2) throw new Error('account already exists: send it without owner');
      tx = { address: FACTORY, abi: factoryAbi, functionName: 'createAndExecute', args: [getAddress(b.owner), calls, deadline, fee, b.signature], value };
    } else {
      const code = await publicClient.getCode({ address: account });
      if (!code || code.length <= 2) throw new Error('account does not exist yet');
      const factory = await publicClient.readContract({ address: account, abi: accountAbi, functionName: 'factory' }).catch(() => null);
      if (!factory || getAddress(factory) !== FACTORY) throw new Error('not a Lethe perp account');
      if (freeBridgeOut) await checkFreeBridgeOut(publicClient, account, bridgeOut);
      tx = { address: account, abi: accountAbi, functionName: 'execute', args: [calls, deadline, fee, b.signature] };
    }

    const relayer = privateKeyToAccount(key);
    const wallet = createWalletClient({ account: relayer, chain: hyperevm, transport: hyperevmTransport() });
    const { request } = await publicClient.simulateContract({ account: relayer, ...tx });
    const estimate = await publicClient.estimateContractGas({ account: relayer, ...tx });
    const gas = (estimate * 13n) / 10n + 50_000n;
    if (gas > 2_800_000n) throw new Error('batch too large');
    // The relayer is in big-block mode: its transactions go in big blocks, priced at eth_bigBlockGasPrice.
    const gasPrice = BigInt(await publicClient.request({ method: 'eth_bigBlockGasPrice' })) * 2n;
    const hash = await wallet.writeContract({ ...request, gas, gasPrice, type: 'legacy' });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 40_000 }).catch(() => null);
    if (receipt && receipt.status !== 'success') throw new Error(`batch reverted (${hash})`);
    console.log(JSON.stringify({ lethe: 'perps-relay', create: Boolean(b.owner), calls: calls.length, free: freeBridgeOut, pending: !receipt }));
    return res.status(200).send(JSON.stringify({ transactionHash: hash, pending: !receipt }));
  } catch (e) {
    const message = ((e && (e.shortMessage || e.message)) || String(e)).split('\n')[0];
    console.log(JSON.stringify({ lethe: 'perps-relay', error: message.replace(/0x[0-9a-fA-F]{6,}/g, '0x…').slice(0, 300) }));
    return fail(message);
  }
}
