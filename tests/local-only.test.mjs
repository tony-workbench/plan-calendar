// The servers answer this machine only, and a request that fails never stops them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { localOnly } from '../src/local-only.mjs';

async function withServer(handler, work) {
  const server = createServer(localOnly(handler));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try { await work(server.address().port); } finally { server.close(); }
}
const ask = (port, headers = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/api/ask', headers }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) }));
  });
  req.on('error', reject).end('{}');
});
const ok = (req, res) => res.end('{"ok":true}');

test('its own pages and local programs are answered', () => withServer(ok, async (port) => {
  for (const headers of [{}, { host: `localhost:${port}` }, { origin: `http://127.0.0.1:${port}` }]) {
    const r = await ask(port, headers);
    assert.equal(r.status, 200, JSON.stringify(headers));
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
  }
}));

test('another site, another port and a borrowed domain name are refused before any planning', () => withServer(() => assert.fail('the handler ran'), async (port) => {
  for (const headers of [{ origin: 'https://example.com' }, { origin: 'null' }, { origin: 'http://127.0.0.1:1' }, { host: 'example.com' }, { host: '127.0.0.1.example.com' }]) {
    assert.equal((await ask(port, headers)).status, 403, JSON.stringify(headers));
  }
}));

test('a handler that throws answers 500 without its message, and the next request still works', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  let calls = 0;
  await withServer((req, res) => { calls += 1; if (calls === 1) throw new Error('private detail'); ok(req, res); }, async (port) => {
    const r = await ask(port);
    assert.equal(r.status, 500);
    assert.doesNotMatch(JSON.stringify(r.body), /private detail/);
    assert.equal((await ask(port)).status, 200);
  });
  assert.equal(logged.mock.callCount(), 1);
});
