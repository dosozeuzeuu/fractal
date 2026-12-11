// Lethe's private USDC bridge over Across (HyperEVM).
//
// GET  /api/across?op=routes                     chains USDC can come from and go to (6-decimal USDC only)
// GET  /api/across?op=quote&dir=in|out&chain=N&amount=units[&recipient=0x..][&message=0x..]
//      Across's suggested fees for that route, from this server: the app pages are cross-origin
//      isolated, so the browser cannot call Across directly.
// POST /api/across { op: "forward", chain, recipient, maxFeeBps }
//      After a private withdrawal paid USDC to the destination's AcrossExitForwarder, deposits it
//      into Across with a fresh quote, sent by the HyperEVM relayer (it costs well under a cent). The
//      contract only lets the money go to the fixed recipient, for at least (1 - maxFeeBps) of it,
//      so this endpoint cannot misdirect anything; it only saves the user a transaction.
import { createPublicClient, createWalletClient, defineChain, getAddress, isAddress, isHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { relayerKey } from './_key.js';
import { hyperevmTransport, RPC_URLS } from './_hyperevm.js';

const ACROSS = 'https://app.across.to/api';
const HYPEREVM = 999;
const USDC = '0xb88339CB7199b77E23DB6E890353E22632Ba630f';
// Filled in once deploy-across.html has deployed them (same addresses as contracts/deployments/999.json).
const DEPLOYED = { handler: '0x28d33f8cF9A5aa311a0430cbEe2202777897A9a9', factory: '0x21192742995Df328268A7401876b89aC50d5AB39' };
const addr = (env, fallback) => (env ? getAddress(env) : fallback ? getAddress(fallback) : null);
const FACTORY = addr(process.env.ACROSS_FORWARDER_FACTORY, DEPLOYED.factory);
const HANDLER = addr(process.env.ACROSS_DEPOSIT_HANDLER, DEPLOYED.handler);
const MAX_FEE_BPS = 1_000;
const MAX_EXCLUSIVITY = 600;

// Chains the app offers, with native (6-decimal) USDC. Routes still come from Across, so a chain
// Across drops simply disappears.
export const CHAINS = {
  1: 'Ethereum',
  10: 'OP Mainnet',
  130: 'Unichain',
  137: 'Polygon',
  8453: 'Base',
  42161: 'Arbitrum',
  43114: 'Avalanche',
  59144: 'Linea',
};

const hyperevm = defineChain({ id: HYPEREVM, name: 'HyperEVM', nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: RPC_URLS } } });
const factoryAbi = [
  { type: 'function', name: 'forwarderAddress', stateMutability: 'view', inputs: [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'address' }] },
  {
    type: 'function', name: 'forward', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint32' }, { type: 'uint32' }, { type: 'uint32' }],
    outputs: [{ type: 'uint256' }],
  },
  { type: 'error', name: 'Empty', inputs: [] },
  { type: 'error', name: 'BadQuote', inputs: [] },
  { type: 'error', name: 'BadDestination', inputs: [] },
];
const erc20Abi = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }];

async function across(path) {
  const r = await fetch(`${ACROSS}${path}`, { headers: { accept: 'application/json' } });
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`Across API: HTTP ${r.status}`); }
  if (!r.ok) throw new Error(`Across: ${j.message || j.error || `HTTP ${r.status}`}`);
  return j;
}

/** USDC routes between HyperEVM and the chains above, both ways, as { chainId: { name, usdc, in, out } }. */
async function routes() {
  const [inbound, outbound] = await Promise.all([
    across(`/available-routes?destinationChainId=${HYPEREVM}&destinationToken=${USDC}`),
    across(`/available-routes?originChainId=${HYPEREVM}&originToken=${USDC}`),
  ]);
  const out = {};
  const add = (id, token, dir) => {
    if (!CHAINS[id]) return;
    out[id] ??= { name: CHAINS[id], usdc: null, in: false, out: false };
    if (out[id].usdc && out[id].usdc.toLowerCase() !== token.toLowerCase()) return; // one USDC per chain
    out[id].usdc = getAddress(token);
    out[id][dir] = true;
  };
  for (const r of inbound) if (r.originTokenSymbol === 'USDC' && r.destinationToken.toLowerCase() === USDC.toLowerCase()) add(r.originChainId, r.originToken, 'in');
  for (const r of outbound) if (r.destinationTokenSymbol === 'USDC' && r.originToken.toLowerCase() === USDC.toLowerCase()) add(r.destinationChainId, r.destinationToken, 'out');
  return out;
}

async function quote({ dir, chain, amount, recipient, message }) {
  const r = (await routes())[chain];
  if (!r || !r[dir]) throw new Error('Across has no USDC route for that chain right now.');
  const q = new URLSearchParams({
    inputToken: dir === 'in' ? r.usdc : USDC,
    outputToken: dir === 'in' ? USDC : r.usdc,
    originChainId: String(dir === 'in' ? chain : HYPEREVM),
    destinationChainId: String(dir === 'in' ? HYPEREVM : chain),
    amount: String(amount),
  });
  if (recipient) q.set('recipient', recipient);
  if (message) q.set('message', message);
  const s = await across(`/suggested-fees?${q}`);
  if (s.isAmountTooLow) throw new Error(`That is below Across's minimum for this route (${Number(s.limits?.minDeposit ?? 0) / 1e6} USDC).`);
  // Exclusivity in Across is an offset in seconds when small; anything else is dropped, so every
  // deposit fits the forwarder's checks. No exclusive relayer means any relayer may fill.
  let exclusiveRelayer = s.exclusiveRelayer || '0x0000000000000000000000000000000000000000';
  let exclusivityDeadline = Number(s.exclusivityDeadline || 0);
  if (exclusivityDeadline <= 0 || exclusivityDeadline > MAX_EXCLUSIVITY || /^0x0{40}$/i.test(exclusiveRelayer)) {
    exclusiveRelayer = '0x0000000000000000000000000000000000000000';
    exclusivityDeadline = 0;
  }
  return {
    inputToken: q.get('inputToken'),
    outputToken: q.get('outputToken'),
    inputAmount: String(amount),
    outputAmount: String(s.outputAmount),
    spokePool: getAddress(s.spokePoolAddress),
    exclusiveRelayer: getAddress(exclusiveRelayer),
    quoteTimestamp: Number(s.timestamp),
    fillDeadline: Number(s.fillDeadline),
    exclusivityDeadline,
    estimatedFillTimeSec: Number(s.estimatedFillTimeSec ?? 0),
    maxDeposit: String(s.limits?.maxDeposit ?? '0'),
  };
}

