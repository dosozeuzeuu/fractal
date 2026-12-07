// Lethe's ERC-4337 bundler for the Black Pool on HyperEVM (chain 999), at /api/bundler-hyperevm.
//
// Same job as api/bundler.js (Elysium): accept user operations for the Lethe vault only, simulate
// EntryPoint.handleOps first so a bad operation costs nothing, then submit it from the relayer key. The
// vault repays the gas from the user's private HYPE through the EntryPoint, so no user address appears
// on-chain.
//
// HyperEVM differences:
//  - A private transaction uses ~6M gas and HyperEVM's normal blocks hold 3M, so the relayer's address
//    must be in big-block mode (30M gas, about one block a minute). The deploy page's deployer already
//    is: reuse its key here (the deploy page shows it once deployment is done).
//  - Big blocks are priced at eth_bigBlockGasPrice and take legacy transactions; the relayer pays the
//    operation's own price, which the EntryPoint repays.
//  - A big block can take a minute, longer than this function should wait, so it returns once the
//    transaction is sent (with its hash) and the app waits for the receipt itself.
//
// Env (Vercel project settings, never in code):
//   RELAYER_PRIVATE_KEY_HYPEREVM  big-block-enabled key with a little HYPE on HyperEVM (required)
//   HYPEREVM_RPC_URL              default https://rpc.hyperliquid.xyz/evm
//
// GET returns the relayer's address and HYPE balance (no secrets), to fund and check it.
import { createPublicClient, createWalletClient, defineChain, http, isAddress, isHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const RPC = process.env.HYPEREVM_RPC_URL || 'https://rpc.hyperliquid.xyz/evm';
const ENTRY_POINT = '0x4337084d9e255ff0702461cf8895ce9e3b5ff108';
// contracts/deployments/999.json (HYPEREVM_VAULT only for the local integration test)
const VAULT = (process.env.HYPEREVM_VAULT || '0xaf03156847be838b3f8bf56c21f4723a89c8385b').toLowerCase();
const hyperevm = defineChain({ id: 999, name: 'HyperEVM', nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });

const userOpComponents = [
  { name: 'sender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'initCode', type: 'bytes' },
  { name: 'callData', type: 'bytes' }, { name: 'accountGasLimits', type: 'bytes32' },
  { name: 'preVerificationGas', type: 'uint256' }, { name: 'gasFees', type: 'bytes32' },
  { name: 'paymasterAndData', type: 'bytes' }, { name: 'signature', type: 'bytes' },
];
const entryPointAbi = [
  { type: 'error', name: 'FailedOp', inputs: [{ name: 'opIndex', type: 'uint256' }, { name: 'reason', type: 'string' }] },
  { type: 'error', name: 'FailedOpWithRevert', inputs: [{ name: 'opIndex', type: 'uint256' }, { name: 'reason', type: 'string' }, { name: 'inner', type: 'bytes' }] },
  { type: 'function', name: 'handleOps', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'ops', type: 'tuple[]', components: userOpComponents }, { name: 'beneficiary', type: 'address' }] },
  { type: 'function', name: 'getUserOpHash', stateMutability: 'view', outputs: [{ type: 'bytes32' }], inputs: [{ name: 'op', type: 'tuple', components: userOpComponents }] },
];

const pack128 = (hi, lo) => `0x${hi.toString(16).padStart(32, '0')}${lo.toString(16).padStart(32, '0')}`;
const big = (x) => {
  if (typeof x !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(x)) throw new Error('bad quantity');
  return BigInt(x);
};

