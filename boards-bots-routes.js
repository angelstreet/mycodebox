// HTTP routes of Boards, Bots and Pages (Phase 0: auth + gated stubs). Mounted by one line in server.js.
//   POST /api/auth/login   {token} -> {ok, csrf} + cookie        (strict Origin; 5 failures / 10 min / client, then 429)
//   POST /api/auth/logout  -> {ok}, clears the cookie             (strict Origin + session + X-Ghosty-CSRF)
//   GET  /api/auth/me      -> {ok, csrf, expires}                 (session)
//   GET  /api/boards       -> {ok, boards:[{id,label,writable}]}  (session; stub until Phase 1)
//   GET  /api/bots         -> {ok, bots:[{id,label,type}]}        (session; stub until Phase 3)
// Every answer body goes through redact(); a config or secrets problem answers 503 with the reason, never a value.
import { createAuth } from './auth.js';
import { createSecretsStore } from './secrets-store.js';
import { loadBoards, loadBots } from './boards-config.js';

// /api/auth/*, /api/boards[/...], /api/bots[/...], /api/pages/refresh-ops. Not /api/botsX or /api/pages (existing route).
export function isGatedPath(p) {
  return p.startsWith('/api/auth/') || /^\/api\/(?:boards|bots)(?:\/|$)/.test(p) || p === '/api/pages/refresh-ops';
}

export function createBoardsBotsRoutes({ stateDir, publicUrl, json, readJsonBody }) {
  const secrets = createSecretsStore(stateDir);
  const auth = createAuth({ stateDir, secrets, publicUrl });

  function send(res, status, body, cookie) {
    if (cookie) res.setHeader('set-cookie', cookie);
    res.setHeader('cache-control', 'no-store');
    let safe;
    try { safe = JSON.parse(secrets.redact(JSON.stringify(body))); }
    catch { safe = { ok: false, error: 'answer withheld: it contained a secret that could not be redacted cleanly' }; status = status < 400 ? 500 : status; }
    return json(res, status, safe);
  }

  async function route(req, res, p) {
    // Nothing that needs a secret runs while the secrets folder is too open (A4).
    const sc = secrets.check();
    if (!sc.ok) return send(res, 503, { ok: false, error: sc.reason, reason: 'secrets_permissions' });

    if (p === '/api/auth/login') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
      const g = auth.gate(req, { allowAnonymous: true });
      if (g) return send(res, g.status, g.body);
      const r = auth.login(req, await readJsonBody(req).catch(() => ({})));
      return send(res, r.status, r.body, r.cookie);
    }

    const g = auth.gate(req);
    if (g) return send(res, g.status, g.body);

    if (p === '/api/auth/logout' && req.method === 'POST') { const r = auth.logout(req); return send(res, r.status, r.body, r.cookie); }
    if (p === '/api/auth/me' && req.method === 'GET') { const s = auth.sessionOf(req); return send(res, 200, { ok: true, csrf: s.csrf, expires: s.expires }); }

    if (p === '/api/boards' && req.method === 'GET') {
      const c = loadBoards(stateDir);
      if (!c.ok) return send(res, 503, { ok: false, error: 'boards.json is invalid', errors: c.errors });
      return send(res, 200, { ok: true, boards: c.config.boards.map((b) => ({ id: b.id, label: b.label, writable: b.writable !== false })) });
    }
    if (p === '/api/bots' && req.method === 'GET') {
      const c = loadBots(stateDir);
      if (!c.ok) return send(res, 503, { ok: false, error: 'bots.json is invalid', errors: c.errors });
      return send(res, 200, { ok: true, bots: c.config.bots.map((b) => ({ id: b.id, label: b.label, type: b.type })) });
    }
    return send(res, 404, { ok: false, error: 'not found' });
  }

  async function handle(req, res, p) {
    try { return await route(req, res, p); }
    catch (err) { return send(res, err.status || 500, { ok: false, error: String(err?.message || err), ...(err.reason ? { reason: err.reason } : {}) }); }
  }

  return { handle, auth, secrets };
}
