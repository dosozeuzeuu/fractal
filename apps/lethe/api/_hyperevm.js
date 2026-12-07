// HyperEVM RPC for Lethe's serverless functions (files starting with "_" are not routes on Vercel).
//
// Hyperliquid's public RPC allows 100 requests a minute per IP, and Vercel's functions share IPs with
// everyone else's, so from here it is often rate-limited outright. The functions therefore try, in
// order: HYPEREVM_RPC_URL (a private endpoint, if one is set), HypurrScan's public RPC, then
// Hyperliquid's. All of them serve the same chain; checked: eth_getLogs (1,000 blocks),
// eth_bigBlockGasPrice and eth_sendRawTransaction.
import { fallback, http } from 'viem';

export const RPC_URLS = [process.env.HYPEREVM_RPC_URL, 'https://rpc.hypurrscan.io', 'https://rpc.hyperliquid.xyz/evm']
  .filter((u, i, a) => u && a.indexOf(u) === i);

/** A viem transport that moves on to the next RPC when one fails or rate-limits. */
export const hyperevmTransport = () =>
  fallback(RPC_URLS.map((u) => http(u, { retryCount: 1, retryDelay: 300, timeout: 20_000 })), { retryCount: 2 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One JSON-RPC call, trying each RPC in turn (with one short backoff round). */
export async function rpc(method, params) {
  let last;
  for (let round = 0; round < 3; round++) {
    for (const url of RPC_URLS) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const j = await r.json();
        if (!j.error) return j.result;
        last = j.error.message;
        if (j.error.code !== -32005 && !/rate|limit|timeout/i.test(last)) throw new Error(last); // a real error: don't retry elsewhere
      } catch (e) {
        if (e instanceof SyntaxError || /fetch failed|network/i.test(String(e))) { last = String(e); continue; }
        throw e;
      }
    }
    await sleep(500 * 2 ** round);
  }
  throw new Error(last || 'rpc error');
}
