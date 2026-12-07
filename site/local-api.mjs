// The live demo on GitHub Pages has no server: this answers the page's /api/* calls in the
// browser with the same route code the Node server uses. No model key exists here, so a
// sentence is read from the recorded model replies or by the rules parser, and nothing leaves the page.
import { route, ROUTES } from '../src/ask/routes.mjs';

let replies;
const recorded = async () => (replies ??= await (await fetch(new URL('model-replies.json', import.meta.url))).json());
const serverFetch = window.fetch.bind(window);

window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (url.origin !== location.origin || !ROUTES.includes(url.pathname) || (init.method ?? 'GET') !== 'POST') return serverFetch(input, init);
  let body;
  try { body = JSON.parse(init.body || '{}'); } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }); }
  const r = await route(url.pathname, body, { replies: await recorded(), env: {} });
  return Response.json(r.body, { status: r.status });
};
