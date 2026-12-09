// Lethe's read-only MCP server (Model Context Protocol, Streamable HTTP, stateless JSON responses).
//
// Add https://letheprivacy.xyz/api/mcp to Claude, Cursor or any MCP client. Every tool only reads
// public chain data or Lethe's published parameters: no keys, no signing, nothing that can move
// money. Private balances stay private: the notes can only be read with a user's own keys, in the app.
import { createPublicClient, decodeEventLog, formatUnits, http, parseAbi, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hyperevmTransport } from './_hyperevm.js';
import { relayerKey } from './_key.js';

const ZERO = '0x0000000000000000000000000000000000000000';
const ENTRY_POINT = '0x4337084d9e255ff0702461cf8895ce9e3b5ff108';
const NETWORKS = {
  hyperevm: {
    name: 'HyperEVM', chainId: 999, vault: '0xaf03156847Be838B3f8Bf56c21f4723a89c8385b', explorerTx: 'https://hyperevmscan.io/tx/',
    tokens: [{ address: ZERO, symbol: 'HYPE', decimals: 18 }, { address: '0xb88339CB7199b77E23DB6E890353E22632Ba630f', symbol: 'USDC', decimals: 6 }],
    relayerEnv: 'RELAYER_PRIVATE_KEY_HYPEREVM', bigBlocks: true, privateTxGas: 29_050_000n,
    perpFactory: '0x832Bd6b9766560E28F9C7c777a72De77Ac18e294',
  },
  elysium: {
    name: 'Elysium', chainId: 99901, vault: '0xdd191fe8e09538dc4c1d86227386c984dedb5c77', explorerTx: 'https://elysium.kinetiq.xyz/tx/',
    tokens: [{ address: ZERO, symbol: 'HYPE', decimals: 18 }],
    relayerEnv: 'RELAYER_PRIVATE_KEY', bigBlocks: false, privateTxGas: 8_550_000n,
    walletFactory: '0x928f2fc344fdb4e12acef7b9e3e1da5b7d7a6d72', walletVerifier: '0x35372d4700b9c45dc88004ae6dc2bb19e172a763',
  },
};
const clients = {};
function client(net) {
  if (!clients[net]) {
    const transport = net === 'hyperevm' ? hyperevmTransport() : http('https://rpc.elysium.kinetiq.xyz', { retryCount: 2, timeout: 20_000 });
    clients[net] = createPublicClient({ transport });
  }
  return clients[net];
}

const vaultAbi = parseAbi([
  'function nextIndex() view returns (uint32)',
  'function backing(address) view returns (uint256)',
  'function tokens(address) view returns (bool listed, uint128 largeExitThreshold, uint128 cap)',
  'function swapFeeBps() view returns (uint256)',
  'function entriesPaused() view returns (bool)',
  'event Shielded(address indexed from, address indexed token, uint32 indexed index, uint256 amount)',
  'event NoteAdded(uint32 indexed index, uint256 commitment, bytes ciphertext)',
  'event NullifierSpent(uint256 indexed nullifier)',
  'event ExitCreated(bytes32 indexed exitId, address indexed token, address indexed recipient, uint256 amount, uint256 fee)',
  'event ExitHeld(bytes32 indexed exitId, uint256 payableAt)',
  'event ExitPaid(bytes32 indexed exitId, address indexed recipient, uint256 amount)',
  'event GasPaid(bytes32 indexed id, uint256 gasFee)',
  'event KeysRegistered(address indexed owner, uint256 opk, bytes32 viewKey)',
  'event SwapSettled(bytes32 indexed swapId, uint32 indexed index, address token, uint256 amount, uint256 fee, bool refunded)',
  'event BridgedOut(bytes32 indexed swapId, uint256 amount, uint256 fee)',
]);
const otherAbi = parseAbi([
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
  'event WalletCreated(address indexed wallet, address indexed blob, bytes32 pkHash, address cosigner, uint256 index)',
  'event Executed(uint256 indexed nonce, bytes32 digest, uint256 fee, address relayer)',
  'event Executed(uint256 indexed nonce, address indexed payee, uint256 fee)',
]);

