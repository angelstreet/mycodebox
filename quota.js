// Subscription quota (TASK-44 phase 5): how full the plans' windows are, read-only and cheap.
//   codex    `codex app-server` (JSON-RPC over stdio), method account/rateLimits/read: the account's live
//            5 h / weekly windows. Makes no model call. Polled every 5 minutes.
//   claude   $GHOSTY_STATE_DIR/claude-rate-limits.json, written by scripts/claude-statusline-ratelimits.sh
//            (Claude Code hands `rate_limits` to a status-line command; there is no limit file on disk)
//   minimax  the HTTPS calls mcode's /usage makes, with mcode's stored login (read at request time, in
//            memory only). Polled every 5 minutes. When the stored access token has expired, mcode is
//            asked once to refresh its own login (one tiny `mcode exec`, under mcode's lock) and the
//            reading is retried; only a login mcode cannot refresh is reported as expired.
//   opencode the OpenCode Go usage endpoint, with the personal key opencode stores on `/connect`
//            (auth.json, entry `opencode-go`; read at request time, in memory only). One meter per
//            limit: rolling (5 h), weekly, monthly. Polled every 5 minutes. A status-line file is a
//            fallback for a host that has the hook but no key.
// Each plan: { plan, label, price, windows:[{name, usedPercent, resetsAt, unlimited?}], source, at, stale, error?, note? }
// A failed read keeps the last good value with stale:true and an error. Never types into a session.
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { USAGE_NAMES } from './public/account-names.js';

export const POLL_MS = 5 * 60e3;   // Codex and MiniMax are asked at most this often; polls in between serve the cache
const CODEX_TIMEOUT_MS = 20e3;
const HTTP_TIMEOUT_MS = 10e3;

export const WARN_PCT = 80;     // alert when a window crosses this
export const CRIT_PCT = 95;     // second alert (an interrupt-tier push) when a window crosses this
export const REARM_PCT = 70;    // and again only after it dropped below this

export function defaults(env = process.env) {
  const home = homedir();
  const stateDir = env.GHOSTY_STATE_DIR || join(home, '.local/state/ghosty');
  return {
    codexCmd: { file: env.CODEX_BIN || join(home, '.local/bin/codex'), args: ['app-server'] },
    minimaxAuthFile: env.MINIMAX_AUTH_FILE || join(home, '.minimax/auth/prod/en/mcode-public/auth.json'),
    minimaxFile: env.MINIMAX_RATE_LIMITS_FILE || join(stateDir, 'minimax-rate-limits.json'),
    claudeFile: env.CLAUDE_RATE_LIMITS_FILE || join(stateDir, 'claude-rate-limits.json'),
    opencodeAuthFile: env.OPENCODE_AUTH_FILE || join(home, '.local/share/opencode/auth.json'),
    opencodeFile: env.OPENCODE_RATE_LIMITS_FILE || join(stateDir, 'opencode-rate-limits.json'),
    // The poll's own windows, for the usage tailer: it sums the ledger's tokens inside each one (usage/window-tokens.js).
    windowsFile: env.QUOTA_WINDOWS_FILE || join(stateDir, 'quota-windows.json'),
    fetch: (...a) => fetch(...a),
    now: () => Date.now(),
  };
}