const int = (x, what, max) => {
  const s = String(x ?? '');
  if (!/^\d{1,30}$/.test(s)) throw new Error(`bad ${what}`);
  const v = BigInt(s);
  if (max !== undefined && v > BigInt(max)) throw new Error(`bad ${what}`);
  return v;
};

async function forward(b) {
  if (!FACTORY) throw new Error('The Across bridge is not switched on yet.');
  const chain = Number(int(b.chain, 'chain'));
  if (!isAddress(b.recipient)) throw new Error('bad recipient');
  const maxFeeBps = int(b.maxFeeBps, 'maxFeeBps', MAX_FEE_BPS);
  const r = (await routes())[chain];
  if (!r || !r.out) throw new Error('Across has no USDC route to that chain right now.');
  const recipient = getAddress(b.recipient);
  const publicClient = createPublicClient({ chain: hyperevm, transport: hyperevmTransport() });
  const forwarder = await publicClient.readContract({ address: FACTORY, abi: factoryAbi, functionName: 'forwarderAddress', args: [BigInt(chain), recipient, r.usdc, maxFeeBps] });
  const balance = await publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [forwarder] });
  if (balance === 0n) return { forwarder, waiting: true };
  const q = await quote({ dir: 'out', chain, amount: balance, recipient });
  if (BigInt(q.outputAmount) * 10_000n < balance * (10_000n - maxFeeBps)) throw new Error('Across fees are above this transfer’s limit right now. Try again in a few minutes.');
  const key = relayerKey('RELAYER_PRIVATE_KEY_HYPEREVM');
  if (!key) throw new Error('The relayer is not configured.');
  const relayer = privateKeyToAccount(key);
  const wallet = createWalletClient({ account: relayer, chain: hyperevm, transport: hyperevmTransport() });
  const tx = {
    address: FACTORY, abi: factoryAbi, functionName: 'forward',
    args: [BigInt(chain), recipient, r.usdc, maxFeeBps, BigInt(q.outputAmount), q.exclusiveRelayer, q.quoteTimestamp, q.fillDeadline, q.exclusivityDeadline],
  };
  const { request } = await publicClient.simulateContract({ account: relayer, ...tx });
  const estimate = await publicClient.estimateContractGas({ account: relayer, ...tx });
  const gas = (estimate * 13n) / 10n + 50_000n;
  if (gas > 2_800_000n) throw new Error('forward too large');
  // The relayer is in big-block mode: its transactions go in big blocks, priced at eth_bigBlockGasPrice.
  const gasPrice = BigInt(await publicClient.request({ method: 'eth_bigBlockGasPrice' })) * 2n;
  const hash = await wallet.writeContract({ ...request, gas, gasPrice, type: 'legacy' });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 40_000 }).catch(() => null);
  if (receipt && receipt.status !== 'success') throw new Error(`forward reverted (${hash})`);
  return { forwarder, transactionHash: hash, pending: !receipt, amount: String(balance), outputAmount: q.outputAmount, estimatedFillTimeSec: q.estimatedFillTimeSec };
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  const fail = (m) => res.status(200).send(JSON.stringify({ error: m }));
  try {
    if (req.method === 'GET') {
      const p = req.query || {};
      if (p.op === 'routes') return res.status(200).send(JSON.stringify({ routes: await routes(), handler: HANDLER, factory: FACTORY }));
      if (p.op === 'quote') {
        if (p.dir !== 'in' && p.dir !== 'out') throw new Error('bad dir');
        const chain = Number(int(p.chain, 'chain'));
        const amount = int(p.amount, 'amount', 10n ** 15n);
        if (p.recipient && !isAddress(p.recipient)) throw new Error('bad recipient');
        if (p.message && (!isHex(p.message) || p.message.length > 4000)) throw new Error('bad message');
        return res.status(200).send(JSON.stringify(await quote({ dir: p.dir, chain, amount, recipient: p.recipient, message: p.message })));
      }
      throw new Error('unknown op');
    }
    if (req.method === 'POST') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      if (b.op !== 'forward') throw new Error('unknown op');
      const out = await forward(b);
      console.log(JSON.stringify({ lethe: 'across', op: 'forward', chain: Number(b.chain), waiting: Boolean(out.waiting), pending: Boolean(out.pending) }));
      return res.status(200).send(JSON.stringify(out));
    }
    return res.status(405).send(JSON.stringify({ error: 'GET or POST' }));
  } catch (e) {
    const message = ((e && (e.shortMessage || e.message)) || String(e)).split('\n')[0];
    console.log(JSON.stringify({ lethe: 'across', error: message.replace(/0x[0-9a-fA-F]{6,}/g, '0x…').slice(0, 300) }));
    return fail(message);
  }
}
