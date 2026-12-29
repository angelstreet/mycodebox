// Claude account rotation (owner, 2026-11-06): several Claude subscriptions (a personal Max plan, then team seats) used one
// after the other. When the account in use runs out of its 5 h / weekly window, new Claude sessions start on the next
// account in the list, and a session stopped on the limit is restarted on it (park + `claude --resume`, same conversation).
// When an earlier account's window resets, new sessions go back to it (the list order is the preference order).
//
// One account = one Claude config dir (CLAUDE_CONFIG_DIR), logged in once with /login. The default account is ~/.claude
// (no CLAUDE_CONFIG_DIR). Extra dirs share the conversation data with ~/.claude through symlinks (projects, sessions,
// settings.json, ...), so a conversation started on one account resumes on another and the board still finds its sessions.
// Credentials (.credentials.json, .claude.json) are never shared, copied or kept; only login expiry metadata is
// checked (loginStatus), never the token values themselves.
//
// State: $GHOSTY_STATE_DIR/claude-accounts.json { auto, autoSwapSessions, active, accounts:[{id,label,configDir}], marks:{id:{until,reason}} }
// Per-account limits: claude-rate-limits.json (default) / claude-rate-limits.<id>.json, written by the status-line script
// (scripts/claude-statusline-ratelimits.sh reads GHOSTY_CLAUDE_ACCOUNT, which the launch prefix sets).
import { promises as fs, existsSync, readFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { normalizeHolidayBoost, validateHolidayBoostInput, holidayStatus, readDefaultUsage, usageFromReading, HOLIDAY_BOOST_FRESH_MS, DEFAULT_DAILY_CAP } from './holiday-boost.js';

export const LIMIT_PCT = 99;                 // warning percentages are not exhaustion: 95 % still has useful room
export const MARK_DEFAULT_MS = 60 * 60e3;    // a limit stop with no known reset blocks the account this long
export const DEFAULT_ID = 'default';
export const EARLY_LEFT_PCT = 100;           // early alert: all accounts together hold no more than one fresh account's week
export const EARLY_REARM_PCT = 120;          // ... and again only after the total was back above this
const WEEK_MARK_MS = 6 * 60 * 60e3;          // a block that ends later than this is a weekly one, not a 5 h window
export const ID_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
// Shared with ~/.claude: conversation data and the owner's settings. Never the login.
export const SHARED = ['settings.json', 'CLAUDE.md', 'projects', 'sessions', 'todos', 'plans', 'file-history', 'shell-snapshots',
  'hooks', 'agents', 'commands', 'skills', 'plugins', 'output-styles', 'ide'];

// The pane's last lines say Claude stopped on a usage limit. Claude Code has printed several forms over time:
// "Claude usage limit reached. Your limit will reset at 5pm", "5-hour limit reached ∙ resets 3pm",
// "Weekly limit reached", "You've hit your limit · resets 4pm", "You've hit your weekly limit · resets Nov 21, 2pm (UTC)".
// The "hit your ... limit" form names the window or the model before "limit" ("weekly", "usage", "Opus", "5-hour"), so those
// words belong to the stop: without them the weekly stop of Claude Code 2.x was never seen and no account was swapped
// (owner, 2026-11-19: sessions sat on the weekly limit for days).
const LIMIT_RE = /\b(?:claude(?: ai)? usage limit reached|usage limit reached|(?:5-hour|weekly|session|opus(?: weekly)?|sonnet(?: weekly)?) limit reached|you(?:(?:'|’)ve| have)? hit your(?: [\w-]+)* limit|you(?:(?:'|’)re| are) out of (?:extra )?usage(?: credits)?)\b/i;
// Claude Code's own output lines: a message ("●"), a tool result or error ("⎿"), a spinner ("◐"). The user's own lines
// start with "❯" and the UI (the limit menu, the status bar) carries none of them.
const AGENT_OUT_RE = /^\s*[●⏺⎿◐]/;
const TAIL = 12;
export const isLimitText = (t) => LIMIT_RE.test(String(t || ''));
const isLimitLine = (line) => {
  const message = line.trim().replace(/^[●⏺⎿◐]\s*/, '').replace(/^(?:Error|API Error):\s*/i, '');
  return message.search(LIMIT_RE) === 0;   // quoted source, a user prompt, or prose mentioning a stop is not the stop itself
};
export function scanClaudeLimit(lines, { resumedAt, now = Date.now() } = {}) {
  // During --resume the old stop can paint before the startup banner. A real stop
  // stays visible and is reconsidered on the next tick after startup.
  if (Number.isFinite(resumedAt) && now - resumedAt < 30_000) return false;
  const tail = (Array.isArray(lines) ? lines : String(lines || '').split('\n')).map((x) => String(x ?? '')).filter((l) => l.trim()).slice(-TAIL);
  let stop = -1;
  for (let i = tail.length - 1; i >= 0; i--) if (isLimitLine(tail[i])) { stop = i; break; }
  if (stop < 0) return false;
  // The stop must be the agent's last output. A resumed pane replays the whole conversation, so the old stop sits above
  // the park's "/exit" and "Catch you later!": that replay is not a new stop and must not swap the session a second time
  // (owner, 2026-11-19: the swap marked the fresh account used up and killed the session).
  // A forced park has no farewell. Remote Control starts below the replay and can
  // remain there indefinitely, even across dashboard restarts.
  for (let i = stop + 1; i < tail.length; i++) {
    if (AGENT_OUT_RE.test(tail[i]) || /^\s*\/remote-control is active\b/i.test(tail[i])) return false;
  }
  return true;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const expandHome = (p, home) => (p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p);

export function rateFile(stateDir, id) {
  return join(stateDir, id === DEFAULT_ID ? 'claude-rate-limits.json' : `claude-rate-limits.${id}.json`);
}

// Display metadata is configured explicitly; never read login files for UI labels.
const accountDetails = (a) => Object.fromEntries(['email', 'planLabel', 'price']
  .filter((key) => typeof a[key] === 'string' && a[key].trim())
  .map((key) => [key, a[key].trim().slice(0, 160)]));

// A clean config: the default account first unless listed, valid unique ids, absolute config dirs.
export function normalize(raw, home = homedir()) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const seen = new Set();
  const accounts = [];
  for (const a of Array.isArray(cfg.accounts) ? cfg.accounts : []) {
    const id = String(a?.id || '').toLowerCase();
    if (!ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const configDir = id === DEFAULT_ID ? null : (a.configDir ? resolve(expandHome(String(a.configDir), home)) : join(home, '.claude-accounts', id));
    accounts.push({ id, label: String(a.label || id).slice(0, 80), configDir, ...accountDetails(a) });
  }
  if (!seen.has(DEFAULT_ID)) accounts.unshift({ id: DEFAULT_ID, label: 'Default (~/.claude)', configDir: null });
  const marks = {};
  for (const [id, m] of Object.entries(cfg.marks || {})) if (seen.has(id) || id === DEFAULT_ID) if (Number.isFinite(m?.until)) marks[id] = { until: m.until, reason: String(m.reason || '').slice(0, 200), ...(Number.isFinite(m.at) ? { at: m.at } : {}), ...(m.window === '5h' || m.window === 'week' ? { window: m.window } : {}) };
  const ids = new Set(accounts.map((a) => a.id));
  // Accounts the owner keeps for their own sessions: non-owner callers skip them (absent key = none reserved).
  const reserveForOwner = Array.isArray(cfg.reserveForOwner)
    ? [...new Set(cfg.reserveForOwner.map((x) => String(x || '').toLowerCase()).filter((id) => ids.has(id)))]
    : [];
  return {
    auto: cfg.auto !== false,
    autoSwapSessions: cfg.autoSwapSessions !== false,
    active: ids.has(cfg.active) ? cfg.active : accounts[0].id,
    accounts, marks,
    earlyAlerted: cfg.earlyAlerted === true,   // the "all accounts nearly used up" alert went out and has not re-armed
    reserveForOwner,
    holidayBoost: normalizeHolidayBoost(cfg.holidayBoost),
  };
}

// The windows a Claude seat reports. The weekly one is always reported; the 5-hour one is reported only while it is
// open: it opens with the seat's usage and lives five hours (checked 2026-12-03: a team seat's window opened at
// 15:00 and reset at 20:00, another at 16:00 and reset at 21:00). A seat that is being refused, or that has been
// idle for five hours, reports the weekly window alone -- which is why two seats of the same plan can show different
// windows (owner 2026-12-03: "why team account are not same they should both show 5H and weekly limit").
export const SEAT_WINDOWS = ['5h', 'week'];

// The windows a reading leaves out. A seat with no reading at all has no reading yet (a fresh seat, still usable);
// a seat with a reading that leaves a window out has no open window for it.
export function missingWindows(windows = [], expected = SEAT_WINDOWS) {
  const names = (windows || []).map((w) => w.name);
  return (expected || []).filter((n) => !names.includes(n));
}

// windows of one claude-rate-limits file (the status-line JSON): [{name, usedPercent, resetsAt, expired?}]
export function windowsOf(j, now) {
  const rl = j?.rate_limits || j || {};
  const out = [];
  for (const [k, name] of [['five_hour', '5h'], ['seven_day', 'week']]) {
    const w = rl[k];
    if (!w || !Number.isFinite(w.used_percentage)) continue;
    const resetsAt = Number.isFinite(w.resets_at) ? w.resets_at : null;
    if (resetsAt != null && resetsAt * 1000 <= now) out.push({ name, usedPercent: 0, resetsAt: null, expired: true, resetAt: resetsAt * 1000 });
    else out.push({ name, usedPercent: Math.round(w.used_percentage * 10) / 10, resetsAt });
  }
  return out;
}

// Is this account usable now? { exhausted, reset (ms | null), why }. No reading at all = usable (a fresh seat).
// A fresh reading of the account's own windows with room in all of them: proof it is not at its limit.
export const READING_FRESH_MS = 15 * 60e3;
export function hasHeadroom(reading, now) {
  const ws = reading?.windows || [], active = ws.filter((w) => !w.expired);
  return ws.length > 0 && ws.every((w) => Number.isFinite(w.usedPercent) && w.usedPercent < LIMIT_PCT)
    && (!active.length || (!!reading.at && reading.at <= now && now - reading.at < READING_FRESH_MS));
}

// The quota's own timestamp, or an explicitly recorded reset we have now crossed. An expired-only reading needs no
// new turn/status-line invocation to prove refill. Preserve that boundary when the raw reading predates a fallback mark.
function headroomSince(reading, now) {
  if (!hasHeadroom(reading, now)) return 0;
  return Math.max(reading.at || 0, ...reading.windows.filter((w) => w.expired && Number.isFinite(w.resetAt)).map((w) => w.resetAt));
}
// A mark that names a window is kept while the seat's reading still leaves a window out. A seat that is not in use has
// no open 5-hour window, so it reports the weekly window alone -- that is the shape of the seat the server refused, and
// a percentage below the limit does not say otherwise (the refused seat sat at 92 % of its week while every call on it
// was refused). A reading that reports every window means the seat is in use again, and the mark goes.
const markStillStands = (mark, reading) => {
  if (!mark?.window) return false;
  const ws = reading?.windows || [];
  if (!ws.length || !ws.some((w) => w.name === mark.window)) return false;
  return missingWindows(ws, reading?.expected || SEAT_WINDOWS).length > 0;
};
const markClearedByReading = (mark, reading, now) => !!mark && !markStillStands(mark, reading) && headroomSince(reading, now) > (mark.at || 0);

export function accountState({ windows = [], mark = null, now }) {
  const full = windows.filter((w) => !w.expired && Number.isFinite(w.usedPercent) && w.usedPercent >= LIMIT_PCT);
  const resets = full.map((w) => (w.resetsAt ? w.resetsAt * 1000 : null)).filter(Number.isFinite);
  if (mark && mark.until > now) {
    return { exhausted: true, reset: Math.max(mark.until, ...resets), why: mark.reason || 'limit reached' };
  }
  if (full.length) return { exhausted: true, reset: resets.length ? Math.max(...resets) : null, why: full.map((w) => `${w.name} ${Math.round(w.usedPercent)}%`).join(', ') };
  return { exhausted: false, reset: null, why: null };
}

// Holiday boost decision for one config (non-owner callers only). The boost is active only while
// now < until; the default account is eligible only with a fresh reading below both guard thresholds.
export function holidayAccountDecision(cfg, { stateDir = null, now = Date.now(), freshMs = HOLIDAY_BOOST_FRESH_MS, usage = undefined, quota = null, claudeAccounts = null } = {}) {
  const u = usage !== undefined ? usage : readDefaultUsage({ stateDir, quota, claudeAccounts, now, freshMs, marks: cfg?.marks || null });
  return holidayStatus({ boost: cfg?.holidayBoost || null, usage: u, now });
}

// Whether a non-owner caller may use an account id under reserveForOwner + the active holiday boost.
// While the boost is active the default account is allowed (and ranked first) only when eligible;
// when ineligible it is excluded everywhere, so no fallback path can pick it.
export function nonOwnerAccountAllowed(id, cfg, holiday = null) {
  const reserved = Array.isArray(cfg?.reserveForOwner) ? cfg.reserveForOwner : [];
  if (id === DEFAULT_ID && holiday?.active) return holiday.defaultEligible === true;
  return !reserved.includes(id);
}

// Which account new sessions use. auto off: the chosen one. Auto: the first usable one in list order; none usable: the one
// that frees up first (unknown reset last), so a session started anyway waits the least. A non-owner caller never gets
// an account listed in cfg.reserveForOwner (and never falls back to one).
export function pickAccount(cfg, states, { exclude = [], owner = true, now = Date.now(), holiday = null, defaultUsage = undefined, stateDir = null } = {}) {
  const hol = owner ? null : (holiday || holidayAccountDecision(cfg, { now, stateDir, ...(defaultUsage !== undefined ? { usage: defaultUsage } : {}) }));
  const boostOn = !owner && hol?.active === true;
  const defaultReady = boostOn && hol.defaultEligible === true && states?.[DEFAULT_ID]?.exhausted !== true;
  const reserved = owner ? [] : (cfg.reserveForOwner || []);
  const blocked = (id) => {
    if (exclude.includes(id)) return true;
    if (boostOn) {
      if (id === DEFAULT_ID) return !defaultReady;
      return reserved.includes(id);
    }
    if (!owner) return reserved.includes(id);
    return false;
  };
  let accounts = cfg.accounts;
  if (defaultReady) accounts = [...accounts.filter((a) => a.id === DEFAULT_ID), ...accounts.filter((a) => a.id !== DEFAULT_ID)];
  if (!cfg.auto) {
    if (defaultReady && !exclude.includes(DEFAULT_ID) && accounts.some((a) => a.id === DEFAULT_ID)) return DEFAULT_ID;
    if (!blocked(cfg.active)) return cfg.active;
    if (owner) return cfg.active;
    const list = accounts.filter((a) => !blocked(a.id));
    return list.find((a) => !states[a.id]?.exhausted)?.id ?? null;
  }
  const list = accounts.filter((a) => !blocked(a.id));
  const free = list.find((a) => !states[a.id]?.exhausted);
  if (free) return free.id;
  if (exclude.length) return null;   // a swap needs another usable account, not the least bad one
  if (!owner && !list.length) return null;   // nothing allowed: never fall back to a reserved account
  const byReset = [...list].sort((x, y) => (states[x.id]?.reset ?? Infinity) - (states[y.id]?.reset ?? Infinity));
  return byReset[0]?.id ?? (owner ? cfg.active : null);
}

// What goes in front of the claude command to run it on this account.
export function launchPrefix(acct) {
  if (!acct || !acct.configDir) return '';
  return `CLAUDE_CONFIG_DIR=${shq(acct.configDir)} GHOSTY_CLAUDE_ACCOUNT=${acct.id} `;
}

export const hasLogin = (a) => !a?.configDir || existsSync(join(a.configDir, '.credentials.json'));   // presence only, never read

export const credentialsFile = (a, { home = homedir() } = {}) => join(a?.configDir || join(home, '.claude'), '.credentials.json');

// Is a Claude seat still usable for login? 'ok' | 'expired'. Reads only expiry metadata (.credentials.json):
// a missing file, no tokens, an expired refresh token, or an expired access token with no valid refresh token
// means the login is gone. The token strings themselves are never returned, kept or logged. A valid refresh
// token with an expired access token is still 'ok': Claude refreshes the access token on its next run.
export function loginStatus(a, { home = homedir(), now = Date.now(), read = readFileSync } = {}) {
  let j;
  try { j = JSON.parse(read(credentialsFile(a, { home }), 'utf8')); } catch { return 'expired'; }
  const o = j?.claudeAiOauth;
  if (!o || typeof o !== 'object') return 'expired';
  const hasAccess = typeof o.accessToken === 'string' && o.accessToken.length > 0;
  const hasRefresh = typeof o.refreshToken === 'string' && o.refreshToken.length > 0;
  if (!hasAccess && !hasRefresh) return 'expired';
  const accessExp = Number(o.expiresAt), refreshExp = Number(o.refreshTokenExpiresAt);
  if (hasRefresh && Number.isFinite(refreshExp) && refreshExp <= now) return 'expired';
  if (hasAccess && (!Number.isFinite(accessExp) || accessExp > now)) return 'ok';
  if (hasRefresh && (!Number.isFinite(refreshExp) || refreshExp > now)) return 'ok';
  return 'expired';
}

// Weekly room left over all logged-in accounts, in points of one account's week up to LIMIT_PCT. A 5 h block refills in hours,
// so it does not count against the week; a weekly one (it ends more than 6 h from now, or has no known end) leaves 0.
export function weekLeft(accounts, now) {
  return accounts.reduce((sum, a) => {
    if (a.exhausted && (a.reset == null || a.reset - now > WEEK_MARK_MS)) return sum;
    const week = (a.windows || []).find((w) => w.name === 'week');
    return sum + Math.max(0, LIMIT_PCT - (week?.usedPercent || 0));
  }, 0);
}
export function nextReset(accounts, now) {
  const at = accounts.map((a) => a.reset).filter((r) => Number.isFinite(r) && r > now);
  return at.length ? Math.min(...at) : null;
}

// The account a launch outside the server starts on (the manager, scripts/manager-command.js): the ACTIVE one, the rule
// scripts/cbsession follows. null = the default account (also for an account without a login: only the file's presence is checked).
// Non-owner callers (the default here: the manager is background work) skip reserveForOwner accounts; throws when none is left.
export function activeAccount(stateDir, { home = homedir(), id = null, owner = false, now = Date.now } = {}) {
  let cfg;
  try { cfg = normalize(JSON.parse(readFileSync(join(stateDir, 'claude-accounts.json'), 'utf8')), home); } catch { cfg = normalize({}, home); }
  const t = typeof now === 'function' ? now() : now;
  if (owner) {
    const a = cfg.accounts.find((x) => x.id === (id || cfg.active));
    return a?.configDir && hasLogin(a) ? a : null;
  }
  const holiday = holidayAccountDecision(cfg, { stateDir, now: t });
  const boostOn = holiday.active === true;
  if (boostOn && holiday.defaultEligible === true) {
    const mark = cfg.marks?.[DEFAULT_ID];
    if (!(mark && Number.isFinite(mark.until) && mark.until > t)) return null;   // default account first
  }
  const allowed = cfg.accounts.filter((a) => {
    if (boostOn && a.id === DEFAULT_ID) return false;   // eligible handled above; otherwise skip default
    return !cfg.reserveForOwner.includes(a.id);
  });
  const want = id || cfg.active;
  const order = [...allowed.filter((a) => a.id === want), ...allowed.filter((a) => a.id !== want)];
  for (const a of order) {
    if (a.id === DEFAULT_ID) return null;   // the default account: no config dir
    if (a.configDir && hasLogin(a)) return a;
  }
  throw Object.assign(new Error('no non-reserved Claude account available'), { code: 'E_NO_ACCOUNT' });
}

// The accounts a one-shot `claude -p` (suggestion triage, ask-opus) may run on, best first, read from disk so a script outside the server
// sees the same choice: the active account first, then the others in list order; an account marked used up, over its limit in its own
// rate file, or without a login is skipped. Background work by default: accounts in reserveForOwner are skipped unless { owner: true }.
// None usable: [] (the caller then runs on the active one anyway). -> [{ id, configDir|null }]
export function usableAccounts(stateDir, opts = {}) { return accountsHealth(stateDir, opts).usable; }
// { total, usable: [{ id, configDir|null }], allUsedUp } for /api/health: allUsedUp is true only when accounts are configured and none has headroom,
// so "every Claude account is used up" shows as one state, not as repeated triage errors (2026-11-28). No account file: total 0, allUsedUp false.
export function accountsHealth(stateDir, { home = homedir(), now = Date.now, exclude = [], owner = false } = {}) {
  let cfg;
  try { cfg = normalize(JSON.parse(readFileSync(join(stateDir, 'claude-accounts.json'), 'utf8')), home); } catch { return { total: 0, usable: [], allUsedUp: false }; }
  const t = now();
  const holiday = owner ? null : holidayAccountDecision(cfg, { stateDir, now: t });
  const boostOn = holiday?.active === true;
  const reserved = owner ? [] : cfg.reserveForOwner;
  const allowed = (a) => {
    if (exclude.includes(a.id)) return false;
    if (boostOn && a.id === DEFAULT_ID) return holiday.defaultEligible === true;
    if (!owner && reserved.includes(a.id)) return false;
    return true;
  };
  const ok = cfg.accounts.filter((a) => allowed(a) && hasLogin(a)).filter((a) => {
    let reading = { windows: [], at: null };
    try { const j = JSON.parse(readFileSync(rateFile(stateDir, a.id), 'utf8')); reading = { windows: windowsOf(j, t), at: Number(j.at) || null, expected: SEAT_WINDOWS }; } catch { /* no reading yet: usable */ }
    const mark = cfg.marks[a.id];
    return !accountState({ windows: reading.windows, mark: markClearedByReading(mark, reading, t) ? null : mark, now: t }).exhausted;
  });
  const usable = (boostOn && holiday.defaultEligible === true
    ? [...ok.filter((a) => a.id === DEFAULT_ID), ...ok.filter((a) => a.id !== DEFAULT_ID)]
    : [...ok.filter((a) => a.id === cfg.active), ...ok.filter((a) => a.id !== cfg.active)]).map((a) => ({ id: a.id, configDir: a.configDir || null }));
  return { total: cfg.accounts.length, usable, allUsedUp: cfg.accounts.length > 0 && !usable.length };
}
// A switch to the next account after a limit error, as one manager-asks.jsonl row (point 'claude-account-switch'), so it can be found later.
export function recordSwitch(stateDir, from, to, source, now = Date.now) {
  try { appendFileSync(join(stateDir, 'manager-asks.jsonl'), JSON.stringify({ at: new Date(now()).toISOString(), point: 'claude-account-switch', source, from: from?.id ?? null, to: to?.id ?? null }) + '\n'); } catch { /* best effort */ }
}
// The child environment for an account: its CLAUDE_CONFIG_DIR, or none for the default account.
export function envFor(acct, base = process.env) {
  const env = { ...base };
  if (acct?.configDir) env.CLAUDE_CONFIG_DIR = acct.configDir; else delete env.CLAUDE_CONFIG_DIR;
  return env;
}
// Runs run(env, acct) on the usable accounts in order; on a limit error (r.error text) it tries the next account, once (two tries at most).
// onLimit(acct, nextAcct|null) lets the caller mark the account used up. run -> { ok, text } | { ok:false, error }; no account: one try on the process env.
export async function onAccounts(accts, run, { onLimit = () => {}, base = process.env, tries = 2 } = {}) {
  const list = accts.length ? accts.slice(0, tries) : [null];
  let r = null;
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    r = await run(a ? envFor(a, base) : base, a);
    if (r?.ok || !isLimitText(r?.error)) return { ...r, account: a?.id ?? null };
    try { onLimit(a, list[i + 1] || null); } catch { /* best effort */ }
  }
  return { ...r, account: list[list.length - 1]?.id ?? null };
}

// The account a running claude process was started on (its environment). Default when unset or unreadable.
export function accountOfPid(pid, read = (p) => readFileSync(p, 'utf8')) {
  if (!pid) return null;
  try {
    const env = read(`/proc/${pid}/environ`).split('\0');
    const v = env.find((e) => e.startsWith('GHOSTY_CLAUDE_ACCOUNT='));
    const id = v ? v.slice('GHOSTY_CLAUDE_ACCOUNT='.length) : DEFAULT_ID;
    return ID_RE.test(id) ? id : DEFAULT_ID;
  } catch { return null; }
}

// Create an account's config dir and link the shared parts of ~/.claude into it. Existing entries are left alone.
export async function setupConfigDir(dir, { home = homedir(), base = join(home, '.claude') } = {}) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const linked = [];
  for (const name of SHARED) {
    const src = join(base, name), dst = join(dir, name);
    try { await fs.lstat(src); } catch { continue; }
    try { await fs.lstat(dst); continue; } catch { /* missing: link it */ }
    await fs.symlink(src, dst);
    linked.push(name);
  }
  return linked;
}

