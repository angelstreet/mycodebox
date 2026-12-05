// Over-cap watcher (owner 2026-12-04): a session whose context passed the cap line is judged once, and the judgement says what
// to do with it: waste, guidance, handover, or a decision for the owner.
//
// What "over the cap" means (owner 2026-12-05): the context the session ADDED, not its size. Every session starts at ~49k
// (system prompt, tools, skills, AGENTS.md, MEMORY.md) before it does anything, so an absolute 50k line judged almost every
// session on its second call (101 judged, median 58k). The watcher now measures growth: the context of the newest call minus
// the smallest context the session had in the window (its start, or its last compaction). 75k of growth is a conversation
// that keeps piling up and re-reading what it piled up — the waste this rule exists for. The spend side has its own budget
// (token-budget.js: warn at 25M, park at 60M).
//
// The watcher only DETECTS and RECORDS: one manager event per session, nothing else. The decision belongs to the rules engine
// (manager-rules.js routes an `over-cap` line to the `over-cap` judgement kind; manager-rules-exec.js sends what the judge said
// and asks the owner only for the one class only the owner can decide). So a session over the cap costs one short model call
// and no owner time, unless the judge says the owner must decide.
//
// One judgement per session per `cooldownMin`, and only again once the context grew by `step` more tokens: a session that
// keeps growing is not judged on every tick. The state (the last judgement per session) lives in <stateDir>/over-cap.json, so
// a restart does not fire a wave of judge calls.
//
// A gate that skips a session stays visible: one line per skipped session in <stateDir>/over-cap.jsonl, with its reason (owner
// 2026-12-05, suggestion 2: a silent gate that quietly stopped skipping would look exactly like a working one). The line is
// written once per session per `cooldownMin`, and again when the reason changes, so a session skipped for ten minutes does not
// fill the file.

import { join } from 'node:path';
import { promises as fsp } from 'node:fs';

import { WAIT_INT_ID } from './public/lane-note.js';

export const CAP_DEFAULTS = {
  growth: 75e3,       // tokens the context grew past the session's smallest call in the window: the cap line
  step: 25e3,         // how much more the context must grow before the session is judged again
  cooldownMin: 90,    // one judgement per session per this many minutes
  windowH: 24,        // the window the volume is counted over
  activeMin: 10,      // a session counts as running when it spent tokens in the last minutes
  agents: [],         // whose sessions are covered (empty = every agent but the manager)
  mode: 'live',       // 'live' | 'off'
};

export const FILE_NAME = 'over-cap.json';
export const JOURNAL_NAME = 'over-cap.jsonl';
const H = 3600000;
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d);

// manager.json `overCap` -> the effective settings.
export function capConfig(raw = {}) {
  const c = { ...CAP_DEFAULTS };
  const r = raw && typeof raw === 'object' ? raw : {};
  c.mode = (r.mode === 'off' || r.mode === false) ? 'off' : 'live';
  c.growth = num(r.growth, 1e3, 50e6, c.growth);
  c.step = num(r.step, 0, 50e6, c.step);
  c.cooldownMin = num(r.cooldownMin, 1, 24 * 60, c.cooldownMin);
  c.windowH = num(r.windowH, 1, 24 * 7, c.windowH);
  c.activeMin = num(r.activeMin, 0, 24 * 60, c.activeMin);
  c.agents = Array.isArray(r.agents) ? r.agents.filter((a) => typeof a === 'string' && a && a !== 'manager') : [];
  return c;
}

// The context of one call: what the model had to read (input + cache read + cache writes).
export const ctxOf = (r) => { const u = r?.usage || {}; return (u.input || 0) + (u.cache_read || 0) + (u.cache_write_5m || 0) + (u.cache_write_1h || 0); };
const sizeOf = (u) => (u.input || 0) + (u.output || 0) + (u.cache_read || 0) + (u.cache_write_5m || 0) + (u.cache_write_1h || 0);

