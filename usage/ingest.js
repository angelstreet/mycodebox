// Usage tailer: reads Claude Code / Codex / MiniMax usage logs incrementally and sends one Langfuse
// generation per assistant turn (usage numbers + ids only, never prompt or response text).
// Also writes a local summary (usage-summary.json) the ghosty UI can read.
//
//   node usage/ingest.js            run forever (the ghosty-usage unit)
//   node usage/ingest.js --once     one pass, then exit
//   node usage/ingest.js --backfill rescan the last BACKFILL_DAYS days (forget offsets; ids are deterministic, so Langfuse upserts)
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { traceIdOf, genIdOf, postBatch as postBatchRaw } from './lf-common.js';
import { createEvalSync } from './lfeval.js';
import { createJudge } from './judge.js';
import { parseManagerLine } from './manager-parse.js';
import { createSessionHistory } from '../session-history.js';
import { buildScorecard, langfuseScoreEvents, scorecardTraceId, foldRuns } from '../scorecard.js';
import { createLoopScanner } from './loops.js';
import { createRoundTripScanner } from './tool-round-trips.js';
import { buildWaste, burnVsLimit, wasteLine, readLimits, foldAccounts } from './waste.js';
import { windowTokenSums, readQuotaPlans } from './window-tokens.js';
import { buildSpeed, appendSpeedLog, speedLogRecord } from './speed.js';
import { accountOfPid } from '../claude-accounts.js';
import { writerStamp } from './code-version.js';

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const DAY_MS = 86400000;
const LIVE_MS = 10 * 60000;   // a trace with a record this recent is "live" -> try to map it to a tmux session

