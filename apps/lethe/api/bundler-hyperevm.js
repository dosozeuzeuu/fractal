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
//   HYPEREVM_RPC_URL              optional private RPC, tried first (see api/_hyperevm.js)
//
// GET returns the relayer's address and HYPE balance (no secrets), to fund and check it.
import { createPublicClient, createWalletClient, decodeAbiParameters, defineChain, encodeAbiParameters, isAddress, isHex, keccak256 } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { relayerKey } from './_key.js';
import { hyperevmTransport, RPC_URLS } from './_hyperevm.js';

const ENTRY_POINT = '0x4337084d9e255ff0702461cf8895ce9e3b5ff108';
// contracts/deployments/999.json (HYPEREVM_VAULT only for the local integration test)
const VAULT = (process.env.HYPEREVM_VAULT || '0xaf03156847be838b3f8bf56c21f4723a89c8385b').toLowerCase();
const hyperevm = defineChain({ id: 999, name: 'HyperEVM', nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: RPC_URLS } } });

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

// --- diagnosis of a refused proof ------------------------------------------------------------------
// The vault returns "signature failed" without paying the prefund when the proof does not verify, so
// the EntryPoint reports AA21. Recompute the public inputs exactly as PrivateVault._publicInputs does
// and ask the verifier directly, so the log (and the user) learn what failed. Logs carry indices and
// booleans only.
const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const EXT = { type: 'tuple', components: [
  { name: 'recipient', type: 'address' }, { name: 'caller', type: 'address' }, { name: 'data', type: 'bytes' },
  { name: 'swapTokenOut', type: 'address' }, { name: 'swapMinOut', type: 'uint256' }, { name: 'swapAdapter', type: 'address' },
  { name: 'swapData', type: 'bytes' }, { name: 'ciphertext0', type: 'bytes' }, { name: 'ciphertext1', type: 'bytes' },
  { name: 'ciphertext2', type: 'bytes' }, { name: 'ciphertextSwap', type: 'bytes' }] };
const TX = { type: 'tuple', components: [
  { name: 'root', type: 'uint256' }, { name: 'nullifiers', type: 'uint256[3]' }, { name: 'commitments', type: 'uint256[3]' },
  { name: 'token', type: 'address' }, { name: 'exitAmount', type: 'uint256' }, { name: 'swapAmount', type: 'uint256' },
  { name: 'swapOutStub', type: 'uint256' }, { name: 'gasFee', type: 'uint256' }, { name: 'ext', ...EXT }] };