const tokenOf = (net, addr) => NETWORKS[net].tokens.find((t) => t.address.toLowerCase() === String(addr).toLowerCase()) || { symbol: `token ${addr}`, decimals: 18 };
const amt = (net, token, v) => { const t = tokenOf(net, token); return `${formatUnits(v, t.decimals)} ${t.symbol}`; };
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const netArg = (v, allowBoth = true) => {
  const n = String(v || (allowBoth ? 'both' : '')).toLowerCase();
  if (n === 'both' && allowBoth) return ['hyperevm', 'elysium'];
  if (NETWORKS[n]) return [n];
  throw new Error('network must be "hyperevm" or "elysium"' + (allowBoth ? ' (or "both")' : ''));
};

// ------------------------------------------------------------------------------------------- tools

const OVERVIEW = `# Lethe

Lethe is private money on Elysium and HyperEVM: a shielded pool ("Black Pool") where balances are notes that only their owner can read.

## What you can do
- **Shield** (deposit) HYPE or USDC into the pool. The deposit itself is public.
- **Send privately** inside the pool. A zero-knowledge proof (UltraHonk) shows the spend is valid; the vault checks it on-chain. Sender, recipient and amount are not revealed.
- **Gas from the private balance**: a relayer submits private transactions (ERC-4337) and is paid from the notes, so the user's wallet does not appear.
- **Payment links**: send HYPE to anyone with a claim link (HyperEVM).
- **Receipts**: prove a specific payment to someone you choose.
- **Private terminal** (Elysium): swap tokens from the private balance.
- **Private perps** (HyperEVM, beta): trade Hyperliquid perps from a fresh one-time account funded privately. The position is public on Hyperliquid; who owns it is not.
- **Lethe Wallet** (Elysium, early version): a smart wallet that only moves with an ML-DSA-44 signature (FIPS 204), designed to resist quantum computers.

## What is public and what is hidden
- Public: deposits into the pool, withdrawals out of it (amount and recipient), which token, gas paid, perp positions on Hyperliquid.
- Hidden: who sent to whom inside the pool, amounts of private transfers, which notes were spent, who owns a perp account.
- Privacy grows with the number of people using the pool.

## Fees
- Depositing and private sends: no Lethe fee, only gas.
- Withdrawals: 1% (fixed in the vault contract).
- Private swaps: 0.3% (contract maximum 1%).

## Honest status
- Neither the pool nor Lethe Wallet has had an independent security audit yet.
- Only Lethe Wallet signatures are post-quantum; the pool's zero-knowledge proofs (UltraHonk over BN254) are not.
- Perps are in beta.

App: https://letheprivacy.xyz/app · Wallet: https://letheprivacy.xyz/wallet`;

async function poolStats(args) {
  const out = [];
  for (const net of netArg(args.network)) {
    const n = NETWORKS[net], c = client(net);
    const [notes, fee, paused] = await Promise.all([
      c.readContract({ address: n.vault, abi: vaultAbi, functionName: 'nextIndex' }),
      c.readContract({ address: n.vault, abi: vaultAbi, functionName: 'swapFeeBps' }).catch(() => null),
      c.readContract({ address: n.vault, abi: vaultAbi, functionName: 'entriesPaused' }).catch(() => null),
    ]);
    const lines = [`## ${n.name} (chain ${n.chainId})`, `Vault: ${n.vault}`, `Notes created so far: ${notes}`];
    for (const t of n.tokens) {
      const [b, info] = await Promise.all([
        c.readContract({ address: n.vault, abi: vaultAbi, functionName: 'backing', args: [t.address] }),
        c.readContract({ address: n.vault, abi: vaultAbi, functionName: 'tokens', args: [t.address] }),
      ]);
      lines.push(`- ${t.symbol}: ${formatUnits(b, t.decimals)} in the pool${info[0] ? '' : ' (not listed)'}${info[2] > 0n ? `, cap ${formatUnits(info[2], t.decimals)}` : ''}`);
    }
    lines.push(`Withdrawal fee: 1%${fee !== null ? ` · swap fee: ${Number(fee) / 100}%` : ''}${paused ? ' · new deposits are paused' : ''}`);
    out.push(lines.join('\n'));
  }
  return out.join('\n\n') + '\n\nThe amount in the pool is public. How it is split between people is not.';
}

