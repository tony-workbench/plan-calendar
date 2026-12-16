import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { handleAsk } from './src/ask/api.mjs';
import { handleDemo } from './src/demo-api.mjs';
import { localOnly } from './src/local-only.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
const STATIC = { '/ask.js': 'text/javascript; charset=utf-8', '/calendar.mjs': 'text/javascript; charset=utf-8', '/drafts.mjs': 'text/javascript; charset=utf-8', '/ask.css': 'text/css; charset=utf-8' };

const server = createServer(localOnly(async (req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, writesEnabled: false, configured: false }));
    return;
  }
  if (await handleAsk(req, res)) return;
  const path = (req.url || '').split('?')[0];
  if (req.method === 'GET' && Object.hasOwn(STATIC, path)) {
    const file = await readFile(join(root, 'public', path.slice(1)));
    res.writeHead(200, { 'content-type': STATIC[path], 'cache-control': 'no-store' });
    res.end(file);
    return;
  }
  if (await handleDemo(req, res)) return;
  const page = await readFile(join(root, 'public', 'index.html'));
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
}));

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is in use. Start with another one, for example PORT=3001 npm start` : `Plan Calendar could not start: ${err.message}`);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`Plan Calendar on http://127.0.0.1:${port}`);
});
