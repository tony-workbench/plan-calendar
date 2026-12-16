// The Ask routes on the Node server: reads the recorded model replies from disk and
// answers HTTP requests with the plain functions in routes.mjs.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { PlanInputError } from './engine.mjs';
import { route, ROUTES, askRoute as plainAskRoute } from './routes.mjs';

export { sampleBusy, weekRoute, route, ROUTES } from './routes.mjs';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
let replies;
const recorded = async () => (replies ??= JSON.parse(await readFile(join(root, 'tests', 'fixtures', 'model-replies.json'), 'utf8')));

/** askRoute with the recorded model replies loaded. */
export const askRoute = async (body, opts = {}) => plainAskRoute(body, { replies: await recorded(), ...opts });

const readBody = async (req) => {
  let size = 0;
  const parts = [];
  // Read to the end even when it is too long: leaving early closes the connection before the answer is out.
  for await (const c of req) { size += c.length; if (size <= 256_000) parts.push(c); }
  if (size > 256_000) throw new PlanInputError('body too large');
  return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
};
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };

/** Returns true when the request belonged to these routes. */
export async function handleAsk(req, res, opts = {}) {
  const url = (req.url || '').split('?')[0];
  if (req.method !== 'POST' || !ROUTES.includes(url)) return false;
  let body;
  try { body = await readBody(req); } catch (err) {
    json(res, 400, { error: err instanceof PlanInputError ? err.message : err instanceof SyntaxError ? 'invalid JSON' : 'bad request' });
    return true;
  }
  const r = await route(url, body, { replies: await recorded(), ...opts });
  json(res, r.status, r.body);
  return true;
}