async function relayerStatus(args) {
  const out = [];
  for (const net of netArg(args.network)) {
    const n = NETWORKS[net], c = client(net);
    let relayer = null;
    try { const k = relayerKey(n.relayerEnv); relayer = k ? privateKeyToAccount(k).address : null; } catch { relayer = null; }
    // Mirror the app's gas settings (src/lib/session.ts gasSettings): the notes pay the operation's
    // full gas limits at this price, and gas left unused goes to the fee collector.
    let price, paid;
    if (n.bigBlocks) { price = BigInt(await c.request({ method: 'eth_bigBlockGasPrice' })); paid = price + price / 4n; }
    else { const f = await c.estimateFeesPerGas(); price = await c.getGasPrice(); paid = ((f.maxFeePerGas ?? price) * 3n) / 2n + 1n; }
    const lines = [`## ${n.name}`];
    if (relayer) {
      const bal = await c.getBalance({ address: relayer });
      lines.push(`Relayer: ${relayer} · ${Number(formatUnits(bal, 18)).toFixed(4)} HYPE for gas`);
      lines.push(bal > paid * (n.privateTxGas + 600_000n) ? 'Status: ready' : 'Status: low on gas, private transactions may fail until it is topped up');
    } else lines.push('Relayer: not configured');
    lines.push(`Gas price: ${formatUnits(price, 9)} gwei${n.bigBlocks ? ' (HyperEVM big blocks)' : ''}`);
    lines.push(`A private transaction costs about ${Number(formatUnits(paid * n.privateTxGas, 18)).toFixed(5)} HYPE of gas right now, paid from the private balance (estimate; it moves with the gas price).`);
    out.push(lines.join('\n'));
  }
  return out.join('\n\n');
}

