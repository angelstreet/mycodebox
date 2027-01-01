// Bots service (T22, T27, T30c, T30d): the Hermes bots of the Bots tab. The pure rules are in bots-model.js; this file
// holds the I/O: <state>/bots.json (the bot records, no secret), <state>/bots/<id>/{state.json,threads.json,messages.jsonl},
// the ssh calls to the Hermes host, the reply notification and the Langfuse trace of each turn.
// Phase S: <state>/bots-shared.json is the shared layer (bots-shared.js); every save of it, of a bot's settings or of a
// bot's personality writes the merge into the Hermes profile (scripts/hermes/mcb_profile_apply.py on the host).
//
// A send returns at once with the bot `working`; the ssh child runs in the background and its exit turns the bot `done`
// (reply, unread, push) or `failed` (reason). One turn per thread, several threads in parallel (maxTurnsOf). A server restart during a turn sends the
// owner's message again once (only when no acting connector was on), so its reply is not lost; otherwise the cut turn
// fails and the bubble offers Retry.
import * as L from './bots-ladder.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as M from './bots-model.js';
import * as S from './bots-shared.js';
import { validateBots } from './boards-config.js';
import { leaseAgent } from './bot-guard.js';
import { gateConfig, gateLane, laneRegistered } from './scripts/bot-gate.js';
import { viewNameError, MAX_BYTES } from './file-view.js';
import * as W from './webhook-bots.js';
import * as BP from './bot-panel.js';

const SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const hash = (s) => createHash('sha1').update(s).digest('hex');
const SCRIPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'scripts', 'hermes');

// ssh <host> <cmd> with stdin. -> {stdout, stderr, sshCode, timedOut}. Never throws.
// `onChild` hands the spawned ssh to the caller (a turn keeps its pid, so a restart can stop the orphan it leaves).
export function sshRunner({ connectTimeoutS = 8 } = {}) {
  return (host, cmd, { input = '', timeoutMs = 60000, onChild = null } = {}) => new Promise((resolve) => {
    if (!SSH_HOST_RE.test(host || '')) return resolve({ stdout: '', stderr: 'bad ssh host', sshCode: 255, timedOut: false });
    let out = '', err = '', timedOut = false, done = false;
    const ch = spawn('ssh', ['-o', `ConnectTimeout=${connectTimeoutS}`, '-o', 'BatchMode=yes', host, cmd], { stdio: ['pipe', 'pipe', 'pipe'] });
    if (onChild) { try { onChild(ch); } catch { /* a caller's bookkeeping never breaks the call */ } }
    const t = setTimeout(() => { timedOut = true; ch.kill('SIGKILL'); }, timeoutMs);
    ch.stdout.on('data', (d) => { if (out.length < 400000) out += d; });
    ch.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
    const finish = (code) => { if (done) return; done = true; clearTimeout(t); resolve({ stdout: out, stderr: err, sshCode: code ?? 255, timedOut }); };
    ch.on('error', (e) => { err += String(e.message); finish(255); });
    ch.on('close', finish);
    ch.stdin.on('error', () => {});
    ch.stdin.end(input);
  });
}

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, v) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
const httpErr = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// The ssh child of a turn whose server process died (systemd KillMode=process leaves it running, and it would run the
// same Hermes turn beside the resent one). /proc confirms the pid is still our ssh for this profile before the signal,
// so a pid the kernel has reused for another process is left alone. False: nothing to stop.
export function stopOrphanProcess(pid, profile) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  let argv;
  try { argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch { return false; }
  if (!/(^|\/)ssh$/.test(argv[0] || '') || !argv.some((a) => a.includes(profile))) return false;
  try { process.kill(pid, 'SIGKILL'); return true; } catch { return false; }
}

const releaseBotLeases = (id) => new Promise((resolve, reject) => {
  // the service's PATH has no ~/.local/bin
  execFile(path.join(os.homedir(), '.local/bin/vpt-lease'), ['release', '--agent', leaseAgent(id)], { timeout: 30000 }, (err) => (err ? reject(err) : resolve()));
});