const winName = (minutes) => (minutes === 300 ? '5h' : minutes === 10080 ? 'week' : minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`);
const pctOf = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

// A window whose reset time has passed has been refilled since the reading: report it as 0 / expired.
function finishWindow(w, now) {
  if (w.unlimited) return w;
  if (w.resetsAt != null && w.resetsAt * 1000 <= now) return { ...w, usedPercent: 0, resetsAt: null, expired: true };
  return w;
}

// ---- Codex ----
function windowsOf(rl) {
  const windows = [];
  for (const k of ['primary', 'secondary']) {
    const w = rl?.[k];
    if (!w || !Number.isFinite(w.windowDurationMins)) continue;
    windows.push({ name: winName(w.windowDurationMins), minutes: w.windowDurationMins, usedPercent: pctOf(w.usedPercent), resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt : null });
  }
  return windows;
}

// One round trip with `codex app-server`: initialize -> initialized -> account/rateLimits/read, then the
// child is killed. Resolves to result.rateLimits. No shell; the child never sees a model request.
export function askCodex(cmd, { timeoutMs = CODEX_TIMEOUT_MS, cwd = homedir() } = {}) {
  return new Promise((resolve, reject) => {
    let child, done = false;
    const finish = (err, val) => {
      if (done) return; done = true;
      clearTimeout(timer);
      try { child?.kill('SIGKILL'); } catch {}
      err ? reject(err) : resolve(val);
    };
    const timer = setTimeout(() => finish(new Error(`codex app-server timed out after ${timeoutMs / 1000}s`)), timeoutMs);
    try { child = spawn(cmd.file, cmd.args || ['app-server'], { cwd, stdio: ['pipe', 'pipe', 'ignore'], shell: false }); }
    catch (e) { return finish(e); }
    child.on('error', (e) => finish(e));
    child.on('exit', (code) => finish(new Error(`codex app-server exited (${code}) before answering`)));
    child.stdin.on('error', () => {});
    const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
    createInterface({ input: child.stdout }).on('line', (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (m.id === 1) {
        if (m.error) return finish(new Error(`codex initialize: ${m.error.message || 'error'}`));
        send({ jsonrpc: '2.0', method: 'initialized' });
        send({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read' });
      } else if (m.id === 2) {
        if (m.error) return finish(new Error(`codex rateLimits: ${m.error.message || 'error'}`));
        const rl = m.result?.rateLimits;
        rl ? finish(null, rl) : finish(new Error('codex rateLimits: no rateLimits in the reply'));
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'ghosty-quota', version: '0.1' } } });
  });
}

// Last good reading per source, so a failed poll can still show it (stale) with the error.
const good = new WeakMap();   // keyed per cfg object
const stateOf = (cfg, key) => {
  let m = good.get(cfg); if (!m) good.set(cfg, m = {});
  return (m[key] ||= { value: null, at: 0 });
};
// Serve the cached reading inside POLL_MS; otherwise ask. On failure: last good + stale + error.
async function cachedRead(cfg, key, now, base, ask) {
  const st = stateOf(cfg, key);
  if (st.value && now - st.at < POLL_MS) return st.value;
  try {
    const value = await ask();
    st.value = value; st.at = now;
    return value;
  } catch (e) {
    const err = e?.message || String(e);
    if (!st.value) return { ...base, error: err };
    st.value = { ...st.value, stale: true, error: err };
    st.at = now - POLL_MS;   // a failure is not cached: the next poll asks again
    return st.value;
  }
}

export async function readCodex(cfg, now) {
  const base = { plan: 'codex', label: USAGE_NAMES.codex.account, price: '20 EUR/month (ChatGPT Plus)', windows: [], source: 'codex app-server', at: null, stale: true };
  const out = await cachedRead(cfg, 'codex', now, base, async () => {
    const rl = await askCodex(cfg.codexCmd);
    const windows = windowsOf(rl);
    if (!windows.length) throw new Error('codex rateLimits: no windows in the reply');
    return { ...base, windows, at: now, stale: false, planType: rl.planType || null };
  });
  return { ...out, windows: out.windows.map((w) => finishWindow(w, now)) };
}

// With account rotation (claude-accounts.js) the `claude` plan is the account new sessions start on: cfg.claudeFile is then
// a function returning that account's file, and cfg.claudeAccounts() the view of every account (shown under the plan).
export async function readClaude(cfg, now) {
  const acct = cfg.claudeAccounts?.() || null;
  const active = acct?.accounts?.find((a) => a.active) || null;
  const label = active && acct.accounts.length > 1 ? `Claude (${active.label})` : USAGE_NAMES.claude.account;
  const base = { plan: 'claude', label, price: '200 EUR/month', windows: [], source: 'status-line hook', at: null, stale: true, ...(acct && acct.accounts.length > 1 ? { account: active?.id ?? null, accounts: acct.accounts } : {}) };
  const file = typeof cfg.claudeFile === 'function' ? cfg.claudeFile() : cfg.claudeFile;
  let j;
  try { j = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { return { ...base, note: active && active.id !== 'default' ? `no reading yet for ${active.label} (one reply on that account writes it)` : 'not available: install scripts/claude-statusline-ratelimits.sh as the Claude Code status line' }; }
  const rl = j.rate_limits || j;
  const windows = [];
  for (const [k, name] of [['five_hour', '5h'], ['seven_day', 'week']]) {
    const w = rl[k];
    if (w && Number.isFinite(w.used_percentage)) windows.push(finishWindow({ name, usedPercent: pctOf(w.used_percentage), resetsAt: Number.isFinite(w.resets_at) ? w.resets_at : null }, now));
  }
  const at = Number(j.at) || (await fs.stat(file).then((s) => s.mtimeMs, () => null));
  return { ...base, windows, at, stale: !at || now - at > 30 * 60e3, note: windows.length ? undefined : 'no rate_limits in the last status-line input (needs a Pro/Max login and one reply)' };
}

// ---- OpenCode Go ----
// The Go console exposes one usage meter per limit at opencode.ai/inference/go/v1/usage:
// { usage: { rolling: {status, percent, resetsAt}, weekly: {...}, monthly: {...} } }, percent 0..100,
// resetsAt ISO 8601. rolling is the 5-hour window, weekly the week, monthly the month.
// The bearer token is the personal key opencode stores on `/connect` (auth.json entry `opencode-go`),
// read at request time and never kept. Fallback: $GHOSTY_STATE_DIR/opencode-rate-limits.json written by
// scripts/opencode-statusline-ratelimits.sh (weekly / monthly only).
const OC_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage';

// Default token reader: opencode's auth store, read now and never kept. { key } | null.
export async function readOpencodeLogin(file) {
  if (!file) return null;
  let j; try { j = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
  const rec = j?.['opencode-go'];
  return rec && typeof rec.key === 'string' && rec.key ? { key: rec.key } : null;
}

// rolling -> '5h', weekly -> 'week', monthly -> 'month'. A meter with no numeric percent is left out.
export function parseOpencodeUsage(body, now) {
  const u = body?.usage;
  if (!u || typeof u !== 'object') throw new Error('opencode: no usage in the reply');
  const windows = [];
  for (const [k, name] of [['rolling', '5h'], ['weekly', 'week'], ['monthly', 'month']]) {
    const w = u[k];
    if (!w || !Number.isFinite(w.percent)) continue;
    const t = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : NaN;
    windows.push(finishWindow({ name, usedPercent: pctOf(w.percent), resetsAt: Number.isFinite(t) ? Math.round(t / 1000) : null }, now));
  }
  if (!windows.length) throw new Error('opencode: no usage windows in the reply');
  return windows;
}

async function readOpencodeFile(file, now) {
  const j = JSON.parse(await fs.readFile(file, 'utf8'));
  const rl = j.rate_limits || j;
  const windows = [];
  for (const [k, name] of [['five_hour', '5h'], ['weekly', 'week'], ['monthly', 'month']]) {
    const w = rl[k];
    if (w && Number.isFinite(w.used_percentage)) windows.push(finishWindow({ name, usedPercent: pctOf(w.used_percentage), resetsAt: Number.isFinite(w.resets_at) ? w.resets_at : null }, now));
  }
  return windows;
}

export async function readOpenCode(cfg, now) {
  const base = { plan: 'opencode', label: USAGE_NAMES.opencode.account, price: '20 EUR/month (OpenCode Go)', windows: [], source: 'opencode go /usage', at: null, stale: true };
  return cachedRead(cfg, 'opencode', now, base, async () => {
    const login = await (cfg.opencodeLogin ? cfg.opencodeLogin() : readOpencodeLogin(cfg.opencodeAuthFile));
    if (login?.key) {
      const body = await httpJson(cfg, OC_USAGE_URL, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${login.key}` } }, { label: 'opencode', authMsg: 'OpenCode Go key rejected — sign in again with `opencode /connect`' });
      return { ...base, windows: parseOpencodeUsage(body, now), at: now, stale: false };
    }
    // no key yet: fall back to the status-line hook's file, if one was written
    if (!cfg.opencodeFile) throw new Error('no OpenCode Go key — sign in with `opencode /connect`');
    const windows = await readOpencodeFile(cfg.opencodeFile, now);
    if (!windows.length) throw new Error('no OpenCode Go reading yet — sign in with `opencode /connect`');
    return { ...base, source: 'status-line hook', windows, at: now, stale: false };
  });
}

