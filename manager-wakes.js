// Per-wake log of the AI manager agent, built from its Claude Code transcript (the only complete record of what
// the agent did: manager-actions.jsonl is hand-written and misses most wakes).
//
// A wake starts at each `user` record that is a real prompt (owner), a task-notification (Monitor event / expiry,
// background task, subagent done), a scheduled wakeup prompt (sweep) or a cross-session message (peer), and ends
// before the next one. Tool results, sidechain records, meta records and unknown record types never start a wake.
//
// Pure functions + a small file reader. Priced like usage/ingest.js (same price table, same cost function).

import { join } from 'node:path';
import { readFile, readdir, stat, mkdir, writeFile, rename, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { priceFor, costOf, claudeTmuxSessions } from './usage/ingest.js';

export const WAKES_FILE = 'manager-wakes.jsonl';
export const TRIGGERS = ['owner', 'monitor_event', 'monitor_expired', 'sweep', 'task_done', 'subagent_done', 'peer_message', 'lane', 'kick', 'watchdog', 'harness_check', 'other'];
const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PRICES_FILE = join(HERE, 'usage', 'prices.json');

const num = (x) => (Number.isFinite(x) ? x : 0);
const squash = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const ts = (o) => { const t = Date.parse(o && o.timestamp); return Number.isFinite(t) ? t : null; };

export function parseJsonl(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    if (!l) continue;
    try { const o = JSON.parse(l); if (o && typeof o === 'object') out.push(o); } catch { /* bad line */ }
  }
  return out;
}

// Text of a user message (string, or the text blocks of an array). '' when it only holds tool results.
function userText(o) {
  const c = o?.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
  return '';
}
const isToolResult = (o) => Array.isArray(o?.message?.content) && o.message.content.some((b) => b && b.type === 'tool_result');

// A prompt pasted into the manager's box arrives wrapped: `<pasted_content id="..."> the text`. The wrapper hid the start of
// the text from every pattern below, so a pasted kick ("Fresh start of the AI manager ...") was counted as an owner prompt
// (2026-12-03 audit). Strip it before matching.
const stripPasted = (s) => String(s ?? '').replace(/^\s*<pasted_content\b[^>]*>\s*/i, '');