// The sessions in the rows of (from, to] -> Map(name -> { session, agent, ctx, base, growth, tokens, calls, last }).
// ctx is the context of the NEWEST call of the session (what it re-reads now); base is its SMALLEST call in the window (the
// start-up load, or what a compaction left); growth = ctx - base; tokens is everything it spent in the window.
export function sessionContexts(rows, from, to, { agents = [] } = {}) {
  const out = new Map();
  for (const r of rows || []) {
    if (!Number.isFinite(r.ts) || r.ts <= from || r.ts > to) continue;
    if (!r.agent || r.agent === 'manager') continue;         // the manager's own calls are not a session's context
    if (agents.length && !agents.includes(r.agent)) continue;
    const name = r.label || String(r.session || '').slice(0, 8);
    if (!name) continue;
    const e = out.get(name) || { session: name, agent: r.agent, ctx: 0, base: Infinity, growth: 0, tokens: 0, calls: 0, last: 0 };
    const c = ctxOf(r);
    e.tokens += sizeOf(r.usage || {}); e.calls++;
    if (c > 0 && c < e.base) e.base = c;
    if (r.ts >= e.last) { e.last = r.ts; e.ctx = c; e.agent = r.agent; }
    out.set(name, e);
  }
  for (const e of out.values()) { if (!Number.isFinite(e.base)) e.base = 0; e.growth = Math.max(0, e.ctx - e.base); }
  return out;
}

// The sessions whose context grew past the cap line, the biggest growth first.
export function overCap(totals, cfg) {
  return [...(totals?.values() || [])].filter((e) => e.growth >= cfg.growth).sort((a, b) => b.growth - a.growth);
}

