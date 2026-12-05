// HTTP routes of Boards, Bots and Pages (Phase 0: auth + gated stubs). Mounted by one line in server.js.
//   POST /api/auth/login   {token} -> {ok, csrf} + cookie        (strict Origin; 5 failures / 10 min / client, then 429)
//   POST /api/auth/logout  -> {ok}, clears the cookie             (strict Origin + session + X-Ghosty-CSRF)
//   GET  /api/auth/me      -> {ok, csrf, expires}                 (session)
//   GET  /api/boards       -> {ok, boards:[{id,label,writable}]}  (session; stub until Phase 1)
//   GET  /api/bots         -> {ok, bots:[{id,label,type,status,unread,...}], models, toolsets}   (session)
//   Hermes bots (TASK-280, DEV plan §6.4; every write: session + strict Origin + CSRF):
//   POST   /api/bots                      {label, project?, model?} -> {ok, bot}   creates the Hermes profile mcb-<id>
//   DELETE /api/bots/:id                  {confirm:<id>}            -> {ok}        deletes the profile (confirm = the id)
//   POST   /api/bots/:id/settings         {label?, project?, model?, toolsets?} -> {ok, bot}
//   GET    /api/bots/:id/threads          -> {ok, threads:[{id,title,lastAt,resumable}]}
//   GET    /api/bots/:id/thread?thread=   -> {ok, messages:[{id,at,from,text,error?,ms?}]}
//   POST   /api/bots/:id/send             {text, thread?} -> {ok, msg, thread}  (no thread = a new thread / Hermes session)
//   POST   /api/bots/:id/seen             -> {ok, bot}   unread 0, done -> idle
//   GET    /api/bots/:id/memory           -> {ok, memory, user}       POST /api/bots/:id/memory/clear {confirm:<id>}
//   GET    /api/bots/:id/skills           -> {ok, skills:[{name,category}]}
//   GET    /api/bots/:id/soul             -> {ok, soul}               PUT  /api/bots/:id/soul {soul}
// Every answer body goes through redact(); a config or secrets problem answers 503 with the reason, never a value.
import { createAuth } from './auth.js';
import { createSecretsStore } from './secrets-store.js';
import { loadBoards } from './boards-config.js';
import { createBotsService } from './bots-service.js';

// /api/auth/*, /api/boards[/...], /api/bots[/...], /api/pages/refresh-ops. Not /api/botsX or /api/pages (existing route).
export function isGatedPath(p) {
  return p.startsWith('/api/auth/') || /^\/api\/(?:boards|bots)(?:\/|$)/.test(p) || p === '/api/pages/refresh-ops';
}

export function createBoardsBotsRoutes({ stateDir, publicUrl, json, readJsonBody, notify, trace, botsRun }) {
  const secrets = createSecretsStore(stateDir);
  const auth = createAuth({ stateDir, secrets, publicUrl });
  const bots = createBotsService({ stateDir, notify, trace, redact: (t) => secrets.redact(t), ...(botsRun ? { run: botsRun } : {}) });
  try { bots.recover(); } catch (e) { console.error('[bots] recover:', e.message); }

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
    if (p === '/api/bots' || p.startsWith('/api/bots/')) return botRoute(req, res, p);
    return send(res, 404, { ok: false, error: 'not found' });
  }

  async function botRoute(req, res, p) {
    const m = req.method;
    const body = async () => (m === 'GET' ? {} : await readJsonBody(req).catch(() => ({})));
    if (p === '/api/bots') {
      if (m === 'GET') return send(res, 200, { ok: true, ...bots.list() });
      if (m === 'POST') { const b = await body(); return send(res, 200, { ok: true, bot: await bots.create(b) }); }
      return send(res, 405, { ok: false, error: 'GET or POST' });
    }
    const [, id, ...rest] = p.slice('/api/bots'.length).split('/');
    const sub = rest.join('/');
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id || '')) return send(res, 404, { ok: false, error: 'not found' });
    const q = new URL(req.url, 'http://x').searchParams;
    if (sub === '' && m === 'DELETE') {
      const b = await body();
      if (b.confirm !== id) return send(res, 400, { ok: false, error: `confirm with {"confirm":"${id}"}` });
      return send(res, 200, await bots.remove(id));
    }
    if (sub === 'settings' && m === 'POST') return send(res, 200, { ok: true, bot: bots.updateSettings(id, await body()) });
    if (sub === 'threads' && m === 'GET') return send(res, 200, { ok: true, threads: bots.threads(id) });
    if (sub === 'thread' && m === 'GET') return send(res, 200, { ok: true, messages: bots.thread(id, q.get('thread') || '') });
    if (sub === 'send' && m === 'POST') { const b = await body(); return send(res, 200, { ok: true, ...bots.send(id, { text: b.text, thread: b.thread || null }) }); }
    if (sub === 'seen' && m === 'POST') return send(res, 200, { ok: true, bot: bots.seen(id) });
    if (sub === 'memory' && m === 'GET') return send(res, 200, { ok: true, ...(await bots.memory(id)) });
    if (sub === 'memory/clear' && m === 'POST') {
      const b = await body();
      if (b.confirm !== id) return send(res, 400, { ok: false, error: `confirm with {"confirm":"${id}"}` });
      return send(res, 200, { ok: true, ...(await bots.clearMemory(id)) });
    }
    if (sub === 'skills' && m === 'GET') return send(res, 200, { ok: true, skills: await bots.skills(id) });
    if (sub === 'soul' && m === 'GET') return send(res, 200, { ok: true, ...(await bots.soul(id)) });
    if (sub === 'soul' && m === 'PUT') { const b = await body(); return send(res, 200, { ok: true, ...(await bots.setSoul(id, b.soul)) }); }
    return send(res, 404, { ok: false, error: 'not found' });
  }

  async function handle(req, res, p) {
    try { return await route(req, res, p); }
    catch (err) { return send(res, err.status || 500, { ok: false, error: String(err?.message || err), ...(err.reason ? { reason: err.reason } : {}), ...(err.code && typeof err.code === 'string' && !/^E[A-Z]+$/.test(err.code) ? { code: err.code } : {}), ...(err.errors ? { errors: err.errors } : {}) }); }
  }

  return { handle, auth, secrets, bots };
}
