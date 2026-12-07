// The Lethe vault's logs on HyperEVM, served in 10,000-block pages that Vercel's CDN caches forever
// once they are final. HyperEVM's public RPC answers eth_getLogs for at most 1,000 blocks and
// rate-limits it, so without this every visitor would scan the whole history in small steps; with it,
// a page is read from the chain once and every later visitor gets it from the cache.
//
// GET /api/vault-logs?page=N  →  { from, to, logs }  (blocks N*10000 … N*10000+9999, clipped to the
// vault's start block and the chain head). Read-only: no keys, and it only serves the one vault.
const RPC = process.env.HYPEREVM_RPC_URL || 'https://rpc.hyperliquid.xyz/evm';
// contracts/deployments/999.json (the env overrides exist for the local integration test)
const VAULT = (process.env.HYPEREVM_VAULT || '0xaf03156847be838b3f8bf56c21f4723a89c8385b').toLowerCase();
const START = Number(process.env.HYPEREVM_START_BLOCK || 53280508);
const PAGE = Number(process.env.HYPEREVM_LOG_PAGE || 10_000); // must match the app's (smaller only in the local test)
const WINDOW = 1_000; // the RPC's largest eth_getLogs range
const FINAL = 64; // blocks behind the head before a page is cached

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rpc(method, params) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = await r.json().catch(() => ({ error: { message: `HTTP ${r.status}` } }));
    if (!j.error) return j.result;
    if (attempt >= 6) throw new Error(j.error.message || 'rpc error');
    await sleep(400 * 2 ** attempt); // rate limited or flaky: back off
  }
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  const page = Number(new URL(req.url, 'http://x').searchParams.get('page'));
  if (!Number.isInteger(page) || page < 0 || page > 1e6) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).send(JSON.stringify({ error: 'page must be a whole number' }));
  }
  try {
    const head = parseInt(await rpc('eth_blockNumber', []), 16);
    const from = Math.max(page * PAGE, START);
    const to = Math.min(page * PAGE + PAGE - 1, head);
    const logs = [];
    for (let a = from; a <= to; a += WINDOW) {
      const b = Math.min(a + WINDOW - 1, to);
      logs.push(...(await rpc('eth_getLogs', [{ address: VAULT, fromBlock: `0x${a.toString(16)}`, toBlock: `0x${b.toString(16)}` }])));
    }
    const final = page * PAGE + PAGE - 1 <= head - FINAL;
    res.setHeader('Cache-Control', final ? 'public, max-age=31536000, s-maxage=31536000, immutable' : 'no-store');
    return res.status(200).send(JSON.stringify({ from, to: Math.max(to, from - 1), logs }));
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).send(JSON.stringify({ error: String((e && e.message) || e).slice(0, 200) }));
  }
}
