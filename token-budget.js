// A token budget per session: warn at a threshold, park at a higher one (owner + manager 2026-12-03, TASK-287).
//
// The gap this closes (session-minimax review, 2026-12-03): nothing stopped a runaway session. The waste detectors are
// advisories (context-advisory.js sends one event per finding, then nothing for 24 h), token-watch.js is a report,
// quota.js watches plan windows, and parking was manual. MiniMax runs on a flat login, so no credit budget stops it
// either: intwait read 124.6M tokens in two hours and lightupodebox 141.5M, with nothing intervening.
//
// What counts: the tokens of one session over a rolling window (the ledger's rows) — everything the model read or wrote,
// cached reads included, because that is what the plan and the dashboard count. A session is its label (the tmux name).
//
// Who it covers: MiniMax only by default. Claude and Codex have their own money budgets (api-credit.js), and a token cap
// would park legitimate work there (23 Claude sessions passed 60M tokens in the 7 days to 2026-12-03, the largest at
// 1.25 billion). The scope is manager.json `tokenBudget.agents`.
//
// Parking uses the existing park path (parking.js, the same one POST /api/sessions/:name/park calls): it records the
// conversation, quits the agent and frees the pane, and leaves the worktree in place so the session resumes with `mcode -c`.
// A park is refused when the session holds a device lease, has an attached terminal or a pending question: those stay
// refused and are reported instead. Only "the session is working" (the runaway case: it is always mid-turn) escalates to a
// forced park, and only after a second attempt.

export const BUDGET_DEFAULTS = {
  warn: 25e6,          // tokens in the window before the manager is told
  park: 60e6,          // tokens in the window before the session is parked
  windowH: 24,         // the rolling window the tokens are counted over
  agents: ['minimax'], // whose sessions the budget covers ('manager' is never covered)
  warnCooldownMin: 60, // one warning per session per hour
  parkGraceMin: 10,    // a refused park is retried after this many minutes
  activeMin: 10,       // a session counts as running when it spent tokens in the last minutes
};

export const BUDGET_WARN = 'token-budget-warn';
export const BUDGET_PARK = 'token-budget-park';

const H = 3600000;

// manager.json `tokenBudget` -> the effective settings. A park below the warn line is raised to it.
export function budgetConfig(j = {}) {
  const c = { ...BUDGET_DEFAULTS };
  const pos = (v) => (Number(v) > 0 ? Number(v) : null);
  c.warn = pos(j.warn) ?? c.warn;
  c.park = pos(j.park) ?? c.park;
  c.windowH = pos(j.windowH) ?? c.windowH;
  c.warnCooldownMin = pos(j.warnCooldownMin) ?? c.warnCooldownMin;
  c.parkGraceMin = pos(j.parkGraceMin) ?? c.parkGraceMin;
  c.activeMin = pos(j.activeMin) ?? c.activeMin;
  c.agents = Array.isArray(j.agents) ? j.agents.filter((a) => typeof a === 'string' && a && a !== 'manager') : [...c.agents];
  if (c.park < c.warn) c.park = c.warn;
  return c;
}

// The tokens of every session in the rows of (from, to] -> Map(name -> { session, agent, tokens, calls, last }).
export function sessionTotals(rows, from, to, { agents = [] } = {}) {
  const out = new Map();
  for (const r of rows || []) {
    if (!Number.isFinite(r.ts) || r.ts <= from || r.ts > to) continue;
    if (!r.agent || r.agent === 'manager') continue;          // the manager's own judge calls are not a session's spend
    if (agents.length && !agents.includes(r.agent)) continue;
    const name = r.label || String(r.session || '').slice(0, 8);
    const u = r.usage || {};
    const tokens = (u.input || 0) + (u.output || 0) + (u.cache_read || 0) + (u.cache_write_5m || 0) + (u.cache_write_1h || 0);
    const e = out.get(name) || { session: name, agent: r.agent, tokens: 0, calls: 0, last: 0 };
    e.tokens += tokens; e.calls++; e.last = Math.max(e.last, r.ts);
    out.set(name, e);
  }
  return out;
}

// The sessions over the warn line, most expensive first.
export function overBudget(totals, cfg) {
  return [...totals.values()].filter((e) => e.tokens >= cfg.warn).sort((a, b) => b.tokens - a.tokens);
}