function packed(op) {
  if (!isAddress(op.sender) || op.sender.toLowerCase() !== VAULT) throw new Error('this bundler only relays the Lethe vault');
  if (op.factory || op.paymaster) throw new Error('no factory or paymaster');
  if (!isHex(op.callData) || !isHex(op.signature)) throw new Error('bad callData or signature');
  const verificationGasLimit = big(op.verificationGasLimit);
  const callGasLimit = big(op.callGasLimit);
  const preVerificationGas = big(op.preVerificationGas);
  const maxFeePerGas = big(op.maxFeePerGas);
  const maxPriorityFeePerGas = big(op.maxPriorityFeePerGas);
  if (verificationGasLimit > 12_000_000n || callGasLimit > 3_000_000n || preVerificationGas > 1_000_000n) throw new Error('gas limits too high');
  return {
    op: {
      sender: op.sender, nonce: big(op.nonce), initCode: '0x', callData: op.callData,
      accountGasLimits: pack128(verificationGasLimit, callGasLimit), preVerificationGas,
      gasFees: pack128(maxPriorityFeePerGas, maxFeePerGas), paymasterAndData: '0x', signature: op.signature,
    },
    gas: verificationGasLimit + callGasLimit + preVerificationGas + 300_000n,
    maxFeePerGas,
    maxPriorityFeePerGas,
  };
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.RELAYER_PRIVATE_KEY_HYPEREVM;
  const publicClient = createPublicClient({ chain: hyperevm, transport: http(RPC, { retryCount: 4, retryDelay: 500 }) });

  if (req.method === 'GET') {
    if (!key) return res.status(200).send(JSON.stringify({ ready: false, reason: 'RELAYER_PRIVATE_KEY_HYPEREVM is not set' }));
    const address = privateKeyToAccount(key).address;
    const balance = await publicClient.getBalance({ address }).catch(() => null);
    return res.status(200).send(JSON.stringify({ ready: balance !== null && balance > 0n, relayer: address, hype: balance === null ? null : Number(balance) / 1e18 }));
  }

  const reply = (id, body) => res.status(200).send(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
  if (req.method !== 'POST') return res.status(405).send(JSON.stringify({ error: 'POST only' }));
  const { id = 1, method, params = [] } = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
  console.log(JSON.stringify({ lethe: 'bundler-hyperevm', method }));
  try {
    if (!key) throw new Error('private transactions on HyperEVM are not switched on yet (no relayer key)');
    if (method === 'eth_chainId') return reply(id, { result: '0x3e7' });
    if (method === 'eth_supportedEntryPoints') return reply(id, { result: [ENTRY_POINT] });
    if (method !== 'eth_sendUserOperation') throw new Error(`unsupported method ${method}`);
    if (String(params[1] || '').toLowerCase() !== ENTRY_POINT) throw new Error('unsupported EntryPoint');

    const p = packed(params[0] || {});
    const bigPrice = BigInt(await publicClient.request({ method: 'eth_bigBlockGasPrice' }));
    // The relayer pays the operation's price; the EntryPoint repays min(maxFee, tip + basefee).
    if (p.maxFeePerGas < bigPrice) throw new Error('gas price below the current big-block price; try again');
    if (p.maxFeePerGas > bigPrice * 10n) throw new Error('gas price too high');
    if (p.maxPriorityFeePerGas + bigPrice < p.maxFeePerGas) throw new Error('priority fee too low for big blocks');

    const account = privateKeyToAccount(key);
    const wallet = createWalletClient({ account, chain: hyperevm, transport: http(RPC, { retryCount: 2, retryDelay: 500 }) });
    await publicClient.simulateContract({ account, address: ENTRY_POINT, abi: entryPointAbi, functionName: 'handleOps', args: [[p.op], account.address], gas: p.gas });
    const userOpHash = await publicClient.readContract({ address: ENTRY_POINT, abi: entryPointAbi, functionName: 'getUserOpHash', args: [p.op] });
    const hash = await wallet.writeContract({
      address: ENTRY_POINT, abi: entryPointAbi, functionName: 'handleOps', args: [[p.op], account.address],
      gas: p.gas, gasPrice: p.maxFeePerGas, type: 'legacy',
    });
    // Wait a little (a big block may already be due); otherwise the app waits for the receipt.
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 40_000 }).catch(() => null);
    if (receipt && receipt.status !== 'success') throw new Error(`handleOps reverted (${hash})`);
    return reply(id, { result: userOpHash, transactionHash: hash, pending: !receipt });
  } catch (e) {
    // A FailedOp from the EntryPoint carries the reason ("AA23 reverted", …): pass it on.
    const failed = e?.cause?.data?.errorName?.startsWith('FailedOp') ? `${e.cause.data.args[1]}` : '';
    const message = failed ? `operation refused by the EntryPoint: ${failed}` : (e && (e.shortMessage || e.message)) || String(e);
    console.log(JSON.stringify({ lethe: 'bundler-hyperevm', method, error: message.split('\n')[0].replace(/0x[0-9a-fA-F]{6,}/g, '0x…').slice(0, 300) }));
    return reply(id, { error: { code: -32500, message: message.split('\n')[0] } });
  }
}