// Pure: the trigger of a user record, or null when it does not start a wake. `agentToolIds` = ids of Agent tool_use blocks
// seen so far (a task-notification that answers one of them is a subagent finishing).
export function classifyTrigger(o, agentToolIds = new Set()) {
  if (!o || o.type !== 'user' || o.isSidechain || isToolResult(o)) return null;
  const text = userText(o);
  const kind = o.origin && typeof o.origin === 'object' ? o.origin.kind : null;
  if (kind === 'task-notification' || /^\s*<task-notification>/.test(text)) {
    if (/<event>/.test(text) || (!/<tool-use-id>/.test(text) && /Monitor expired/.test(text))) return /Monitor expired/.test(text) ? 'monitor_expired' : 'monitor_event';
    const tu = (text.match(/<tool-use-id>\s*([^<\s]+)\s*</) || [])[1];
    if (tu && agentToolIds.has(tu)) return 'subagent_done';
    const tid = (text.match(/<task-id>\s*([^<\s]+)\s*</) || [])[1] || '';
    if (/^a[0-9a-f]{16}$/.test(tid)) return 'subagent_done';
    return 'task_done';
  }
  // The hourly sweep is a scheduled prompt (promptSource 'scheduled' in a synthetic transcript, 'system' in a real one).
  // Its wording changed over time: the manager's own ScheduleWakeup payloads say "Hourly manager sweep ..." while older
  // ones said "Manager hourly sweep ...". The old regex only matched the second form, so from 2026-12-01 on every real
  // sweep was logged as an owner prompt instead of a sweep (2026-12-03 audit).
  if (kind !== 'peer' && (o.promptSource === 'scheduled' || /^\s*(?:Manager|Hourly)(?:\s+(?:manager|hourly))?\s+sweep\b/i.test(text))) return text.trim() ? 'sweep' : null;
  if (kind === 'peer') return 'peer_message';
  if (kind === 'human') {
    const body = stripPasted(text);
    if (!body.trim()) return null;
    // typed by the harness, not by the owner: the nightly kick and the integration lane's result wake (review 2026-11-11 item 7)
    if (/^\s*Fresh start of the AI manager/i.test(body)) return 'kick';
    if (/^\s*\[?integration\b|^\s*Integration (?:request )?int-/i.test(body)) return 'lane';
    // The watchdog nudge and the harness check are typed by the harness into the manager's box (origin 'human', so they
    // look like owner prompts). They are not the owner: the watchdog is manager-watch.sh, the harness check is stop-answer.js.
    // Counting them as 'owner' hid them among the owner's own prompts (2026-12-03 audit).
    if (/^\s*Watchdog:/i.test(body)) return 'watchdog';
    if (/^\s*Harness check\b/i.test(body)) return 'harness_check';
    return 'owner';
  }
  if (o.isMeta) return null;
  if (kind && text.trim()) return 'other';
  return null;
}

// What a task-notification / peer / prompt says, in one short line (the notification's summary or event body, else the text).
// A background command the manager chains before its wait (`<ledger echo | curl send>; manager-wait.sh`) is a wait wake: its own work was
// done before the wait started, so the notification only fires on the wait's events. The 160-char summary cut the tail off and the wake
// looked like the manager's own job finishing (36 "own job" empty wakes of 2026-11-12 were all this).
export const isWaitChain = (o) => /manager-wait\.sh/.test(userText(o));
export function summarize(o) {
  const text = userText(o);
  const kind = o?.origin?.kind;
  if (kind === 'peer' && o.origin && typeof o.origin.body === 'string') return squash(o.origin.body, 160);
  const m = text.match(/<event>([\s\S]*?)<\/event>/) || text.match(/<summary>([\s\S]*?)<\/summary>/);
  const body = m ? m[1] : stripPasted(text);
  const one = squash(body, 160);
  return isWaitChain(o) && !/manager-wait\.sh/.test(one) ? `${one.slice(0, 140)} … manager-wait.sh` : one;
}

const FILE_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit', 'MultiEdit']);
const ACTIONS_LOG = /manager-actions\.jsonl/;
// A Bash command that writes a file (redirect or tee), apart from the agent's own action log and /dev/null.
function bashWritesFile(cmd) {
  const c = String(cmd || '').split('\n').filter((l) => !ACTIONS_LOG.test(l)).join('\n');
  if (/\btee\b/.test(c)) return true;
  for (const m of c.matchAll(/(^|[^0-9&>\\])>>?\s*([^\s&|;)]+)/g)) if (m[2] !== '/dev/null' && !m[2].startsWith('&')) return true;
  return false;
}

// A decision line about a session in manager-actions.jsonl is how the manager answers a stop that needs no message (owner 2026-11-12: a stop ends in a
// message or a decision line); the wake that wrote one decided something, so it is not an empty wake (bug-2279681a: 19 of 26 empty wakes on 2026-11-16 had one).
const isDecisionLine = (cmd) => (ACTIONS_LOG.test(cmd) || /manager-action-append/.test(cmd)) && /["']kind["']\s*:\s*["']decision["']/.test(cmd) && /["']session["']\s*:\s*["'][^"']+["']/.test(cmd);

function firstLine(text) {
  for (const l of String(text || '').split('\n')) { const s = l.trim(); if (s) return squash(s, 160); }
  return '';
}