// The shared parts of ~/.claude are symlinks inside an account dir, so a file edited "inside" an account profile writes
// straight into the live shared config (owner, 2026-12-03: a copied profile dir flipped the shared language to french and
// replaced the shared CLAUDE.md). A copy left there stops the sharing the other way round: the account keeps its own
// settings and the owner edits one file while the seats read another. Report those names, so the account view says so
// instead of leaving it silent. A symlink that points elsewhere counts as a copy too.
export async function copiedSharedFiles(dir, { home = homedir(), base = join(home, '.claude') } = {}) {
  const out = [];
  for (const name of SHARED) {
    const src = join(base, name), dst = join(dir, name);
    let st;
    try { st = await fs.lstat(dst); } catch { continue; }        // nothing there: not shared, not a copy
    if (st.isSymbolicLink()) {
      let target = '';
      try { target = await fs.readlink(dst); } catch { /* unreadable link: treat it as a copy */ }
      if (target === src) continue;                               // the link it should be
    }
    out.push(name);
  }
  return out;
}

export function createClaudeAccounts({ file, stateDir, home = homedir(), now = Date.now } = {}) {
  let cfg = null, states = {}, readings = {}, copied = {};
  const load = () => {
    if (cfg) return cfg;
    try { cfg = normalize(JSON.parse(readFileSync(file, 'utf8')), home); } catch { cfg = normalize({}, home); }
    return cfg;
  };
  async function save() {
    const out = { ...cfg, accounts: cfg.accounts.map((a) => ({ id: a.id, label: a.label, ...accountDetails(a), ...(a.configDir ? { configDir: a.configDir } : {}) })) };
    if (!out.holidayBoost) delete out.holidayBoost;
    await fs.mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}`;
    await fs.writeFile(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
    await fs.rename(tmp, file);
  }
  const byId = (id) => load().accounts.find((a) => a.id === id) || null;
  const httpErr = (status, message) => Object.assign(new Error(message), { status });

  // Read every account's limits, drop expired marks, re-pick the active account. Returns { changed, from, to }.
  async function refresh() {
    const c = load(), t = now();
    for (const a of c.accounts) {
      let j = null, at = null;
      try { j = JSON.parse(await fs.readFile(rateFile(stateDir, a.id), 'utf8')); at = Number(j.at) || null; } catch { /* no reading yet */ }
      readings[a.id] = { windows: j ? windowsOf(j, t) : [], at, expected: SEAT_WINDOWS };
      // A shared file of this account that is a copy instead of the link: the account no longer shares the live config.
      copied[a.id] = a.configDir ? await copiedSharedFiles(a.configDir, { home }) : [];
    }
    let dirty = false;
    // A mark goes when it ran out, or when the account's own reading, taken after the mark, shows headroom (the stop text
    // was another account's pane, or the limit moved): the account's own windows decide.
    for (const [id, m] of Object.entries(c.marks)) if (m.until <= t || markClearedByReading(m, readings[id], t)) { delete c.marks[id]; dirty = true; }
    states = Object.fromEntries(c.accounts.map((a) => [a.id, accountState({ windows: readings[a.id].windows, mark: c.marks[a.id], now: t })]));
    const from = c.active, to = pickAccount(c, states);
    if (to && to !== from) { c.active = to; dirty = true; }
    if (dirty) await save();
    return { changed: !!to && to !== from, from, to: c.active };
  }

  function defaultUsageNow(t) {
    const c = load();
    const r = readings[DEFAULT_ID];
    const mark = c.marks?.[DEFAULT_ID];
    const markActive = !!(mark && Number.isFinite(mark.until) && mark.until > t);
    const st = states[DEFAULT_ID];
    const blocked = markActive || st?.exhausted === true;
    return usageFromReading({ windows: r?.windows || [], at: r?.at ?? null, blocked, reason: mark?.reason || st?.why || null, now: t });
  }
  function holidayNow(t) {
    return holidayStatus({ boost: load().holidayBoost, usage: defaultUsageNow(t), now: t, baseDailyCap: DEFAULT_DAILY_CAP });
  }

  return {
    config: () => load(),
    active: () => byId(load().active),
    byId,
    states: () => states,
    commandFor(base, id = load().active) { return `${launchPrefix(byId(id))}${base}`; },
    claudeJsonFor(id = load().active) { const a = byId(id); return a?.configDir ? join(a.configDir, '.claude.json') : null; },
    refresh,
    // The account behind `id` hit its limit: block it until `until` (ms) or its window's reset, then re-pick.
    async markExhausted(id, { until = null, reason = 'usage limit reached', confirmed = false, window = null, observedAt = null } = {}) {
      await refresh();   // a pane tick may run before the startup quota poll; use the account's actual reading
      const c = load(), t = now();
      if (!byId(id)) return null;
      const stopAt = Number.isFinite(observedAt) ? observedAt : t;
      if ((!confirmed && hasHeadroom(readings[id], t)) || headroomSince(readings[id], t) > stopAt) {
        // A confirmed stop still loses to refill evidence newer than the session's last activity. Seeing the same old
        // line after a reset (or a service restart) must not create a new one-hour mark.
        if (markClearedByReading(c.marks[id], readings[id], t)) { delete c.marks[id]; await save(); }
        return refresh();
      }
      const windows = readings[id]?.windows || [];
      const reset = accountState({ windows, now: t }).reset;
      const known = windows.filter((w) => !w.expired && w.resetsAt && (!window || w.name === window)).map((w) => w.resetsAt * 1000);
      const stopReset = known.length ? Math.min(...known) : null;
      c.marks[id] = { until: until || (window && stopReset) || reset || stopReset || t + MARK_DEFAULT_MS, reason, at: t, ...(window ? { window } : {}) };
      await save();
      return refresh();
    },
    // Another usable account than `id`, or null (none left: the session waits for its reset).
    // Once per episode: true when the early alert is due now.
    async earlyAlert() {
      const c = load();
      if (c.accounts.length < 2) return null;
      const list = this.view().accounts.filter((a) => hasLogin(a));
      const left = Math.round(weekLeft(list, now()));
      const due = left <= EARLY_LEFT_PCT && !c.earlyAlerted, rearm = left > EARLY_REARM_PCT && c.earlyAlerted;
      if (!due && !rearm) return null;
      c.earlyAlerted = due;
      await save();
      return due ? { left, accounts: list, nextReset: nextReset(list, now()) } : null;
    },
    nextFor(id, { owner = true } = {}) {
      const c = load(), t = now();
      const holiday = owner ? null : holidayNow(t);
      return pickAccount({ ...c, auto: true }, states, { exclude: [id], owner, now: t, holiday });
    },
    holiday: (at = now()) => holidayNow(at),
    view() {
      const c = load(), t = now();
      return {
        auto: c.auto, autoSwapSessions: c.autoSwapSessions, active: c.active, reserveForOwner: [...c.reserveForOwner],
        holidayBoost: holidayNow(t),
        accounts: c.accounts.map((a) => ({ id: a.id, label: a.label, ...accountDetails(a), configDir: a.configDir, active: a.id === c.active,
          windows: readings[a.id]?.windows || [], expected: SEAT_WINDOWS, at: readings[a.id]?.at ?? null, mark: c.marks[a.id] || null,
          login: loginStatus(a, { home, now: now() }), copied: copied[a.id] || [], ...(states[a.id] || { exhausted: false, reset: null, why: null }) })),
      };
    },
    async add({ id, label, configDir } = {}) {
      id = String(id || '').toLowerCase();
      if (!ID_RE.test(id) || id === DEFAULT_ID) throw httpErr(400, 'id must be a-z 0-9 _ - (max 24), not "default"');
      const c = load();
      if (byId(id)) throw httpErr(409, 'account already exists');
      const dir = configDir ? resolve(expandHome(String(configDir), home)) : join(home, '.claude-accounts', id);
      if (dir === join(home, '.claude')) throw httpErr(400, 'that is the default account dir');
      const linked = await setupConfigDir(dir, { home });
      c.accounts.push({ id, label: String(label || id).slice(0, 80), configDir: dir });
      await save();
      await refresh();
      return { id, configDir: dir, linked };
    },
    // The watchdog's lever: the stop's reset time has passed but the account still reads as used up (a stale mark or reading).
    async clearMark(id) { const c = load(); if (!c.marks[id]) return false; delete c.marks[id]; await save(); await refresh(); return true; },
    async remove(id) {
      const c = load();
      if (id === DEFAULT_ID) throw httpErr(400, 'the default account cannot be removed');
      if (!byId(id)) throw httpErr(404, 'no such account');
      c.accounts = c.accounts.filter((a) => a.id !== id);
      c.reserveForOwner = c.reserveForOwner.filter((x) => x !== id);
      delete c.marks[id];
      if (c.active === id) c.active = c.accounts[0].id;
      await save();   // the config dir (and its login) stays on disk: deleting a login is the owner's call
      await refresh();
      return { ok: true };
    },
    // Owner settings: { active } (turns auto off unless auto is given too), { auto }, { autoSwapSessions }, { order:[ids] }, { clearMark: id },
    // { reserveForOwner: [ids] }.
    async set(body = {}) {
      const c = load();
      const nextHoliday = body.holidayBoost !== undefined ? validateHolidayBoostInput(body.holidayBoost) : undefined;
      if (Array.isArray(body.order)) {
        const pos = new Map(body.order.map((id, i) => [id, i]));
        c.accounts.sort((x, y) => (pos.get(x.id) ?? 1e9) - (pos.get(y.id) ?? 1e9));
      }
      if (body.reserveForOwner !== undefined) {
        if (!Array.isArray(body.reserveForOwner)) throw httpErr(400, 'reserveForOwner must be an array of account ids');
        const list = [];
        for (const raw of body.reserveForOwner) {
          const id = typeof raw === 'string' ? raw.toLowerCase() : '';
          if (!id || !byId(id)) throw httpErr(404, `no such account: ${String(raw)}`);
          if (!list.includes(id)) list.push(id);
        }
        c.reserveForOwner = list;
      }
      if (typeof body.autoSwapSessions === 'boolean') c.autoSwapSessions = body.autoSwapSessions;
      if (nextHoliday !== undefined) {
        if (nextHoliday === null) delete c.holidayBoost; else c.holidayBoost = nextHoliday;
      }
      if (typeof body.clearMark === 'string') delete c.marks[body.clearMark];
      if (body.active !== undefined) {
        if (!byId(body.active)) throw httpErr(404, 'no such account');
        c.active = body.active;
        c.auto = typeof body.auto === 'boolean' ? body.auto : false;
      } else if (typeof body.auto === 'boolean') c.auto = body.auto;
      await save();
      await refresh();
      return this.view();
    },
  };
}