export const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 10e6 ? 0 : 1)}M` : `${Math.round(n / 1e3)}k`);

// A refusal that only says "the session is working" is the runaway case: the session is mid-turn because it keeps burning
// tokens. Every other refusal (a device lease, an attached terminal, a pending question, a running child process) is the
// owner's call: the budget reports it and retries after the grace, it does not kill the session.
const WORKING_REASONS = /board state is|running child process|background job/i;
export function isWorkingRefusal(reasons) {
  const list = (reasons || []).filter(Boolean);
  return list.length > 0 && list.every((r) => WORKING_REASONS.test(r));
}

// The watcher. IO is injected: readRows() gives the ledger rows, park(name, { force }) parks a session,
// record(event) writes a manager event.
// -> { tick }
export function createTokenBudget({ cfg = () => budgetConfig(), readRows = () => [], park, record, stateOf = () => null, now = Date.now, log = () => {} } = {}) {
  const warned = new Map();    // session -> ms of the last warning
  const tries = new Map();     // session -> { at, ok, reasons, attempts }
  let running = false;

  async function tick() {
    if (running) return;                       // one park at a time: a park waits for the agent to exit
    running = true;
    try {
      const c = cfg();
      if (!c || !c.warn || !c.park) return;
      const t = now();
      const totals = sessionTotals(readRows(), t - c.windowH * H, t, { agents: c.agents });
      for (const e of overBudget(totals, c)) {
        // A session that stopped spending is not running: it is not parked and not warned about. Without this a session
        // that finished five hours ago over the line would be parked when the watcher starts (2026-12-03: coc-slm).
        const spending = t - e.last < c.activeMin * 60000;
        if (!spending) continue;
        if ((stateOf(e.session) || '') === 'done') continue;   // the board says it finished
        const over = e.tokens >= c.park;
        const last = warned.get(e.session) || 0;
        if (t - last > c.warnCooldownMin * 60000) {
          warned.set(e.session, t);
          await record({
            at: new Date(t).toISOString(), key: `${e.session}:${BUDGET_WARN}`, priority: over ? 'default' : 'low',
            title: `${e.session}: ${fmtTokens(e.tokens)} tokens in ${c.windowH} h (budget ${fmtTokens(c.warn)})`,
            body: over
              ? `This session passed the token budget: ${fmtTokens(e.tokens)} tokens in the last ${c.windowH} h, the park line is ${fmtTokens(c.park)}. It is being parked now (the worktree is kept, the session resumes with mcode -c).`
              : `This session read ${fmtTokens(e.tokens)} tokens in the last ${c.windowH} h, over the warn line of ${fmtTokens(c.warn)}. At ${fmtTokens(c.park)} it is parked. Smaller steps and shorter context cost less: one turn re-reads the whole conversation.`,
            url: `/?s=${encodeURIComponent(e.session)}`,
          });
        }
        if (!over) continue;
        const prev = tries.get(e.session);
        if (prev && t - prev.at < c.parkGraceMin * 60000) continue;   // wait before retrying a refused park
        const attempts = (prev?.attempts || 0) + 1;
        // limitStop: a session that is merely working is parkable (the board reads "working" as a refusal, but a runaway
        // session is always working). The other refusals stay: a device lease, an attached terminal, a pending question, a
        // running child process — those are the owner's call, so the budget reports them and retries later.
        try {
          const res = await park(e.session, { limitStop: true });
          tries.set(e.session, { at: t, ok: true, attempts });
          await record({
            at: new Date(t).toISOString(), key: `${e.session}:${BUDGET_PARK}`, priority: 'default',
            title: `${e.session}: parked over the token budget (${fmtTokens(e.tokens)} in ${c.windowH} h)`,
            body: `Parked: ${fmtTokens(e.tokens)} tokens in the last ${c.windowH} h, the park line is ${fmtTokens(c.park)}. The pane is closed, the worktree is untouched and the session resumes with mcode -c.${res?.parked?.cwd ? ` Worktree: ${res.parked.cwd}.` : ''}`,
            url: `/?s=${encodeURIComponent(e.session)}`,
          });
        } catch (err) {
          const reasons = err?.reasons || (err?.message ? [err.message] : []);
          tries.set(e.session, { at: t, ok: false, reasons, attempts });
          log?.(`[token-budget] ${e.session}: park refused (${reasons.join('; ')})`);
          if (attempts === 1) {
            await record({
              at: new Date(t).toISOString(), key: `${e.session}:${BUDGET_PARK}-refused`, priority: 'default',
              title: `${e.session}: over the token budget, not parked (${fmtTokens(e.tokens)} in ${c.windowH} h)`,
              body: `This session passed the token budget (${fmtTokens(e.tokens)} tokens in the last ${c.windowH} h, the park line is ${fmtTokens(c.park)}) but the park was refused: ${reasons.join('; ')}. It is retried every ${c.parkGraceMin} min; a device lease or an attached terminal has to be freed first.`,
              url: `/?s=${encodeURIComponent(e.session)}`,
            });
          }
        }
      }
    } catch (e) {
      log?.(`[token-budget] tick failed: ${e?.message || e}`);
    } finally { running = false; }
  }

  return { tick };
}
