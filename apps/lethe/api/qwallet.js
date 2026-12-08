// Relayer for Lethe Wallet, the post-quantum wallet (a Vercel serverless function at /api/qwallet).
//
// It submits actions that the owner signed with ML-DSA-44 in their browser. The owner signs a fee in
// HYPE that the wallet pays to whoever submits the transaction, so the relayer is repaid on-chain and
// can never take more than was signed. Every action is simulated first: a bad signature, a too-small
// fee or a failing call is refused here, before the relayer pays any gas.
//
// POST body: { wallet, deploy?: { blob, pkHash, cosigner, index }, calls: [{ to, value, data }],
//              deadline, fee, pqSig, cosig }
// Replies:   { ok: true, hash } | { ok: false, needFee } | { ok: false, error }
//
// Env (set in the Vercel project, never in code):
//   RELAYER_PRIVATE_KEY  hot wallet with a little HYPE for gas (required; shared with /api/bundler)
//   QWALLET_FACTORY      LetheWalletFactory address (required)
//   QWALLET_VERIFIER     MLDSA44Verifier address (required)
//   RPC_URL              default https://rpc.elysium.kinetiq.xyz
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, http, isAddress, isHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { relayerKey } from './_key.js';

const RPC = process.env.RPC_URL || 'https://rpc.elysium.kinetiq.xyz';
const FACTORY = (process.env.QWALLET_FACTORY || '').toLowerCase();
const VERIFIER = (process.env.QWALLET_VERIFIER || '').toLowerCase();
const MAX_GAS = 15_000_000n;
const MAX_CALLS = 8;

const callTuple = { type: 'tuple[]', components: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }] };
const walletAbi = [
  { type: 'function', name: 'verifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  {
    type: 'function', name: 'execute', stateMutability: 'nonpayable', outputs: [{ type: 'bytes[]' }],
    inputs: [{ name: 'calls', ...callTuple }, { name: 'deadline', type: 'uint256' }, { name: 'fee', type: 'uint256' }, { name: 'pqSig', type: 'bytes' }, { name: 'cosig', type: 'bytes' }],
  },
];
const factoryAbi = [
  { type: 'function', name: 'walletAddress', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'blobAddress', stateMutability: 'view', inputs: [{ type: 'bytes' }], outputs: [{ type: 'address' }] },
  {
    type: 'function', name: 'createAndExecute', stateMutability: 'nonpayable', outputs: [{ type: 'address' }],
    inputs: [
      { name: 'blob', type: 'bytes' }, { name: 'pkHash', type: 'bytes32' }, { name: 'cosigner', type: 'address' }, { name: 'index', type: 'uint256' },
      { name: 'calls', ...callTuple }, { name: 'deadline', type: 'uint256' }, { name: 'fee', type: 'uint256' }, { name: 'pqSig', type: 'bytes' }, { name: 'cosig', type: 'bytes' },
    ],
  },
];

const uint = (x, what) => {
  if (typeof x !== 'string' || !/^\d{1,78}$/.test(x)) throw new Error(`bad ${what}`);
  return BigInt(x);
};
const hex = (x, what, bytes) => {
  if (!isHex(x) || x.length % 2) throw new Error(`bad ${what}`);
  if (bytes !== undefined && (x.length - 2) / 2 !== bytes) throw new Error(`bad ${what} length`);
  return x;
};
const addr = (x, what) => {
  if (!isAddress(x)) throw new Error(`bad ${what}`);
  return x;
};

