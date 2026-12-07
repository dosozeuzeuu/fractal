// Test stand-in for HyperEVM's public RPC in front of a local anvil (chain 999): answers
// eth_bigBlockGasPrice, refuses eth_getLogs ranges over 1,000 blocks like the real RPC, and forwards
// everything else.   node test/hyperevm-proxy.mjs <listenPort> <anvilUrl>
import { createServer } from 'node:http';
const [port, upstream] = process.argv.slice(2);
let logCalls = 0;
createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const one = async (m) => {
    if (m.method === 'eth_bigBlockGasPrice') return { jsonrpc: '2.0', id: m.id, result: '0x5f5e100' };
    if (m.method === 'eth_getLogs') {
      logCalls++;
      const f = m.params[0];
      if (BigInt(f.toBlock) - BigInt(f.fromBlock) + 1n > 1000n) return { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'query exceeds max block range 1000' } };
    }
    if (m.method === 'test_logCalls') return { jsonrpc: '2.0', id: m.id, result: logCalls };
    const r = await fetch(upstream, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(m) });
    return r.json();
  };
  const msg = JSON.parse(body);
  const out = Array.isArray(msg) ? await Promise.all(msg.map(one)) : await one(msg);
  res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(out));
}).listen(Number(port), '127.0.0.1');