// Split transcript records into wakes. opts.prices = the usage price table ({models}); without it usd is null.
export function splitWakes(records, { prices = null } = {}) {
  const wakes = [];
  const agentToolIds = new Set();
  let cur = null;
  const finish = () => { if (cur) wakes.push(cur); cur = null; };
  const msgs = new Map();   // message id -> latest {model, usage}, per wake (a message is written as several lines)

  const close = () => {
    if (!cur) return;
    const tok = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
    let usd = 0, priced = false, unpriced = false, ctxMax = 0;
    for (const m of msgs.values()) {
      // Context of one model call = everything it read (fresh input + cache read + cache written): what a wake pays for.
      ctxMax = Math.max(ctxMax, m.usage.input + m.usage.cache_read + m.usage.cache_write_5m + m.usage.cache_write_1h);
      tok.input += m.usage.input; tok.output += m.usage.output; tok.cache_read += m.usage.cache_read; tok.cache_write += m.usage.cache_write_5m + m.usage.cache_write_1h;
      const c = prices ? costOf(priceFor(prices, m.model), m.usage) : null;
      if (c) { usd += c.total; priced = true; } else unpriced = true;
    }
    const calls = msgs.size;
    msgs.clear();
    const w = cur;
    w.calls = calls;
    w.ctxMax = ctxMax;
    w.durationSec = Math.max(0, Math.round((w._end - w._start) / 1000));
    w.start = new Date(w._start).toISOString();
    w.end = new Date(w._end).toISOString();
    w.tokens = tok;
    w.usd = priced || !unpriced ? Math.round(usd * 1e6) / 1e6 : null;
    w.nothing = !w.alertsSent && !w.sendsToSessions && !w.workersStarted && !w.fileWrites && !w.decisionLines;
    delete w._start; delete w._end;
    finish();
  };

  for (const o of records) {
    if (!o || typeof o !== 'object') continue;
    const t = ts(o);
    if (o.type === 'user') {
      const trig = classifyTrigger(o, agentToolIds);
      if (trig && t !== null) {
        close();
        cur = { _start: t, _end: t, trigger: trig, triggerSummary: summarize(o), ...(trig === 'task_done' && isWaitChain(o) ? { waitChain: true } : {}), tools: {}, alertsSent: 0, sendsToSessions: 0, workersStarted: 0, fileWrites: 0, decisionLines: 0, decision: '' };
        continue;
      }
    }
    if (!cur) continue;
    if (t !== null && t > cur._end) cur._end = t;
    if (o.type !== 'assistant' || o.isSidechain || !o.message || typeof o.message !== 'object') continue;
    const m = o.message;
    if (m.id && m.usage && m.model && m.model !== '<synthetic>') {
      const u = m.usage, cc = u.cache_creation || {};
      const w5 = num(cc.ephemeral_5m_input_tokens), w1 = num(cc.ephemeral_1h_input_tokens), created = num(u.cache_creation_input_tokens);
      msgs.set(m.id, { model: m.model, usage: { input: num(u.input_tokens), output: num(u.output_tokens), cache_read: num(u.cache_read_input_tokens), cache_write_5m: w5 + w1 ? w5 : created, cache_write_1h: w5 + w1 ? w1 : 0 } });
    }
    if (!Array.isArray(m.content)) continue;
    let text = '';
    for (const b of m.content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string') text += (text ? '\n' : '') + b.text;
      if (b.type !== 'tool_use' || typeof b.name !== 'string') continue;
      if (b.id && cur._seen?.has(b.id)) continue;
      (cur._seen ||= new Set()).add(b.id);
      cur.tools[b.name] = (cur.tools[b.name] || 0) + 1;
      const input = b.input && typeof b.input === 'object' ? b.input : {};
      if (b.name === 'Agent') { cur.workersStarted++; if (b.id) agentToolIds.add(b.id); }
      if (FILE_TOOLS.has(b.name)) cur.fileWrites++;
      if (b.name === 'Bash') {
        const cmd = String(input.command || '');
        if (cmd.includes('/api/alert')) cur.alertsSent++;
        if (cmd.includes('/api/send/') || cmd.includes('/api/send-many')) cur.sendsToSessions++;
        if (/\bmcode\s+exec\b/.test(cmd)) cur.workersStarted++;
        if (bashWritesFile(cmd)) cur.fileWrites++;
        if (isDecisionLine(cmd)) cur.decisionLines++;
      }
    }
    if (text.trim()) cur.decision = firstLine(text);
  }
  close();
  for (const w of wakes) delete w._seen;
  return wakes.map(order);
}
function order(w) {
  return { start: w.start, end: w.end, durationSec: w.durationSec, trigger: w.trigger, triggerSummary: w.triggerSummary, ...(w.waitChain ? { waitChain: true } : {}), tools: w.tools, alertsSent: w.alertsSent, sendsToSessions: w.sendsToSessions, workersStarted: w.workersStarted, fileWrites: w.fileWrites, ...(w.decisionLines ? { decisionLines: w.decisionLines } : {}), decision: w.decision, tokens: w.tokens, calls: w.calls, ctxMax: w.ctxMax, usd: w.usd, nothing: w.nothing };
}

const dayOf = (iso) => String(iso || '').slice(0, 10);   // UTC day, like the usage ledger
export function wakesOfDay(wakes, day) { return day ? wakes.filter((w) => dayOf(w.start) === day) : wakes; }

