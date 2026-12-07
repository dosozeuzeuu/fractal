// Serves a built Lethe app (dist/) with its HyperEVM API functions against the local chain-999
// stand-in (test/hyperevm-chain.sh), with the isolation headers the real site sends, so the browser
// proving path can be tested end to end.   npx tsx test/hyperevm-serve.mts <port>
import { readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
const d = JSON.parse(readFileSync(new URL('./.hyperevm-local.json', import.meta.url), 'utf8'));
process.env.HYPEREVM_RPC_URL = 'http://127.0.0.1:8550';
process.env.HYPEREVM_VAULT = d.vault;
process.env.HYPEREVM_START_BLOCK = String(d.startBlock);
process.env.HYPEREVM_PERP_FACTORY = d.perpFactory;
process.env.RELAYER_PRIVATE_KEY_HYPEREVM = '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6';
const bundler = (await import('../api/bundler-hyperevm.js')).default;
const logs = (await import('../api/vault-logs.js')).default;
const DIST = new URL('../dist/', import.meta.url).pathname;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.dat': 'application/octet-stream', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const config = { ...JSON.parse(readFileSync(join(DIST, 'config-hyperevm.json'), 'utf8')), rpc: 'http://127.0.0.1:8550', rpcFallbacks: [], vault: d.vault, startBlock: String(d.startBlock), feeCollector: d.feeCollector };
createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://x');
  const iso = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };
  if (url.pathname.startsWith('/api/')) {
    let raw = ''; for await (const c of req) raw += c;
    const vres = { code: 200, h: {} as Record<string, string>, setHeader(k: string, v: string) { this.h[k] = v; }, status(c: number) { this.code = c; return this; }, send(b: string) { res.writeHead(this.code, { ...this.h, ...iso }); res.end(b); } };
    const vreq = { method: req.method, url: req.url, body: raw ? JSON.parse(raw) : undefined };
    if (url.pathname === '/api/bundler-hyperevm') return bundler(vreq, vres);
    if (url.pathname === '/api/vault-logs') return logs(vreq, vres);
    res.writeHead(200, iso); return res.end('{}');
  }
  if (url.pathname === '/config-hyperevm.json') { res.writeHead(200, { 'content-type': 'application/json', ...iso }); return res.end(JSON.stringify(config)); }
  let f = join(DIST, url.pathname);
  if (['/app', '/claim', '/receipt'].includes(url.pathname) || !existsSync(f) || url.pathname === '/') f = join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream', ...iso });
  res.end(readFileSync(f));
}).listen(Number(process.argv[2] ?? 4310), '127.0.0.1');
console.log('serving');