export function createBotsService({ quota = () => null, releaseLeases = releaseBotLeases, stateDir, run = sshRunner(), notify = () => {}, trace = null, now = () => Date.now(), redact = (s) => s,
  uploadsDir = path.join(os.homedir(), '.ghosty', 'uploads'), stopOrphan = stopOrphanProcess,
  host = process.env.GHOSTY_HERMES_HOST || 'openclaw', hermes = M.HERMES_DEFAULTS, timeoutS = Number(process.env.GHOSTY_HERMES_TIMEOUT_S) || M.DEFAULT_TIMEOUT_S,
  maxTurnS = Number(process.env.GHOSTY_HERMES_MAX_TURN_S) || M.MAX_TURN_S,
  scriptsDir = SCRIPTS_DIR, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retryMs = 5000,
  // webhook bots (webhook-bots.js): the secrets store, the HTTP client, the public base of the reply URL, the push to open dashboards
  secrets = null, fetchImpl = (...a) => globalThis.fetch(...a), publicUrl = process.env.GHOSTY_PUBLIC_URL || process.env.PUBLIC_URL || '', onChange = () => {},
  // Grok Bot right panel: bot-scoring view builder and the checkout folder of a project (server.js passes both)
  scoring = null, projectRoot = null } = {}) {   // sleep, retryMs: the wait between two tries on an unreachable host
  const botsFile = path.join(stateDir, 'bots.json');
  const sharedFile = path.join(stateDir, 'bots-shared.json');
  const gateFile = path.join(stateDir, 'bots-gate.json');
  const dirOf = (id) => path.join(stateDir, 'bots', id);
  const iso = () => new Date(now()).toISOString();
  const inflight = new Map();   // bot id -> promise of all its running turns (tests await it)
  const live = new Set();   // `<bot id>/<thread id>` of the turns this process runs or collects
  const stopping = new Set();   // turn ids the owner stopped: their turn ends as `stopped`, not failed
  const syncing = new Map();   // bot id -> the profile write in progress, so parallel turns share it
  const progressCache = new Map();   // `<bot id>/<thread id>` -> { key, at, data }: the dashboard polls faster than a live host read should
  const PROGRESS_CACHE_MS = 4000;
  const GRACE_S = 120;   // past the turn's own timeout, the time left for its output to come back before it is killed
  const syncedProfiles = new Set();   // bot ids whose profile this process has written (the uploads root is in it)

  function config() {
    let text;
    try { text = fs.readFileSync(botsFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { version: 1, bots: [] }; throw httpErr(503, `bots.json: unreadable (${e.code})`); }
    let cfg; try { cfg = JSON.parse(text); } catch (e) { throw httpErr(503, `bots.json: not valid JSON (${e.message})`); }
    // Existing files are read with reserved ids tolerated, so a bot that was configured before an id was reserved never
    // takes the whole dashboard down; writes (saveConfig) and Hermes create still refuse a reserved id.
    const errors = validateBots(cfg, { allowReserved: true });
    if (errors.length) throw httpErr(503, 'bots.json is invalid', { errors: errors.map((e) => `bots.json: ${e}`) });
    return cfg;
  }
  function saveConfig(cfg) {
    const errors = validateBots(cfg);
    if (errors.length) throw httpErr(422, errors.join('; '));
    writeJson(botsFile, cfg);
  }
  // The ids scripts/bot-gate.js clears for the codebox connector (a listed bot still needs a checkout folder: the gate
  // refuses without one). Read on every use, so adding the bot to the file shows up in the panel at once.
  function codeboxGate() {
    const cfg = readJson(gateFile, null);
    const bots = cfg && typeof cfg.bots === 'object' && cfg.bots ? cfg.bots : {};
    return new Set(Object.keys(bots).filter((id) => bots[id] && typeof bots[id] === 'object' && bots[id].checkout));
  }
  function hermesBot(id) {
    const b = config().bots.find((x) => x.id === id);
    if (!b) throw httpErr(404, 'no such bot');
    if (b.type !== 'hermes') throw httpErr(400, `${b.type} bots have no ${b.type === 'webhook' ? 'Hermes setup' : 'chat here yet'}; only Hermes bots have this`);
    return b;
  }
  // A bot the chat works with: a Hermes bot or a webhook bot (a Grok Bot agent reached over HTTP, webhook-bots.js).
  function chatBot(id) {
    const b = config().bots.find((x) => x.id === id);
    if (!b) throw httpErr(404, 'no such bot');
    if (b.type !== 'hermes' && b.type !== 'webhook') throw httpErr(400, `${b.type} bots are not built yet; only Hermes and webhook bots can chat here`);
    return b;
  }
  const isWebhook = (b) => b?.type === 'webhook';
  // the latest Grok Bot usage snapshot (pushed on demand), re-read only when the file changes
  const usageFile = path.join(stateDir, 'grokbot-usage.json');
  let usageSnap = { key: '', data: null };
  // Grok Bot reports no token counts: estimate them from the bot's stored messages (mirrored conversation + dashboard sends),
  // ~4 characters per token, over the same 14-day window as the Hermes chips. Marked estimated so the UI never shows it as exact.
  const estCache = new Map();
  function estimatedUsage(b) {
    const file = path.join(dirOf(b.id), 'messages.jsonl');
    let st = null; try { st = fs.statSync(file); } catch {}
    const key = st ? `${st.mtimeMs}:${st.size}:${new Date(now()).toISOString().slice(0, 10)}` : 'none';
    const hit = estCache.get(b.id);
    if (hit && hit.key === key) return hit.usage;
    const start = now() - 14 * 86400000, today = new Date(now()).toISOString().slice(0, 10);
    let chars = 0, todayChars = 0;
    for (const m of st ? messagesOf(b.id) : []) {
      if (m.from !== 'owner' && m.from !== 'bot') continue;
      const at = Date.parse(m.at);
      if (!Number.isFinite(at) || at < start) continue;
      const n = String(m.text || '').length;
      chars += n;
      if (new Date(at).toISOString().slice(0, 10) === today) todayChars += n;
    }
    const usage = chars ? { totalTokens: Math.round(chars / 4), todayTokens: Math.round(todayChars / 4), todayFresh: true, windowDays: 14, estimated: true } : null;
    estCache.set(b.id, { key, usage });
    return usage;
  }
  function grokSnapshot() {
    let st; try { st = fs.statSync(usageFile); } catch { return null; }
    const key = `${st.mtimeMs}:${st.size}`;
    if (usageSnap.key !== key) usageSnap = { key, data: readJson(usageFile, null) };
    return usageSnap.data;
  }
  const badgeOf = (b) => b.badge || b.model || W.DEFAULT_BADGE;
  let baseHint = '';   // the dashboard's own origin, seen on the last send: the reply URL's base when no public URL is set
  const hostOf = (b) => b.host || host;

  // ---- the shared layer ----
  // Missing file -> the seed (written on the first save). An unreadable or invalid file stops every bot write (503).
  function sharedCfg() {
    let text;
    try { text = fs.readFileSync(sharedFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return S.defaultShared(); throw httpErr(503, `bots-shared.json: unreadable (${e.code})`); }
    let cfg; try { cfg = JSON.parse(text); } catch (e) { throw httpErr(503, `bots-shared.json: not valid JSON (${e.message})`); }
    const errors = S.validateShared(cfg);
    if (errors.length) throw httpErr(503, 'bots-shared.json is invalid', { errors: errors.map((e) => `bots-shared.json: ${e}`) });
    return cfg;
  }
  // The host scripts are pushed once per server process (so a deploy refreshes them), before the first profile write.
  let installed = null;
  const envSeen = new Map();   // bot id -> {MCB_RO_X: true|false} from the last sync (whether a read token is on the VM; never a value)
  function ensureInstalled(h) {
    if (!installed) {
      installed = (async () => {
        for (const name of M.HOST_SCRIPTS) {
          const r = await run(h, M.installCommand(name, hermes), { input: fs.readFileSync(path.join(scriptsDir, name), 'utf8'), timeoutMs: 30000 });
          if (r.timedOut || r.sshCode !== 0) throw new Error(`could not install ${name} on the Hermes host: ${redact(lastLine(r.stderr) || `exit ${r.sshCode}`)}`);
        }
      })();
      installed.catch(() => { installed = null; });
    }
    return installed;
  }
  // One profile <- shared + own. -> {id, ok, changed?, error?}; never throws.
  // What the profile holds now (model, personality) -> {ok, cur} | {ok:false, error}; the applier writes nothing in this mode.
  async function readProfile(b) {
    await ensureInstalled(hostOf(b));
    const r = await run(hostOf(b), M.applyCommand(hermes), { input: JSON.stringify({ profile: M.profileOf(b.id), read: true }), timeoutMs: 30000 });
    let out = null; try { out = JSON.parse(String(r.stdout || '').trim().split('\n').filter(Boolean).pop()); } catch {}   // not lastLine(): it cuts at 200 characters
    if (r.sshCode === 3) return { ok: false, error: `the Hermes profile ${M.profileOf(b.id)} is missing on the host` };
    if (r.timedOut || r.sshCode !== 0 || !out?.ok) return { ok: false, error: redact(out?.error || lastLine(r.stderr) || (r.timedOut ? 'timeout' : `exit ${r.sshCode}`)) };
    return { ok: true, cur: out.current };
  }
  const saveBot = (b) => { const cfg = config(); saveConfig({ ...cfg, bots: cfg.bots.map((x) => (x.id === b.id ? b : x)) }); return b; };
  // Take the Hermes-side edits into bots.json (Hermes wins when newer than the last save here). -> {ok, bot, pulled} | {ok:false, error}
  async function pullBot(b, shared = sharedCfg()) {
    const p = await readProfile(b);
    if (!p.ok) return p;
    const m = S.reconcileBot(shared, b, p.cur);
    if (!m.pulled.length) return { ok: true, bot: b, pulled: [] };
    return { ok: true, bot: saveBot({ ...m.bot, applied: { ...(b.applied || {}), ...S.appliedOf(shared, m.bot) } }), pulled: m.pulled };
  }
  async function syncBot(b, shared = sharedCfg()) {
    try {
      const pl = await pullBot(b, shared);   // first read the profile: a field changed in Hermes is never overwritten
      if (!pl.ok) return { id: b.id, ok: false, error: pl.error };
      b = pl.bot;
      await ensureInstalled(hostOf(b));
      const r = await run(hostOf(b), M.applyCommand(hermes), { input: JSON.stringify(S.profileApply(shared, b)), timeoutMs: 30000 });
      let out = null; try { out = JSON.parse(String(r.stdout || '').trim().split('\n').filter(Boolean).pop()); } catch {}   // not lastLine(): a new profile's `changed` list is over 200 characters
      if (r.sshCode === 3) return { id: b.id, ok: false, error: `the Hermes profile ${M.profileOf(b.id)} is missing on the host` };
      if (r.timedOut || r.sshCode !== 0 || !out?.ok) return { id: b.id, ok: false, error: redact(out?.error || lastLine(r.stderr) || (r.timedOut ? 'timeout' : `exit ${r.sshCode}`)) };
      envSeen.set(b.id, { ...(out.env || {}) });
      const applied = S.appliedOf(shared, b);
      if (JSON.stringify(applied) !== JSON.stringify(b.applied)) saveBot({ ...(config().bots.find((x) => x.id === b.id) || b), applied });
      syncedProfiles.add(b.id);
      return { id: b.id, ok: true, changed: out.changed || [], ...(pl.pulled.length ? { pulled: pl.pulled } : {}) };
    } catch (e) { return { id: b.id, ok: false, error: redact(String(e.message || e)) }; }
  }
  async function syncAll() {
    const shared = sharedCfg();
    const out = [];
    for (const b of config().bots.filter((x) => x.type === 'hermes')) out.push(await syncBot(b, shared));   // one at a time: one ssh host
    return out;
  }
  async function sharedSkills() {
    const r = await run(host, M.sharedSkillsCommand(hermes), { timeoutMs: 30000 });
    if (r.timedOut || r.sshCode !== 0) throw httpErr(502, `Hermes host: ${redact(lastLine(r.stderr) || (r.timedOut ? 'timeout' : `exit ${r.sshCode}`))}`);
    return M.parseSkills(r.stdout);
  }
  const getShared = () => ({ shared: sharedCfg(), toolsets: M.TOOLSETS, models: M.MODELS, kinds: S.KINDS, blocked: S.WRITE_TOOLSETS });
  async function putShared(body) {
    const p = S.sharedPatch(sharedCfg(), body || {});
    if (!p.ok) throw httpErr(422, p.errors.join('; '), { errors: p.errors });
    // A legacy bot (a full `toolsets` list, no own switches) is read against the shared list of the moment, so a toolset
    // newly switched on in the shared list would read as the bot's own "off" and never reach it. Freeze each one into
    // own switches against the shared list it was saved under before that list changes.
    const old = sharedCfg();
    if ('toolsets' in (body || {})) {
      const cfg = config();
      const legacy = (b) => Array.isArray(b.toolsets) && !b.toolsetsOn && !b.toolsetsOff;
      if (cfg.bots.some(legacy)) saveConfig({ ...cfg, bots: cfg.bots.map((b) => {
        if (!legacy(b)) return b;
        const { toolsets, ...rest } = b; const o = S.overridesFrom(old, toolsets);
        return { ...rest, toolsetsOn: o.on, toolsetsOff: o.off };
      }) });
    }
    writeJson(sharedFile, p.patch);
    return { ...getShared(), sync: await syncAll() };
  }
  // What the bot's panel shows: every item with its source (shared | own | blocked) and whether it is on.
  // Two prerequisites are checked on the way, because the panel is where a bot is asked to do its work (2026-12-07):
  // the lane bots-gate.json gives it must be a registered integration repo (else its ships are refused), and its repo
  // copy must exist on the Hermes host (else the fs connector on {clone} is not mounted and stays off).
  async function repoOnHost(b) {
    if (!b.repo?.clone) return null;
    try { return M.repoPresent((await run(hostOf(b), M.repoPresentCommand(b.repo.clone), { timeoutMs: 10000 })).stdout); } catch { return null; }
  }
  function laneState(b) {
    const lane = gateLane(gateConfig(stateDir), b.id);
    return { lane, registered: lane ? laneRegistered(lane, stateDir) : null };
  }
  function warningsFor(b, lane, cloneExists) {
    const w = [];
    if (lane.lane && lane.registered === false) w.push({ code: 'lane-missing',
      message: `This bot's integration lane "${lane.lane}" is not in integration.json: its ships are refused until the lane is added.` });
    if (b.repo && cloneExists === false) w.push({ code: 'clone-missing',
      message: `The repo copy ${b.repo.clone} is not on the Hermes host: the repo connector stays off until it exists.` });
    return w;
  }
  async function effective(id) {
    let b = hermesBot(id);
    const shared = sharedCfg();
    try { const p = await pullBot(b, shared); if (p.ok) b = p.bot; } catch { /* host down: show what bots.json holds */ }
    const seen = envSeen.get(b.id);
    const cloneExists = await repoOnHost(b), lane = laneState(b);
    const laneWarn = lane.lane && lane.registered === false ? `ship is refused until the lane "${lane.lane}" is in integration.json` : null;
    const connectors = S.connectorView(shared, b, codeboxGate(), { repoReady: cloneExists !== false }).map((c) => {
      const row = c.auth ? { ...c, authSet: seen && c.auth.env in seen ? seen[c.auth.env] : null } : c;
      return c.kind === 'codebox' && laneWarn ? { ...row, warn: laneWarn } : row;
    });
    return { toolsets: S.toolsetView(shared, b), connectors, models: S.modelChain(shared, b),
      soul: { shared: shared.soul, own: b.soulOwn || '' }, skillsDir: shared.skillsDir,
      repo: b.repo ? { ...b.repo, cloneExists } : null, lane, warnings: warningsFor(b, lane, cloneExists), readOnly: shared.readOnly };
  }

  const stateOf = (id) => readJson(path.join(dirOf(id), 'state.json'), { unread: 0 });
  const setState = (id, ev) => { const s = M.nextState(stateOf(id), ev); writeJson(path.join(dirOf(id), 'state.json'), s); return s; };
  const threadsOf = (id) => readJson(path.join(dirOf(id), 'threads.json'), { threads: [] });
  const setThreads = (id, v) => writeJson(path.join(dirOf(id), 'threads.json'), v);
  // The Grok Bot watcher's last heartbeat (<state>/bots/watcher-heartbeat.json): written atomically on each POST, read for the UI.
  const heartbeatFile = path.join(stateDir, 'bots', 'watcher-heartbeat.json');
  function appendMsg(id, m) {
    fs.mkdirSync(dirOf(id), { recursive: true });
    const msg = { id: randomUUID(), at: iso(), ...m, text: redact(String(m.text || '')) };
    fs.appendFileSync(path.join(dirOf(id), 'messages.jsonl'), JSON.stringify(msg) + '\n');
    return msg;
  }
  function messagesOf(id, thread) {
    let text = ''; try { text = fs.readFileSync(path.join(dirOf(id), 'messages.jsonl'), 'utf8'); } catch {}
    return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((m) => m && (!thread || m.thread === thread));
  }

  const usageCache = new Map();   // bot id -> { key, bot, threads }: the token chip shapes, recomputed when messages.jsonl moves
  // The bot's turns grouped for the token chips: `bot` = its primary model's tokens over the window, `threads` = the same
  // per thread. Cached by the messages file's size + mtime and by UTC day (today's split rolls over at midnight).
  function usageIndex(b) {
    const file = path.join(dirOf(b.id), 'messages.jsonl');
    let st = null; try { st = fs.statSync(file); } catch {}
    const key = st ? `${st.mtimeMs}:${st.size}:${new Date(now()).toISOString().slice(0, 10)}` : 'none';
    const hit = usageCache.get(b.id);
    if (hit && hit.key === key) return hit;
    const msgs = st ? messagesOf(b.id) : [];
    const model = b.model || M.DEFAULT_MODEL;
    const byThread = new Map();
    for (const m of msgs) { if (!m.thread) continue; if (!byThread.has(m.thread)) byThread.set(m.thread, []); byThread.get(m.thread).push(m); }
    const out = { key, bot: M.usageSummary(msgs, { model, now: now() }), threads: new Map() };
    for (const [id, list] of byThread) out.threads.set(id, M.usageSummary(list, { model, now: now() }));
    usageCache.set(b.id, out);
    return out;
  }

  // Server start (owner 2026-12-07): a turn started on the Hermes host runs there on its own (detached), so it is
  // reattached and its reply lands as if nothing happened; it is never sent again. A turn that never started there (the
  // restart hit while preparing, or a turn from before detached turns) follows recoverTurn's rule: the owner's message
  // is sent again once when no acting connector is on, otherwise the thread says "Send again".
  function recover() {
    let cfg; try { cfg = config(); } catch { return; }
    for (const b of cfg.bots) {
      // a webhook turn lives at the bot, not here: its reply still comes to /reply after a restart; only an expired one fails
      if (isWebhook(b)) { try { expireWebhook(b); drain(b.id); } catch (e) { console.error(`[bots] webhook ${b.id}:`, e.message); } continue; }
      for (const running of M.runsOf(stateOf(b.id))) {
        if (live.has(`${b.id}/${running.thread}`)) continue;
        const { thread: threadId, msgId, at, deadline, launchToolsets = null, fallback = false } = running;
        // not started on the host (the restart hit while preparing, or a turn from before detached turns): nothing to reattach
        if (b.type !== 'hermes' || !running.started || !msgId || !M.TURN_ID_RE.test(msgId)) { recoverTurn(b, running); continue; }
        const text = (messagesOf(b.id, threadId).find((m) => m.id === msgId) || {}).text || '';
        const start = Date.parse(at) || now();
        const p = collect(b, msgId, deadline)
          .then((res) => finishTurn(b, threadId, msgId, text, res, start, launchToolsets, fallback))
          .catch((e) => finishTurn(b, threadId, msgId, text, { ok: false, reason: `could not collect the turn: ${e.message}`, reply: '', usage: null }, start, launchToolsets));
        track(b.id, threadId, p);
      }
      try { drain(b.id); } catch (e) { console.error(`[bots] queue ${b.id}:`, e.message); }   // a queue kept across the restart
    }
  }
  // Follow one turn of a bot: inflight.get(id) settles when all of them have.
  function track(id, thread, promise) {
    const key = `${id}/${thread}`;
    live.add(key);
    const one = promise.finally(() => {
      live.delete(key);
      if (![...live].some((k) => k.startsWith(`${id}/`))) inflight.delete(id);
      try { drain(id); } catch (e) { console.error(`[bots] queue ${id}:`, e.message); }   // after live.delete: the next turn of this thread is tracked anew
    });
    inflight.set(id, Promise.all([inflight.get(id), one]));
  }
  const maxTurns = (b) => { if (isWebhook(b)) return W.WEBHOOK_MAX_TURNS; try { return M.maxTurnsOf(S.connectorView(sharedCfg(), b).filter((c) => c.on)); } catch { return 1; } };
  function ensureSynced(b) {
    if (syncedProfiles.has(b.id)) return Promise.resolve({ ok: true });
    if (!syncing.has(b.id)) syncing.set(b.id, syncBot(b).finally(() => syncing.delete(b.id)));
    return syncing.get(b.id);
  }
  function recoverTurn(b, running) {
    try { if (M.canAutoResend(running, S.connectorView(sharedCfg(), b).filter((c) => c.on)) && resendLostTurn(b, running)) return; }
    catch (e) { console.error(`[bots] resend ${b.id}:`, e.message); }
    appendMsg(b.id, { thread: running.thread, from: 'system', text: 'The server restarted during this turn; its reply was lost. Send again.', error: 'restart' });
    setState(b.id, { type: 'fail', thread: running.thread, reason: 'server restarted during the turn', at: iso() });
  }
  // -> true when the turn is running again; false when it cannot be (no owner message to resend, thread closed).
  function resendLostTurn(b, running) {
    const src = running.msgId ? messagesOf(b.id, running.thread).find((m) => m.id === running.msgId) : null;
    if (!src || src.from !== 'owner') return false;
    const th = M.findThread(threadsOf(b.id), running.thread);
    if (!th || th.closedAt) return false;
    if (stopOrphan(running.pid, M.profileOf(b.id))) console.log(`[bots] stopped the ssh of ${b.id}'s lost turn (pid ${running.pid})`);
    launch(b, th, src.text, src, (Number(running.attempt) || 0) + 1);
    return true;
  }

  // The model badge: what the running turn is on, else what the next message would be sent to.
  function activeModel(b, s) {
    const running = M.runsOf(s).findLast((r) => r.model);
    if (running) return running.model;
    try { return L.planLadder(S.modelChain(sharedCfg(), b), quota(), now()).stages[0]?.models[0].model || b.model || M.DEFAULT_MODEL; }
    catch { return b.model || M.DEFAULT_MODEL; }
  }

  function publicBot(b, { watcherStale = false } = {}) {
    if (isWebhook(b)) expireWebhook(b);
    const s = stateOf(b.id);
    const base = { id: b.id, label: b.label, type: b.type, project: b.project || null, goals: b.goals || [], color: M.colorOf(b), unread: s.unread || 0 };
    if (isWebhook(b)) {
      const badge = badgeOf(b);
      return { ...base, status: M.statusOf(s), error: M.statusOf(s) === 'failed' ? s.lastError : null, model: badge, activeModel: badge, badge, usage: usageIndex(b).bot,
        lastReplyAt: s.lastReplyAt || null, runningThreads: M.runsOf(s).map((r) => r.thread), maxTurns: W.WEBHOOK_MAX_TURNS, accent: b.color || null, share: W.usageShareOf(grokSnapshot(), b), usage: estimatedUsage(b), ...webhookReady(b), watcherStale: !!watcherStale };
    }
    if (b.type !== 'hermes') return { ...base, status: 'idle', disabled: true, reason: `${b.type} bots are not built in the Bots tab yet` };
    return { ...base, status: M.statusOf(s), error: M.statusOf(s) === 'failed' ? s.lastError : null, model: b.model || M.DEFAULT_MODEL, activeModel: activeModel(b, s),
      usage: usageIndex(b).bot,   // the token chip of the bot's row in the session list
      toolsets: safeToolsets(b), profile: M.profileOf(b.id), lastReplyAt: s.lastReplyAt || null, runningThreads: M.runsOf(s).map((r) => r.thread), maxTurns: maxTurns(b) };
  }

  function safeToolsets(b) { try { return S.toolsetView(sharedCfg(), b).filter((t) => t.on).map((t) => t.id); } catch { return M.allowedToolsets(b.toolsets); } }

  function list() {
    const watcher = watcherHeartbeat();
    const stale = !watcher || watcher.stale;
    return { bots: config().bots.map((b) => publicBot(b, { watcherStale: stale })), colors: M.BOT_COLORS, models: M.MODELS, toolsets: M.TOOLSETS, defaultToolsets: M.DEFAULT_TOOLSETS, watcher };
  }

  function threads(id) {
    const b = chatBot(id);
    const idx = usageIndex(b);
    return M.sortedThreads(threadsOf(id)).map(({ sessionId, ...t }) => ({ ...t, resumable: !!sessionId, usage: idx.threads.get(t.id) || null }));
  }
  function thread(id, threadId) {
    chatBot(id);
    if (!M.findThread(threadsOf(id), threadId)) throw httpErr(404, 'no such thread');
    return messagesOf(id, threadId);
  }
  // The dock's usage line for a bot thread: the same shape a session's GET /api/session-usage returns.
  function threadUsage(id, threadId) {
    const b = chatBot(id);
    if (!M.findThread(threadsOf(id), threadId)) throw httpErr(404, 'no such thread');
    if (isWebhook(b)) return null;   // a Grok Bot reports no tokens: no usage line
    return M.usageDetail(messagesOf(id, threadId), { model: b.model || M.DEFAULT_MODEL });
  }
  // Rename only: the thread keeps its id, Hermes session and place in the list (lastAt is untouched).
  function renameThread(id, threadId, title) {
    chatBot(id);
    const store = threadsOf(id);
    if (!M.findThread(store, threadId)) throw httpErr(404, 'no such thread');
    if (String(title ?? '').trim().length > M.MAX_TITLE) throw httpErr(422, `title: at most ${M.MAX_TITLE} characters`);
    const t = M.cleanTitle(title);
    if (!t) throw httpErr(422, 'title: required');
    setThreads(id, M.renameThread(store, threadId, t));
    const { sessionId, ...pub } = M.findThread(threadsOf(id), threadId);
    return { ...pub, resumable: !!sessionId };
  }

  // Close a thread: it leaves the list, its messages stay. Allowed while the bot answers (a late reply is kept, the thread stays closed).
  function closeThread(id, threadId) {
    chatBot(id);
    const store = threadsOf(id);
    const th = M.findThread(store, threadId);
    if (!th || th.closedAt) throw httpErr(404, 'no such thread');
    setThreads(id, M.closeThread(store, threadId, iso()));
    return { id: threadId, closed: true };
  }

  async function create({ label, project = null, model = M.DEFAULT_MODEL } = {}) {
    const cfg = config();
    const id = M.slugOf(label, cfg.bots.map((b) => b.id));
    const bot = { id, label: String(label || '').trim(), type: 'hermes', project: project ? String(project).trim() : null, model, toolsets: [...M.DEFAULT_TOOLSETS], profile: M.profileOf(id) };
    const errs = M.validateHermesBot(bot);
    if (errs.length) throw httpErr(422, errs.join('; '));
    const r = await run(host, M.profileCreateCommand(id, hermes), { timeoutMs: 120000 });
    if (r.timedOut || r.sshCode !== 0) throw httpErr(502, `could not create the Hermes profile ${M.profileOf(id)}: ${redact(lastLine(r.stderr) || lastLine(r.stdout) || `exit ${r.sshCode}`)}`);
    saveConfig({ ...cfg, bots: [...cfg.bots, bot] });
    const sync = await syncBot(bot);
    // The gateway keeps a profile's connectors in memory and picks new ones up on its own tick (up to two minutes); issue
    // the reload now so the bot's first message already has its tools. Informational: a failed reload never undoes the bot.
    const reload = await reloadConnectors(bot);
    const gate = S.connectorView(sharedCfg(), bot, codeboxGate()).filter((c) => c.inert === 'gate');
    const warn = gate.length ? `the ${gate.map((c) => c.id).join(', ')} connector does nothing until the bot "${bot.id}" is listed in bots-gate.json` : null;
    return { ...publicBot(bot), sync, ...(reload ? { reload } : {}), ...(warn ? { warn } : {}) };
  }

  // One `/reload mcp` on the new profile: the gateway reconciles the profile's live MCP servers with the config mycodebox
  // just wrote, instead of waiting for its housekeeping tick. -> {ok, detail} | null (no connector on: nothing to do).
  async function reloadConnectors(b) {
    const on = S.connectorView(sharedCfg(), b).filter((c) => c.on);
    if (!on.length) return null;
    try {
      const r = await run(hostOf(b), M.mcpReloadCommand(b.id, hermes), { timeoutMs: 150000 });
      const res = M.reloadResult(r);
      return { ...res, detail: redact(res.detail) };
    } catch (e) { return { ok: false, detail: redact(String(e.message || e)) }; }
  }

  async function remove(id) {
    const b = hermesBot(id);
    if (inflight.has(id)) throw httpErr(409, 'a turn is running; wait for it to end');
    const r = await run(hostOf(b), M.profileDeleteCommand(id, hermes), { timeoutMs: 120000 });
    const gone = r.sshCode === 0 || /does not exist/i.test(r.stderr + r.stdout);
    if (!gone) throw httpErr(502, `could not delete the Hermes profile ${M.profileOf(id)}: ${redact(lastLine(r.stderr) || `exit ${r.sshCode}`)}`);
    const cfg = config();
    saveConfig({ ...cfg, bots: cfg.bots.filter((x) => x.id !== id) });
    usageCache.delete(id);
    fs.rmSync(dirOf(id), { recursive: true, force: true });
    return { ok: true };
  }

  async function updateSettings(id, body) {
    hermesBot(id);
    const p = M.settingsPatch(body);
    if (!p.ok) throw httpErr(422, p.errors.join('; '));
    // A full tools list from the panel is kept as the bot's own switches against the shared list (only the differences).
    const { toolsets, ...patch } = p.patch;
    if (toolsets) { const o = S.overridesFrom(sharedCfg(), toolsets); patch.toolsetsOn = o.on; patch.toolsetsOff = o.off; }
    const cfg = config();
    saveConfig({ ...cfg, bots: cfg.bots.map((b) => {
      if (b.id !== id) return b;
      const next = { ...b, ...patch };
      if ('model' in patch) next.ownAt = { ...(b.ownAt || {}), model: Date.now() };   // the merge rule compares this with the profile file's time
      if ('goals' in patch) next.ownAt = { ...(next.ownAt || {}), soul: Date.now() };   // the goals are part of SOUL.md
      if (toolsets) delete next.toolsets;
      return next;
    }) });
    const b = config().bots.find((x) => x.id === id);
    // a colour is the dashboard's own: nothing to send to the Hermes host
    if (Object.keys(p.patch).every((k) => k === 'color')) return publicBot(b);
    return { ...publicBot(b), sync: await syncBot(b) };
  }

  // Start a turn in the background and record it as `running`; `msg` is the owner message it answers (send draws one,
  // recover reuses the one on disk). `attempt` counts the automatic resends, so a restart can never loop.
  function launch(b, th, text, msg, attempt = 0) {
    setState(b.id, { type: 'send', thread: th.id, msgId: msg.id, at: msg.at, attempt });
    track(b.id, th.id, isWebhook(b) ? webhookTurn(b, th, text, msg) : turn(b, th, text, msg));
  }

  // send -> {msg, thread}; the reply lands later in the thread.
  function send(id, { text, thread: threadId = null, base = '' } = {}) {
    const b = chatBot(id);
    if (base) baseHint = base;
    const raw = String(text ?? '').trim();
    if (!raw) throw httpErr(400, 'empty message');
    const runs = M.runsOf(stateOf(id)), max = maxTurns(b);
    // busy: queued, not refused (owner 2026-12-08); it runs when the thread (or a turn slot) is free
    const wait = (threadId && (live.has(`${id}/${threadId}`) || runs.some((r) => r.thread === threadId))) || runs.length >= max
      || (threadId && M.queueOf(threadsOf(id), threadId).length > 0);
    // A long message goes as a text file the bot reads, like a session's long prompt: the uploads folder is copied to the
    // Hermes host before the turn (withUploads), so `Read <path>` is one line in the thread instead of a 200-line paste.
    let t = raw;
    if (isWebhook(b) && raw.length > W.MAX_REPLY) throw httpErr(413, `message over ${W.MAX_REPLY} characters`);
    if (!isWebhook(b) && M.needsTextFile(raw)) {   // a webhook bot cannot read a codebox file: it gets the text itself
      if (raw.length > 1_000_000) throw httpErr(413, 'message over 1MB');
      try {
        fs.mkdirSync(uploadsDir, { recursive: true });
        const file = path.join(uploadsDir, M.textFileName(now(), randomBytes(3).toString('hex')));
        fs.writeFileSync(file, raw, { mode: 0o600 });
        t = `Read @${file}`;
      } catch { /* no uploads folder: the inline message below still checks MAX_TEXT */ }
    }
    if (!isWebhook(b) && t.length > M.MAX_TEXT) throw httpErr(413, `message over ${M.MAX_TEXT} characters`);
    let store = threadsOf(id), th;
    if (threadId) { th = M.findThread(store, threadId); if (!th || th.closedAt) throw httpErr(404, 'no such thread'); }
    else { const tid = randomUUID().slice(0, 8); store = M.addThread(store, { id: tid, text: raw, at: iso() }); setThreads(id, store); th = M.findThread(store, tid); }
    if (wait) {
      const q = M.queueOf(store, th.id);
      if (q.length >= M.MAX_QUEUE) throw httpErr(409, `${M.MAX_QUEUE} messages already wait in this thread`, { code: 'busy' });
      const item = { id: randomUUID(), text: redact(t), at: iso() };
      setThreads(id, M.setQueue(store, th.id, [...q, item]));
      return { msg: { ...item, thread: th.id, from: 'owner', queued: true }, thread: th.id, queued: true };
    }
    const msg = appendMsg(id, { thread: th.id, from: 'owner', text: t });
    setThreads(id, M.touchThread(threadsOf(id), th.id, { at: msg.at }));
    launch(b, th, t, msg);
    return { msg, thread: th.id };
  }

  // Start the queued messages that can run now: one per free thread, oldest first, up to the bot's turn slots. The
  // message enters the thread (messages.jsonl) only now, after the reply it waited for.
  function drain(id) {
    let b; try { b = chatBot(id); } catch { return; }
    const max = maxTurns(b);
    for (;;) {
      const runs = M.runsOf(stateOf(id));
      if (runs.length >= max) return;
      const busy = new Set([...runs.map((r) => r.thread), ...[...live].filter((k) => k.startsWith(`${id}/`)).map((k) => k.slice(id.length + 1))]);
      const store = threadsOf(id), th = M.nextQueued(store, busy);
      if (!th) return;
      const [item, ...rest] = th.queue;
      setThreads(id, M.setQueue(store, th.id, rest));
      const msg = appendMsg(id, { id: item.id, thread: th.id, from: 'owner', text: item.text });
      setThreads(id, M.touchThread(threadsOf(id), th.id, { at: msg.at }));
      launch(b, M.findThread(threadsOf(id), th.id), item.text, msg);
    }
  }
  // Remove a message still waiting in the queue -> {removed}
  function unqueue(id, threadId, msgId) {
    chatBot(id);
    const store = threadsOf(id), q = M.queueOf(store, threadId);
    if (!q.some((x) => x.id === msgId)) return { removed: false };
    setThreads(id, M.setQueue(store, threadId, q.filter((x) => x.id !== msgId)));
    return { removed: true };
  }
  const queued = (id, threadId) => { chatBot(id); return M.queueOf(threadsOf(id), threadId); };

  // Stop the thread's running turn (owner 2026-12-08): kill it on the Hermes host; the thread says "Stopped." and its
  // queue (if any) runs next, so stop + a queued message = interrupt with a new instruction. -> {stopped}
  async function stop(id, threadId) {
    const b = chatBot(id);
    const r = M.runsOf(stateOf(id)).find((x) => x.thread === threadId);
    if (!r) return { stopped: false };
    if (isWebhook(b)) {   // nothing runs here to kill: the thread stops waiting (a late reply still lands in it)
      stopping.add(r.msgId);
      finishWebhook(b, threadId, r.msgId || randomUUID(), { stopped: true });
      return { stopped: true };
    }
    const kill = () => (r.msgId && M.TURN_ID_RE.test(r.msgId) ? run(hostOf(b), M.turnKillCommand(r.msgId, id, hermes), { timeoutMs: 30000 }).catch(() => {}) : null);
    if (!live.has(`${id}/${threadId}`)) {   // nothing in this process follows it (a stale state): end it here
      await kill();
      finishTurn(b, threadId, r.msgId && M.TURN_ID_RE.test(r.msgId) ? r.msgId : randomUUID(), '', { ok: false, stopped: true, reason: 'stopped by the owner', reply: '', usage: null }, Date.parse(r.at) || now(), null);
      drain(id);
      return { stopped: true };
    }
    stopping.add(r.msgId);
    if (r.started) await kill();   // not started yet: turn() sees `stopping` before it starts the turn
    return { stopped: true };
  }

  // The files the message attaches (`@<codebox upload>`), copied to the Hermes host: the bot gets their path there.
  // The fs connector's read-only uploads root is written by a profile sync, so the first attached turn after a server
  // start writes the profile once before copying (a deploy must not leave the root missing from the profile).
  async function withUploads(b, text) {
    const list = M.attachedUploads(text, uploadsDir);
    if (list.length && !syncedProfiles.has(b.id)) {
      const r = await ensureSynced(b);
      if (!r.ok) throw new Error(`could not prepare the bot profile: ${r.error}`);
    }
    let out = text;
    for (const u of list) {
      let buf;
      try { buf = await fs.promises.readFile(u.file); } catch { throw new Error(`the attached file ${u.name} is gone from the codebox`); }
      const r = await run(hostOf(b), M.uploadCommand(b.id, u.name, hermes), { input: buf, timeoutMs: 60000 });
      const remote = r.sshCode === 0 && !r.timedOut ? M.uploadedPath(r.stdout) : null;
      if (!remote) throw new Error(`could not copy ${u.name} to the Hermes host${r.timedOut ? ' (timeout)' : ''}`);
      out = out.split(u.token).join(remote);
    }
    return out;
  }

  // One turn: prepare (profile, uploads), start it detached on the Hermes host, then collect its output. The turn does
  // not live in this process: a dashboard restart reattaches through recover() (owner 2026-12-07).
  // One model's try at the turn: start it detached on the host and wait for its answer.
  async function attempt(b, th, msg, cmd, input, { model, launchToolsets, sessionId, parallel, fallback }) {
    const r = stopping.has(msg.id) ? null : await run(hostOf(b), M.turnStartCommand(msg.id, cmd, hermes), { input, timeoutMs: 60000 });
    if (!r) return STOPPED();
    if (!M.turnStarted(r.stdout)) {
      const res = M.parseTurn({ ...r, stdout: '' });   // ssh down / timeout read the same as before
      if (r.sshCode !== 255 && !r.timedOut) res.reason = `could not start the turn on the Hermes host${lastLine(r.stderr) ? `: ${redact(lastLine(r.stderr))}` : ''}`;
      // a start that timed out may still have started: make sure nothing runs that the thread calls failed
      if (r.timedOut) run(hostOf(b), M.turnKillCommand(msg.id, b.id, hermes), { timeoutMs: 30000 }).catch(() => {});
      return { ...res, retry: false };   // the host, not the model
    }
    const deadline = new Date(now() + (maxTurnS + GRACE_S) * 1000).toISOString();
    setState(b.id, { type: 'started', thread: th.id, deadline, model, launchToolsets, sessionId, parallel, fallback });
    if (stopping.has(msg.id)) await run(hostOf(b), M.turnKillCommand(msg.id, b.id, hermes), { timeoutMs: 30000 }).catch(() => {});   // stopped while it started
    return collect(b, msg.id, deadline);
  }

  async function turn(b, th, text, msg) {
    const start = now();
    let res, launchToolsets = null, fallback = false;
    try {
      // Once per server process: a deploy must reach the profile (SOUL.md, the tool log hook) before the bot's next
      // reply (2026-12-08: the first live reply after the choices block merged had no block, because the process serving
      // it had started before the merge; the deploy restarted it only later). So the first turn after a start checks the
      // sync: a failed write fails the turn instead of letting the bot answer with its older personality, and the next
      // turn (Retry) syncs again. A successful write is logged so a later miss can be told from a missed deploy.
      const first = !syncedProfiles.has(b.id);
      const syn = await ensureSynced(b);
      if (first) {
        if (syn.ok) console.log(`[bots] first turn of ${b.id}: profile synced${syn.changed?.length ? ` (${syn.changed.join(', ')})` : ''}`);
        else console.error(`[bots] first turn of ${b.id}: profile sync failed: ${syn.error}`);
      }
      if (!syn.ok) throw new Error(`could not prepare the bot profile: ${syn.error}`);
      const shared = sharedCfg(), chain = S.modelChain(shared, b);
      let plan = L.planLadder(chain, null, now());
      try { plan = L.planLadder(chain, quota(), now()); } catch (e) { console.error('[bots] quota:', e.message); }
      if (!plan.stages.length) res = { ok: false, reason: L.allFullReason(plan.full), reply: '', usage: null };
      else {
        // A repo copy that is not on the host is never handed to the turn: the fs connector on {clone} would fail to mount.
        const repoReady = await repoOnHost(b);
        const toolsets = S.toolsetView(shared, b).filter((x) => x.on).map((x) => x.id), on = S.connectorView(shared, b, null, { repoReady: repoReady !== false }).filter((c) => c.on), connectors = on.map((c) => c.id), turnS = M.turnTimeout(on, timeoutS);
        const all = M.turnToolsets(toolsets, connectors);
        const parallel = M.maxTurnsOf(on) > 1;
        const input = await withUploads(b, text);
        const history = () => { const list = messagesOf(b.id, th.id); const i = list.findIndex((m) => m.id === msg.id); return i < 0 ? list : list.slice(0, i); };
        const done = [];
        // switching models is silent in the thread (owner 2026-12-08): the model badge shows it, the server log says why
        if (plan.full.length) console.log(`[bots] ${b.id}: ${L.fullNote(plan.full)}`);
        for (const [i, stage] of plan.stages.entries()) {
          const { provider, model } = stage.models[0];
          const claude = stage.kind === 'claude';
          const sessionId = stage.primary && !th.handover ? M.resumeSessionId(th, all) : null;
          fallback = !stage.primary;
          launchToolsets = !sessionId && stage.primary ? all : null;
          const common = { parallel, id: b.id, model, connectors, timeoutS: turnS, maxS: maxTurnS, repo: b.repo?.clone || null };
          const cmd = claude
            ? M.claudeTurnCommand({ ...common, turnId: msg.id, web: toolsets.some((t) => t === 'web' || t === 'search') }, hermes)
            : M.turnCommand({ ...common, provider, toolsets, sessionId }, hermes);
          const handed = sessionId ? input : L.handoverMessage(input, { history: fallback || th.handover ? history() : [], done });
          res = await attempt(b, th, msg, cmd, handed, { model, launchToolsets, sessionId, parallel, fallback });
          const tools = res.tools || [];
          res.tools = [...done, ...tools];
          if (claude && res.reason) res.reason = res.reason.replace(/\bHermes\b/g, 'Claude');
          if (res.ok || !res.retry || stopping.has(msg.id) || i === plan.stages.length - 1) break;
          done.push(...tools);
          console.log(`[bots] ${b.id}: ${L.providerName(provider)} failed (${redact(res.reason).slice(0, 160)}), trying the next model`);
          await run(hostOf(b), M.turnAckCommand(msg.id, hermes), { timeoutMs: 30000 });   // its output must not read as the next one's
        }
      }
    } catch (e) { res = { ok: false, reason: `could not run the turn: ${e.message}`, reply: '', usage: null }; }
    finishTurn(b, th.id, msg.id, text, res, start, launchToolsets, fallback);
  }

  // Waits for a started turn: short waits in a loop, so an ssh that drops (network, dashboard restart) costs nothing.
  // Past the deadline the turn is killed on the host and failed here.
  async function collect(b, turnId, deadline) {
    const end = Date.parse(deadline) || (now() + (M.MAX_TURN_S + GRACE_S) * 1000);
    for (;;) {
      const left = Math.floor((end - now()) / 1000);
      const r = await run(hostOf(b), M.turnWaitCommand(turnId, Math.max(0, Math.min(M.WAIT_S, left)), hermes), { timeoutMs: (M.WAIT_S + 30) * 1000 });
      const w = M.parseWait(r);
      if (w.state === 'done') return M.parseTurn({ stdout: w.stdout, sshCode: 0 });
      if (stopping.has(turnId)) {
        if (w.state === 'running') await run(hostOf(b), M.turnKillCommand(turnId, b.id, hermes), { timeoutMs: 30000 }).catch(() => {});
        return STOPPED();
      }
      if (w.state === 'lost') return { ok: false, reason: 'the Hermes host lost the turn (its process ended with no answer; the host may have restarted)', reply: '', usage: null };
      if (w.state === 'unknown') return { ok: false, reason: 'the turn is not on the Hermes host', reply: '', usage: null };
      if (now() >= end) {
        await run(hostOf(b), M.turnKillCommand(turnId, b.id, hermes), { timeoutMs: 30000 }).catch(() => {});
        return { ok: false, reason: 'timeout: no answer in time', reply: '', usage: null };
      }
      if (w.state === 'error') await sleep(retryMs);   // host unreachable: keep trying until the deadline
    }
  }

  // The end of a turn, live or recovered: reply/failure in the thread, state, notify, lease release, trace, then the
  // host's turn folder is removed. A turn already in the thread (collected twice) is not stored again.
  function finishTurn(b, threadId, turnId, text, res, start, launchToolsets, fallback = false) {
    stopping.delete(turnId);
    if (messagesOf(b.id, threadId).some((m) => m.turnId === turnId)) return;
    const end = now();
    const at = new Date(end).toISOString();
    // a lease never outlives the turn that took it (the leases are the bot's: wait for its last turn)
    const others = M.runsOf(stateOf(b.id)).some((r) => r.thread !== threadId);
    if (!others && S.connectorView(sharedCfg(), b).some((c) => c.on && c.kind === 'codebox')) {
      Promise.resolve().then(() => releaseLeases(b.id)).catch((e) => console.error(`[bots] lease release for ${b.id}:`, e.message));
    }
    if (res.stopped) {
      appendMsg(b.id, { thread: threadId, turnId, from: 'system', text: 'Stopped.', error: 'stopped' });
      setState(b.id, { type: 'stopped', thread: threadId, at });
    } else if (res.ok) {
      res.reply = M.closeReply(res.reply, res.tools);
      appendMsg(b.id, { thread: threadId, turnId, from: 'bot', text: res.reply, ms: end - start, model: res.usage?.model || b.model || M.DEFAULT_MODEL, usage: M.usageOfTurn(res.usage) });
      setThreads(b.id, M.touchThread(threadsOf(b.id), threadId, { at, sessionId: res.sessionId, toolsets: launchToolsets }));
      setThreads(b.id, M.setHandover(threadsOf(b.id), threadId, fallback));
      setState(b.id, { type: 'reply', thread: threadId, at });
      safe(() => notify({ title: `${b.label} replied`, body: res.reply.replace(/\s+/g, ' ').slice(0, 120), url: `/?bots=1&bot=${encodeURIComponent(b.id)}`, tag: `bot-${b.id}`, priority: 'normal' }));
    } else {
      const reason = redact(res.reason);
      appendMsg(b.id, { thread: threadId, turnId, from: 'system', text: `Failed: ${reason}`, error: reason, model: res.usage?.model || b.model || M.DEFAULT_MODEL, usage: M.usageOfTurn(res.usage) });
      if (res.sessionId) setThreads(b.id, M.touchThread(threadsOf(b.id), threadId, { at, sessionId: res.sessionId, toolsets: launchToolsets }));
      setState(b.id, { type: 'fail', thread: threadId, reason, at });
      safe(() => notify({ title: `${b.label} failed`, body: reason.slice(0, 120), url: `/?bots=1&bot=${encodeURIComponent(b.id)}`, tag: `bot-${b.id}`, priority: 'normal' }));
    }
    Promise.resolve().then(() => run(hostOf(b), M.turnAckCommand(turnId, hermes), { timeoutMs: 30000 })).catch(() => {});
    if (trace) {
      const events = M.turnTraceEvents({ bot: b, thread: threadId, turnId, input: text, output: res.reply ? redact(res.reply) : '', usage: res.usage, error: res.ok ? null : res.reason, startMs: start, endMs: end, model: b.model || M.DEFAULT_MODEL, tools: res.tools || [] }, { uuid: randomUUID, hash, redact });
      Promise.resolve().then(() => trace(events)).catch((e) => console.error('[bots] langfuse trace:', e.message));
    }
  }

  // Live progress of a thread's running turn (no thread = the first one running): its start (elapsed, time left) and the
  // last tool call read from the host's tool log. A host that does not answer is reported (`hostOk: false`), not thrown:
  // the turn may still be running there.
  async function progress(id, threadId = null) {
    const b = chatBot(id);
    const runs = M.runsOf(stateOf(id));
    const run1 = threadId ? runs.find((r) => r.thread === threadId) : runs[0];
    if (!run1) return { running: false };
    if (isWebhook(b)) {   // no host to read: the clock only
      const st = Date.parse(run1.at), dl = Date.parse(run1.deadline);
      return { running: true, started: !!run1.started, thread: run1.thread || null, startedAt: run1.at || null, deadline: run1.deadline || null, hostOk: true, ...M.progressOf('', { now: now(), startedAt: st, deadline: dl }) };
    }
    const slot = `${id}/${run1.thread}`;
    const key = `${run1.msgId || ''}|${run1.at || ''}|${run1.started ? 1 : 0}`;
    const hit = progressCache.get(slot);
    if (hit && hit.key === key && now() - hit.at < PROGRESS_CACHE_MS) return hit.data;
    const startedAt = Date.parse(run1.at), deadline = Date.parse(run1.deadline);
    const rest = runs.filter((r) => r !== run1);
    // two new sessions at once cannot be told apart before they report their ids: the clock only, no tool line
    const unknown = run1.parallel && !run1.sessionId && (!run1.started || rest.some((r) => !r.sessionId));
    const cmd = unknown ? 'true' : M.progressCommand(b.id, { parallel: run1.parallel, sessionId: run1.sessionId || null, turnId: run1.msgId, others: rest.map((r) => r.sessionId).filter(Boolean) }, hermes);
    const r = await run(hostOf(b), cmd, { timeoutMs: 10000 });
    const hostOk = !r.timedOut && r.sshCode === 0;
    const data = { running: true, started: !!run1.started, thread: run1.thread || null, startedAt: run1.at || null,
      deadline: run1.deadline || null, hostOk, ...M.progressOf(hostOk ? r.stdout : '', { now: now(), startedAt, deadline }) };
    progressCache.set(slot, { key, at: now(), data });
    return data;
  }

  // ---- webhook bots (webhook-bots.js) ----
  // {ready:true} | {ready:false, warn}: whether the secrets file holds a usable URL and secret (never a value).
  function webhookReady(b) {
    try {
      const sec = W.webhookSecrets(secrets, b);
      if (!W.urlUsable(sec.url)) return { ready: false, warn: 'the webhook URL is not set yet in the secrets file' };
      if (!sec.secret || !sec.callbackToken) return { ready: false, warn: 'the signing secret or the callback token is missing in the secrets file' };
      return { ready: true };
    } catch (e) { return { ready: false, warn: redact(e.message) }; }
  }
  // Deliver the owner's message: a signed POST to the bot's URL. The reply comes later on /reply (webhookReply); a failed
  // delivery fails the turn at once so the thread never stays "working".
  async function webhookTurn(b, th, text, msg) {
    let res;
    try {
      if (!secrets) throw new Error('no secrets store');
      const sec = W.webhookSecrets(secrets, b);
      if (stopping.has(msg.id)) return;
      const deadline = new Date(now() + W.REPLY_TIMEOUT_S * 1000).toISOString();
      setState(b.id, { type: 'started', thread: th.id, deadline, model: badgeOf(b) });
      const base = publicUrl || baseHint;
      const uploads = M.attachedUploads(text, uploadsDir);
      const attachments = uploads.map((u) => {
        let st; try { st = fs.lstatSync(u.file); } catch { /* gone */ }
        if (!st?.isFile()) throw new Error(`the attached file ${u.name} is gone from the codebox`);
        return { name: u.name, type: W.uploadMime(u.name), size: st.size, url: W.uploadUrlOf(b, base, u.name) };
      });
      const payload = W.payloadOf({ botId: b.id, threadId: th.id, messageId: msg.id, text: W.textWithAttachments(text, uploads, attachments), callbackUrl: W.callbackUrlOf(b, base), attachments });
      res = await W.deliver({ url: sec.url, secret: sec.secret, payload, fetchImpl, nowMs: now() });
    } catch (e) { res = { ok: false, reason: e.message }; }
    if (!res.ok && M.runsOf(stateOf(b.id)).some((r) => r.thread === th.id && r.msgId === msg.id)) finishWebhook(b, th.id, msg.id, { ok: false, reason: `could not deliver the message: ${res.reason}` });
  }
  // The end of a webhook turn (reply, failure, stop, expiry): the thread, the state, the push, then the next queued message.
  function finishWebhook(b, threadId, turnId, res) {
    stopping.delete(turnId);
    const at = iso();
    const run1 = M.runsOf(stateOf(b.id)).find((r) => r.thread === threadId);
    const start = run1 ? Date.parse(run1.at) : NaN;
    let msg = null;
    if (res.stopped) {
      msg = appendMsg(b.id, { thread: threadId, turnId, from: 'system', text: 'Stopped.', error: 'stopped' });
      setState(b.id, { type: 'stopped', thread: threadId, at });
    } else if (res.ok) {
      msg = appendMsg(b.id, { thread: threadId, turnId, from: 'bot', text: res.reply, ...(Number.isFinite(start) ? { ms: now() - start } : {}), model: badgeOf(b) });
      setThreads(b.id, M.touchThread(threadsOf(b.id), threadId, { at }));
      setState(b.id, { type: 'reply', thread: threadId, at });
      safe(() => notify({ title: `${b.label} replied`, body: String(res.reply).replace(/\s+/g, ' ').slice(0, 120), url: `/?bots=1&bot=${encodeURIComponent(b.id)}`, tag: `bot-${b.id}`, priority: 'normal' }));
    } else {
      const reason = redact(res.reason);
      msg = appendMsg(b.id, { thread: threadId, turnId, from: 'system', text: `Failed: ${reason}`, error: reason, model: badgeOf(b) });
      setState(b.id, { type: 'fail', thread: threadId, reason, at });
      safe(() => notify({ title: `${b.label} failed`, body: reason.slice(0, 120), url: `/?bots=1&bot=${encodeURIComponent(b.id)}`, tag: `bot-${b.id}`, priority: 'normal' }));
    }
    try { drain(b.id); } catch (e) { console.error(`[bots] queue ${b.id}:`, e.message); }
    safe(() => onChange({ bot: b.id, thread: threadId }));
    return msg;
  }
  // A turn whose reply never came: failed past its deadline, so the thread can be used again.
  function expireWebhook(b) {
    for (const r of M.runsOf(stateOf(b.id))) {
      const end = Date.parse(r.deadline) || ((Date.parse(r.at) || now()) + W.REPLY_TIMEOUT_S * 1000);
      if (now() >= end) finishWebhook(b, r.thread, r.msgId || randomUUID(), { ok: false, reason: `no reply from the bot in ${Math.round(W.REPLY_TIMEOUT_S / 60)} min` });
    }
  }
  // GET /api/bots/:id/upload/:name: a file the owner attached to a message of this bot, same bearer auth as /reply. Only
  // files named in this bot's own thread are served, never the rest of the uploads folder. -> {file, type}
  function webhookUpload(id, authHeader, name) {
    const b = config().bots.find((x) => x.id === id);
    if (!b || !isWebhook(b)) throw httpErr(404, 'no such webhook bot');
    if (!secrets) throw httpErr(503, 'no secrets store');
    if (!W.bearerOk(authHeader, W.webhookSecrets(secrets, b).callbackToken)) throw httpErr(401, 'missing or wrong callback token');
    const u = messagesOf(id).filter((m) => m.from === 'owner' && !m.mirror).flatMap((m) => M.attachedUploads(m.text, uploadsDir)).find((x) => x.name === name);
    let st; try { st = u && fs.lstatSync(u.file); } catch { /* gone */ }
    if (!st?.isFile()) throw httpErr(404, 'no such attachment');
    return { file: u.file, type: W.uploadMime(name) };
  }
  // POST /api/bots/:id/reply: the bot's answer. 404 unless a webhook bot, 401 unless `Authorization: Bearer <callbackToken>`.
  // Thread: threadId, else the thread of the message replyTo answers, else the only waiting thread, else a new thread
  // (the bot may write first). -> {thread, message}
  function webhookReply(id, authHeader, body) {
    const b = config().bots.find((x) => x.id === id);
    if (!b || !isWebhook(b)) throw httpErr(404, 'no such webhook bot');
    if (!secrets) throw httpErr(503, 'no secrets store');
    const sec = W.webhookSecrets(secrets, b);
    if (!W.bearerOk(authHeader, sec.callbackToken)) throw httpErr(401, 'missing or wrong callback token');
    const r = W.replyBody(body);
    if (!r.ok) throw httpErr(400, r.error);
    const runs = M.runsOf(stateOf(id));
    let threadId = r.threadId;
    if (!threadId && r.replyTo) threadId = runs.find((x) => x.msgId === r.replyTo)?.thread || messagesOf(id).find((m) => m.id === r.replyTo)?.thread || null;
    if (!threadId && runs.length === 1) threadId = runs[0].thread;
    if (!threadId && runs.length > 1) throw httpErr(400, 'several threads wait for a reply: give threadId');
    if (threadId && !M.findThread(threadsOf(id), threadId)) throw httpErr(404, 'no such thread');
    if (!threadId) {
      threadId = randomUUID().slice(0, 8);
      setThreads(id, M.addThread(threadsOf(id), { id: threadId, text: r.text || r.error, at: iso() }));
    }
    const run1 = runs.find((x) => x.thread === threadId);
    const turnId = r.replyTo || run1?.msgId || randomUUID();
    const msg = finishWebhook(b, threadId, turnId, r.error ? { ok: false, reason: r.text.trim() ? `${r.error}: ${r.text}` : r.error } : { ok: true, reply: r.text });
    return { thread: threadId, message: msg?.id || null };
  }

  function seen(id) { chatBot(id); setState(id, { type: 'seen', at: iso() }); const w = watcherHeartbeat(); return publicBot(chatBot(id), { watcherStale: !w || w.stale }); }

  async function remote(id, cmdOf, opts = {}) {
    const b = hermesBot(id);
    const r = await run(hostOf(b), cmdOf(id, hermes), { timeoutMs: 30000, ...opts });
    if (r.sshCode === 3) throw httpErr(404, `the Hermes profile ${M.profileOf(id)} is missing on the host`);
    if (r.timedOut || r.sshCode !== 0) throw httpErr(502, `Hermes host: ${redact(lastLine(r.stderr) || (r.timedOut ? 'timeout' : `exit ${r.sshCode}`))}`);
    return r.stdout;
  }
  // A text file the bot named, read on its host (M.fileReadCommand), for the file panel: the same answer as GET /api/file
  // gives for a session -> { path, name, text, size, truncated } or { status, error }. Never throws.
  async function readFile(id, p, base = '') {
    let b; try { b = hermesBot(id); } catch (e) { return { status: e.status || 404, error: e.message }; }
    const want = String(p || '').trim().replace(/^\.\//, '');
    if (!want || want.includes('\0')) return { status: 400, error: 'no path' };
    const bad = viewNameError(want); if (bad) return bad;
    const r = await run(hostOf(b), M.fileReadCommand(hermes), { input: JSON.stringify({ path: want, dirs: M.fileDirs(id, { repo: b.repo?.clone || null, base }, hermes), max: MAX_BYTES }), timeoutMs: 15000 });
    if (r.timedOut || r.sshCode !== 0) return { status: 502, error: `Hermes host: ${redact(lastLine(r.stderr) || (r.timedOut ? 'timeout' : `exit ${r.sshCode}`))}` };
    let o; try { o = JSON.parse(String(r.stdout || '').trim().split('\n').filter(Boolean).pop()); } catch { return { status: 502, error: 'Hermes host: no answer' }; }   // not lastLine(): it cuts at 200 characters
    if (!o.path) return { status: o.status || 502, error: o.error || 'unreadable' };
    const bad2 = viewNameError(o.path); if (bad2) return bad2;
    const buf = Buffer.from(o.b64 || '', 'base64');
    if (buf.includes(0)) return { status: 415, error: 'binary file' };
    return { path: o.path, name: o.name, text: redact(buf.toString('utf8')), size: o.size, truncated: o.size > MAX_BYTES };
  }
  const memory = async (id) => M.parseMemory(redact(await remote(id, M.memoryReadCommand)));
  const clearMemory = async (id) => { await remote(id, M.memoryClearCommand); return memory(id); };
  const skills = async (id) => M.parseSkills(await remote(id, M.skillsListCommand));
  // A host that does not answer is the answer (`down`), not an error.
  async function health(id) {
    try { return M.parseHealth(await remote(id, M.healthCommand), redact); }
    catch (e) {
      if (e.status !== 502) throw e;
      return { status: 'down', checks: [{ label: 'Hermes host', ok: false, detail: e.message }], routines: null };
    }
  }
  // The personality: the shared base (Shared row) + this bot's own additions; the profile's SOUL.md is the merge.
  const soul = async (id) => {
    let b = hermesBot(id);
    try { const p = await pullBot(b); if (p.ok) b = p.bot; } catch { /* host down: show what bots.json holds */ }
    return { soul: redact(await remote(id, M.soulReadCommand)), shared: sharedCfg().soul, own: b.soulOwn || '' };
  };
  async function setSoul(id, text) {
    hermesBot(id);
    const t = String(text ?? '').trim();
    if (t.length > S.MAX_SOUL) throw httpErr(422, `personality: at most ${S.MAX_SOUL} characters`);
    const cfg = config();
    saveConfig({ ...cfg, bots: cfg.bots.map((b) => (b.id === id ? { ...b, soulOwn: t, ownAt: { ...(b.ownAt || {}), soul: Date.now() } } : b)) });
    const r = await syncBot(config().bots.find((b) => b.id === id));
    if (!r.ok) throw httpErr(502, `saved, but the Hermes profile was not updated: ${r.error}`);
    return soul(id);
  }

  // ---- Grok Bot right panel (bot-panel.js): <state>/bots/<id>/panel.json ----
  const panelFile = (id) => path.join(dirOf(id), 'panel.json');
  const readPanel = (id) => BP.normalizeStoredPanel(readJson(panelFile(id), null));
  function savePanel(id, fields) {
    const cur = readPanel(id);
    const next = { version: 1, routines: fields.routines !== undefined ? fields.routines : cur.routines, needsYou: fields.needsYou !== undefined ? fields.needsYou : cur.needsYou,
      goals: fields.goals !== undefined ? fields.goals : cur.goals, updatedAt: iso() };
    writeJson(panelFile(id), next);
    return next;
  }
  async function readProjectGoals(root) {
    if (!root) return [];
    const out = [];
    try { out.push(...BP.parseGoalsMarkdown(await fs.promises.readFile(path.join(root, 'docs', 'GOALS.md'), 'utf8'))); } catch { /* no GOALS.md */ }
    try {
      const dir = path.join(root, 'docs', 'goals');
      const names = (await fs.promises.readdir(dir)).filter((n) => /^GOAL-.*\.md$/i.test(n)).sort();
      for (const n of names.slice(0, BP.MAX_PANEL_ITEMS)) {
        try {
          const stem = n.replace(/\.md$/i, '');
          const id = (/^GOAL-\d+[A-Za-z]?/i.exec(stem) || [stem])[0];
          out.push(BP.parseGoalFile(id, await fs.promises.readFile(path.join(dir, n), 'utf8')));
        } catch { /* unreadable goal file */ }
      }
    } catch { /* no docs/goals folder */ }
    const seen = new Set();
    return out.filter((g) => { const k = `${g.id || ''}|${g.title}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 100);
  }
  // GET /api/bots/:id/panel (dashboard): repo project goals + pushed bot goals, mapped scoring row, routines, needsYou.
  async function webhookPanel(id) {
    const b = config().bots.find((x) => x.id === id);
    if (!b || !isWebhook(b)) throw httpErr(404, 'no such webhook bot');
    const stored = readPanel(id);
    let root = null;
    if (b.project) {
      try { root = projectRoot ? await projectRoot(b.project, b) : path.join(os.homedir(), String(b.project)); } catch { root = null; }
    }
    const projectGoals = await readProjectGoals(root);
    let score = null;
    try { score = scoring ? BP.scoreRowOf(await scoring(), b) : null; } catch { score = null; }
    return { botId: id, goals: { projectGoals, botGoals: stored.goals }, score, routines: stored.routines, needsYou: stored.needsYou, updatedAt: stored.updatedAt };
  }
  // POST /api/bots/:id/panel: same bearer auth as /reply. Validates every field before writing panel.json.
  function webhookPanelSet(id, authHeader, body) {
    const b = config().bots.find((x) => x.id === id);
    if (!b || !isWebhook(b)) throw httpErr(404, 'no such webhook bot');
    if (!secrets) throw httpErr(503, 'no secrets store');
    const sec = W.webhookSecrets(secrets, b);
    if (!W.bearerOk(authHeader, sec.callbackToken)) throw httpErr(401, 'missing or wrong callback token');
    const v = BP.validatePanelPayload(body, { requireAny: true });
    if (!v.ok) throw httpErr(400, v.error);
    const stored = savePanel(id, v.fields);
    safe(() => onChange({ bot: id }));
    return { updatedAt: stored.updatedAt, routines: stored.routines, needsYou: stored.needsYou, goals: stored.goals };
  }

  // POST /api/bots/watcher/heartbeat: the external Grok Bot watcher's liveness. Same bearer auth as /sync (any webhook bot's
  // callback token, no Origin check); stores {at, lastSeq?, bots?, receivedAt} atomically. -> stored record.
  function webhookHeartbeat(authHeader, body) {
    if (!secrets) throw httpErr(503, 'no secrets store');
    let ok = false;
    for (const b of config().bots) {
      if (!isWebhook(b)) continue;
      let sec; try { sec = W.webhookSecrets(secrets, b); } catch { continue; }
      if (W.bearerOk(authHeader, sec.callbackToken)) { ok = true; break; }
    }
    if (!ok) throw httpErr(401, 'missing or wrong callback token');
    const r = W.heartbeatBody(body);
    if (!r.ok) throw httpErr(400, r.error);
    const stored = { at: r.at, ...(r.lastSeq !== undefined ? { lastSeq: r.lastSeq } : {}), ...(r.bots !== undefined ? { bots: r.bots } : {}), receivedAt: iso() };
    writeJson(heartbeatFile, stored);
    return stored;
  }
  // GET /api/bots/watcher/heartbeat (and the `watcher` field of GET /api/bots): the stored heartbeat with ageMs and stale, or null.
  function watcherHeartbeat() { return W.heartbeatView(readJson(heartbeatFile, null), now()); }

  // POST /api/bots/:id/sync for a webhook bot: mirror the Grok Bot conversation into the thread (default grokbot-mirror), and
  // optionally update the right panel data (routines, needsYou, goals) in the same call. Same bearer auth as /reply. Upserts by
  // message id, never removes a message, never posts to the webhook, and orders the thread's messages by time (insertion order on
  // ties). The same message under another id (same role, same normalized text, within SYNC_DUPE_WINDOW_MS) is already present.
  // Idempotent: a repeated sync changes nothing (the panel fields, when given, replace those fields).
  function webhookSync(id, authHeader, body) {
    const b = config().bots.find((x) => x.id === id);
    if (!b || !isWebhook(b)) throw httpErr(404, 'no such webhook bot');
    if (!secrets) throw httpErr(503, 'no secrets store');
    const sec = W.webhookSecrets(secrets, b);
    if (!W.bearerOk(authHeader, sec.callbackToken)) throw httpErr(401, 'missing or wrong callback token');
    const r = W.syncBody(body, now());
    if (!r.ok) throw httpErr(400, r.error);
    const pv = BP.validatePanelPayload(body);
    if (!pv.ok) throw httpErr(400, pv.error);   // validate the panel fields before touching the thread store
    const panelFields = pv.fields;
    const wantPanel = Object.keys(panelFields).length > 0;
    const tid = r.threadId;
    const title = r.title || W.mirrorTitle(b);
    let store = threadsOf(id);
    const th = M.findThread(store, tid);
    let changed = false;
    if (!th) {
      store = { threads: [...(store.threads || []), { id: tid, title, sessionId: null, createdAt: iso(), lastAt: iso(), mirror: true }] };
      changed = true;
    } else {
      const next = { ...th };
      // a thread still on the generic default title takes the bot's name; a title the owner chose stays
      if (!String(th.title || '').trim() || th.title === 'New thread' || th.title === W.MIRROR_TITLE) next.title = title;
      if (th.closedAt) delete next.closedAt;   // the mirror is the conversation: it stays listed
      if (JSON.stringify(next) !== JSON.stringify(th)) { store = { threads: store.threads.map((t) => (t.id === tid ? next : t)) }; changed = true; }
    }
    const all = messagesOf(id);
    const idx = new Map();   // id -> index in `all`, this thread only
    all.forEach((m, i) => { if (m.thread === tid && !idx.has(m.id)) idx.set(m.id, i); });
    // Unread: new bot messages after the last seen mark, not older history. A first import is no news, a message older than
    // what the thread already held is history, and the copy of a reply that already came through /reply was counted then.
    const before = all.filter((m) => m.thread === tid);
    const newest = before.map((m) => m.at).filter(Boolean).sort().at(-1) || null;
    const lastSeenAt = stateOf(id).lastSeenAt || null;
    // Copies of a /reply (a bot message stored by /reply, not mirror:true): same normalized text within the dupe window
    // was already counted when the reply landed; the same text much later is a new message.
    const known = new Map();   // normalized text -> [ms]
    for (const x of before) {
      if (x.from !== 'bot' || x.mirror) continue;
      const ms = Date.parse(x.at);
      if (!Number.isFinite(ms)) continue;
      const k = W.normalizeSyncText(x.text);
      if (!known.has(k)) known.set(k, []);
      known.get(k).push(ms);
    }
    const isKnownReply = (text, ms) => !!known.get(W.normalizeSyncText(text))?.some((t) => Math.abs(t - ms) <= W.SYNC_DUPE_WINDOW_MS);
    // Cross-id duplicates: the same message (same role, same normalized text, time within SYNC_DUPE_WINDOW_MS) already in
    // the thread under another id (gb-<project>-<pos> vs gbx-<entry_id>, in either arrival order). Identical short texts
    // far apart in time (e.g. "Status") stay separate messages.
    const keyOf = (from, text) => `${from}\u0000${W.normalizeSyncText(text)}`;
    const seenByKey = new Map();   // key -> [{ms, id}]
    const indexInto = (from, text, ms, mid) => {
      if (!Number.isFinite(ms)) return;
      const k = keyOf(from, text);
      if (!seenByKey.has(k)) seenByKey.set(k, []);
      seenByKey.get(k).push({ ms, id: mid });
    };
    const indexOut = (from, text, ms, mid) => {
      if (!Number.isFinite(ms)) return;
      const k = keyOf(from, text);
      const list = seenByKey.get(k);
      if (list) seenByKey.set(k, list.filter((e) => e.id !== mid));
    };
    const isDupe = (from, text, ms) => {
      if (!Number.isFinite(ms)) return false;
      const list = seenByKey.get(keyOf(from, text));
      return !!list && list.some((e) => Math.abs(e.ms - ms) <= W.SYNC_DUPE_WINDOW_MS);
    };
    for (const x of before) indexInto(x.from, x.text, Date.parse(x.at), x.id);
    const fresh = [];
    let added = 0, updated = 0;
    for (const m of r.messages) {
      const text = redact(String(m.text));
      const ms = Date.parse(m.at);
      if (idx.has(m.id)) {
        const cur = all[idx.get(m.id)];
        if (cur.text !== text || cur.at !== m.at) {
          indexOut(cur.from, cur.text, Date.parse(cur.at), cur.id);
          all[idx.get(m.id)] = { ...cur, text, at: m.at };
          indexInto(cur.from, text, ms, cur.id);
          updated++;
        }
        continue;
      }
      // A message without an explicit ts gets the sync time; it is stored by id only, never merged with another
      // untimestamped message having the same short text in the same batch.
      if (m.tsGiven && isDupe(m.from, text, ms)) continue;   // same message under another id: already present
      all.push({ id: m.id, at: m.at, thread: tid, from: m.from, text, mirror: true });
      idx.set(m.id, all.length - 1);
      if (m.tsGiven) indexInto(m.from, text, ms, m.id);
      added++;
      const alreadySeen = !!lastSeenAt && m.at <= lastSeenAt;
      if (m.from === 'bot' && newest && m.at >= newest && !alreadySeen && !isKnownReply(text, ms)) fresh.push(m.at);
    }
    if (added || updated) {
      // this thread's messages, by time; ties keep their place. Other threads' lines keep their slots.
      const mine = all.map((m, i) => [m, i]).filter(([m]) => m.thread === tid);
      const sorted = [...mine].sort((x, y) => String(x[0].at).localeCompare(String(y[0].at)) || x[1] - y[1]).map(([m]) => m);
      let k = 0;
      const out = all.map((m) => (m.thread === tid ? sorted[k++] : m));
      const file = path.join(dirOf(id), 'messages.jsonl');
      fs.mkdirSync(dirOf(id), { recursive: true });
      const tmp = `${file}.${process.pid}.sync.tmp`;
      fs.writeFileSync(tmp, out.map((m) => JSON.stringify(m)).join('\n') + (out.length ? '\n' : ''));
      fs.renameSync(tmp, file);
      changed = true;
    }
    const last = messagesOf(id, tid).map((m) => m.at).filter(Boolean).sort().at(-1);
    const cur = M.findThread(store, tid);
    if (last && cur && String(cur.lastAt || '') < last) { store = { threads: store.threads.map((t) => (t.id === tid ? { ...t, lastAt: last } : t)) }; changed = true; }
    setThreads(id, store);
    // the owner answering in Grok Bot has read what came before
    const answered = messagesOf(id, tid).filter((m) => m.from === 'owner').map((m) => m.at).filter(Boolean).sort().at(-1) || '';
    const unseen = fresh.filter((at) => at >= answered).sort();
    if (unseen.length) setState(id, { type: 'mirrored', count: unseen.length, at: unseen.at(-1) });
    // The panel fields go in after the thread writes succeed (a thread failure never leaves a half-applied panel), and an
    // identical repeat sync changes nothing: same panel.json, same updatedAt, no broadcast.
    let panel = null, panelChanged = false;
    if (wantPanel) {
      const cur = readPanel(id);
      const same = Object.keys(panelFields).every((k) => JSON.stringify(cur[k]) === JSON.stringify(panelFields[k]));
      if (same) panel = cur; else { panel = savePanel(id, panelFields); panelChanged = true; }
    }
    if (changed) safe(() => onChange({ bot: id, thread: tid }));
    else if (panelChanged) safe(() => onChange({ bot: id }));
    return { threadId: tid, added, updated, total: messagesOf(id, tid).length, ...(panel ? { panel } : {}) };
  }
  const botType = (id) => { try { return config().bots.find((x) => x.id === id)?.type || null; } catch { return null; } };
  const isWebhookBot = (id) => botType(id) === 'webhook';
  const knownBot = (id) => botType(id) !== null;

  // POST /api/bots/:id/sync-request (dashboard, Origin check): ask the bot's webhook to push its conversation to /sync.
  // Debounced per bot; never writes a message into the thread. -> {status:'requested'|'throttled'|'failed', ...}
  const syncAsked = new Map();   // bot id -> ms of the last request sent
  async function webhookSyncRequest(id, { force = false, threadId = null, base = '' } = {}) {
    const b = config().bots.find((x) => x.id === id);
    if (!b) throw httpErr(404, 'no such bot');
    if (!isWebhook(b)) throw httpErr(400, 'sync-request is for webhook bots only');
    const tid = typeof threadId === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(threadId) ? threadId : W.MIRROR_THREAD;
    const t = now(), last = syncAsked.get(id) || 0;
    if (t - last < (force ? W.SYNC_FORCE_GUARD_MS : W.SYNC_COOLDOWN_MS)) return { status: 'throttled', threadId: tid, retryInMs: (force ? W.SYNC_FORCE_GUARD_MS : W.SYNC_COOLDOWN_MS) - (t - last) };
    if (!secrets) throw httpErr(503, 'no secrets store');
    const sec = W.webhookSecrets(secrets, b);
    if (!W.urlUsable(sec.url) || !sec.secret) return { status: 'failed', threadId: tid, error: !W.urlUsable(sec.url) ? 'the webhook URL is not set yet in the secrets file' : 'the webhook signing secret is not set in the secrets file' };
    syncAsked.set(id, t);
    const since = messagesOf(id, tid).map((m) => m.at).filter(Boolean).sort().at(-1) || null;
    const payload = W.syncRequestPayload({ botId: id, threadId: tid, syncUrl: W.syncUrlOf(b, publicUrl || base), since });
    const res = await W.deliver({ url: sec.url, secret: sec.secret, payload, fetchImpl, nowMs: t });
    if (!res.ok) { syncAsked.delete(id); return { status: 'failed', threadId: tid, error: redact(`could not ask the bot to sync: ${res.reason}`) }; }
    return { status: 'requested', threadId: tid };
  }

  return { webhookSyncRequest, webhookUpload, webhookReply, webhookSync, webhookHeartbeat, watcherHeartbeat, webhookPanel, webhookPanelSet, isWebhookBot, knownBot, readFile, list, threads, thread, threadUsage, renameThread, closeThread, create, remove, updateSettings, send, stop, unqueue, queued, seen, progress, memory, clearMemory, skills, health, soul, setSoul, recover, inflight,
    getShared, putShared, syncAll, sharedSkills, syncBot: (id) => syncBot(hermesBot(id)), effective };
}

const STOPPED = () => ({ ok: false, stopped: true, reason: 'stopped by the owner', reply: '', usage: null });
function lastLine(s) { return String(s || '').trim().split('\n').filter(Boolean).pop()?.slice(0, 200) || ''; }
function safe(fn) { try { const r = fn(); if (r?.catch) r.catch((e) => console.error('[bots] notify:', e.message)); } catch (e) { console.error('[bots] notify:', e.message); } }