export const DIAGNOSIS_CAP_CALLS = 6;   // a wake with more tool calls than this investigated in the manager's own context (TASK-44 index: diagnosis cap)
// Daily summary: wakes by trigger, usd, usd per trigger, top 5 most expensive, share of wakes that did nothing.
export function summarizeWakes(wakes) {
  const byTrigger = {}, usdByTrigger = {};
  let usd = 0, nothing = 0;
  for (const w of wakes) {
    byTrigger[w.trigger] = (byTrigger[w.trigger] || 0) + 1;
    usdByTrigger[w.trigger] = Math.round(((usdByTrigger[w.trigger] || 0) + (w.usd || 0)) * 1e6) / 1e6;
    usd += w.usd || 0;
    if (w.nothing) nothing++;
  }
  const top = wakes.slice().sort((a, b) => (b.usd || 0) - (a.usd || 0)).slice(0, 5);
  return {
    count: wakes.length, usd: Math.round(usd * 1e6) / 1e6, byTrigger, usdByTrigger,
    callsOverCap: wakes.filter((w) => (w.calls || 0) > DIAGNOSIS_CAP_CALLS).length,
    nothing, nothingShare: wakes.length ? Math.round((nothing / wakes.length) * 1000) / 1000 : 0, top,
  };
}

// ---- file side -------------------------------------------------------------------------------------------------

export function stateDirDefault(env = process.env) { return env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty'); }
export function claudeDirDefault(env = process.env) { return env.CLAUDE_PROJECTS_DIR || join(homedir(), '.claude', 'projects'); }
export function claudeSessionsDirDefault(env = process.env) { return env.CLAUDE_SESSIONS_DIR || join(homedir(), '.claude', 'sessions'); }

export async function loadPrices(file = DEFAULT_PRICES_FILE) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

// A manager relaunched in its own tmux session is "<name>-restart" / "-sonnet" / "-opus" / "-fable" / "-minimax" / "-standby" (+ optional number).
// Any other "<name>-<word>" is a worker session named after its task (manager-thin-wake-review, manager-wake-noise ...: 2026-12-03 transcript
// 4096f680 was listed as a manager wake because the old rule took every "<name>-" prefix).
export const MANAGER_SUFFIX = /^-(restart|sonnet|opus|fable|minimax|standby|haiku|new|failover)(-?\d+)?$/;
export function isManagerLabel(wantList) {
  return (label) => typeof label === 'string' && wantList.some((w) => label === w || (label.startsWith(`${w}-`) && MANAGER_SUFFIX.test(label.slice(w.length))));
}

export async function managerSessionLabels(stateDir) {
  try {
    const j = JSON.parse(await readFile(join(stateDir, 'manager.json'), 'utf8'));
    if (Array.isArray(j?.managerSessions) && j.managerSessions.length) return j.managerSessions;
  } catch { /* default */ }
  return ['manager'];
}

// The manager's transcripts: the usage ledger labels every row with its tmux session name, so the Claude session ids whose
// (non-subagent) rows carry a label from managerSessions (or `<name>-<suffix>`) are the manager's; each is `<claudeDir>/<project dir>/<id>.jsonl`.
// Fallback (no ledger): none. Returns [{ session, file }].
// Append-only fold of a JSONL file (codebox load, 2026-11-29: the wakes view re-read the 169 MB usage ledger and every manager transcript,
// up to 191 MB each, on each 60 s refresh). Only complete lines past the last read are passed to add(state, line). A missing file, a new inode,
// a shorter file, or changed bytes at the start or just before the read offset (the usage tailer compacts the ledger in place) start over
// from init(). Calls are serialized; returns the state, or null when the file is missing.
const MARK = 128;
export function createJsonlFold(file, { init, add }) {
  let ino = null, offset = 0, head = '', mark = '', state = init(), chain = Promise.resolve();
  const reset = () => { offset = 0; head = ''; mark = ''; state = init(); };
  const bytes = async (fh, pos, len) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.toString('latin1', 0, bytesRead); };
  async function step() {
    let st; try { st = await stat(file); } catch { ino = null; reset(); return null; }
    if (st.ino !== ino || st.size < offset) { reset(); ino = st.ino; }
    const fh = await open(file, 'r');
    try {
      if (offset > 0 && (await bytes(fh, 0, head.length) !== head || await bytes(fh, offset - mark.length, mark.length) !== mark)) reset();
      if (st.size > offset) {
        const buf = Buffer.alloc(st.size - offset);
        const got = buf.subarray(0, (await fh.read(buf, 0, buf.length, offset)).bytesRead);
        const nl = got.lastIndexOf(10);
        if (nl >= 0) {
          for (const l of got.subarray(0, nl).toString('utf8').split('\n')) if (l) add(state, l);
          offset += nl + 1;
          head = await bytes(fh, 0, Math.min(MARK, offset));
          mark = await bytes(fh, Math.max(0, offset - MARK), Math.min(MARK, offset));
        }
      }
    } finally { await fh.close(); }
    return state;
  }
  return () => { const p = chain.then(step, step); chain = p.catch(() => {}); return p; };
}
const folds = new Map();   // file -> fold, kept across calls
function foldFor(file, spec) {
  if (!folds.has(file)) folds.set(file, createJsonlFold(file, spec));
  return folds.get(file);
}
export function _resetWakesFolds() { folds.clear(); }

