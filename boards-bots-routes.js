// HTTP routes of Boards, Bots and Pages (Phase 0: auth + gated stubs). Mounted by one line in server.js.
// No login (owner request 2026-12-05): Tailscale is the gate. Every write keeps the strict same-origin check (auth.js).
//   GET  /api/boards       -> {ok, boards:[{id,label,writable}]}  (stub until Phase 1)
//   GET  /api/bots         -> {ok, bots:[{id,label,type,status,unread,...}], models, toolsets}
//   Hermes bots (TASK-280, DEV plan §6.4; every write: strict Origin):
//   POST   /api/bots                      {label, project?, model?} -> {ok, bot}   creates the Hermes profile mcb-<id>
//   DELETE /api/bots/:id                  {confirm:<id>}            -> {ok}        deletes the profile (confirm = the id)
//   POST   /api/bots/:id/settings         {label?, project?, model?, toolsets?, connectors?, connectorsOff?, repo?} -> {ok, bot}
//          (writes the merged shared + own setup into the profile; bot.sync = {ok, changed|error})
//   GET    /api/bots/:id/effective        -> {ok, toolsets, connectors, models, soul:{shared,own}} each item marked shared|own|blocked
//   POST   /api/bots/:id/sync             -> {ok, sync}   rewrite the profile from shared + own
//   GET    /api/bots/shared               -> {ok, shared, toolsets, models, kinds}   PUT {toolsets?, soul?, connectors?, models?, readOnly?}
//   GET    /api/bots/shared/skills        -> {ok, skills:[{name,category,source:'shared'}]}
//   POST   /api/bots/shared/sync          -> {ok, sync:[{id, ok, changed|error}]}   (a PUT syncs every profile too)
//   GET    /api/bots/:id/threads          -> {ok, threads:[{id,title,lastAt,resumable}]}
//   GET    /api/bots/:id/thread?thread=   -> {ok, messages:[{id,at,from,text,error?,ms?,usage?}], usage}  (each message's turn tokens; usage: the dock's line)
//   POST   /api/bots/:id/thread           {thread, title} -> {ok, thread}   renames a thread (title only, no reorder)
//   POST   /api/bots/:id/thread           {thread, closed:true} -> {ok, id, closed}   closes a thread (hidden from the list, messages kept)
//   POST   /api/bots/:id/send             {text, thread?} -> {ok, msg, thread, queued?}  (no thread = a new thread; busy = queued, runs after the reply)
//   POST   /api/bots/:id/stop             {thread} -> {ok, stopped}   kills the thread's running turn; its queue runs next
//   POST   /api/bots/:id/queue            {thread, remove:<msg id>} -> {ok, removed}   drops a message still waiting
//   GET    /api/bots/:id/progress?thread= -> {ok, running, started, elapsedS, leftS, toolCount, lastTool, idleS, hostOk,
//                                              steps:[{tool, status, ms, at, cmd, err}]}
//                                              (a running turn's clock and last tool calls, with the run_command line and the
//                                               error text, from the host's live tool log)
//   POST   /api/bots/:id/seen             -> {ok, bot}   unread 0, done -> idle
//   GET    /api/bots/:id/memory           -> {ok, memory, user}       POST /api/bots/:id/memory/clear {confirm:<id>}
//   GET    /api/bots/:id/skills           -> {ok, skills:[{name,category,source:'own'|'shared',shadowed?}]}
//   GET    /api/bots/:id/health           -> {ok, status:'ok'|'warn'|'down', checks, routines} (routines null: host down)
//   GET    /api/bots/:id/soul             -> {ok, soul, shared, own}  PUT  /api/bots/:id/soul {soul} (the bot's own additions)
//   Webhook bots (type "webhook", a Grok Bot agent; webhook-bots.js): threads, thread, send, stop, queue, progress, seen as above;
//   POST   /api/bots/:id/reply            {threadId?, replyTo?, text, error?} -> {ok, thread, message}   the bot's answer. Called by the
//          bot, not a browser: no Origin check; `Authorization: Bearer <callbackToken>` instead (401 bad/missing, 404 not a webhook bot).
//   GET    /api/bots/:id/upload/:name     the file the owner attached to a message of a webhook bot (same bearer token as /reply)
//   Grok Bot right panel (type "webhook"); writes use the same bearer token as /reply, never the Origin check:
//   GET    /api/bots/:id/panel            -> {ok, botId, goals:{projectGoals, botGoals}, score, routines, needsYou, updatedAt}
//   POST   /api/bots/:id/panel            {routines?, needsYou?, goals?} (at least one) -> {ok, updatedAt, routines, needsYou, goals}
//   POST   /api/bots/:id/sync accepts optional routines/needsYou/goals alongside messages; -> adds panel:{...} when given
//   POST   /api/bots/watcher/heartbeat    {at: ISO|unix ms, lastSeq?, bots?} (bearer, no Origin) -> {ok, at, lastSeq?, bots?, receivedAt}
//   GET    /api/bots/watcher/heartbeat    -> {ok, watcher:<stored+ageMs+stale or null>, stale} (also `watcher` in GET /api/bots)
// `watcher` is a reserved bot id (bots-model.js), so the heartbeat route never hides a bot and no bot can take it.
// Every answer body goes through redact(); a config or secrets problem answers 503 with the reason, never a value.
import { readFile } from 'node:fs/promises';
import { createAuth } from './auth.js';
import { createSecretsStore } from './secrets-store.js';
import { loadBoards } from './boards-config.js';
import { createBotsService } from './bots-service.js';