async function explainTx(args) {
  const hash = String(args.tx_hash || '').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('tx_hash must be a 0x-prefixed 32-byte transaction hash');
  let net, receipt, tx;
  for (const n of args.network ? netArg(args.network, false) : ['hyperevm', 'elysium']) {
    try { receipt = await client(n).getTransactionReceipt({ hash }); tx = await client(n).getTransaction({ hash }); net = n; break; } catch { /* not on this chain */ }
  }
  if (!receipt) return `No transaction ${hash} on ${args.network ? NETWORKS[args.network].name : 'HyperEVM or Elysium'}.`;
  const n = NETWORKS[net];
  const ev = [];
  for (const l of receipt.logs) {
    for (const abi of [vaultAbi, otherAbi]) {
      try { const d = decodeEventLog({ abi, data: l.data, topics: l.topics }); ev.push({ ...d, address: l.address.toLowerCase() }); break; } catch { /* not ours */ }
    }
  }
  const fromVault = (name) => ev.filter((e) => e.eventName === name && e.address === n.vault.toLowerCase());
  const shielded = fromVault('Shielded'), notes = fromVault('NoteAdded'), spent = fromVault('NullifierSpent'), exits = fromVault('ExitCreated'), gas = fromVault('GasPaid'), keys = fromVault('KeysRegistered'), swaps = fromVault('SwapSettled');
  const op = ev.find((e) => e.eventName === 'UserOperationEvent' && e.address === ENTRY_POINT);
  const lines = [`## ${n.name} transaction`, `${n.explorerTx}${hash}`, `Status: ${receipt.status === 'success' ? 'success' : 'failed'} · submitted by ${tx.from}`];
  const pub = [], hid = [];

  if (shielded.length) {
    lines.push('Type: **shield** (a deposit into the Lethe pool)');
    for (const s of shielded) pub.push(`${short(s.args.from)} deposited ${amt(net, s.args.token, s.args.amount)}`);
    hid.push('who the new note belongs to, and where the money goes next');
  } else if (spent.length) {
    const kind = exits.length ? 'private withdrawal' : swaps.length ? 'private swap' : 'private transaction';
    lines.push(`Type: **${kind}**${op ? ' (submitted through Lethe\'s relayer and the ERC-4337 EntryPoint)' : ''}`);
    if (op) lines.push(`Relayer result: ${op.args.success ? 'executed' : 'reverted'}`);
    pub.push(`${spent.length} nullifiers published (they mark notes as spent without saying which; real spends and padding look the same)`, `${notes.length} new encrypted notes added (real notes and padding look the same)`);
    for (const g of gas) pub.push(`gas paid from the private balance: ${formatUnits(g.args.gasFee, 18)} HYPE`);
    for (const e of exits) pub.push(`withdrawal of ${amt(net, e.args.token, e.args.amount)} to ${e.args.recipient} (fee ${amt(net, e.args.token, e.args.fee)})`);
    for (const s of swaps) pub.push(`swap settled into ${amt(net, s.args.token, s.args.amount)}`);
    hid.push('who sent it', exits.length ? 'which private balance the withdrawal came from' : 'who received it', exits.length ? 'what is left in that balance' : 'the amount', 'which notes were spent');
    pub.push('a zero-knowledge proof, checked by the vault before anything moved');
  } else if (keys.length) {
    lines.push('Type: **private address registered** (a wallet published its Lethe receiving keys)');
    pub.push(`${keys[0].args.owner} now has a Lethe private address`);
    hid.push('anything it receives or sends privately');
  } else if (n.walletFactory && (ev.some((e) => e.eventName === 'WalletCreated') || ev.some((e) => e.eventName === 'Executed' && e.args.digest))) {
    const created = ev.find((e) => e.eventName === 'WalletCreated');
    lines.push(`Type: **Lethe Wallet transaction**${created ? ' (wallet created in the same step)' : ''}`);
    lines.push(`Authorized by an ML-DSA-44 signature (FIPS 204), checked on-chain by the verifier at ${n.walletVerifier}.`);
    if (created) pub.push(`wallet ${created.args.wallet} created${created.args.cosigner === ZERO ? ', with no ECDSA cosigner' : ''}`);
    pub.push('the payment itself (Lethe Wallet is not private; its point is post-quantum signatures)');
  } else if (n.perpFactory && ev.some((e) => e.eventName === 'Executed' && e.args.payee)) {
    lines.push('Type: **Lethe private-perps account step** (a one-time account funded from the private pool)');
    pub.push('the account and what it does on Hyperliquid');
    hid.push('which Lethe user owns the account');
  } else {
    lines.push('This transaction does not touch the Lethe vault.');
    return lines.join('\n');
  }
  if (pub.length) lines.push('', '**Anyone can see:**', ...pub.map((x) => `- ${x}`));
  if (hid.length) lines.push('', '**No one can see:**', ...hid.map((x) => `- ${x}`));
  return lines.join('\n');
}

function feeQuote(args) {
  const action = String(args.action || '').toLowerCase();
  const a = Number(args.amount);
  const token = String(args.token || 'USDC').toUpperCase();
  if (!['deposit', 'send', 'withdraw', 'swap'].includes(action)) throw new Error('action must be deposit, send, withdraw or swap');
  if (!(a > 0)) throw new Error('amount must be a positive number');
  const r = (x) => Number(x.toFixed(6)).toString();
  if (action === 'deposit') return `Depositing ${r(a)} ${token}: no Lethe fee. You pay normal network gas from your wallet. The deposit is public.`;
  if (action === 'send') return `Sending ${r(a)} ${token} privately: no Lethe fee. Gas is paid from your private balance (see lethe_relayer_status for the current estimate).`;
  if (action === 'withdraw') return `Withdrawing ${r(a)} ${token}: 1% fee = ${r(a * 0.01)} ${token}. The recipient gets ${r(a * 0.99)} ${token}, plus gas from the private balance. Withdrawals are public (amount and recipient).`;
  return `Swapping ${r(a)} ${token} privately: 0.3% fee = ${r(a * 0.003)} ${token}, plus gas from the private balance and the market price impact.`;
}