// ---- MiniMax ----
// The usage call mcode's /usage makes: a plain bearer-token GET on platform.minimax.io. (Plan name and
// expiry would need mcode's signed client calls; deliberately not replicated.)
const MM_QUOTA_URL = 'https://platform.minimax.io/v1/api/openplatform/coding_plan/remains';
const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

// Default token reader: mcode's login file, read now and never kept. { accessToken, expiresAtMs } | null.
export const MM_AUTH_EXPIRED = 'mcode login expired — open mcode once';
export const MM_REFRESH_FAILED = 'mcode auth refresh failed — open mcode once';
const MCODE_REFRESH_TIMEOUT_MS = 90e3;

export async function readMinimaxLogin(file) {
  let j;
  try { j = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
  const rec = Object.entries(j?.records || {}).find(([k, v]) => k.startsWith('com.minimax.mcode.oauth.')
    && (typeof v?.accessToken === 'string' || typeof v?.refreshToken === 'string'));
  if (!rec) return null;
  const r = rec[1];
  return {
    accessToken: typeof r.accessToken === 'string' && r.accessToken ? r.accessToken : null,
    expiresAtMs: Number(r.expiresAtMs) || null,
    hasRefresh: typeof r.refreshToken === 'string' && r.refreshToken.length > 0,
  };
}

// mcode refreshes its own access token when one of its commands reaches the backend (scripts/mcode-token.js uses the
// same smallest call): a one-step prompt, output discarded, never the token. Resolves true only on exit 0.
export function refreshMinimaxLogin({ mcode = process.env.MCODE_BIN || 'mcode', timeoutMs = MCODE_REFRESH_TIMEOUT_MS, spawnFn = spawn } = {}) {
  return new Promise((resolve) => {
    let done = false, child;
    const finish = (ok) => {
      if (done) return; done = true;
      clearTimeout(timer);
      try { child?.kill('SIGKILL'); } catch {}
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      child = spawnFn(mcode, ['exec', '--cwd', homedir(), '--model', process.env.MCODE_REFRESH_MODEL || 'minimax/DeepSeek-Flash',
        '--permission', 'off', '--max-steps', '1', '--timeout', '60s', 'Reply with the single word ok.'],
      { stdio: 'ignore', shell: false });
    } catch { finish(false); return; }
    child.on('error', () => finish(false));
    child.on('exit', (code) => finish(code === 0));
  });
}

async function httpJson(cfg, url, init, { label = 'minimax', authMsg = MM_AUTH_EXPIRED } = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), HTTP_TIMEOUT_MS);
  try {
    const r = await cfg.fetch(url, { ...init, signal: ac.signal });
    if (r.status === 401 || r.status === 403) {
      const err = new Error(authMsg);
      err.status = r.status;
      err.auth = true;
      throw err;
    }
    if (!r.ok) throw new Error(`${label} HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

// One interval/weekly entry of model_remains -> window. status 3 = unlimited.
export function minimaxWindow(e, name, kind) {
  const p = kind === 'interval' ? 'current_interval' : 'current_weekly';
  const end = Number(e[kind === 'interval' ? 'end_time' : 'weekly_end_time']);
  const resetsAt = end > 0 ? Math.round(end / 1000) : null;
  if (e[`${p}_status`] === 3) return { name, usedPercent: null, resetsAt, unlimited: true };
  let remaining = Number(e[`${p}_remaining_percent`]);
  if (!Number.isFinite(remaining)) {
    const total = Number(e[`${p}_total_count`]), used = Number(e[`${p}_usage_count`]);
    remaining = total > 0 && Number.isFinite(used) ? 100 - (used / total) * 100 : NaN;
  }
  return { name, usedPercent: Number.isFinite(remaining) ? pctOf(100 - Math.min(100, Math.max(0, remaining))) : null, resetsAt };
}

export function parseMinimaxRemains(body) {
  const code = body?.base_resp?.status_code;
  if (typeof code === 'number' && code !== 0) throw new Error(`minimax status ${code}`);
  const e = Array.isArray(body?.model_remains) ? body.model_remains.find(isObj) : null;
  if (!e) throw new Error('minimax: no model_remains in the reply');
  return [minimaxWindow(e, '5h', 'interval'), minimaxWindow(e, 'week', 'weekly')];
}

// Mirror the MiniMax windows to disk in the same shape as claude-rate-limits.json, so scripts/orchestrator-failover
// can read the standby's own headroom before handing it the manager role (it has no other source: the live reading
// below is memory-only). Atomic, and best-effort: a failed write must not disturb the poll. One rule, both files: a
// window left out of a reading means no limit is in effect for it (0 % used), a window that is there but unusable
// means "unknown". So an unlimited window is recorded as 0 %, and a window we could not parse is recorded as null
// (present but unusable), not left out: left out, the failover would read it as 0 % and hand the manager role to a
// seat whose headroom is exactly what we could not confirm.
async function writeMinimaxSnapshot(file, plan) {
  if (!file) return;
  const key = { '5h': 'five_hour', week: 'seven_day' };
  const rate_limits = {};
  for (const w of plan.windows || []) {
    if (!(w.name in key)) continue;
    rate_limits[key[w.name]] = { used_percentage: w.unlimited ? 0 : (w.usedPercent ?? null), resets_at: w.resetsAt ?? null };
  }
  const tmp = `${file}.tmp.${process.pid}`;
  try {
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify({ at: plan.at, rate_limits }));
    await fs.rename(tmp, file);
  } catch { await fs.rm(tmp, { force: true }).catch(() => {}); }
}

export async function readMinimax(cfg, now) {
  const base = { plan: 'minimax', label: USAGE_NAMES.minimax.account, price: '40 EUR/month (Token Plan)', windows: [], source: 'minimax coding_plan/remains', at: null, stale: true };
  return cachedRead(cfg, 'minimax', now, base, async () => {
    const readLogin = () => (cfg.minimaxLogin ? cfg.minimaxLogin() : readMinimaxLogin(cfg.minimaxAuthFile));
    let login = await readLogin();
    // A stored token can be past its local expiry while the refresh token behind it is still valid (that is exactly
    // when `mcode login` says "Already signed in"). Ask mcode to rotate it instead of calling the login expired.
    const live = (l) => !!(l?.accessToken && (!l.expiresAtMs || l.expiresAtMs > now));
    let refreshed = false;
    const tryRefresh = async () => {
      if (refreshed) return false;
      refreshed = true;
      if (!login?.hasRefresh) return false;
      let ok = false;
      try { ok = await (cfg.minimaxRefresh ? cfg.minimaxRefresh() : refreshMinimaxLogin()); } catch { ok = false; }
      if (!ok) return false;
      login = await readLogin();
      return live(login);
    };
    if (!live(login)) {
      if (login?.hasRefresh) {
        if (!(await tryRefresh()) && !live(login)) throw new Error(login?.hasRefresh ? MM_REFRESH_FAILED : MM_AUTH_EXPIRED);
      } else throw new Error(MM_AUTH_EXPIRED);
    }
    const headers = () => ({ method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${login.accessToken}` } });
    let body;
    try { body = await httpJson(cfg, MM_QUOTA_URL, headers()); }
    catch (e) {
      if (!e?.auth) throw e;
      if (login.hasRefresh && !refreshed) {
        if (!(await tryRefresh())) throw new Error(MM_REFRESH_FAILED);
        try { body = await httpJson(cfg, MM_QUOTA_URL, headers()); }
        catch (e2) { if (e2?.auth) throw new Error(MM_AUTH_EXPIRED); throw e2; }
      } else throw new Error(MM_AUTH_EXPIRED);   // no refresh token, or a freshly rotated token was rejected too
    }
    return { ...base, windows: parseMinimaxRemains(body), at: now, stale: false };
  }).then(async (out) => {
    const done = { ...out, windows: out.windows.map((w) => finishWindow(w, now)) };
    if (!done.stale && done.at) await writeMinimaxSnapshot(cfg.minimaxFile, done);   // a stale reading keeps its old `at`: never re-stamp it
    return done;
  });
}

