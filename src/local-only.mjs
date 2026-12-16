// Both servers answer only this machine. The Host check stops a web page that points its own domain at
// 127.0.0.1; the Origin check stops a page on another site from sending sentences to the model.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const PAGE_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };

/** True for this machine's own pages and for local programs, which send no Origin header. */
export function isLocalRequest(req) {
  const { host = '', origin } = req.headers;
  return LOCAL_HOST.test(host) && (origin === undefined || origin === `http://${host}`);
}

/** Wraps a request handler: refuses other sites, and answers 500 instead of stopping the server when it throws. */
export const localOnly = (handler) => async (req, res) => {
  for (const [name, value] of Object.entries(PAGE_HEADERS)) res.setHeader(name, value);
  if (!isLocalRequest(req)) {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'only pages and programs on this machine may use this server' }));
    return;
  }
  try { await handler(req, res); } catch (err) {
    console.error(`Request failed: ${err.message}`);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'the server could not answer' }));
  }
};