function parse(body) {
  const calls = body.calls;
  if (!Array.isArray(calls) || calls.length === 0 || calls.length > MAX_CALLS) throw new Error('bad calls');
  const parsed = {
    wallet: addr(body.wallet, 'wallet'),
    calls: calls.map((c) => ({ to: addr(c.to, 'call target'), value: uint(c.value, 'call value'), data: hex(c.data, 'call data') })),
    deadline: uint(body.deadline, 'deadline'),
    fee: uint(body.fee, 'fee'),
    pqSig: hex(body.pqSig, 'signature', 2420),
    cosig: hex(body.cosig ?? '0x', 'cosignature'),
  };
  if (body.deploy) {
    parsed.deploy = {
      blob: hex(body.deploy.blob, 'key blob', 20545),
      pkHash: hex(body.deploy.pkHash, 'key hash', 32),
      cosigner: addr(body.deploy.cosigner, 'cosigner'),
      index: uint(body.deploy.index, 'index'),
    };
  }
  return parsed;
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  const reply = (body) => res.status(200).send(JSON.stringify(body));
  if (req.method !== 'POST') return res.status(405).send(JSON.stringify({ ok: false, error: 'POST only' }));
  try {
    const key = relayerKey('RELAYER_PRIVATE_KEY');
    if (!key || !FACTORY || !VERIFIER) throw new Error('Lethe Wallet is not switched on for this site yet.');
    const a = parse(typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {});
    if (a.deadline < BigInt(Math.floor(Date.now() / 1000)) + 60n) throw new Error('This signature has expired. Try again.');

    const publicClient = createPublicClient({ transport: http(RPC) });
    const account = privateKeyToAccount(key);

    // Only relay Lethe Wallets: either one the factory is about to create at this exact address,
    // or a deployed wallet bound to our verifier.
    let to;
    let data;
    if (a.deploy) {
      const blob = await publicClient.readContract({ address: FACTORY, abi: factoryAbi, functionName: 'blobAddress', args: [a.deploy.blob] });
      const predicted = await publicClient.readContract({
        address: FACTORY, abi: factoryAbi, functionName: 'walletAddress', args: [blob, a.deploy.pkHash, a.deploy.cosigner, a.deploy.index],
      });
      if (predicted.toLowerCase() !== a.wallet.toLowerCase()) throw new Error('wallet address does not match its key');
      to = FACTORY;
      data = encodeFunctionData({
        abi: factoryAbi, functionName: 'createAndExecute',
        args: [a.deploy.blob, a.deploy.pkHash, a.deploy.cosigner, a.deploy.index, a.calls, a.deadline, a.fee, a.pqSig, a.cosig],
      });
    } else {
      const v = await publicClient.readContract({ address: a.wallet, abi: walletAbi, functionName: 'verifier' }).catch(() => '0x');
      if (String(v).toLowerCase() !== VERIFIER) throw new Error('not a Lethe Wallet');
      to = a.wallet;
      data = encodeFunctionData({ abi: walletAbi, functionName: 'execute', args: [a.calls, a.deadline, a.fee, a.pqSig, a.cosig] });
    }

    // Simulate and price it. A bad signature or failing call makes the estimate revert: nothing is sent.
    const gas = await publicClient.estimateGas({ account, to, data });
    if (gas > MAX_GAS) throw new Error('This transaction needs too much gas.');
    const gasPrice = await publicClient.getGasPrice();
    const cost = gas * gasPrice;
    const needFee = (cost * 13n) / 10n + 1n; // 30% margin for price moves between quote and inclusion
    if (a.fee < (cost * 11n) / 10n) return reply({ ok: false, needFee: needFee.toString() });

    const chainId = await publicClient.getChainId();
    const chain = defineChain({ id: chainId, name: 'chain', nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
    const walletClient = createWalletClient({ account, chain, transport: http(RPC) });
    const hash = await walletClient.sendTransaction({ to, data, gas: (gas * 12n) / 10n, gasPrice: (gasPrice * 11n) / 10n });
    console.log(JSON.stringify({ lethe: 'qwallet', deploy: !!a.deploy, gas: gas.toString(), hash }));
    return reply({ ok: true, hash });
  } catch (e) {
    const message = ((e && (e.shortMessage || e.message)) || String(e)).split('\n')[0];
    const known = {
      '0x5cd5d233': 'The signature was not accepted.',
      '0xb6b1827d': 'The second (ECDSA) signature was not accepted.',
      '0x203d82d8': 'This signature has expired. Try again.',
      '0x5c0dee5d': 'The transfer itself failed. Check the amount and the token balance.',
      '0x0d1ac02a': 'The wallet cannot pay the network fee. Add a little HYPE.',
      '0x2e30a211': 'The key data is invalid.',
    };
    const sel = Object.keys(known).find((k) => message.includes(k));
    const friendly = sel ? known[sel] : /insufficient funds|exceeds balance/i.test(message) ? 'Not enough balance for this send plus the network fee.' : message;
    console.log(JSON.stringify({ lethe: 'qwallet', error: friendly.replace(/0x[0-9a-fA-F]{6,}/g, '0x…').slice(0, 300) }));
    return reply({ ok: false, error: friendly });
  }
}