// Ledger: the "<label>\t<session>" pairs of the non-subagent Claude rows (what findManagerTranscripts filters on).
const LEDGER_FOLD = {
  init: () => new Set(),
  add: (pairs, l) => {
    if (!l.includes('"label"') || !l.includes('"claude"')) return;
    try { const r = JSON.parse(l); if (r.agent === 'claude' && !r.subagent && typeof r.label === 'string' && /^[0-9a-f-]{36}$/.test(r.session || '')) pairs.add(`${r.label}\t${r.session}`); } catch { /* bad line */ }
  },
};

// Transcript: each record kept with only what splitWakes reads (tool results, thinking and non-Bash tool inputs are most of the bytes).
function slimBlock(b) {
  if (!b || typeof b !== 'object') return b;
  if (b.type === 'text') return b;
  if (b.type === 'tool_use') return { type: b.type, id: b.id, name: b.name, input: b.name === 'Bash' && b.input && typeof b.input === 'object' ? { command: b.input.command } : {} };
  return { type: b.type };
}
export function slimRecord(o) {
  const m = o.message;
  const message = m && typeof m === 'object' && Array.isArray(m.content) ? { ...m, content: m.content.map(slimBlock) } : m;
  return { type: o.type, timestamp: o.timestamp, isSidechain: o.isSidechain, isMeta: o.isMeta, origin: o.origin, promptSource: o.promptSource, message };
}
const TRANSCRIPT_FOLD = {
  init: () => [],
  add: (recs, l) => { try { const o = JSON.parse(l); if (o && typeof o === 'object') recs.push(slimRecord(o)); } catch { /* bad line */ } },
};

// The manager's transcripts: the usage ledger labels every row with its tmux session name, so the Claude session ids whose
// (non-subagent) rows carry a label from managerSessions (or `<name>-<suffix>`) are the manager's; each is `<claudeDir>/<project dir>/<id>.jsonl`.
// Fallback (no ledger): none. Returns [{ session, file }].
// The ledger only holds the sessions that BILLED. A manager session that never got a billable turn (every turn refused by a
// usage limit) leaves no ledger row, so it was never discovered and its wakes never reached the log: the live manager of
// 2026-12-03 was missing from it. The live tmux session map (~/.claude/sessions/<pid>.json, the same file the usage tailer
// labels rows with) names the session id of every running Claude session, so it also finds the ones with no billable turn.
// Returns [{ session, file }].
export async function findManagerTranscripts({ stateDir = stateDirDefault(), claudeDir = claudeDirDefault(), labels = null, sessionsDir = claudeSessionsDirDefault() } = {}) {
  const wantList = labels || await managerSessionLabels(stateDir);
  // A relaunched or restarted manager runs in its own tmux session ("manager-restart", "manager-sonnet"): the ledger label is
  // that name, so match the configured names and their "<name>-<suffix>" variants, or its turns never reach the wakes log.
  const want = { has: isManagerLabel(wantList) };
  const ids = new Set();
  const pairs = await foldFor(join(stateDir, 'usage-ledger.jsonl'), LEDGER_FOLD)().catch(() => null);
  if (pairs) for (const p of pairs) { const i = p.indexOf('\t'); if (want.has(p.slice(0, i))) ids.add(p.slice(i + 1)); }
  // The live sessions (any label): a session with no billable turn has no ledger row, so the ledger alone misses it.
  for (const [id, name] of await claudeTmuxSessions(sessionsDir)) if (want.has(name)) ids.add(id);
  const out = [];
  let dirs = [];
  try { dirs = await readdir(claudeDir); } catch { return []; }
  for (const id of ids) {
    for (const d of dirs) {
      const file = join(claudeDir, d, `${id}.jsonl`);
      try { await stat(file); out.push({ session: id, file }); break; } catch { /* not in this project dir */ }
    }
  }
  return out;
}