// Edge-triggered alerts: one when a window crosses WARN_PCT, re-armed only after it is back under
// REARM_PCT. The first reading after start only seeds the state (an already-high window is not news).
export function createQuotaAlerts(alert) {
  const armed = new Map();   // "plan:window" -> true while above (already alerted)
  let seeded = false;
  return {
    check(plans) {
      for (const p of plans) for (const w of p.windows) {
        if (w.usedPercent == null) continue;
        const key = `${p.plan}:${w.name}`;
        const above = armed.get(key) === true;
        if (!above && w.usedPercent >= WARN_PCT) {
          armed.set(key, true);
          if (seeded) alert(`quota:${key}`, {
            title: `${p.label} ${w.name} quota at ${Math.round(w.usedPercent)}%`,
            body: w.resetsAt ? `resets ${new Date(w.resetsAt * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'reset time unknown',
            priority: 'high', ntfyTags: 'warning', url: '/', tag: `ghosty-quota-${key}`, pct: w.usedPercent,
          }, 0);
        }
        const crit = armed.get(`${key}!`) === true;
        if (!crit && w.usedPercent >= CRIT_PCT) {
          armed.set(`${key}!`, true);
          if (seeded && above) alert(`quota:${key}:crit`, {   // 80 % already announced; the first-crossing alert above covers a jump straight past 95
            title: `${p.label} ${w.name} quota at ${Math.round(w.usedPercent)}%`, body: 'plan almost used up', priority: 'high', ntfyTags: 'rotating_light', url: '/', tag: `ghosty-quota-${key}-crit`, pct: w.usedPercent,
          }, 0);
        } else if (crit && w.usedPercent < REARM_PCT) armed.set(`${key}!`, false);
        if (above && w.usedPercent < REARM_PCT) armed.set(key, false);
      }
      seeded = true;
    },
  };
}

// The windows of this poll, as the usage tailer needs them to sum the ledger's tokens per window (usage/window-tokens.js):
// what a plan is (accounts too), each window's name, its reset and its reported length. No emails, prices or sources.
// Best-effort like the MiniMax snapshot: a failed write never disturbs the poll.
async function writeWindowsSnapshot(file, plans) {
  if (!file) return;
  const win = (w) => ({ name: w.name, usedPercent: w.usedPercent, resetsAt: w.resetsAt ?? null, minutes: w.minutes ?? null, unlimited: !!w.unlimited, ...(w.expired ? { expired: true } : {}) });
  const body = plans.map((p) => ({
    plan: p.plan,
    windows: (p.windows || []).map(win),
    ...(p.accounts?.length ? { accounts: p.accounts.map((a) => ({ id: a.id, windows: (a.windows || []).map(win) })) } : {}),
  }));
  const tmp = `${file}.tmp.${process.pid}`;
  try {
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify({ at: Date.now(), plans: body }));
    await fs.rename(tmp, file);
  } catch { await fs.rm(tmp, { force: true }).catch(() => {}); }
}

export function createQuota({ cfg = defaults(), alert = () => {}, onChange = () => {}, readTokens = null } = {}) {
  let value = { at: 0, plans: [] };
  const alerts = createQuotaAlerts(alert);
  async function poll() {
    const now = cfg.now();
    const plans = await Promise.all([readCodex(cfg, now), readClaude(cfg, now), readOpenCode(cfg, now), readMinimax(cfg, now)]);
    await writeWindowsSnapshot(cfg.windowsFile, plans);
    // The tokens burned in those windows, from the usage tailer's summary. A failed read keeps the last value; no
    // reading yet simply leaves the field out (the sheet then shows the percentage alone).
    let tokens = value.tokens ?? null;
    if (readTokens) { try { tokens = await readTokens(); } catch { /* keep the last */ } }
    value = { at: now, plans, ...(tokens ? { tokens } : {}) };
    alerts.check(plans);
    onChange(value);
    return value;
  }
  return { poll, get: () => value };
}