const TOOLS = [
  { name: 'lethe_overview', title: 'What Lethe is', description: 'What Lethe does, what is public and what is hidden, fees, chains and honest status (audit, beta). Start here.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, run: async () => OVERVIEW },
  { name: 'lethe_pool_stats', title: 'Pool stats', description: 'Live on-chain stats of the Lethe pool: notes created, amount in the pool per token, caps and fees.', inputSchema: { type: 'object', properties: { network: { type: 'string', enum: ['hyperevm', 'elysium', 'both'], description: 'Default: both' } }, additionalProperties: false }, run: poolStats },
  { name: 'lethe_relayer_status', title: 'Relayer and gas', description: "Whether Lethe's relayer is ready, its gas balance, the current gas price and the estimated gas cost of a private transaction.", inputSchema: { type: 'object', properties: { network: { type: 'string', enum: ['hyperevm', 'elysium', 'both'], description: 'Default: both' } }, additionalProperties: false }, run: relayerStatus },
  { name: 'lethe_explain_transaction', title: 'Explain a transaction', description: 'Look up a transaction hash on HyperEVM or Elysium and explain what it did in Lethe: what anyone can see on-chain and what stays hidden.', inputSchema: { type: 'object', properties: { tx_hash: { type: 'string', description: '0x… transaction hash' }, network: { type: 'string', enum: ['hyperevm', 'elysium'], description: 'Optional: searched on both if omitted' } }, required: ['tx_hash'], additionalProperties: false }, run: explainTx },
  { name: 'lethe_fee_quote', title: 'Fee quote', description: 'The Lethe fee for depositing, sending privately, withdrawing or swapping an amount.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['deposit', 'send', 'withdraw', 'swap'] }, amount: { type: 'number' }, token: { type: 'string', description: 'e.g. USDC or HYPE' } }, required: ['action', 'amount'], additionalProperties: false }, run: async (a) => feeQuote(a) },
];

// ---------------------------------------------------------------------------------------- protocol

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = 'Read-only tools about Lethe, private money on Elysium and HyperEVM. They read public chain data only and cannot move funds or see private balances. Call lethe_overview first for context.';

async function handle(msg) {
  const { id, method, params = {} } = msg || {};
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return fail(-32600, 'Invalid Request');
  if (id === undefined) return null; // notification
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'lethe', title: 'Lethe', version: '1.0.0' }, instructions: INSTRUCTIONS });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS.map(({ run, ...t }) => ({ ...t, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } })) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return fail(-32602, `Unknown tool: ${params.name}`);
      try {
        const text = await tool.run(params.arguments || {});
        return ok({ content: [{ type: 'text', text }], isError: false });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: `Error: ${String(e?.shortMessage || e?.message || e).slice(0, 300)}` }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, mcp-protocol-version, mcp-session-id, authorization');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({ error: 'Lethe MCP server: send MCP JSON-RPC messages with POST. Add https://letheprivacy.xyz/api/mcp to your MCP client.' });
  }
  let body = req.body;
  try { if (typeof body === 'string') body = JSON.parse(body); } catch { return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const batch = Array.isArray(body);
  const replies = (await Promise.all((batch ? body : [body]).map(handle))).filter(Boolean);
  if (!replies.length) return res.status(202).send('');
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'no-store');
  return res.status(200).send(JSON.stringify(batch ? replies : replies[0]));
}

export { handle, TOOLS };