// /api/boards[/...], /api/bots[/...], /api/pages/refresh-ops. Not /api/botsX or /api/pages (existing route).
export function isGatedPath(p) {
  return /^\/api\/(?:boards|bots)(?:\/|$)/.test(p) || p === '/api/pages/refresh-ops';
}

// The dashboard's own origin from a browser write (already checked same-host by auth.js): the base of a webhook bot's reply URL.
function originOf(req) {
  try { const u = new URL(req.headers.origin || ''); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch { return ''; }
}

export function createBoardsBotsRoutes({ stateDir, publicUrl, json, readJsonBody, notify, trace, botsRun, quota, onBotsChange = () => {}, fetchImpl, uploadsDir, scoring, projectRoot }) {
  const secrets = createSecretsStore(stateDir);
  const auth = createAuth();
  const bots = createBotsService({ stateDir, notify, trace, secrets, publicUrl: publicUrl || process.env.GHOSTY_PUBLIC_URL || '', onChange: onBotsChange, ...(fetchImpl ? { fetchImpl } : {}), ...(uploadsDir ? { uploadsDir } : {}), ...(quota ? { quota } : {}), ...(scoring ? { scoring } : {}), ...(projectRoot ? { projectRoot } : {}), redact: (t) => secrets.redact(t), ...(botsRun ? { run: botsRun } : {}) });
  try { bots.recover(); } catch (e) { console.error('[bots] recover:', e.message); }

  function send(res, status, body) {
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

    // The webhook bot's reply callback comes from the bot, not a browser: its own bearer token replaces the Origin check.
    // POST /api/bots/:id/sync on a webhook bot is the history mirror (bearer, no Origin); on a Hermes bot it stays the
    // profile sync below (Origin check).
    const sm = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,39})\/sync$/.exec(p);
    if (sm && req.method === 'POST' && (bots.isWebhookBot(sm[1]) || (!bots.knownBot(sm[1]) && req.headers.authorization && !req.headers.origin))) {
      const b = await readJsonBody(req).catch(() => null);
      return send(res, 200, { ok: true, ...bots.webhookSync(sm[1], req.headers.authorization || '', b) });
    }
    // POST /api/bots/watcher/heartbeat: the external Grok Bot watcher's liveness (bearer, no Origin). Handled before the
    // generic /api/bots/:id routes so "watcher" is never read as a bot id.
    if (p === '/api/bots/watcher/heartbeat' && req.method === 'POST') {
      const b = await readJsonBody(req).catch(() => null);
      return send(res, 200, { ok: true, ...bots.webhookHeartbeat(req.headers.authorization || '', b) });
    }
    // POST /api/bots/:id/panel: a Grok Bot updating its own panel data (same bearer auth as /reply; GET stays on the dashboard gate).
    const pm = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,39})\/panel$/.exec(p);
    if (pm && req.method === 'POST') {
      const b = await readJsonBody(req).catch(() => null);
      return send(res, 200, { ok: true, ...bots.webhookPanelSet(pm[1], req.headers.authorization || '', b) });
    }
    const rm = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,39})\/reply$/.exec(p);
    if (rm) {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST' });
      const b = await readJsonBody(req).catch(() => null);
      return send(res, 200, { ok: true, ...bots.webhookReply(rm[1], req.headers.authorization || '', b) });
    }

    const um = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,39})\/upload\/([A-Za-z0-9._-]{1,140})$/.exec(p);
    if (um) {
      if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'GET' });
      const f = bots.webhookUpload(um[1], req.headers.authorization || '', um[2]);
      const buf = await readFile(f.file);
      res.writeHead(200, { 'content-type': f.type, 'content-length': buf.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment' });
      return res.end(buf);
    }

    const g = auth.gate(req);
    if (g) return send(res, g.status, g.body);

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
    // The watcher heartbeat read (`watcher` is reserved, so this never hides a bot). POST is handled before the gate (bearer).
    if (p === '/api/bots/watcher/heartbeat') {
      if (m === 'GET') { const w = bots.watcherHeartbeat(); return send(res, 200, { ok: true, watcher: w, stale: !w || w.stale }); }
      return send(res, 405, { ok: false, error: 'GET or POST' });
    }
    // `watcher` is a reserved id (its heartbeat routes are handled above): never read it as a bot id.
    if (p === '/api/bots/watcher' || p.startsWith('/api/bots/watcher/')) return send(res, 404, { ok: false, error: 'reserved route' });
    // The Shared row (Phase S). `shared` is a reserved id, so this never hides a bot.
    if (p === '/api/bots/shared') {
      if (m === 'GET') return send(res, 200, { ok: true, ...bots.getShared() });
      if (m === 'PUT') return send(res, 200, { ok: true, ...(await bots.putShared(await body())) });
      return send(res, 405, { ok: false, error: 'GET or PUT' });
    }
    if (p === '/api/bots/shared/skills' && m === 'GET') return send(res, 200, { ok: true, skills: await bots.sharedSkills() });
    if (p === '/api/bots/shared/sync' && m === 'POST') return send(res, 200, { ok: true, sync: await bots.syncAll() });
    const [, id, ...rest] = p.slice('/api/bots'.length).split('/');
    const sub = rest.join('/');
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id || '')) return send(res, 404, { ok: false, error: 'not found' });
    const q = new URL(req.url, 'http://x').searchParams;
    if (sub === '' && m === 'DELETE') {
      const b = await body();
      if (b.confirm !== id) return send(res, 400, { ok: false, error: `confirm with {"confirm":"${id}"}` });
      return send(res, 200, await bots.remove(id));
    }
    if (sub === 'settings' && m === 'POST') return send(res, 200, { ok: true, bot: await bots.updateSettings(id, await body()) });
    if (sub === 'effective' && m === 'GET') return send(res, 200, { ok: true, ...(await bots.effective(id)) });
    if (sub === 'sync' && m === 'POST') return send(res, 200, { ok: true, sync: await bots.syncBot(id) });
    if (sub === 'sync-request' && m === 'POST') { const b = await body(); const r = await bots.webhookSyncRequest(id, { force: b.force === true, threadId: b.threadId || null, base: originOf(req) }); return send(res, 200, { ok: true, ...r }); }
    if (sub === 'threads' && m === 'GET') return send(res, 200, { ok: true, threads: bots.threads(id) });
    if (sub === 'thread' && m === 'GET') {
      const tid = q.get('thread') || '';
      return send(res, 200, { ok: true, messages: bots.thread(id, tid), ...(tid ? { usage: bots.threadUsage(id, tid), queued: bots.queued(id, tid) } : {}) });
    }
    if (sub === 'thread' && m === 'POST') { const b = await body(); if (b.closed === true) return send(res, 200, { ok: true, ...bots.closeThread(id, b.thread) }); return send(res, 200, { ok: true, thread: bots.renameThread(id, b.thread, b.title) }); }
    if (sub === 'send' && m === 'POST') { const b = await body(); return send(res, 200, { ok: true, ...bots.send(id, { text: b.text, thread: b.thread || null, base: originOf(req) }) }); }
    if (sub === 'stop' && m === 'POST') { const b = await body(); return send(res, 200, { ok: true, ...(await bots.stop(id, String(b.thread || ''))) }); }
    if (sub === 'queue' && m === 'POST') { const b = await body(); return send(res, 200, { ok: true, ...bots.unqueue(id, String(b.thread || ''), String(b.remove || '')) }); }
    if (sub === 'progress' && m === 'GET') return send(res, 200, { ok: true, ...(await bots.progress(id, q.get('thread') || null)) });
    if (sub === 'seen' && m === 'POST') return send(res, 200, { ok: true, bot: bots.seen(id) });
    if (sub === 'memory' && m === 'GET') return send(res, 200, { ok: true, ...(await bots.memory(id)) });
    if (sub === 'memory/clear' && m === 'POST') {
      const b = await body();
      if (b.confirm !== id) return send(res, 400, { ok: false, error: `confirm with {"confirm":"${id}"}` });
      return send(res, 200, { ok: true, ...(await bots.clearMemory(id)) });
    }
    if (sub === 'skills' && m === 'GET') return send(res, 200, { ok: true, skills: await bots.skills(id) });
    if (sub === 'health' && m === 'GET') return send(res, 200, { ok: true, ...(await bots.health(id)) });
    if (sub === 'soul' && m === 'GET') return send(res, 200, { ok: true, ...(await bots.soul(id)) });
    if (sub === 'soul' && m === 'PUT') { const b = await body(); return send(res, 200, { ok: true, ...(await bots.setSoul(id, b.soul)) }); }
    if (sub === 'panel' && m === 'GET') return send(res, 200, { ok: true, ...(await bots.webhookPanel(id)) });
    return send(res, 404, { ok: false, error: 'not found' });
  }

  async function handle(req, res, p) {
    try { return await route(req, res, p); }
    catch (err) { return send(res, err.status || 500, { ok: false, error: String(err?.message || err), ...(err.reason ? { reason: err.reason } : {}), ...(err.code && typeof err.code === 'string' && !/^E[A-Z]+$/.test(err.code) ? { code: err.code } : {}), ...(err.errors ? { errors: err.errors } : {}) }); }
  }

  return { handle, auth, secrets, bots };
}