const vaultAbi = [
  { type: 'function', name: 'domainSeparator', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'verifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'FIELD', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
];
const verifierAbi = [{ type: 'function', name: 'verify', stateMutability: 'view', inputs: [{ type: 'bytes' }, { type: 'bytes32[]' }], outputs: [{ type: 'bool' }] }];
const b32 = (x) => `0x${BigInt(x).toString(16).padStart(64, '0')}`;
async function diagnose(publicClient, op, clientInputs, client = {}) {
  const [t, proof] = decodeAbiParameters([TX, { type: 'bytes' }], op.signature);
  const domain = BigInt(await publicClient.readContract({ address: VAULT, abi: vaultAbi, functionName: 'domainSeparator' }));
  const verifier = await publicClient.readContract({ address: VAULT, abi: vaultAbi, functionName: 'verifier' });
  // The vault reduces with its own FIELD constant (NoteTree.FIELD), which the SDK matches.
  const vaultField = await publicClient.readContract({ address: VAULT, abi: vaultAbi, functionName: 'FIELD' }).catch(() => FIELD);
  const ext = BigInt(keccak256(encodeAbiParameters([EXT], [t.ext]))) % vaultField;
  const inputs = [t.root, ...t.nullifiers, ...t.commitments, BigInt(t.token), t.exitAmount, t.swapAmount, t.swapOutStub, t.gasFee, ext, domain >> 128n, domain & ((1n << 128n) - 1n)].map(b32);
  const chainOk = await publicClient.readContract({ address: verifier, abi: verifierAbi, functionName: 'verify', args: [proof, inputs] }).catch((e) => `reverted: ${(e.shortMessage || e.message || '').split('\n')[0].slice(0, 80)}`);
  const out = { proofBytes: (proof.length - 2) / 2, verifiesWithChainInputs: chainOk };
  if (Array.isArray(clientInputs) && clientInputs.length === inputs.length) {
    out.mismatchedInputs = inputs.map((x, i) => (BigInt(x) === BigInt(clientInputs[i]) ? -1 : i)).filter((i) => i >= 0);
    out.verifiesWithClientInputs = await publicClient.readContract({ address: verifier, abi: verifierAbi, functionName: 'verify', args: [proof, clientInputs.map(b32)] }).catch(() => 'reverted');
  }
  // Which detail of the transaction differs between what the app hashed and what arrived.
  out.edh = { packed: b32(ext), client: client.edh, clientPacked: client.edhPacked, proven: Array.isArray(clientInputs) ? clientInputs[12] : undefined };
  if (client.ext && typeof client.ext === 'object') {
    const norm = (v) => (typeof v === 'bigint' ? v.toString() : String(v).toLowerCase());
    out.extDiff = Object.keys(t.ext).filter((k) => norm(t.ext[k]) !== norm(client.ext[k])).map((k) => ({
      field: k, packed: `${String(t.ext[k]).length}:${String(t.ext[k]).slice(0, 18)}`, client: `${String(client.ext[k]).length}:${String(client.ext[k]).slice(0, 18)}`,
    }));
    out.extKeysClient = Object.keys(client.ext).join(',');
  }
  return out;
}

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
  if (verificationGasLimit > 28_600_000n || callGasLimit > 3_000_000n || preVerificationGas > 1_000_000n) throw new Error('gas limits too high');
  return {
    op: {
      sender: op.sender, nonce: big(op.nonce), initCode: '0x', callData: op.callData,
      accountGasLimits: pack128(verificationGasLimit, callGasLimit), preVerificationGas,
      gasFees: pack128(maxPriorityFeePerGas, maxFeePerGas), paymasterAndData: '0x', signature: op.signature,
    },
    // HyperEVM big blocks hold 30M gas; a proof check alone takes 25.4M there.
    gas: [verificationGasLimit + callGasLimit + preVerificationGas + 600_000n, 29_900_000n].reduce((a, b) => (a < b ? a : b)),
    maxFeePerGas,
    maxPriorityFeePerGas,
  };
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  let key = null, keyError = null;
  try { key = relayerKey('RELAYER_PRIVATE_KEY_HYPEREVM'); } catch (e) { keyError = e.message; }
  const publicClient = createPublicClient({ chain: hyperevm, transport: hyperevmTransport() });

  if (req.method === 'GET') {
    if (!key) return res.status(200).send(JSON.stringify({ ready: false, reason: keyError || 'RELAYER_PRIVATE_KEY_HYPEREVM is not set' }));
    const address = privateKeyToAccount(key).address;
    const balance = await publicClient.getBalance({ address }).catch(() => null);
    return res.status(200).send(JSON.stringify({ ready: balance !== null && balance > 0n, relayer: address, hype: balance === null ? null : Number(balance) / 1e18 }));
  }

  const reply = (id, body) => res.status(200).send(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
  if (req.method !== 'POST') return res.status(405).send(JSON.stringify({ error: 'POST only' }));
  const { id = 1, method, params = [] } = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
  console.log(JSON.stringify({ lethe: 'bundler-hyperevm', method }));
  try {
    if (keyError) throw new Error(keyError);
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
    const wallet = createWalletClient({ account, chain: hyperevm, transport: hyperevmTransport() });
    try {
      await publicClient.simulateContract({ account, address: ENTRY_POINT, abi: entryPointAbi, functionName: 'handleOps', args: [[p.op], account.address], gas: p.gas });
    } catch (e) {
      const reason = e?.cause?.data?.errorName?.startsWith('FailedOp') ? String(e.cause.data.args[1]) : '';
      if (/^AA2[14]/.test(reason)) {
        const d = await diagnose(publicClient, p.op, params[2]?.publicInputs, params[2] || {}).catch((x) => ({ diagnoseFailed: String(x?.message || x).slice(0, 120) }));
        console.log(JSON.stringify({ lethe: 'bundler-hyperevm', diagnosis: d }));
        if (d.verifiesWithChainInputs !== true && !d.diagnoseFailed) throw new Error('the proof did not verify on-chain, so nothing was sent and no gas was spent. Reload the page and try again');
        if (d.verifiesWithChainInputs === true) throw new Error(`the proof is valid but the vault ran out of gas checking it (verification gas limit ${BigInt(p.op.accountGasLimits.slice(0, 34))}); nothing was sent and no gas was spent. Reload the page and try again`);
      }
      throw e;
    }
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