export const fmtK = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`);

// The agent's last STATUS decides whether the rule may fire at all (owner 2026-12-05).
// A session that said `done` is finished: a judge call, a wake and a "save your state" message on top of a finished turn are pure
// waste (the judge kept saying so itself: "the task finished and was verified"). A session that waits on an integration has handed
// its next step to the lane, and the lane wakes it with its own message; the rule would only add a second, bigger wake.
// st = { status, info, waitLane }: the STATUS word the agent wrote, the text of that line, and the lane request it names.
// -> { skip, why }
// The lane's own wording for a held merge names the branch, not the id ("waiting: approval of feat/x", integration-notify.js).
const LANE_BRANCH_RE = /\bapproval of\s+\S+\/\S+/i;
export function skipsByStatus(st = {}) {
  const s = st || {};
  const status = String(s.status || '').toLowerCase();
  if (status === 'done') return { skip: true, why: 'the agent said done' };
  // `handoff` is the STATUS word for a turn handed to someone else (stall.js reads it as a done case): the session already told
  // the manager it is finished, so a judge call and a wake cost the same as on a done line (owner 2026-12-05, suggestion 3).
  if (status === 'handoff') return { skip: true, why: 'the agent handed its work over (handoff)' };
  if (status === 'waiting') {
    if (s.waitLane?.id) return { skip: true, why: `the agent waits on the integration ${s.waitLane.id}` };
    const info = String(s.info || '');
    if (WAIT_INT_ID.test(info)) return { skip: true, why: 'the agent waits on an integration' };
    if (LANE_BRANCH_RE.test(info)) return { skip: true, why: 'the agent waits on the approval of its branch' };
  }
  return { skip: false, why: '' };
}

// The manager event: the line the judge reads.
export function capEvent(e, cfg, at = new Date().toISOString()) {
  return {
    at, key: `${e.session}:over-cap`, priority: 'low', session: e.session,
    title: `${e.session}: over the context cap (+${fmtK(e.growth)} tokens)`,
    body: `Its context grew by ${fmtK(e.growth)} tokens (from ${fmtK(e.base)} to ${fmtK(e.ctx)}; the cap line is +${fmtK(cfg.growth)}) and it re-reads them on every turn: ${fmtK(e.tokens)} tokens in ${cfg.windowH} h over ${e.calls} calls. A judgement says what it needs: waste, guidance, handover or an owner decision.`,
    url: `/?s=${encodeURIComponent(e.session)}`,
  };
}

// The watcher. IO is injected: readRows() gives the ledger rows, record(event) writes a manager event, isLive(name) says the
// board still knows the session, statusOf(name) gives the agent's last STATUS ({ status, info, waitLane }) so a finished or
// lane-waiting session is never judged (skipsByStatus), and every skip is journalled to <stateDir>/over-cap.jsonl.
// -> { tick, state }
export function createOverCap({ stateDir, cfg = () => capConfig(), readRows = () => [], record, isLive = () => true, statusOf = () => null, now = Date.now, log = () => {}, fs = fsp } = {}) {
  const file = stateDir ? join(stateDir, FILE_NAME) : null;
  const journalFile = stateDir ? join(stateDir, JOURNAL_NAME) : null;
  let seen = null;          // session -> { at, ctx }
  const skipTold = new Map();   // session -> { at, why }: the last journal line written for a skip
  let busy = false;

  async function load() {
    try {
      const j = file ? JSON.parse(await fs.readFile(file, 'utf8')) : {};
      seen = (j && typeof j === 'object' && !Array.isArray(j)) ? j : {};
    } catch { seen = {}; }
  }
  async function save(t) {
    if (!file) return;
    try {
      for (const [k, v] of Object.entries(seen)) if (!Number.isFinite(v?.at) || t - v.at > 7 * 24 * H) delete seen[k];   // a week is enough
      await fs.mkdir(stateDir, { recursive: true });
      await fs.writeFile(file, JSON.stringify(seen));
    } catch (e) { log?.(`[over-cap] state not saved: ${e.message}`); }
  }

  // A skip is silent by design, so it leaves one line: { at, session, status, reason, ctx }. Best effort: a journal that cannot be
  // written never breaks the watcher. One line per session per cooldown, and a new line at once when the reason changes.
  async function journalSkip(e, st, why, t, cooldownMin) {
    if (!journalFile) return;
    const prev = skipTold.get(e.session);
    if (prev && prev.why === why && t - prev.at < cooldownMin * 60000) return;
    skipTold.set(e.session, { at: t, why });
    const rec = { at: new Date(t).toISOString(), session: e.session, status: st?.status || null, reason: why, ctx: e.ctx };
    try {
      await fs.mkdir(stateDir, { recursive: true });
      await fs.appendFile(journalFile, JSON.stringify(rec) + '\n');
    } catch (err) { log?.(`[over-cap] skip not journalled: ${err.message}`); }
  }

  async function tick() {
    if (busy) return 0;
    busy = true;
    try {
      const c = cfg();
      if (!c || c.mode === 'off') return 0;
      if (!seen) await load();
      const t = now();
      for (const [k, v] of skipTold) if (t - v.at > 7 * 24 * H) skipTold.delete(k);   // a week is enough here too
      const totals = sessionContexts(readRows(), t - c.windowH * H, t, { agents: c.agents });
      let n = 0, dirty = false;
      for (const e of overCap(totals, c)) {
        if (t - e.last > c.activeMin * 60000) continue;   // it stopped spending: it is not running any more
        if (!isLive(e.session)) continue;                 // the board does not know it any more
        // the agent's own last STATUS: a finished turn or a wait on the lane is not judged (owner 2026-12-05)
        let st = null;
        try { st = statusOf(e.session); } catch { /* unknown: the rule fires as before */ }
        const sk = skipsByStatus(st || {});
        if (sk.skip) { await journalSkip(e, st, sk.why, t, c.cooldownMin); continue; }
        const prev = seen[e.session] || null;
        if (prev && t - (prev.at || 0) < c.cooldownMin * 60000) continue;             // judged recently
        if (prev && e.ctx >= prev.ctx && e.ctx < prev.ctx + c.step) continue;          // it did not grow enough since
        seen[e.session] = { at: t, ctx: e.ctx };
        dirty = true; n++;
        await record(capEvent(e, c, new Date(t).toISOString()));
      }
      if (dirty) await save(t);
      return n;
    } catch (e) {
      log?.(`[over-cap] tick failed: ${e?.message || e}`);
      return 0;
    } finally { busy = false; }
  }

  return { tick, state: () => ({ ...(seen || {}) }) };
}