export function defaults(env = process.env) {
  const home = homedir();
  const stateDir = env.GHOSTY_STATE_DIR || join(home, '.local/state/ghosty');
  return {
    langfuseUrl: (env.LANGFUSE_URL || 'http://127.0.0.1:3100').replace(/\/+$/, ''),
    publicKey: env.LANGFUSE_PUBLIC_KEY || '',
    secretKey: env.LANGFUSE_SECRET_KEY || '',
    claudeDir: env.CLAUDE_PROJECTS_DIR || join(home, '.claude/projects'),
    claudeSessionsDir: env.CLAUDE_SESSIONS_DIR || join(home, '.claude/sessions'),
    codexDir: env.CODEX_SESSIONS_DIR || join(home, '.codex/sessions'),
    minimaxDb: env.MINIMAX_DB || join(home, '.minimax/v2/sqlite/runtime-state.sqlite'),
    minimaxSessionsDir: env.MINIMAX_SESSIONS_DIR || join(home, '.minimax/v2/sessions'),   // messages.jsonl per session: the call ends (token speed)
    minimaxModel: env.MINIMAX_DEFAULT_MODEL || 'MiniMax-M3',   // the runtime table stores no model; this is its configured default
    opencodeDb: env.OPENCODE_DB || join(home, '.local/share/opencode/opencode.db'),
    // providers whose OpenCode `cost` is real money; for any other (subscription, free, local) cost stays unknown, never 0
    opencodeMetered: (env.OPENCODE_METERED_PROVIDERS ?? 'openrouter,anthropic,openai,google,xai').split(',').map((x) => x.trim()).filter(Boolean),
    stateDir,
    offsetsFile: join(stateDir, 'usage-offsets.json'),
    ledgerFile: join(stateDir, 'usage-ledger.jsonl'),
    summaryFile: join(stateDir, 'usage-summary.json'),
    // The quota poll's snapshot of the plan windows (quota.js): the tokens burned inside each window are summed from
    // the ledger's records below, and ride in the summary as `windowTokens` for the quota sheet.
    quotaWindowsFile: join(stateDir, 'quota-windows.json'),
    speedLogFile: join(stateDir, 'usage-speed.jsonl'),   // one line per summary write: the output-speed history (per provider and model)
    accountsFile: join(stateDir, 'session-accounts.json'),   // sessionId -> [{account, at}]: which Claude account a session ran on (read from the process env while it lives)
    evalStateFile: join(stateDir, 'lfeval-state.json'),   // scores + dataset the eval sync already sent (its own file: the tailer's offsets are never touched)
    evalEnabled: env.LFEVAL !== '0',
    judgeStateFile: join(stateDir, 'lfeval-judge.json'),
    jevUrl: env.JEV_URL || '',   // the in-ghosty AI-proposal judge is opt-in (LFEVAL_JUDGE=1) and uses the same VPT server as the AI reviewer
    jevApiKey: env.LFEVAL_JUDGE === '1' ? env.JEV_API_KEY || '' : '',
    judgeMaxPerDay: Number(env.LFEVAL_JUDGE_MAX_PER_DAY || 400),
    judgeSampling: Number(env.LFEVAL_JUDGE_SAMPLING || 1),
    stallsFile: join(stateDir, 'stalls.jsonl'),   // the AI manager's log: its Jev and AI-reviewer calls become generations of agent "manager"
    pricesFile: env.USAGE_PRICES || join(HERE, 'prices.json'),
    backfillDays: Number(env.BACKFILL_DAYS || 14),
    pollMs: Number(env.USAGE_POLL_MS || 15000),
    summaryMs: Number(env.USAGE_SUMMARY_MS || 60000),
    batchSize: 100,
    paceMs: Number(env.USAGE_PACE_MS || 1500),   // pause between ingestion requests so Langfuse stays light
    now: () => Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

export function priceFor(prices, model) {
  if (!model) return null;
  let best = null;
  for (const k of Object.keys(prices.models || {})) {
    if (model.startsWith(k) && (!best || k.length > best.length)) best = k;
  }
  // A PLACEHOLDER row marks a known-unpriced model: cost stays unknown, never a fabricated $0.
  if (!best || /^PLACEHOLDER\b/.test(prices.models[best].source || '')) return null;
  return prices.models[best];
}

// An ESTIMATE row is a list price of the same model elsewhere (OpenRouter), not the price of our subscription
// (owner 2026-12-07): the cost it produces is a guess and the usage page tags it "~est.".
export const isEstimate = (price) => !!price && /^ESTIMATE\b/.test(price.source || '');

// u = { input, output, cache_read, cache_write_5m, cache_write_1h }. null when the model has no price.
// A stored record ingested while its model had no price gets one once the table has it (owner 2026-12-07: the
// estimated prices cover the whole window, not only the calls after the change). A provider-billed or manager cost
// is never touched. The estimate flag is set from the current table even when the cost was already stored, so a
// ledger row written before the flag existed is marked too.
export function priceLater(prices, r) {
  if (r && r.agent !== 'manager' && r.cost_source !== 'provider' && r.usage) {
    const price = priceFor(prices, r.model);
    if (r.cost == null) {
      const c = costOf(price, r.usage);
      if (c) r.cost = c;
    }
    if (r.cost != null) r.estimate = isEstimate(price);
  }
  return r;
}

export function costOf(price, u) {
  if (!price) return null;
  const M = 1e6;
  const r = (x) => Math.round(x * 1e9) / 1e9;
  const input = (u.input * price.input) / M;
  const output = (u.output * price.output) / M;
  const cache_read = (u.cache_read * price.cache_read) / M;
  const cache_creation = (u.cache_write_5m * price.cache_write + u.cache_write_1h * (price.cache_write_1h ?? price.cache_write)) / M;
  return { input: r(input), output: r(output), cache_read: r(cache_read), cache_creation: r(cache_creation), total: r(input + output + cache_read + cache_creation) };
}

// ---------------------------------------------------------------------------
// Source parsers (pure)
// ---------------------------------------------------------------------------

// OpenCode's db also holds account/credential tables with tokens: the ONLY statement ever run against it is this one,
// on the `message` table, with scalar columns extracted in SQL so message text/parts are never loaded.
export const OPENCODE_SQL = `SELECT id, session_id, time_created,
  json_extract(data,'$.path.cwd') AS cwd, json_extract(data,'$.providerID') AS provider, json_extract(data,'$.modelID') AS model,
  json_extract(data,'$.cost') AS cost, json_extract(data,'$.tokens.input') AS t_in, json_extract(data,'$.tokens.output') AS t_out,
  json_extract(data,'$.tokens.reasoning') AS t_reason, json_extract(data,'$.tokens.cache.read') AS t_cread, json_extract(data,'$.tokens.cache.write') AS t_cwrite,
  json_extract(data,'$.time.completed') AS completed
  FROM message WHERE json_extract(data,'$.role') = 'assistant' AND (time_created > ? OR (time_created = ? AND id > ?))
  ORDER BY time_created, id LIMIT 5000`;
// ...and this one (token speed), on the `part` table for one scalar per message: the last tool's start time, where the
// model's call ended. A tool runs inside the message's step, so time.completed includes the tool run; parallel tools
// start as soon as each call is written, so the LAST start is the end of the writing. Part text is never loaded.
export const OPENCODE_TOOL_SQL = `SELECT MAX(json_extract(data,'$.state.time.start')) AS t FROM part
  WHERE message_id = ? AND json_extract(data,'$.type') = 'tool'`;

const LAUNCH_PROVIDER = { claude: 'claude', codex: 'codex', minimax: 'minimax', opencode: 'opencode' };
export const normalizeMinimaxModel = (m) => (typeof m === 'string' && m.trim() ? m.trim().replace(/^minimax\//i, '') : null);
// The session-history instance that ran in cwd at ts for this agent (null when absent, ambiguous or another provider).
export function launchOf(history, agent, cwd, ts) {
  if (!history || !cwd) return null;
  let i = null; try { i = history.byCwd(cwd, ts); } catch { return null; }
  const want = LAUNCH_PROVIDER[agent];
  return i && (i.provider == null || i.provider === want || (agent === 'minimax' && i.provider === 'mcode')) ? i : null;
}

const n = (x) => (Number.isFinite(x) ? x : 0);

// One Claude Code transcript line -> record | null. A message can be written as several lines with the
// same message.id; callers dedupe on record.id.
// When `workCwd` is passed it is recorded as a separate field: the subagent's actual working dir (entry cwd or
// first Edit/Write file_path's directory), distinct from `cwd` which stays the parent session's folder.
export function parseClaudeLine(o, { subagent = false, workCwd = null } = {}) {
  // usage lives on assistant lines only: `api-request-blob` / `api-request` lines are request snapshots that repeat earlier
  // messages; today they are dropped only because they carry no timestamp (2026-11-30: 0 of 1,802 kept), so pin it on the type
  if (o && o.type && o.type !== 'assistant') return null;
  const m = o && o.message;
  if (!m || typeof m !== 'object' || !m.usage || !m.id || !m.model || m.model === '<synthetic>') return null;
  const u = m.usage;
  const cc = u.cache_creation || {};
  const w5 = n(cc.ephemeral_5m_input_tokens), w1 = n(cc.ephemeral_1h_input_tokens);
  const created = n(u.cache_creation_input_tokens);
  const usage = {
    input: n(u.input_tokens), output: n(u.output_tokens), cache_read: n(u.cache_read_input_tokens),
    // when the 5m/1h split is missing, treat the whole creation as 5m
    cache_write_5m: w5 + w1 ? w5 : created, cache_write_1h: w5 + w1 ? w1 : 0,
  };
  if (!(usage.input + usage.output + usage.cache_read + usage.cache_write_5m + usage.cache_write_1h)) return null;
  const ts = Date.parse(o.timestamp);
  if (!o.sessionId || !Number.isFinite(ts)) return null;
  const rec = { id: `claude:${m.id}`, agent: 'claude', session: o.sessionId, cwd: o.cwd || null, ts, model: m.model, usage, subagent };
  if (subagent && workCwd) rec.workCwd = workCwd;
  return rec;
}

// Subagent's real cwd from a Claude Code subagent jsonl. Each entry's `cwd` is the dir the tool actually
// ran in; the latest one is where the subagent ended up. If no cwd was written at all, fall back to the
// directory of the first Edit/Write tool call's file_path (Bash entries usually carry cwd, so this is rare).
// `texts` = array of complete raw jsonl line texts; returns { cwd, toolPath } where toolPath is non-null only when
// no cwd was found (callers can compute dirname themselves, or ignore it).
export function workCwdOfSubagent(texts) {
  let cwd = null, toolPath = null;
  for (const text of texts) {
    let o; try { o = JSON.parse(text); } catch { continue; }
    if (!o) continue;
    if (typeof o.cwd === 'string' && o.cwd) cwd = o.cwd;
    if (!toolPath && Array.isArray(o?.message?.content)) {
      for (const c of o.message.content) {
        if (!c || c.type !== 'tool_use' || !c.input) continue;
        const p = c.input.file_path;
        if (typeof p === 'string' && p) { toolPath = p; break; }
      }
    }
  }
  return { cwd, toolPath };
}

// Codex rollout file: stateful (session_meta + turn_context precede the usage lines). Feed lines in order.
export function codexReader() {
  const st = { session: null, cwd: null, model: null, mark: null };
  // token speed: the call starts at the last input the model got (a tool output, the user's message, the task start)
  const INPUTS = new Set(['function_call_output', 'custom_tool_call_output', 'local_shell_call_output', 'user_message', 'task_started']);
  return function feed(o) {
    const p0 = o && o.payload;
    if (p0 && (INPUTS.has(p0.type) || (o.type === 'response_item' && p0.type === 'message' && p0.role === 'user'))) {
      const t = Date.parse(o.timestamp); if (Number.isFinite(t)) st.mark = t;
      return null;
    }
    if (o.type === 'session_meta') { st.session = o.payload.session_id || o.payload.id || st.session; st.cwd = o.payload.cwd || st.cwd; return null; }
    if (o.type === 'turn_context') { st.model = o.payload.model || st.model; st.cwd = o.payload.cwd || st.cwd; return null; }
    if (o.type !== 'token_usage_record') return null;
    const p = o.payload, u = p.usage;
    if (!u || !st.session) return null;
    const ts = Date.parse(o.timestamp);
    if (!Number.isFinite(ts)) return null;
    const cached = n(u.cached_input_tokens);
    const genStart = st.mark != null && st.mark <= ts ? st.mark : null;
    st.mark = null;   // one start per call: a call with no new input before it has no measured time
    return {
      id: `codex:${p.response_id || `${st.session}:${o.ordinal}`}`, agent: 'codex', session: st.session, cwd: st.cwd, ts,
      model: st.model || 'unknown',
      // codex input_tokens includes the cached part; Langfuse/price "input" is the uncached remainder
      usage: { input: Math.max(0, n(u.input_tokens) - cached), output: n(u.output_tokens), cache_read: cached, cache_write_5m: n(u.cache_write_input_tokens), cache_write_1h: 0 },
      subagent: false,
      ...(genStart != null ? { gen_start: genStart } : {}),
    };
  };
}

// ---------------------------------------------------------------------------
// Helpers: project (GitHub repo name), tmux mapping
// ---------------------------------------------------------------------------

// Mirrors gitInfo() in server.js: GitHub repo name from origin, else folder of the main checkout.
export async function gitProject(cwd) {
  try {
    const run = (args) => exec('git', ['-C', cwd, ...args], { timeout: 4000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).then((r) => r.stdout.trim());
    const [top, gitDir, commonDir] = (await run(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'])).split('\n');
    let project = null;
    try {
      const url = await run(['remote', 'get-url', 'origin']);
      const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/);
      project = m ? m[2] : basename(url.replace(/\.git\/?$/, ''));
    } catch {}
    const worktree = gitDir && commonDir && gitDir !== commonDir;
    return project || basename(worktree ? dirname(commonDir) : top);
  } catch { return null; }
}

// The tmux session a live Claude session runs in, read from the `tmux` field ("name:@win.%pane") of ~/.claude/sessions/<pid>.json:
// exact, unlike the folder guess below (several sessions share one folder). Map of sessionId -> tmux session name.
export async function claudeTmuxSessions(dir) {
  const out = new Map();
  let names = [];
  try { names = await fs.readdir(dir); } catch { return out; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const j = JSON.parse(await fs.readFile(join(dir, n), 'utf8'));
      const name = typeof j.tmux === 'string' ? j.tmux.split(':')[0] : '';
      if (j.sessionId && name) out.set(j.sessionId, name);
    } catch { /* half-written or gone */ }
  }
  return out;
}

async function tmuxPanes() {
  try {
    const { stdout } = await exec('tmux', ['list-panes', '-a', '-F', '#{session_name}\t#{pane_current_path}\t#{session_activity}'], { timeout: 4000 });
    return stdout.trim().split('\n').filter(Boolean).map((l) => { const [name, cwd, act] = l.split('\t'); return { name, cwd, activity: Number(act) * 1000 }; });
  } catch { return []; }
}

// ---------------------------------------------------------------------------
// Summary (pure)
// ---------------------------------------------------------------------------

const zero = () => ({ input: 0, output: 0, cache_read: 0, cache_creation: 0, total: 0, cost: 0, unpriced: 0, turns: 0, est: 0 });
function add(t, r) {
  const u = r.usage, c = u.cache_write_5m + u.cache_write_1h;
  t.input += u.input; t.output += u.output; t.cache_read += u.cache_read; t.cache_creation += c;
  t.total += u.input + u.output + u.cache_read + c; t.turns++;
  // est = the turns whose cost comes from an ESTIMATE price: the usage page marks a cost that includes one "~est."
  if (r.cost) { t.cost += r.cost.total; if (r.estimate) t.est++; } else t.unpriced++;
}
const round = (t) => ({ ...t, cost: Math.round(t.cost * 1e6) / 1e6 });
const dayOf = (ts) => new Date(ts).toISOString().slice(0, 10);
const hourOf = (ts) => new Date(ts).toISOString().slice(0, 13);   // 'YYYY-MM-DDTHH', the UTC hour
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function buildSummary(records, now, days = 14) {
  const since = now - days * DAY_MS, today = dayOf(now);
  const by = { session: new Map(), project: new Map(), agent: new Map(), model: new Map(), day: new Map(), dayModel: new Map(), hour: new Map(), hourModel: new Map() };
  const tdy = { total: zero(), agent: new Map(), project: new Map(), model: new Map() };   // today (UTC day) only
  const total = zero();
  const modelAgent = new Map();
  const get = (m, k, init) => { let v = m.get(k); if (!v) { v = init(); m.set(k, v); } return v; };
  for (const r of records) {
    if (r.ts < since) continue;
    add(total, r);
    add(get(by.project, r.project || 'unknown', zero), r);
    add(get(by.agent, r.agent, zero), r);
    add(get(by.model, r.model, zero), r);
    modelAgent.set(r.model, r.agent);
    add(get(by.day, dayOf(r.ts), zero), r);
    add(get(by.hour, hourOf(r.ts), zero), r);
    { const hm = get(by.hourModel, hourOf(r.ts), () => new Map()); hm.set(r.model, (hm.get(r.model) || 0) + r.usage.input + r.usage.output + r.usage.cache_read + r.usage.cache_write_5m + r.usage.cache_write_1h); }
    add(get(get(by.dayModel, dayOf(r.ts), () => new Map()), r.model, zero), r);
    const s = get(by.session, r.trace, () => ({ ...zero(), id: r.trace, session: r.label, agent: r.agent, project: r.project || 'unknown', first: r.ts, last: r.ts, models: new Set(), days: new Map(), hours: new Map(), slots: new Set(), today: { ...zero(), slots: new Set() } }));
    add(s, r);
    if (r.ts >= now - DAY_MS) { const h = hourOf(r.ts); s.hours.set(h, (s.hours.get(h) || 0) + r.usage.input + r.usage.output + r.usage.cache_read + r.usage.cache_write_5m + r.usage.cache_write_1h); }
    s.first = Math.min(s.first, r.ts); s.last = Math.max(s.last, r.ts); s.models.add(r.model);
    const slot = Math.floor(r.ts / 300000);   // 5-minute slots with activity
    s.slots.add(slot);
    add(get(s.days, dayOf(r.ts), zero), r);
    if (dayOf(r.ts) === today) {
      add(s.today, r);
      s.today.slots.add(slot);
      add(tdy.total, r);
      add(get(tdy.agent, r.agent, zero), r);
      add(get(tdy.project, r.project || 'unknown', zero), r);
      add(get(tdy.model, r.model, zero), r);
    }
  }
  // OUTLIER RULE: for every session active today (UTC day), rate = cost today / active hours today, where
  // active hours = (number of distinct 5-minute slots with a record) * 5/60, floored at 0.1 h. Within each project
  // that has >= 3 priced sessions active today, a session is an outlier when rate > 3 x the median rate of that
  // project's sessions (itself included) and it spent >= $1 today. Unpriced sessions are ignored.
  const rates = new Map();
  for (const s of by.session.values()) {
    if (!s.today.slots.size || s.today.cost <= 0) continue;
    const hours = Math.max(0.1, (s.today.slots.size * 5) / 60);
    s.today.rate = s.today.cost / hours;
    (rates.get(s.project) || rates.set(s.project, []).get(s.project)).push(s);
  }
  const outliers = [];
  for (const [project, list] of rates) {
    if (list.length < 3) continue;
    const med = median(list.map((s) => s.today.rate));
    for (const s of list) if (s.today.rate > 3 * med && s.today.cost >= 1) {
      outliers.push({ session: s.session, id: s.id, project, agent: s.agent, costToday: Math.round(s.today.cost * 100) / 100, costPerHour: Math.round(s.today.rate * 100) / 100, projectMedianPerHour: Math.round(med * 100) / 100, ratio: Math.round((s.today.rate / med) * 10) / 10 });
    }
  }
  const obj = (m) => Object.fromEntries([...m].map(([k, v]) => [k, round(v)]).sort((a, b) => b[1].cost - a[1].cost));
  return {
    generatedAt: new Date(now).toISOString(), windowDays: days, total: round(total),
    perAgent: obj(by.agent), perProject: obj(by.project), perModel: Object.fromEntries(Object.entries(obj(by.model)).map(([k, v]) => [k, { ...v, agent: modelAgent.get(k) }])),
    perDay: Object.fromEntries([...by.day].sort().map(([k, v]) => [k, round(v)])),
    // per hour, per UTC day ('YYYY-MM-DDTHH'): the tokens of that hour, so the sidebar footer can cut every day at the
    // same clock time (a partial today against yesterday at the same hour, not against yesterday's whole day).
    // Only the total is kept: 14 days x 24 hours of small entries, the shape the footer needs.
    perHour: Object.fromEntries([...by.hour].sort().map(([k, v]) => [k, { total: v.total }])),
    // per UTC hour, per model: the tokens only ({ 'YYYY-MM-DDTHH': { model: tokens } }), for the Trending view's
    // 24-hour chart of one model (the Today tab).
    perHourModel: Object.fromEntries([...by.hourModel].sort().map(([h, m]) => [h, Object.fromEntries(m)])),
    // per day, per model: { total tokens, cost (null-ish 0 when unpriced), unpriced } for the usage view's token chart
    perDayModel: Object.fromEntries([...by.dayModel].sort().map(([d, m]) => [d, Object.fromEntries([...m].map(([k, v]) => [k, { total: v.total, cost: Math.round(v.cost * 1e6) / 1e6, unpriced: v.unpriced, est: v.est }]))])),
    // today = the UTC day's totals, per agent / project / model (the usage view's "Today" tab).
    // The per-model entries carry the agent too, like the window's: without it the usage view has to guess
    // the provider from the model name, and an OpenCode model (opencode/…, openrouter/…) would fall into "Other".
    today: { day: today, total: round(tdy.total), perAgent: obj(tdy.agent), perProject: obj(tdy.project), perModel: Object.fromEntries(Object.entries(obj(tdy.model)).map(([k, v]) => [k, { ...v, agent: modelAgent.get(k) }])) },
    // per session: 14-day totals + activeHours (5-minute slots with a record), `today` (null when idle today; rate = cost
    // per active hour, null when unpriced) and `days` (day -> {cost, total, unpriced}, for the per-session history)
    // `hours` = the session's tokens per UTC hour over the last 24 hours (the Trending view's per-session split)
    perSession: [...by.session.values()].map(({ today: t, days: dm, hours: hm, slots, models, first, last, ...rest }) => ({
      ...round(rest), models: [...models], first: new Date(first).toISOString(), last: new Date(last).toISOString(),
      activeHours: Math.round(slots.size * 5 / 60 * 100) / 100,
      today: t.slots.size ? { ...round((({ slots: _s, ...x }) => x)(t)), hours: Math.max(0.1, Math.round(t.slots.size * 5 / 60 * 100) / 100), rate: t.rate != null ? Math.round(t.rate * 100) / 100 : null } : null,
      days: Object.fromEntries([...dm].sort().map(([k, v]) => [k, { cost: Math.round(v.cost * 1e6) / 1e6, total: v.total, unpriced: v.unpriced }])),
      hours: Object.fromEntries([...hm].sort()),
    })).sort((a, b) => b.cost - a.cost),
    // token speed (owner 2026-12-03): tokens per second of active time, per provider and per model.
    // avg = the mean of the group's (session, model) pair speeds (min <= avg <= max); throughput = the pooled
    // speed (the group's tokens over its active time).
    speed: buildSpeed(records, now, days),
    outliers: outliers.map((o) => ({ ...o, reason: `${o.ratio}x the ${o.project} median: $${o.costPerHour}/h vs $${o.projectMedianPerHour}/h` })),
  };
}

// ---------------------------------------------------------------------------
// Langfuse
// ---------------------------------------------------------------------------

export { traceIdOf, genIdOf, parseManagerLine };

export function langfuseEvents(records, traces, sentAt = Date.now()) {
  // envelope timestamp = send time: Langfuse orders events of one entity by it, so a re-sent (updated) generation must be newer
  const stamp = new Date(sentAt).toISOString();
  const events = [];
  const seen = new Set();
  for (const r of records) {
    if (!seen.has(r.trace)) {
      seen.add(r.trace);
      const t = traces.get(r.trace);
      events.push({ id: randomUUID(), type: 'trace-create', timestamp: stamp, body: {
        id: r.trace, name: `${r.agent}:${r.label}`, timestamp: new Date(t.first).toISOString(), sessionId: r.trace,
        tags: [`agent:${r.agent}`, ...(r.project ? [`project:${r.project}`] : []), `session:${r.label}`, ...[...t.models].map((m) => `model:${m}`), ...[...t.days].map((d) => `day:${d}`)],
        metadata: { agent: r.agent, project: r.project || null, session: r.label, sourceSession: r.session },
      } });
    }
    const u = r.usage;
    const usageDetails = { input: u.input, output: u.output, cache_read: u.cache_read, cache_creation: u.cache_write_5m + u.cache_write_1h };
    events.push({ id: randomUUID(), type: 'generation-create', timestamp: stamp, body: {
      id: genIdOf(r.id), traceId: r.trace, name: r.name || (r.subagent ? `${r.agent}-subagent-turn` : `${r.agent}-turn`),
      ...(r.error ? { level: 'ERROR', statusMessage: String(r.error).slice(0, 500) } : {}),
      // a measured call (token speed) carries its real start and length, so Langfuse shows its latency too
      startTime: new Date(r.gen_ms ? r.gen_start : r.ts).toISOString(), endTime: new Date(r.gen_ms ? r.gen_start + r.gen_ms : r.ts).toISOString(), model: r.model, usageDetails,
      ...(r.prompt ? { promptName: r.prompt.name, promptVersion: r.prompt.version } : {}),
      ...(r.input !== undefined ? { input: r.input } : {}), ...(r.output !== undefined ? { output: r.output } : {}),
      ...(r.cost ? { costDetails: { input: r.cost.input, output: r.cost.output, cache_read: r.cost.cache_read, cache_creation: r.cost.cache_creation, total: r.cost.total } } : {}),
      metadata: { agent: r.agent, project: r.project || null, session: r.label, model: r.model, day: dayOf(r.ts), source: r.id.split(':')[0], subagent: !!r.subagent, priced: !!r.cost,
        ...(r.agent === 'manager' ? { ms: r.ms ?? null, costEstimated: !!r.costEstimated, ...r.extra } : {}) },
    } });
  }
  return events;
}

async function postBatch(cfg, batch) {
  const errors = await postBatchRaw(cfg, batch);
  if (errors.length) console.error('[usage] langfuse rejected events:', JSON.stringify(errors.slice(0, 3)));
}

// ---------------------------------------------------------------------------
// Ingester
// ---------------------------------------------------------------------------

async function listFiles(dir, match, minMtime) {
  const out = [];
  async function walk(d, depth) {
    let ents; try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory() && depth < 6) await walk(p, depth + 1);
      else if (e.isFile() && match(p)) { try { const st = await fs.stat(p); if (st.mtimeMs >= minMtime) out.push({ path: p, size: st.size }); } catch {} }
    }
  }
  await walk(dir, 0);
  return out;
}

// The ledger one line at a time: never the whole file as one string plus a split array (it is 100+ MB).
export async function* ledgerLines(file) {
  let st; try { st = createReadStream(file, { encoding: 'utf8' }); } catch { return; }
  try { for await (const l of createInterface({ input: st, crlfDelay: Infinity })) if (l) yield l; }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

async function readFrom(path, offset, size) {
  const fh = await fs.open(path, 'r');
  try {
    const buf = Buffer.alloc(size - offset);
    await fh.read(buf, 0, buf.length, offset);
    return buf;
  } finally { await fh.close(); }
}

// complete lines only: the byte after the last '\n' is a partial line and is left for the next pass
function* completeLines(buf, base) {
  let start = 0;
  for (;;) {
    const i = buf.indexOf(10, start);
    if (i < 0) return;
    yield { text: buf.toString('utf8', start, i), start: base + start, end: base + i + 1 };
    start = i + 1;
  }
}

// MiniMax's table has no model column: take the launch's model when session-history knows it, else the configured default.
function minimaxModel(row, cfg, history, cwd) {
  const m = row.model || normalizeMinimaxModel(launchOf(history, 'minimax', cwd, row.ts)?.model);
  return m ? { model: m, model_source: row.model ? 'row' : 'launch' } : { model: cfg.minimaxModel, model_source: 'default' };
}

// ---------------------------------------------------------------------------
// Token speed: the end of a call where the tool logs only its start (pure)
// ---------------------------------------------------------------------------

// A MiniMax session folder ends in session_<base64url of the session id>.
export function minimaxSessionId(b64) {
  try { const id = Buffer.from(b64, 'base64url').toString('utf8'); return /^[\w.-]+$/.test(id) ? id : null; } catch { return null; }
}
// Tools that finish in milliseconds: their result's time is the end of the call that asked for them.
const QUICK_TOOLS = new Set(['read', 'edit', 'write', 'todowrite', 'glob', 'grep', 'ls']);
// A tool that waits for something else (task_output blocks up to wait_ms): its result time is not the end of the call.
const WAITING_TOOLS = new Set(['task_output']);
// A MiniMax messages.jsonl -> [[assistant start ts, call end ts]]. The end = the earliest start among the tools the
// call asked for (a bash result carries its timer start; a quick tool's result time is close enough). When no tool
// start is known (a bash started in the background, task, skill, web_fetch, an mcp tool: they answer in seconds) the
// end is the next event of the file, the first tool result. A call that ends the turn (the next event is the owner's
// message or a reminder: minutes of idle time) and a call that waits on a tool (task_output) still have no end.
export function minimaxEnds(text) {
  const out = [];
  let cur = null, best = Infinity, next = Infinity;
  const close = () => {
    const end = Number.isFinite(best) ? best : next;
    if (cur != null && Number.isFinite(end) && end > cur) out.push([cur, end]);
    cur = null; best = Infinity; next = Infinity;
  };
  for (const line of text.split('\n')) {
    if (!line) continue;
    let m; try { m = JSON.parse(line).message; } catch { continue; }
    if (!m) continue;
    if (m.role === 'assistant') { close(); if (m.usage) cur = Number(m.timestamp); continue; }
    if (cur == null) continue;
    if (m.role === 'toolResult') {
      const timer = Number(m.details?.timing?.commandTimerStartedAt);
      const t = Number.isFinite(timer) && timer > cur ? timer : (QUICK_TOOLS.has(m.toolName) ? Number(m.timestamp) : Infinity);
      if (t < best) best = t;
      const at = Number(m.timestamp);
      if (!WAITING_TOOLS.has(m.toolName) && at < next) next = at;
    } else if (m.role === 'user') close();
  }
  close();
  return out;
}
// OpenCode: the step's start to its last tool's start (the tools run inside the step), else to its completion.
export function openCodeGenMs(row) {
  if (row.completed == null || row.time_created == null) return null;
  const end = row.tool_start != null && row.tool_start < row.completed ? row.tool_start : row.completed;
  const ms = end - row.time_created;
  return ms > 0 ? ms : null;
}

// A manager call (Jev, AI reviewer, judge) logs its duration `ms` with `ts` taken when it ended: its generation
// started ms earlier. Rows that already carry a timing are left alone.
export function managerTiming(r) {
  if (r && r.gen_ms == null && Number.isFinite(r.ts) && Number.isFinite(r.ms) && r.ms > 0) { r.gen_start = r.ts - r.ms; r.gen_ms = r.ms; }
  return r;
}

// The Claude call-start marks kept in the offsets file: a tailer restart mid-call keeps the start. Marks older
// than 15 min are dropped (a longer call is not counted for speed anyway).
export function marksToSave(marks, now) {
  const out = {};
  for (const [p, m] of marks) if (now - m.ts <= 15 * 60 * 1000) out[p] = { ts: m.ts, api: m.api };
  return out;
}

export function createIngester(cfg, hooks = {}) {
  const projectOf = hooks.projectOf || gitProject;
  const panesOf = hooks.tmuxPanes || tmuxPanes;
  let prices = null;
  const history = hooks.history || createSessionHistory({ file: cfg.historyFile || join(cfg.stateDir, 'session-history.jsonl'), readOnly: true });   // the dashboard process writes it: re-read as it grows   // absent file = empty history
  let state = null;            // { files:{path:offset}, minimaxLastId, cwdProject, traceLabel }
  const byId = new Map();      // committed records within the window, by record id
  const claudeMarks = new Map();   // transcript path -> { ts, api }: the start of the call in flight (token speed; saved in the offsets file, so a restart keeps it)
  const minimaxDirs = new Map();   // MiniMax session id -> its messages.jsonl (token speed)
  const traces = new Map();    // trace -> { first, models:Set, days:Set }

  async function init(forceBackfill) {
    prices = JSON.parse(await fs.readFile(cfg.pricesFile, 'utf8'));
    await fs.mkdir(cfg.stateDir, { recursive: true });
    state = { files: {}, minimaxLastId: null, cwdProject: {}, traceLabel: {} };
    if (!forceBackfill) { try { state = { ...state, ...JSON.parse(await fs.readFile(cfg.offsetsFile, 'utf8')) }; } catch {} }
    claudeMarks.clear();
    for (const [p, m] of Object.entries(state.claudeMarks || {})) if (m && Number.isFinite(m.ts)) claudeMarks.set(p, { ts: m.ts, api: !!m.api });
    const since = cfg.now() - cfg.backfillDays * DAY_MS;
    // later lines for the same id are updates (a message's output_tokens grows while it streams): last one wins
    // Round 6b: rows older than the window are kept (deduped by id, last wins), never dropped: the ledger is the only
    // record of past sessions for the History view (session-history.jsonl only began with round 6).
    const older = new Map();
    if (!forceBackfill) for await (const l of ledgerLines(cfg.ledgerFile)) {
      try {
        const r = JSON.parse(l);
        if (r.ts >= since) remember(priceLater(prices, r.agent === 'manager' && !r.trace ? { ...r, trace: traceIdOf('manager', r.session) } : r));
        else if (r && r.id && Number.isFinite(r.ts)) { older.delete(r.id); older.set(r.id, r); }
      } catch {}
    }
    // Compaction write: only when byId has something. An empty byId (forceBackfill on a fresh deploy, or every
    // record outside the window after a long downtime) would otherwise wipe whatever's on disk — and the source
    // files have often been rotated by then, so the wipe is irreversible.
    for (const id of byId.keys()) older.delete(id);   // a row at the window edge is written once
    // Temp file + rename: the ledger holds history whose source logs may be rotated, so a crash mid-write must not truncate it.
    // Written in chunks: one 100+ MB joined string peaked the daemon at ~800 MB RSS (bug-1babb8b3).
    if (byId.size) {
      const tmp = `${cfg.ledgerFile}.${process.pid}.tmp`, fh = await fs.open(tmp, 'w');
      try {
        let chunk = [], bytes = 0;
        for (const r of [...older.values(), ...byId.values()]) {
          const l = JSON.stringify(r) + '\n'; chunk.push(l); bytes += l.length;
          if (bytes > 1 << 20) { await fh.write(chunk.join('')); chunk = []; bytes = 0; }
        }
        if (chunk.length) await fh.write(chunk.join(''));
      } finally { await fh.close(); }
      await fs.rename(tmp, cfg.ledgerFile);
    }
  }

  function remember(r) {
    byId.set(r.id, r);
    let t = traces.get(r.trace);
    if (!t) traces.set(r.trace, t = { first: r.ts, models: new Set(), days: new Set() });
    t.first = Math.min(t.first, r.ts); t.models.add(r.model); t.days.add(dayOf(r.ts));
  }

  // MiniMax: the usage row's ts is the call's START (the assistant message's timestamp); its end is in the session's
  // messages.jsonl: the next tool's start (a bash timer start, or a quick tool's result). -> Map "session:ts" -> end ms
  async function minimaxCallEnds(db, afterId) {
    const out = new Map();
    let sessions = [];
    try { sessions = db.prepare('SELECT DISTINCT session_id FROM local_runtime_token_usage WHERE id > ?').all(afterId).map((r) => r.session_id); } catch { return out; }
    if (!sessions.length) return out;
    if (sessions.some((s) => !minimaxDirs.has(s))) await indexMinimaxSessions();
    for (const s of sessions) {
      const file = minimaxDirs.get(s);
      if (!file) continue;
      let text; try { text = await fs.readFile(file, 'utf8'); } catch { continue; }
      for (const [ts, end] of minimaxEnds(text)) out.set(`${s}:${ts}`, end);
    }
    return out;
  }
  async function indexMinimaxSessions() {
    const since = cfg.now() - (cfg.backfillDays + 1) * DAY_MS;
    for (let t = since; t <= cfg.now() + DAY_MS; t += DAY_MS) {
      const d = new Date(t).toISOString().slice(0, 10).split('-');
      const dir = join(cfg.minimaxSessionsDir, ...d);
      let names = []; try { names = await fs.readdir(dir); } catch { continue; }
      for (const name of names) {
        const i = name.indexOf('session_');
        if (i < 0) continue;
        const id = minimaxSessionId(name.slice(i + 8));
        if (id) minimaxDirs.set(id, join(dir, name, 'messages.jsonl'));
      }
    }
  }

  async function collect() {
    const since = cfg.now() - cfg.backfillDays * DAY_MS;
    const fresh = [];             // records not yet committed
    const nextFiles = { ...state.files };
    // A Claude message is written as several lines sharing message.id while output_tokens grows (first line is partial),
    // so the line with the most tokens wins; a larger one for an already-committed id is sent again (Langfuse upserts by id).
    const size = (r) => r.usage.input + r.usage.output + r.usage.cache_read + r.usage.cache_write_5m + r.usage.cache_write_1h;
    const pending = new Map();
    const push = (r) => {
      if (!r || r.ts < since) return;
      const old = pending.get(r.id) || byId.get(r.id);
      const end = r.ts;
      // token speed: Claude Code writes one line per content block as each block ends, all with the final usage; the
      // call ends at its LAST line, so a later line of the same size still moves the end (and re-sends a committed one)
      const oldEnd = old && old.gen_ms != null ? old.gen_start + old.gen_ms : null;
      const later = old && oldEnd != null && r.gen_start != null && end > oldEnd;
      if (old && (size(r) < size(old) || (size(r) === size(old) && !later))) return;
      if (old) {
        r.ts = old.ts;                 // keep the first line's timestamp as the turn start
        if (old.gen_start != null) r.gen_start = old.gen_start;
      }
      // token speed: a parser that knows the call's start but not its length (Claude, Codex) gets it from this line's time
      if (r.gen_start != null && r.gen_ms == null) { const ms = end - r.gen_start; if (ms > 0) r.gen_ms = ms; else delete r.gen_start; }
      pending.set(r.id, r);
    };

    // Claude Code (main + subagent transcripts)
    const claude = await listFiles(cfg.claudeDir, (p) => p.endsWith('.jsonl'), since);
    for (const f of claude) {
      let off = nextFiles[f.path] ?? 0;
      if (f.size < off) off = 0;                       // truncated / rewritten
      if (f.size === off) continue;
      const sub = f.path.includes('/subagents/');
      const buf = await readFrom(f.path, off, f.size);
      let end = off;
      // Subagent transcript: each entry's top-level cwd is the directory the tool actually ran in.
      // Compute the latest such cwd once for the whole file so every usage row carries it as workCwd
      // (the parent session's `cwd` still records the parent's folder, which the row keeps for labelling).
      let workCwd = null;
      const lines = sub ? [...completeLines(buf, off)] : null;
      if (sub) {
        const { cwd, toolPath } = workCwdOfSubagent(lines.map((l) => l.text));
        workCwd = cwd || (toolPath ? toolPath.replace(/\/[^/]*$/, '') || toolPath : null);
      }
      const iter = lines || completeLines(buf, off);
      for (const l of iter) {
        end = l.end;
        // token speed: a call starts at the `api-request` line Claude Code writes when it sends it; an older
        // transcript (no such line) falls back to the last user / tool-result line
        if (l.text.startsWith('{"type":"api-request"')) {
          const t = Date.parse((/"timestamp":"([^"]+)"/.exec(l.text.slice(0, 600)) || [])[1]);
          if (Number.isFinite(t)) { claudeMarks.set(f.path, { ts: t, api: true }); }
          continue;
        }
        if (!l.text.includes('"usage"') && !l.text.includes('"type":"user"')) continue;
        let o; try { o = JSON.parse(l.text); } catch { continue; }
        if (o && o.type === 'user') {
          const t = Date.parse(o.timestamp), m = claudeMarks.get(f.path);
          if (Number.isFinite(t) && !(m && m.api)) claudeMarks.set(f.path, { ts: t, api: false });
          continue;
        }
        const r = parseClaudeLine(o, { subagent: sub, workCwd: sub ? workCwd : null });
        const m = claudeMarks.get(f.path);
        if (r && m && m.ts <= r.ts) r.gen_start = m.ts;
        push(r);
      }
      nextFiles[f.path] = end;
    }

    // Codex: context lines (session_meta, turn_context) precede usage, so always parse from byte 0 and emit past the offset
    const codex = await listFiles(cfg.codexDir, (p) => p.endsWith('.jsonl'), since);
    for (const f of codex) {
      let off = nextFiles[f.path] ?? 0;
      if (f.size < off) off = 0;
      if (f.size === off) continue;
      const buf = await readFrom(f.path, 0, f.size);
      const feed = codexReader();
      let end = 0;
      for (const l of completeLines(buf, 0)) {
        let o; try { o = JSON.parse(l.text); } catch { continue; }
        const r = feed(o);
        end = l.end;
        if (l.start >= off) push(r);
      }
      nextFiles[f.path] = end;
    }

    // The AI manager's own calls (Jev, AI reviewer): its stalls.jsonl, read incrementally like the transcripts above
    try {
      const st = await fs.stat(cfg.stallsFile);
      let off = nextFiles[cfg.stallsFile] ?? 0;
      if (st.size < off) off = 0;
      if (st.size > off) {
        const buf = await readFrom(cfg.stallsFile, off, st.size);
        let end = off;
        for (const l of completeLines(buf, off)) {
          end = l.end;
          if (!l.text.includes('"jev"') && !l.text.includes('"triage"')) continue;
          try { push(managerTiming(parseManagerLine(JSON.parse(l.text)))); } catch {}
        }
        nextFiles[cfg.stallsFile] = end;
      }
    } catch (e) { if (e.code !== 'ENOENT') console.error('[usage] manager log:', e.message); }

    // MiniMax: sqlite table local_runtime_token_usage (no model column, session -> workspace_dir)
    let minimaxLastId = state.minimaxLastId;
    try {
      await fs.access(cfg.minimaxDb);
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(cfg.minimaxDb, { readOnly: true });
      try {
        if (minimaxLastId == null) {
          const r = db.prepare('SELECT MIN(id) AS id FROM local_runtime_token_usage WHERE ts >= ?').get(since);
          minimaxLastId = r && r.id != null ? r.id - 1 : (db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM local_runtime_token_usage').get().id);
        }
        const sess = new Map();
        for (const s of db.prepare('SELECT session_id, parent_session_id, workspace_dir FROM local_runtime_sessions').all()) sess.set(s.session_id, s);
        const ends = await minimaxCallEnds(db, minimaxLastId);
        const root = (id) => { let s = sess.get(id), guard = 0; while (s && s.parent_session_id && sess.get(s.parent_session_id) && guard++ < 10) { id = s.parent_session_id; s = sess.get(id); } return id; };
        for (const row of db.prepare('SELECT * FROM local_runtime_token_usage WHERE id > ? ORDER BY id').all(minimaxLastId)) {
          minimaxLastId = row.id;
          const rid = root(row.session_id);
          push({
            id: `minimax:${row.id}`, agent: 'minimax', session: rid, cwd: (sess.get(rid) || sess.get(row.session_id) || {}).workspace_dir || null,
            ts: row.ts, ...minimaxModel(row, cfg, history, (sess.get(rid) || sess.get(row.session_id) || {}).workspace_dir || null),
            usage: { input: row.input_tokens, output: row.output_tokens, cache_read: row.cache_read_tokens, cache_write_5m: row.cache_write_tokens, cache_write_1h: 0 },
            subagent: rid !== row.session_id,
            ...(ends.has(`${row.session_id}:${row.ts}`) ? { gen_start: row.ts, gen_ms: ends.get(`${row.session_id}:${row.ts}`) - row.ts } : {}),
          });
        }
      } finally { db.close(); }
    } catch (e) { if (e.code !== 'ENOENT') console.error('[usage] minimax:', e.message); }

    // OpenCode: sqlite `message` table only (OPENCODE_SQL), cursor = (time_created, id)
    let opencodeCursor = state.opencodeCursor || null;
    try {
      await fs.access(cfg.opencodeDb);
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(cfg.opencodeDb, { readOnly: true });
      try {
        let cur = opencodeCursor || { t: since, id: '' };
        let toolStmt = null; try { toolStmt = db.prepare(OPENCODE_TOOL_SQL); } catch { /* no part table: completion time only */ }
        for (const row of db.prepare(OPENCODE_SQL).all(cur.t, cur.t, cur.id)) {
          if (row.completed == null && cfg.now() - row.time_created < 3600000) break;   // still streaming: revisit next pass (cursor stays before it)
          cur = { t: row.time_created, id: row.id };
          if (row.t_in == null && row.t_out == null) continue;
          const model = `${row.provider || 'unknown'}/${row.model || 'unknown'}`;
          if (toolStmt && row.completed != null) { try { row.tool_start = toolStmt.get(row.id)?.t ?? null; } catch {} }
          const metered = cfg.opencodeMetered.includes(row.provider);
          push({
            id: `opencode:${row.id}`, agent: 'opencode', session: row.session_id, cwd: row.cwd || null, ts: row.time_created, model,
            usage: { input: n(row.t_in), output: n(row.t_out) + n(row.t_reason), cache_read: n(row.t_cread), cache_write_5m: n(row.t_cwrite), cache_write_1h: 0 },
            subagent: false, providerCost: metered && row.cost > 0 ? row.cost : null,
            ...(openCodeGenMs(row) ? { gen_start: row.time_created, gen_ms: openCodeGenMs(row) } : {}),
          });
        }
        opencodeCursor = cur;
      } finally { db.close(); }
    } catch (e) { if (e.code !== 'ENOENT') console.error('[usage] opencode:', e.message); }

    return { fresh: [...pending.values()], nextFiles, minimaxLastId, opencodeCursor };
  }

  async function enrich(fresh, nextState) {
    const projects = nextState.cwdProject, tried = new Set();
    for (const r of fresh) {
      if (r.agent === 'manager') { r.trace = traceIdOf('manager', r.session); continue; }   // cost, project and label are set by the parser
      if (r.cwd && projects[r.cwd] == null && !tried.has(r.cwd)) { tried.add(r.cwd); projects[r.cwd] = await projectOf(r.cwd); }
      r.project = (r.cwd && projects[r.cwd]) || (r.cwd ? basename(r.cwd) : null);
      r.trace = traceIdOf(r.agent, r.session);
      const price = priceFor(prices, r.model);
      r.cost = costOf(price, r.usage);
      r.estimate = !!r.cost && isEstimate(price);
      if (r.providerCost != null) { r.cost = { input: 0, output: 0, cache_read: 0, cache_creation: 0, total: r.providerCost }; r.cost_source = 'provider'; r.estimate = false; }
      delete r.providerCost;
    }
    // tmux session names: only for traces with a live record; closest pane activity wins when several share a cwd
    const newest = new Map();
    for (const r of fresh) if (!newest.get(r.trace) || r.ts > newest.get(r.trace).ts) newest.set(r.trace, r);
    let panes = null, exact = null;
    for (const [trace, r] of newest) {
      if (r.agent === 'manager') { nextState.traceLabel[trace] = { label: r.session, tmux: true }; continue; }
      if (r.agent === 'claude' && cfg.now() - r.ts < LIVE_MS) {   // a live Claude session names its own tmux session: wins over the folder guess, even a sticky wrong one
        exact = exact || await claudeTmuxSessions(cfg.claudeSessionsDir);
        const name = exact.get(r.session);
        if (name) { nextState.traceLabel[trace] = { label: name, tmux: true }; continue; }
      }
      if (nextState.traceLabel[trace] && nextState.traceLabel[trace].tmux) continue;
      if (cfg.now() - r.ts < LIVE_MS && r.cwd) {
        panes = panes || await panesOf();
        const c = panes.filter((p) => p.cwd === r.cwd);
        if (c.length) { c.sort((a, b) => Math.abs(a.activity - r.ts) - Math.abs(b.activity - r.ts)); nextState.traceLabel[trace] = { label: c[0].name, tmux: true }; continue; }
      }
      const inst = launchOf(history, r.agent, r.cwd, r.ts);   // the session's own name once its tmux session is gone
      if (inst) { nextState.traceLabel[trace] = { label: inst.name, tmux: false }; continue; }
      if (!nextState.traceLabel[trace]) nextState.traceLabel[trace] = { label: r.cwd ? basename(r.cwd) : r.session.slice(0, 8), tmux: false };
    }
    for (const r of [...fresh, ...byId.values()]) { const l = nextState.traceLabel[r.trace]; if (l) r.label = l.label; }
  }

  // Folds fresh (enriched) records into the traces, posts them to Langfuse as generations and appends them to the ledger.
  async function send(fresh) {
    if (!fresh.length) return;
    // traces.get() needs the new records folded in for tags; do it on a copy so a failed send leaves state untouched
    const tmpTraces = new Map([...traces].map(([k, v]) => [k, { first: v.first, models: new Set(v.models), days: new Set(v.days) }]));
    for (const r of fresh) {
      let t = tmpTraces.get(r.trace);
      if (!t) tmpTraces.set(r.trace, t = { first: r.ts, models: new Set(), days: new Set() });
      t.first = Math.min(t.first, r.ts); t.models.add(r.model); t.days.add(dayOf(r.ts));
    }
    const events = langfuseEvents(fresh, tmpTraces, cfg.now());
    if (!cfg.publicKey || !cfg.secretKey) throw new Error('LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY not set');
    for (let i = 0; i < events.length; i += cfg.batchSize) {
      if (i && cfg.paceMs) await new Promise((r) => setTimeout(r, cfg.paceMs));
      await postBatch(cfg, events.slice(i, i + cfg.batchSize));
    }
    await fs.appendFile(cfg.ledgerFile, fresh.map((r) => JSON.stringify(r)).join('\n') + '\n');
    for (const r of fresh) remember(r);
    console.log(`[usage] sent ${fresh.length} generations`);
  }

  // Records another component produced (the in-ghosty judge's manager.judge calls): same path as the manager's own
  // lines in collect(): enrich (trace id + label), generation to Langfuse, ledger append, remembered in byId.
  async function commitRows(rows) {
    if (!rows.length) return 0;
    if (!state) await init(false);
    const nextState = { ...state, traceLabel: { ...state.traceLabel } };
    const fresh = rows.filter((r) => r && r.id && !byId.has(r.id)).map(managerTiming).sort((a, b) => a.ts - b.ts);
    await enrich(fresh, nextState);
    await send(fresh);
    state = nextState;
    await atomicWrite(cfg.offsetsFile, JSON.stringify(state));
    return fresh.length;
  }

  async function tick() {
    if (!state) await init(false);
    const { fresh, nextFiles, minimaxLastId, opencodeCursor } = await collect();
    const nextState = { ...state, files: nextFiles, minimaxLastId, opencodeCursor, cwdProject: { ...state.cwdProject }, traceLabel: { ...state.traceLabel }, claudeMarks: marksToSave(claudeMarks, cfg.now()) };
    fresh.sort((a, b) => a.ts - b.ts);
    await enrich(fresh, nextState);
    await send(fresh);
    state = nextState;
    await atomicWrite(cfg.offsetsFile, JSON.stringify(state));
    return fresh.length;
  }

  // Owner labels / verdicts -> Langfuse scores + the ghosty-stops dataset. Never lets a failure break the usage pass.
  let evalSync = null, judge = null;
  async function evalPass() {
    if (!cfg.evalEnabled || !cfg.publicKey || !cfg.secretKey) return null;
    try {
      evalSync = evalSync || createEvalSync(cfg, { traceKnown: (t) => traces.has(t) });
      const r = await evalSync.sync();
      if (cfg.jevUrl && cfg.jevApiKey) { judge = judge || createJudge(cfg, { commit: commitRows }); const j = await judge(); if (j.judged) console.log(`[usage] judged ${j.judged} AI proposals`); }
      if (r && !r.skipped && (r.scores || r.spans || r.items || r.deleted)) console.log(`[usage] eval sync ${JSON.stringify(r)}`);
      return r;
    } catch (e) { console.error('[usage] eval sync:', e.message); return null; }
  }

  // Live Claude sessions -> account (the process env, GHOSTY_CLAUDE_ACCOUNT), folded into the persisted history.
  // The session file also carries the start of the process, and that is the moment a session moves to another seat:
  // the env of a live process never changes, so a seat switch is always a restart. Recording the start (not the moment
  // we noticed it) is what lets the usage tailer split a window between the seats exactly (owner 2026-12-04).
  async function scanAccounts() {
    let map = {};
    try { map = JSON.parse(await fs.readFile(cfg.accountsFile, 'utf8')); } catch { /* first run */ }
    const seen = new Map();
    try {
      for (const n of await fs.readdir(cfg.claudeSessionsDir)) {
        if (!n.endsWith('.json')) continue;
        try {
          const j = JSON.parse(await fs.readFile(join(cfg.claudeSessionsDir, n), 'utf8'));
          if (!j.sessionId || !j.pid) continue;
          const account = accountOfPid(j.pid);
          if (!account) continue;                                  // the process is gone: nothing to read
          const startedAt = Number(j.startedAt) > 0 ? Number(j.startedAt) : 0;
          const prev = seen.get(j.sessionId);
          // a session can have one file per process (a resume starts a new one): the newest process is the seat in force
          if (!prev || startedAt >= prev.started) seen.set(j.sessionId, { account, started: startedAt });
        } catch { /* gone */ }
      }
    } catch { /* no dir */ }
    const now = cfg.now();
    const next = foldAccounts(map, Object.fromEntries([...seen].map(([sid, s]) => [sid, s.started
      ? { account: s.account, at: s.started, exact: true }
      : { account: s.account, at: now }])), now);
    if (JSON.stringify(next) !== JSON.stringify(map)) await atomicWrite(cfg.accountsFile, JSON.stringify(next));
    return next;
  }

  // Test / retest and wait loops from the transcripts, at most every 10 minutes (the scan re-reads only files that grew).
  let loopScan = null, loopAt = 0, loopCache = [];
  async function loopsNow(records) {
    if (cfg.loopsOff) return [];
    if (!loopScan) loopScan = createLoopScanner({ claudeDir: cfg.claudeDir, now: cfg.now });
    if (cfg.now() - loopAt > 10 * 60e3 || !loopAt) { loopCache = await loopScan(); loopAt = cfg.now(); }
    const label = new Map();
    for (const r of records) if (r.agent === 'claude' && r.label) label.set(r.session, r.label);
    return loopCache.map((l) => ({ ...l, label: label.get(l.session) || l.session.slice(0, 8) }));
  }

  // Tool round trips per session (the batching measure, session-minimax review 2026-12-03): one tool call is one
  // full-context round trip, so a turn that issues three calls in parallel reads the context once instead of three.
  // Scanned from the MiniMax session files, at most every 10 minutes like the loop scan.
  let rtScan = null, rtAt = 0, rtCache = [];
  async function roundTripsNow(records) {
    if (cfg.roundTripsOff) return [];
    if (!rtScan) rtScan = createRoundTripScanner({ now: cfg.now });
    if (cfg.now() - rtAt > 10 * 60e3 || !rtAt) { rtCache = await rtScan(); rtAt = cfg.now(); }
    const label = new Map();
    for (const r of records) if (r.agent === 'minimax' && r.label) label.set(r.session, r.label);
    return rtCache.map((x) => ({ ...x, label: label.get(x.session) || x.session.slice(0, 8) }));
  }

  const writer = cfg.writer || writerStamp({ cwd: join(HERE, '..') });   // stamped at start: the code this process runs
  async function summary() {
    if (!state) await init(false);
    const now = cfg.now(), records = [...byId.values()];
    const s = buildSummary(records, now, cfg.backfillDays);
    try {
      const map = await scanAccounts();
      const w = buildWaste(records, now, {}, map);
      s.waste = w; s.perAccount = w.perAccount;
      s.burn = burnVsLimit(await readLimits(cfg.stateDir, fs, join), w.hourly, now);
      // The tokens burned inside each plan window (owner 2026-12-04: "when I see full on codex I want to see how much
      // I burnt to reach it"). The providers report a share only, never a cap; the count is ours, from the ledger rows
      // dated inside [reset - window, reset]. Absent until the quota poll has written its window snapshot.
      const winPlans = await readQuotaPlans(cfg.quotaWindowsFile);
      if (winPlans) s.windowTokens = windowTokenSums(records, winPlans, map, { now, backfillDays: cfg.backfillDays });
      s.loops = await loopsNow(records);
      s.toolRoundTrips = await roundTripsNow(records);
      s.wasteLine = wasteLine(w, s.loops);
      // the waste detectors feed the outlier list: the usage view marks these sessions
      const seen = new Set(s.outliers.map((o) => o.id));
      for (const f of w.findings) if (f.id && !seen.has(f.id) && f.kind !== 'cache-churn' && f.kind !== 'subagent-heavy') { seen.add(f.id); s.outliers.push({ session: f.session, id: f.id, agent: f.agent, kind: f.kind, costToday: f.cost, reason: `${f.kind}: ${f.detail}` }); }
    } catch (e) { console.error('[usage] waste:', e.message); }
    s.writer = writer;   // which code wrote this (usage/code-version.js)
    await atomicWrite(cfg.summaryFile, JSON.stringify(s, null, 1));
    // The speed history: one line per summary write, so the output speed per provider and model is greppable
    // over time and not only in the snapshot. The write never breaks the summary (a failed log is not a failure).
    if (s.speed) { try { await appendSpeedLog(cfg.speedLogFile, speedLogRecord(s.speed, now)); } catch (e) { console.error('[usage] speed log:', e.message); } }
    return s;
  }

  return { init, tick, summary, evalPass, commitRows, ledger: byId };
}

// ---------------------------------------------------------------------------
// Manager scorecard -> Langfuse scores (manager.score, manager.claude_weekly_pct, jev.*).
// Runs in the tailer's main loop, once per cfg.pollMs * 4 (or on a hard cadence when --once).
// Same trace id each UTC day -> Langfuse upserts (a refresh overwrites yesterday's values too).
// ---------------------------------------------------------------------------
const SCORECARD_MS = 15 * 60 * 1000;

export function createScorecardPoster(cfg, { ing, log = console.log } = {}) {
  let lastAt = 0;
  return async function postScorecard({ force = false } = {}) {
    if (!cfg.publicKey || !cfg.secretKey) return { skipped: 'no langfuse keys' };
    const now = cfg.now ? cfg.now() : Date.now();
    if (!force && now - lastAt < SCORECARD_MS) return { skipped: 'throttled' };
    try {
      // Read the file, not ing.ledger: the file is the full record (the ingester's map only covers its window).
      // Stream it and keep only today's rows (all buildScorecard reads below): slurping the whole ledger (100+ MB, 240k rows)
      // every 15 min ratcheted the daemon's RSS up (bug-1babb8b3).
      const dayStart0 = Math.floor(now / 86400000) * 86400000;
      const ledgerRows = [];
      for await (const l of ledgerLines(cfg.ledgerFile)) { try { const r = JSON.parse(l); if (r && r.ts >= dayStart0) ledgerRows.push(r); } catch {} }
      let stallRecs = [], runsLines = [];
      try { stallRecs = (await fs.readFile(cfg.stallsFile, 'utf8')).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
      try { runsLines = (await fs.readFile(join(cfg.stateDir, 'manager-runs.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
      const runs = foldRuns(runsLines);
      let cfg_json = {};
      try { cfg_json = JSON.parse(await fs.readFile(join(cfg.stateDir, 'manager.json'), 'utf8')); } catch {}
      // today = [dayStart, now] so a fresh tailer still has *something* even mid-day.
      const dayStart = Math.floor(now / 86400000) * 86400000;
      const today = buildScorecard({ ledgerRows, stallRecs, runs, config: cfg_json, from: dayStart, to: now + 1 });
      const traceId = scorecardTraceId(now);
      const events = langfuseScoreEvents(today, { traceId, traceName: 'manager-scorecard', sentAt: now });
      if (events.length) {
        const errs = await postBatchRaw(cfg, events);
        if (errs.length) log('[usage] scorecard langfuse rejected:', JSON.stringify(errs.slice(0, 3)));
        else log(`[usage] posted ${events.length} scorecard events (${today.perf.stops} stops, score ${today.score})`);
      }
      lastAt = now;
      return { traceId, posted: events.length, score: today.score };
    } catch (e) { log('[usage] scorecard post failed:', e.message); return { error: 'failed' }; }
  };
}

// Re-export so the scorecard tests can call buildScorecard without importing the full module.
export { buildScorecard } from '../scorecard.js';

async function atomicWrite(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, path);
}

async function main() {
  const cfg = defaults();
  const ing = createIngester(cfg);
  await ing.init(process.argv.includes('--backfill'));
  const once = process.argv.includes('--once') || process.argv.includes('--backfill');
  const postScore = createScorecardPoster(cfg, { ing });
  let busy = false;
  const pass = async () => {
    if (busy) return;
    busy = true;
    try { await ing.tick(); await ing.evalPass(); await ing.summary(); await postScore(); } catch (e) { console.error('[usage] pass failed:', e.message); }
    busy = false;
  };
  await pass();
  if (once) return;
  setInterval(pass, cfg.pollMs).unref?.();
  setInterval(() => ing.summary().catch((e) => console.error('[usage] summary:', e.message)), cfg.summaryMs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