// All wakes of the manager transcript(s), oldest first. `day` (YYYY-MM-DD, UTC) keeps one day.
export async function computeWakes({ stateDir = stateDirDefault(), claudeDir = claudeDirDefault(), day = null, pricesFile = DEFAULT_PRICES_FILE, labels = null } = {}) {
  const prices = await loadPrices(pricesFile);
  const files = await findManagerTranscripts({ stateDir, claudeDir, labels });
  let all = [];
  for (const f of files) {
    const recs = await foldFor(f.file, TRANSCRIPT_FOLD)().catch(() => null);
    if (!recs) continue;
    all = all.concat(splitWakes(recs, { prices }).map((w) => ({ ...w, session: f.session })));
  }
  // Drop the folds of transcripts that are no longer the manager's (the ledger folds stay).
  const live = new Set(files.map((f) => f.file));
  for (const k of folds.keys()) if (k.startsWith(claudeDir) && !live.has(k)) folds.delete(k);
  all.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return { wakes: wakesOfDay(all, day), transcripts: files.length };
}

// Rewrite <stateDir>/manager-wakes.jsonl with the given day's wakes (idempotent: same input, same file).
// With `day`, only that day's rows are replaced and every other day's rows stay (so a periodic logger can refresh "today"
// without losing history). Without it the file is replaced whole.
export async function writeWakesFile(stateDir, wakes, day = null) {
  await mkdir(stateDir, { recursive: true });
  // Unique tmp: two overlapping writers must never truncate or rename each other's file.
  const f = join(stateDir, WAKES_FILE), tmp = `${f}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  let keep = [];
  if (day) {
    try { keep = (await readFile(f, 'utf8')).split('\n').filter(Boolean).filter((l) => { try { return dayOf(JSON.parse(l).start) !== day; } catch { return false; } }); } catch { /* no file yet */ }
  }
  const rows = keep.concat(wakes.map((w) => JSON.stringify(w)));
  await writeFile(tmp, rows.join('\n') + (rows.length ? '\n' : ''));
  await rename(tmp, f);
  return f;
}

// Why manager-wakes.jsonl went silent on 2026-10-04: only scripts/manager-wakes.js ever wrote it, and nothing ran that script
// (the HTTP view computed wakes but never persisted them). The server now calls this on a timer: refresh today's rows.
export function startWakesLogger({ stateDir, claudeDir, intervalMs = 10 * 60 * 1000, now = Date.now, log = console } = {}) {
  const run = async () => {
    const day = new Date(now()).toISOString().slice(0, 10);
    try {
      const { wakes } = await computeWakes({ stateDir, claudeDir, day });
      await writeWakesFile(stateDir, wakes, day);
    } catch (e) { log.error?.('[manager-wakes] log', e.message); }
  };
  // Runs are chained: the constructor's first run and a caller's run() must not read-modify-write concurrently.
  let chain = Promise.resolve();
  const serial = () => (chain = chain.then(run));
  serial();
  const t = setInterval(serial, intervalMs);
  t.unref?.();
  return { run: serial, stop: () => clearInterval(t) };
}

// Cached on-demand view for the HTTP route: { day, summary, wakes, transcripts }.
export function createWakesView({ stateDir, claudeDir, ttlMs = 60000, now = Date.now, pricesFile } = {}) {
  const cache = new Map();   // day -> { at, value }
  return async function view(day) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(day || '') ? day : new Date(now()).toISOString().slice(0, 10);
    const hit = cache.get(d);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    const { wakes, transcripts } = await computeWakes({ stateDir, claudeDir, day: d, pricesFile });
    const value = { day: d, transcripts, summary: summarizeWakes(wakes), wakes };
    cache.set(d, { at: now(), value });
    if (cache.size > 8) cache.delete(cache.keys().next().value);
    return value;
  };
}
