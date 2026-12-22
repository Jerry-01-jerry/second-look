// Local dev server: serves the static app and the same /api proxy the Cloudflare
// deployment uses.
//   CLOTHSY_API_KEY=... node server/dev.mjs [port]   → live try-ons (key from env, never logged)
//   node server/dev.mjs [port]                       → no key: app runs in demo mode
//   FAKE_CLOTHSY=1 node server/dev.mjs [port]        → proxy talks to a local fake of the API
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { createHandler } from './proxy-core.js';
import { createFakeClothsy, FAKE_KEY } from './fake-clothsy.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || process.env.PORT || 8090);
const env = { ...process.env };
let fetchImpl = fetch;
if (process.env.FAKE_CLOTHSY) { const fake = createFakeClothsy({ pollsUntilDone: 2 }); fetchImpl = fake.fetch; env.CLOTHSY_API_KEY = FAKE_KEY; env.DAILY_TRYON_BUDGET = env.DAILY_TRYON_BUDGET || '50'; }
const api = createHandler({ env, fetchImpl });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
const PUBLIC = /^\/(index\.html|styles\.css|src\/[a-z-]+\.js|assets\/(live\/)?[\w.-]+)?$/;

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
      const r = await api(new Request(url, { method: req.method, headers: req.headers, body, duplex: 'half' }));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!PUBLIC.test(p)) { res.writeHead(404).end('not found'); return; }
    const file = normalize(join(root, p));
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(data);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end('server error');
    console.error(e.message);
  }
}).listen(port, () => console.log(`Second Look on http://localhost:${port} (${process.env.FAKE_CLOTHSY ? 'fake API' : process.env.CLOTHSY_API_KEY ? 'live API' : 'demo mode'})`));
