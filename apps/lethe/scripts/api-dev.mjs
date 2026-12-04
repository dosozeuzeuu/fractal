// Local stand-in for Vercel's serverless functions: serves api/*.js on http://127.0.0.1:${PORT||8788}.
// Used with `vite` (which proxies /api here when LETHE_API_DEV is set) and by scripts/qwallet-e2e.mts.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const port = Number(process.env.PORT || 8788);
createServer(async (req, res) => {
  const name = (req.url || '').split('?')[0].replace(/^\/api\//, '').replace(/[^a-z0-9_-]/gi, '');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body;
  try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
  const vres = {
    statusCode: 200,
    setHeader: (k, v) => res.setHeader(k, v),
    status(code) { this.statusCode = code; return this; },
    send(data) { res.statusCode = this.statusCode; res.end(data); },
  };
  try {
    const mod = await import(pathToFileURL(resolve('api', `${name}.js`)).href);
    await mod.default({ method: req.method, body, headers: req.headers }, vres);
  } catch (e) {
    res.statusCode = 404;
    res.end(JSON.stringify({ ok: false, error: String(e?.message || e) }));
  }
}).listen(port, '127.0.0.1', () => console.log(`api-dev on http://127.0.0.1:${port}`));
