// Same-origin gate for the Boards, Bots and Pages routes (TASK-280).
// Owner request 2026-12-05: no login, no password, no token, no cookie, no CSRF header. Reaching the box over Tailscale is the gate,
// the same as for the rest of mycodebox. What stays: every non-GET request needs an Origin whose host equals Host (a MISSING or
// `null` Origin is refused, unlike server.js originOk()), which blocks cross-site posts from a browser.
// Gated paths: /api/boards*, /api/bots*, /api/pages/refresh-ops. Exempt: POST /api/bots/<id>/reply, a webhook bot's answer, which
// comes from the bot (no browser Origin; GET .../upload/<name> takes the same token) and is checked by its own `Authorization: Bearer <callbackToken>` (boards-bots-routes.js).

// Non-GET requests on gated routes: Origin present and same host as Host.
export function strictOriginOk(req) {
  const o = req.headers.origin;
  if (!o || o === 'null') return false;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

export function createAuth() {
  // -> null when allowed, else {status, body}.
  function gate(req) {
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (write && !strictOriginOk(req)) return { status: 403, body: { ok: false, error: 'origin missing or not this dashboard' } };
    return null;
  }
  return { gate };
}
