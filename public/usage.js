// Usage view helpers (TASK-44 phase 3 UI). Pure: no I/O, shared by the server (status payload, /api/usage) and the UI.
// Input is usage-summary.json as written by usage/ingest.js. All costs are API-equivalent (list prices), not money
// spent; a total that was never priced (MiniMax) has cost null, never 0.
import { escNumeric as attr } from './escape.js';
import { utcDay as dayOf } from './format.js';

const DAY_MS = 86400000;
const num = (x) => (Number.isFinite(x) ? x : 0);

// The provider is the API that served the call, read from the model name, NOT the CLI that ran the session:
// mycodebox runs unified Claude Code seats, so one seat serves several providers at once (a Claude Code seat
// pointed at MiniMax bills MiniMax, not Anthropic). Owner 2026-12-04: "the page wrongly shows Anthropic / OpenCode
// / Manager; it should show MiniMax, OpenRouter and Codex". The names are the seats of the New session dialog:
// Claude (Claude Max), Codex (ChatGPT Plus), MiniMax, OpenCode (Go) and OpenRouter.
export const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex', minimax: 'MiniMax', opencode: 'OpenCode', openrouter: 'OpenRouter', other: 'Other' };
// A namespaced model ("vendor/model") names its vendor: the ones we know map to a provider, any other vendor id
// is an OpenRouter model (owner 2026-12-04: "openrouter/ and any other vendor/model id = OpenRouter").
const VENDOR = { anthropic: 'claude', openai: 'codex', minimax: 'minimax' };
export function providerOfModel(m) {
  const s = String(m || '').trim().toLowerCase();
  if (!s) return 'other';
  if (s.startsWith('opencode-go/') || s.startsWith('opencode/')) return 'opencode';
  if (s.startsWith('minimax/') || s.startsWith('minimax') || /^m\d/.test(s)) return 'minimax';
  if (s.startsWith('claude')) return 'claude';
  if (s.startsWith('gpt') || s.startsWith('codex') || /^o\d/.test(s)) return 'codex';
  const i = s.indexOf('/');
  if (i > 0) return VENDOR[s.slice(0, i)] || 'openrouter';          // a vendor/model id: its vendor, or OpenRouter
  return 'other';                                                   // a name with no provider (unknown)
}
export const providerLabel = (k) => PROVIDER_LABEL[k] || k;

// "12.3M", "845k", "312"
export function fmtTok(n) {
  n = num(n);
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${Math.round(n / 1e3)}k`;
  return `${Math.round(n)}`;
}
// "$3.20"; "$1.2k" from 1000; null / undefined -> "—" (unpriced is never shown as $0)
export function fmtUsd(c) {
  if (c == null || !Number.isFinite(c)) return '—';
  if (c >= 1000) return `$${(c / 1000).toFixed(1)}k`;
  if (c >= 100) return `$${Math.round(c)}`;
  return `$${c.toFixed(2)}`;
}
// A usage entry's cost, or null when it has turns but none of them could be priced (cost 0 with unpriced > 0).
// A missing cost (null) is "no price for this", never a measured zero: it is a dash, never $0.
export function costOrNull(e) {
  if (!e || e.cost == null) return null;
  return e.cost === 0 && e.unpriced > 0 ? null : num(e.cost);
}
// True when only some of an entry's turns were priced (the cost is a lower bound).
export const isPartial = (e) => !!e && e.unpriced > 0 && !(e.cost === 0);


// Is the summary's "today" still today (the tailer rewrites it every minute; a dead tailer leaves it stale)?
export const summaryFresh = (summary, now) => !!summary && !!summary.generatedAt && dayOf(Date.parse(summary.generatedAt)) === dayOf(now);

// label (tmux session name) -> { todayCost, todayTokens, todayInput, todayOutput, todayCacheRead,
//   todayCacheWrite, todayFresh, totalCost, totalTokens, windowDays, outlier } | each over all traces with
// that label. outlier is the reason string or null. todayCost / totalCost are null when unpriced only.
// The token split of today (input / output / cache read / cache write) and the window's token total
// are here for the session list's token chip: the numbers stay next to the cost they explain.
// todayFresh says whether "today" means today: a summary from an earlier day has no today block, and a
// missing today figure is unknown, never zero.
export function usageByLabel(summary, now = Date.now()) {
  const out = new Map();
  if (!summary || !Array.isArray(summary.perSession)) return out;
  const fresh = summaryFresh(summary, now);
  const reasons = new Map((summary.outliers || []).map((o) => [o.id, o.reason || `${o.ratio}x the project median per hour`]));
  const agg = new Map();
  for (const s of summary.perSession) {
    const a = agg.get(s.session) || { today: { cost: 0, unpriced: 0, tokens: 0, turns: 0, input: 0, output: 0, cache_read: 0, cache_creation: 0 }, total: { cost: 0, unpriced: 0, tokens: 0 }, outlier: null };
    const t = fresh && s.today ? s.today : null;
    if (t) {
      a.today.cost += num(t.cost); a.today.unpriced += num(t.unpriced); a.today.tokens += num(t.total); a.today.turns += num(t.turns);
      a.today.input += num(t.input); a.today.output += num(t.output); a.today.cache_read += num(t.cache_read); a.today.cache_creation += num(t.cache_creation);
    }
    a.total.cost += num(s.cost); a.total.unpriced += num(s.unpriced); a.total.tokens += num(s.total);
    if (fresh && reasons.has(s.id)) a.outlier = reasons.get(s.id);
    agg.set(s.session, a);
  }
  for (const [k, a] of agg) {
    out.set(k, {
      todayCost: costOrNull({ cost: a.today.cost, unpriced: a.today.unpriced }),
      todayTokens: a.today.tokens,
      todayInput: a.today.input,
      todayOutput: a.today.output,
      todayCacheRead: a.today.cache_read,
      todayCacheWrite: a.today.cache_creation,
      todayFresh: fresh,
      totalCost: costOrNull({ cost: a.total.cost, unpriced: a.total.unpriced }),
      totalTokens: a.total.tokens,
      windowDays: num(summary.windowDays) || 14,
      outlier: a.outlier,
    });
  }
  return out;
}

// The token chip of a session row (the session list, the board list): the session's tokens over the usage
// window, compact ("12.3M"), with the tooltip carrying today's split (input / output / cache read /
// cache write) and the window total.
// null when there is no figure to show: no usage summary yet, or the session never burned a token.
export const tokenUsageLevel = (tokens) => tokens >= 50_000_000 ? 'critical' : tokens >= 10_000_000 ? 'high' : 'normal';

export function sessionTokenChip(u) {
  if (!u) return null;
  const total = num(u.totalTokens);
  const today = num(u.todayTokens);
  const figure = total || today;
  if (!figure) return null;
  const level = tokenUsageLevel(figure);
  const days = num(u.windowDays) || 14;
  const todayLine = !u.todayFresh
    ? 'today: unknown (the usage summary is from an earlier day)'
    : today
      ? `today ${today.toLocaleString('en-US')}: in ${num(u.todayInput).toLocaleString('en-US')} · out ${num(u.todayOutput).toLocaleString('en-US')} · cache read ${num(u.todayCacheRead).toLocaleString('en-US')} · cache write ${num(u.todayCacheWrite).toLocaleString('en-US')}`
      : 'today: no tokens yet';
  return {
    text: fmtTok(figure),
    level,
    title: `${figure.toLocaleString('en-US')} tokens in the last ${days} days\n${level === 'critical' ? 'Very high usage (50M+ tokens)' : level === 'high' ? 'High usage (10M+ tokens)' : 'Normal usage (under 10M tokens)'}\n${todayLine}`,
  };
}

// The last `days` UTC days of one tmux session label, oldest first: [{ day, cost, total }] (cost null when unpriced).
export function sessionDays(summary, label, days = 14, now = Date.now()) {
  const list = [];
  for (let i = days - 1; i >= 0; i--) list.push({ day: dayOf(now - i * DAY_MS), cost: 0, total: 0, unpriced: 0 });
  const ix = new Map(list.map((d) => [d.day, d]));
  for (const s of (summary && summary.perSession) || []) {
    if (s.session !== label) continue;
    for (const [d, v] of Object.entries(s.days || {})) {
      const e = ix.get(d);
      if (e) { e.cost += num(v.cost); e.total += num(v.total); e.unpriced += num(v.unpriced); }
    }
  }
  return list.map((d) => ({ day: d.day, cost: costOrNull(d), total: d.total }));
}

// Rows for the usage sheet. tab: 'today' | '14d'. Sorted: outliers first, then by cost (unpriced last, by tokens).
// -> [{ id, session, project, agent, models, cost, tokens, rate, outlier, in, out, cr, cw }]
export function sessionRows(summary, tab, now = Date.now()) {
  const fresh = summaryFresh(summary, now);
  const reasons = new Map((summary?.outliers || []).map((o) => [o.id, o.reason || '']));
  const rows = [];
  for (const s of summary?.perSession || []) {
    const e = tab === 'today' ? (fresh ? s.today : null) : s;
    if (!e) continue;
    const cost = costOrNull(e);
    const hours = tab === 'today' ? e.hours : s.activeHours;
    rows.push({
      id: s.id, session: s.session, project: s.project, agent: s.agent, models: s.models || [],
      cost, tokens: num(e.total), turns: num(e.turns), est: num(e.est),
      rate: cost != null && hours > 0 ? Math.round((cost / hours) * 100) / 100 : null,
      outlier: fresh && reasons.has(s.id) ? reasons.get(s.id) || 'outlier' : null,
      in: num(e.input), out: num(e.output), cr: num(e.cache_read), cw: num(e.cache_creation), unpriced: num(e.unpriced),
    });
  }
  rows.sort((a, b) => (!!b.outlier - !!a.outlier) || ((b.cost ?? -1) - (a.cost ?? -1)) || (b.tokens - a.tokens));
  return rows;
}

// Token speed rows for the usage sheet: output tokens per second of ONE API call, per provider and per model.
// summary.speed = { unit, windowDays, minOutput, overall, byAgent, byModel, perDay, today: { overall, byAgent, byModel } }
// (usage/speed.js). tab 'today' -> the UTC day, '14d' -> the window. null when the summary carries no speed (an older
// tailer) or the old shape (tokens of every kind over active time: no `calls` field).
// avg = the pooled speed (output tokens over generation time); median = the middle call; slow / fast = the 10th / 90th
// percentile call.
export function speedRows(summary, tab = '14d') {
  const s = summary?.speed;
  if (!s || !('minOutput' in s)) return null;
  const today = tab === 'today';
  const g = today ? s.today?.byAgent : s.byAgent;
  const m = today ? s.today?.byModel : s.byModel;
  const o = today ? s.today?.overall : s.overall;
  const row = (name, e) => ({ name, agent: e.agent || name, agents: e.agents || [e.agent || name], calls: num(e.calls), sessions: num(e.sessions), tokens: num(e.tokens),
    avg: e.avg, median: e.median, slow: e.slow, fast: e.fast });
  const sort = (a, b) => (b.median ?? 0) - (a.median ?? 0) || (b.calls - a.calls);
  const providers = Object.entries(g || {}).map(([name, e]) => row(name, e)).sort(sort);
  const models = Object.entries(m || {}).map(([name, e]) => row(name, e)).sort(sort);
  const overall = o ? row('all', o) : null;
  return { unit: s.unit || 'tok/s', minOutput: s.minOutput, overall, providers, models };
}

// The per-day speed rows: the tailer's speed.perDay = { 'YYYY-MM-DD': { overall, byAgent, byModel } } (usage/speed.js).
// Each entry keeps the calls, the output tokens, the generation time and the average speed (tok/s) of that day.
// null when the summary carries no per-day speed (a tailer older than the one that writes it).
export function speedByDay(summary) {
  const sp = summary?.speed;
  if (!sp || !('minOutput' in sp) || !sp.perDay) return null;
  const row = (e) => ({ calls: num(e.calls), tokens: num(e.tokens), genMs: num(e.genMs), avg: e.avg });
  const out = {};
  for (const [d, g] of Object.entries(sp.perDay)) {
    out[d] = {
      overall: g.overall ? row(g.overall) : null,
      byAgent: Object.fromEntries(Object.entries(g.byAgent || {}).map(([k, e]) => [k, row(e)])),
      byModel: Object.fromEntries(Object.entries(g.byModel || {}).map(([k, e]) => [k, row(e)])),
    };
  }
  return out;
}

// Map of name -> entry as an array sorted by cost (unpriced last), top n. Used for per agent / project / model.
export function topEntries(map, n = Infinity) {
  return Object.entries(map || {})
    .map(([name, e]) => ({ name, ...e, cost: costOrNull(e) }))
    .sort((a, b) => ((b.cost ?? -1) - (a.cost ?? -1)) || (b.total - a.total))
    .slice(0, n);
}

// Last `days` days from perDay as bars, oldest first, with each day's share of the busiest day (0..1).
export function dayBars(summary, days = 14, now = Date.now()) {
  const rows = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = dayOf(now - i * DAY_MS), e = summary?.perDay?.[d] || null;
    rows.push({ day: d, cost: e ? costOrNull(e) : 0, total: e ? num(e.total) : 0, turns: e ? num(e.turns) : 0 });
  }
  const max = Math.max(0, ...rows.map((r) => r.cost || 0));
  const maxTok = Math.max(0, ...rows.map((r) => r.total));
  return rows.map((r) => ({ ...r, frac: max > 0 ? (r.cost || 0) / max : maxTok > 0 ? r.total / maxTok : 0 }));
}

// ---------------------------------------------------------------------------
// Manager scorecard block (the "Manager" row at the top of the Usage overview).
// score = { score, components:{quality,coverage,efficiency}, cost:{session,subagents,workers,jev,reviewer,judge,total},
//          perf:{stops,resolved,resolvedFast,auto,escalated,medianTtrSec,p90TtrSec,agreement,judgeMean,tokensPerResolvedStop},
//          jev:{consulted:{count,share,ambiguousShare},errors,errorRate,p50ms,agreement,overridden},
//          claude_weekly_pct, claude_today_pct, budget:{claudeWeeklyPct,planWeek,weights} },
//          days: [{ score, ... }]   (oldest first)
// Each `cost.*` bucket is { tokens:{input,output,cache_read,cache_write}, calls } — no USD. Jev / reviewer / judge
// are OpenRouter calls (real money, not the Claude plan) and show only tokens + calls. Workers are MiniMax
// (tokens only — the MiniMax week is unlimited). The "Claude plan" line is the manager's share of the Claude Max
// weekly quota, with today's slice and the budget from manager.json.
// helpers: { fmtTok, fmtUsd, costOrNull }  (passed in to avoid duplicating here; fmtUsd unused — kept for callers)
// G8 row: autonomy and regret over the days shown (counts summed, not percentages averaged). Pure, exported for tests.
// Targets: autonomy >= 80 %, regret <= 5 %. `regret` = owner "wrong" taps; `guess` = the old pause / "no, stop" heuristic.
export function g8Summary(days) {
  const t = { decisions: 0, autonomous: 0, regretLabelled: 0, regretGuess: 0 };
  let seen = false;
  for (const d of Array.isArray(days) ? days : []) {
    const g = d && d.g8;
    if (!g) continue;
    seen = true;
    for (const k of Object.keys(t)) t[k] += Number(g[k]) || 0;
  }
  if (!seen) return null;
  const p = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
  return { ...t, autonomyPct: p(t.autonomous, t.decisions), regretPct: p(t.regretLabelled, t.autonomous), guessPct: p(t.regretGuess, t.autonomous) };
}

// Opus row (in doubt, ask Opus): counts summed over the days shown. Null when no day has any (an older server, or nothing happened). Pure.
export function opusSummary(days) {
  const t = { doubtStops: 0, doubtEvents: 0, asked: 0, floored: 0, answer: 0, owner: 0, error: 0 };
  for (const o of (Array.isArray(days) ? days : []).map((d) => d && d.opus).filter(Boolean)) {
    t.doubtStops += o.doubts?.stops || 0; t.doubtEvents += o.doubts?.events || 0;
    t.asked += o.asked || 0; t.floored += o.floored || 0;
    for (const k of ['answer', 'owner', 'error']) t[k] += o.verdicts?.[k] || 0;
  }
  return Object.values(t).some(Boolean) ? t : null;
}

export function managerBlockHtml(score, days, { fmtTok, fmtUsd, costOrNull, bugs } = {}) {
  if (!score) return '';
  const tok = fmtTok || ((n) => `${Math.round(n || 0)}`);
  const totalTok = (b) => b ? tok((b.tokens?.input || 0) + (b.tokens?.output || 0) + (b.tokens?.cache_read || 0) + (b.tokens?.cache_write || 0)) : '—';
  const pct = (p) => p == null ? '—' : `${Math.round(p * 100)}%`;
  const c = score.components || {};
  const bucket = (b) => b ? `<span class="ut">in ${tok(b.tokens?.input)} &middot; out ${tok(b.tokens?.output)} &middot; cr ${tok(b.tokens?.cache_read)} &middot; cw ${tok(b.tokens?.cache_write)}</span>` : '<span class="dim">—</span>';
  const workersLine = `${totalTok(score.cost.workers)} worker tokens · ${score.cost.workers.calls} calls`;
  const jevLine = `${totalTok(score.cost.jev)} Jev · ${totalTok(score.cost.reviewer)} reviewer${Number.isFinite(score.cost.judge.calls) ? ` · ${totalTok(score.cost.judge)} judge` : ''}`;
  const budget = score.budget || {};
  const weeklyPct = score.claude_weekly_pct;
  const todayPct = score.claude_today_pct;
  const budgetPct = budget.claudeWeeklyPct;
  const planLine = weeklyPct == null
    ? `<span class="dim">Claude plan: quota unknown · budget ${budgetPct ?? 10} %</span>`
    : `Claude plan: manager ${weeklyPct.toFixed(1)} % of the week (${(todayPct || 0).toFixed(1)} % today) · budget ${budgetPct ?? 10} %`;
  const jev = score.jev || {};
  const consulted = jev.consulted || {};
  const perf = score.perf || {};
  const scoreN = score.score == null ? '—' : `${Math.round(score.score)}`;
  const miniBars = (Array.isArray(days) ? days : []).slice(-7).map((d, i, arr) => {
    const h = d && Number.isFinite(d.score) ? Math.max(2, Math.round((d.score / 100) * 22)) : 2;
    const isLast = i === arr.length - 1;
    return `<span class="msbar${isLast ? ' last' : ''}" style="height:${h}px" title="${d ? `${(d.day || (d.to || '').slice(0,10))}: ${d.score == null ? '—' : Math.round(d.score)}` : ''}"></span>`;
  }).join('');
  return `<div class="usec-wrap"><button class="usec" data-sec="manager"><i class="uch on"></i><span>Manager</span><span class="dim">today</span><span class="grow"></span><b class="tk">${scoreN}</b></button><div class="usec-body">
    <div class="mscore"><div class="mscore-num"><b>${scoreN}</b><span class="dim">/ 100</span></div><div class="mscore-comp"><div><span class="dim">quality</span><b>${pct(c.quality)}</b></div><div><span class="dim">coverage</span><b>${pct(c.coverage)}</b></div><div><span class="dim">efficiency</span><b>${pct(c.efficiency)}</b></div></div><div class="mscore-bars" aria-label="last 7 days">${miniBars || '<span class="dim">—</span>'}</div></div>
    <div class="urow"><div class="u1"><b>Session</b><span class="grow"></span><b class="tk">${totalTok(score.cost.session)}</b></div>${bucket(score.cost.session)}</div>
    <div class="urow"><div class="u1"><b>Subagents</b><span class="grow"></span><b class="tk">${totalTok(score.cost.subagents)}</b></div>${bucket(score.cost.subagents)}</div>
    <div class="urow"><div class="u1"><b>Workers (MiniMax)</b><span class="grow"></span><b class="tk">${workersLine}</b></div>${bucket(score.cost.workers)}</div>
    <div class="urow"><div class="u1"><b>Jev</b><span class="grow"></span><b class="tk">${totalTok(score.cost.jev)}</b></div>${bucket(score.cost.jev)}</div>
    <div class="urow"><div class="u1"><b>Reviewer</b><span class="grow"></span><b class="tk">${totalTok(score.cost.reviewer)}</b></div>${bucket(score.cost.reviewer)}</div>
    <div class="urow"><div class="u1"><b>Judge</b><span class="grow"></span><b class="tk">${totalTok(score.cost.judge)}</b></div>${bucket(score.cost.judge)}</div>
    <div class="urow"><div class="u1"><b>Total today</b><span class="grow"></span><b class="tk">${totalTok(score.cost.total)}</b></div>${bucket(score.cost.total)}</div>
    <div class="urow"><div class="u2" style="white-space:normal;color:var(--fg,inherit)"><b>${planLine}</b></div></div>
    <div class="urow jev"><div class="u1"><b>Jev</b><span class="grow"></span><b class="tk">${pct(consulted.share)} consulted</b></div><div class="u2">consulted ${consulted.count || 0} of ${perf.stops || 0} stops${consulted.ambiguousShare != null ? ` · ${pct(consulted.ambiguousShare)} of ambiguous` : ''} · errors ${pct(jev.errorRate)} · agreement ${pct(jev.agreement)} · p50 ${jev.p50ms != null ? jev.p50ms + 'ms' : '—'}${Number.isFinite(jev.overridden) && jev.overridden ? ` · ${jev.overridden} overridden by forbidden` : ''}</div></div>
    ${(() => { const g = g8Summary(days); if (!g) return ''; const f = (n) => (n == null ? '—' : `${n} %`);
      return `<div class="urow g8"><div class="u1"><b>Autonomy</b><span class="grow"></span><b class="tk">${f(g.autonomyPct)}</b></div><div class="u2">${g.autonomous} of ${g.decisions} stops handled without you (target &ge; 80 %) &middot; regret ${f(g.regretPct)} (${g.regretLabelled} marked wrong, target &le; 5 %) &middot; guess ${f(g.guessPct)} (pause / &ldquo;no, stop&rdquo; heuristic)</div></div>`; })()}
    ${(() => { const o = opusSummary(days); if (!o) return '';
      return `<div class="urow opus"><div class="u1"><b>Opus (${days.length} d)</b><span class="grow"></span><b class="tk">${o.asked} asked</b></div><div class="u2" style="white-space:normal">doubts shown: ${o.doubtStops} stops, ${o.doubtEvents} questions &middot; Opus decided: ${o.answer} answer, ${o.owner} owner, ${o.error} failed${o.floored ? ` &middot; ${o.floored} kept for the owner without asking` : ''}</div></div>`; })()}
    ${bugs ? `<div class="urow bugs"><div class="u1"><b>Bugs (${bugs.days} d)</b><span class="grow"></span><b class="tk">${bugs.filed} filed</b></div><div class="u2">${bugs.fixedByFinder} fixed by the finder &middot; ${bugs.fixedByWorker} by a worker &middot; ${bugs.open} open${bugs.whyMissing ? ` &middot; ${bugs.whyMissing} filed without a reason` : ''}</div></div>` : ''}
    <div class="urow"><div class="u1"><b>Performance</b><span class="grow"></span><b class="tk">${perf.stops || 0} stops</b></div><div class="u2">${perf.stops ? `${perf.resolved || 0} resolved (${pct(perf.resolvedFast != null && perf.stops ? perf.resolvedFast / perf.stops : null)} &le;5min) · ${perf.auto || 0} auto · ${perf.escalated || 0} escalated · median ${perf.medianTtrSec != null ? perf.medianTtrSec + 's' : '—'} · p90 ${perf.p90TtrSec != null ? perf.p90TtrSec + 's' : '—'}${perf.judgeMean != null ? ` · judge mean ${(perf.judgeMean).toFixed(2)}` : ''}${perf.agreement != null ? ` · agreement ${pct(perf.agreement)}` : ''}` : 'no stops today'}</div></div>
  </div></div>`;
}

// Top bar (owner 2026-11-28): every Claude account, not only the one in use. A used-up account says when it is back instead of
// its percentages. The default seat is called "claude", the others by their id. Windows are shown as read; a standby reading can be old.
export const accountName = (a) => (a.id === 'default' ? 'claude' : a.id);
export function claudeAccountChips(accounts, { level, now = Date.now() } = {}) {
  const at = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
  const short = (n) => (n === 'week' ? 'wk' : n === 'month' ? 'mo' : n);
  const chips = (accounts || []).map((a) => {
    const out = !!a.exhausted;
    const back = out && a.reset > now ? at(a.reset) : null;
    const values = out ? `<span class="qi crit">full${back ? `<small class="qback">until ${attr(back)}</small>` : ''}</span>`
      : (a.windows || []).length ? a.windows.map((w) => (w.usedPercent == null ? `<span class="qi na">?<small>${attr(short(w.name))}</small></span>`
        : `<span class="qi ${level(w.usedPercent)}">${Math.round(w.usedPercent)}%<small>${attr(short(w.name))}</small></span>`)).join('')
        : '<span class="qi na">?</span>';
    const title = [a.label, a.active ? 'in use' : 'standby', out ? `full${back ? ` until ${back}` : ''}` : null].filter(Boolean).join(' · ');
    return `<span class="qg qa${a.active ? ' on' : ''}${out ? ' out' : ''}" data-acct="${attr(a.id)}" title="${attr(title)}"><b>${attr(accountName(a))}</b>${values}</span>`;
  }).join('');
  return chips && `<span class="qa-row">${chips}</span>`;
}

// The usage line under the dock input (owner 2026-11-28): context window, the whole conversation's tokens (subagents included), cache.
// u: GET /api/session-usage (session-usage.js). Pure; '' when there is nothing to show. .dux parts are dropped on narrow screens.
export function dockUsageHtml(u) {
  if (!u || !u.total?.tokens) return '';
  const part = (label, value, extra, cls = '') => `<span class="dug${cls}"><b>${label}</b> ${value}${extra ? `<span class="dux"> · ${extra}</span>` : ''}</span>`;
  const c = u.context, parts = [];
  if (c) {
    const used = fmtTok(c.used), window = c.window ? fmtTok(c.window) : '';
    const suffix = window.match(/[kMB]$/)?.[0];
    const ratio = window ? `${suffix && used.endsWith(suffix) ? used.slice(0, -1) : used}/${window}` : used;
    parts.push(part('context', `${ratio}${c.pct != null ? ` · ${c.pct}%` : ''}`, '', c.pct >= 85 ? ' critical' : c.pct >= 70 ? ' high' : ''));
  }
  const sub = u.subagents?.tokens;
  parts.push(part('session', fmtTok(u.total.tokens), sub ? `subagents ${fmtTok(sub)}` : '', ` ${tokenUsageLevel(u.total.tokens)}`));
  parts.push(part('in', fmtTok(u.total.input), ''));
  parts.push(part('out', fmtTok(u.total.output), ''));
  if (u.cachePct != null) parts.push(part('cache', `${u.cachePct}%`, ''));
  return `<span class="du">${parts.join('')}</span>`;
}

// Today, yesterday, this week and last week in tokens, every day cut at the same clock time (the sidebar footer
// and the usage page's Tokens tile, owner 2026-12-10: both must show the same %). -> { today, yesterday, week, lastWeek, sameTime }
export function tokenDays(summary, nowMs) {
  const DAY = 86400000;
  const hours = summary?.perHour && Object.keys(summary.perHour).length ? summary.perHour : null;
  if (hours) {
    // The tailer's hourly buckets: every day is cut at the same clock time, so the partial today is measured against
    // yesterday at the same hour instead of against yesterday's whole day (which reads as a huge drop every morning).
    const now = new Date(nowMs);
    const h = now.getUTCHours();
    const frac = (now.getUTCMinutes() * 60 + now.getUTCSeconds()) / 3600;   // how much of the current hour has passed
    const upTo = (ms, whole = false) => {
      const day = new Date(ms).toISOString().slice(0, 10);
      let t = 0;
      for (let i = 0; i < h; i++) t += Number(hours[`${day}T${String(i).padStart(2, '0')}`]?.total) || 0;
      // the current hour: today's holds only what happened so far, so it counts whole (the footer's "today" is the
      // day-to-date, the same figure the usage page shows); the other days are pro rata, the same share of the hour
      // as today has, so every day is cut at the same clock time
      return t + (Number(hours[`${day}T${String(h).padStart(2, '0')}`]?.total) || 0) * (whole ? 1 : frac);
    };
    const sum = (from, to) => { let t = 0; for (let i = from; i < to; i++) t += upTo(nowMs - i * DAY, i === 0); return Math.round(t); };
    return { today: sum(0, 1), yesterday: sum(1, 2), week: sum(0, 7), lastWeek: sum(7, 14), sameTime: true };
  }
  // An older tailer (no hourly buckets): the day's totals, so today is a partial day against yesterday's whole one.
  const sum = (from, to) => { let t = 0; for (let i = from; i < to; i++) t += Number(summary?.perDay?.[new Date(nowMs - i * DAY).toISOString().slice(0, 10)]?.total) || 0; return t; };
  return { today: sum(0, 1), yesterday: sum(1, 2), week: sum(0, 7), lastWeek: sum(7, 14), sameTime: false };
}
// ---------- shared by the two Usage views (the page, usage-view.js, and the classic sheet in app.js) ----------
// The flat subscriptions behind the API-equivalent numbers, so a cost can be read against what it is actually paid for.
export const SUBSCRIPTION = { manager: 'pay per call (Jev, AI reviewer)', claude: 'Claude Max 200 EUR/month', codex: 'ChatGPT Plus 20 EUR/month', minimax: 'MiniMax 40 EUR/month', opencode: 'OpenCode Go 20 EUR/month' };
export const OTHER_C = '#8a8d96';
export const OTHERS = '\u0000others';
export const lastDays = (n, now = Date.now()) => Array.from({ length: n }, (_, i) => dayOf(now - (n - 1 - i) * DAY_MS));
// the last n UTC hours, oldest first, as the tailer's perHourModel keys ('YYYY-MM-DDTHH')
export const lastHours = (n, now = Date.now()) => Array.from({ length: n }, (_, i) => new Date(now - (n - 1 - i) * 3600000).toISOString().slice(0, 13));
// agent of a model name (perModel is global, but every model belongs to exactly one agent)
export const modelAgent = (m) => (/^claude/i.test(m) ? 'claude' : /^gpt|codex|^o\d/i.test(m) ? 'codex' : /minimax|^m\d/i.test(m) ? 'minimax' : 'other');
export const byTok = (x, y) => ((y.total ?? y.tokens ?? 0) - (x.total ?? x.tokens ?? 0));
// ioOnly leaves the two cache figures out (the classic sheet's "in/out only" toggle)
export const tokLine = (e, ioOnly = false) => `<span class="ut">in ${fmtTok(e.input ?? e.in)} &middot; out ${fmtTok(e.output ?? e.out)}${ioOnly ? '' : ` &middot; cache r ${fmtTok(e.cache_read ?? e.cr)} &middot; cache w ${fmtTok(e.cache_creation ?? e.cw)}`}</span>`;
// The summed cost, or null when every row is unpriced (never $0 for a plan with no list price).
export const sumCost = (rows) => (rows?.length && rows.every((r) => r.cost == null) ? null : (rows || []).reduce((s, r) => s + (r.cost || 0), 0));
// group session rows by one key, summing tokens and cost
export function groupRows(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const g = m.get(r[key]) || { name: r[key], list: [] };
    g.list.push(r);
    m.set(r[key], g);
  }
  return [...m.values()].map((g) => ({
    name: g.name,
    cost: sumCost(g.list),
    unpriced: g.list.reduce((s, r) => s + num(r.unpriced), 0),
    est: g.list.reduce((s, r) => s + num(r.est), 0),
    total: g.list.reduce((s, r) => s + r.tokens, 0),
    input: g.list.reduce((s, r) => s + r.in, 0),
    output: g.list.reduce((s, r) => s + r.out, 0),
    cache_read: g.list.reduce((s, r) => s + r.cr, 0),
    cache_creation: g.list.reduce((s, r) => s + r.cw, 0),
    turns: g.list.reduce((s, r) => s + num(r.turns), 0),
    models: [...new Set(g.list.flatMap((r) => r.models || []))],
  })).sort((x, y) => ((y.cost ?? -1) - (x.cost ?? -1)) || byTok(x, y));
}
// day -> key -> {total, cost}, for the chosen split. perDayModel is tailer-owned; project/agent come from the session rows.
// The provider split is the model split rolled up by provider (owner 2026-12-03: volume and speed per provider/model).
export function dimData(u, dim, rows) {
  if (dim === 'model') return u.perDayModel || null;
  if (dim === 'provider') {
    const src = u.perDayModel || null;
    if (!src) return null;
    const out = {};
    for (const [d, models] of Object.entries(src)) {
      for (const [m, e] of Object.entries(models || {})) {
        const v = ((out[d] ||= {})[providerOfModel(m)] ||= { total: 0, cost: 0 });
        v.total += num(e.total);
        v.cost += num(e.cost);
      }
    }
    return out;
  }
  const out = {};
  for (const r of rows || []) {
    const key = dim === 'project' ? r.project : r.agent;
    for (const [d, v] of Object.entries(r.days || {})) {
      const e = ((out[d] ||= {})[key] ||= { total: 0, cost: 0 });
      e.total += num(v.total);
      e.cost += num(v.cost);
    }
  }
  return out;
}
// the next round chart maximum above v
export const niceMax = (v) => {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
};
export function sparkSvg(vals, color, { w = 120, h = 30, stroke = '1.8' } = {}) {
  const max = Math.max(...vals, 0) || 1;
  const pts = vals.map((v, i) => `${(i / Math.max(1, vals.length - 1)) * w},${h - 2 - (v / max) * (h - 4)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/></svg>`;
}
// Trending rows: tokens per model over the given buckets (hours or days), biggest first; a model with no tokens in
// the window is left out. `src` is perHourModel (key -> model -> tokens) or perDayModel (key -> model -> {total}).
export function modelTrend(src, keys) {
  const models = new Set();
  for (const k of keys) for (const m of Object.keys(src[k] || {})) models.add(m);
  const val = (x) => num(typeof x === 'number' ? x : x?.total);
  return [...models].map((m) => {
    const series = keys.map((k) => val((src[k] || {})[m]));
    // cur/prev/delta: the second half against the first (the classic sheet's "last 7 days vs the 7 before")
    const h = series.length >> 1, sum = (a) => a.reduce((s, v) => s + v, 0), cur = sum(series.slice(h)), prev = sum(series.slice(0, h));
    return { m, agent: modelAgent(m), series, total: cur + prev, cur, prev, delta: prev > 0 ? ((cur - prev) / prev) * 100 : null };
  }).filter((r) => r.total > 0).sort((x, y) => y.total - x.total);
}
