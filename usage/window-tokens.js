// Tokens burned inside each subscription window (owner 2026-12-04: "when I see full on codex I want to see how much
// I burnt to reach it"). The providers publish a share only (Codex app-server, Claude's status line, OpenCode's usage
// endpoint, MiniMax's remains): none of them exposes the plan's token cap, so nothing here invents one. It sums the
// usage ledger rows that belong to a plan and fall inside the window the provider itself reports
// ([reset - window length, reset]); the percentage next to it stays the provider's own measure of the limit.
//
// Each window carries the measures that can be compared with that share: the calls (MiniMax counts calls, not
// tokens), and the tokens split into fresh work (input + output) and cache (read or written). A plan that counts its
// limit in money (OpenCode Go) has no token measure at all, so the sheet says that instead of showing one.
//
// Which plan a row burned: the model decides (a Claude Code session can drive a gpt, MiniMax or OpenCode model), and
// the agent is the fallback when the model says nothing. OpenCode ids resolve through opencode-config.js, the one
// place that knows the Go plan from the free tier. Claude rows are split per account through the session -> account
// history (usage/waste.js seatAt), the same map the waste report uses.
import { promises as fsp } from 'node:fs';
import { resolveOpencodeModel } from '../opencode-config.js';
import { seatAt } from './waste.js';

const DAY_MS = 86400000;
// Window length by name: the providers report a reset time, not a start. Codex also sends the duration in minutes,
// which wins when it is there (a plan could add another window); MiniMax's named windows match the 5 h / week shape.
export const SPAN_MS = { '5h': 5 * 3600000, week: 7 * DAY_MS, month: 30 * DAY_MS };

// The fresh work of a call: what the model read and wrote this time, without the context it got back from the cache.
export const freshTokensOf = (r) => {
  const u = r?.usage || {};
  return (u.input || 0) + (u.output || 0);
};
// The reuse of a call: the context read from the cache and the context written into it. The plans count these very
// differently from the fresh tokens, so a total that mixes them says little about what the limit is measuring.
export const cacheTokensOf = (r) => {
  const u = r?.usage || {};
  return (u.cache_read || 0) + (u.cache_write_5m || 0) + (u.cache_write_1h || 0);
};
export const tokensOf = (r) => freshTokensOf(r) + cacheTokensOf(r);

// The window a reading describes, in ms: { from, to }. null when there is no usable reset (unlimited, expired, or a
// name we have no length for). An expired window reads as "reset": its usage is no longer the current one.
export function windowSpan(w) {
  if (!w || w.unlimited || w.expired || !Number.isFinite(w.resetsAt)) return null;
  const dur = Number.isFinite(w.minutes) && w.minutes > 0 ? w.minutes * 60000 : SPAN_MS[w.name];
  if (!dur) return null;
  const to = w.resetsAt * 1000;
  return { from: to - dur, to };
}

// The subscription a row's tokens came from: 'claude' | 'codex' | 'minimax' | 'opencode' | null (not a plan, e.g.
// OpenRouter's pay-per-token models or the AI manager's own calls). The model wins over the CLI: a Claude Code
// session on a gpt model burns the OpenAI plan, not the Anthropic one.
export function planOfRow(r) {
  if (r?.agent === 'manager') return null;   // the AI manager's own reviewer calls are not a session on a plan
  const model = String(r?.model || '');
  const oc = resolveOpencodeModel(model);
  if (oc) return oc.startsWith('opencode-go/') ? 'opencode' : null;   // the free tier is not the Go plan
  if (/^claude-/i.test(model)) return 'claude';
  if (/^(gpt-|codex-|o[1-9](?:$|[-.]))/i.test(model)) return 'codex';
  if (/minimax/i.test(model) || /^m[34](?:$|[-.])/i.test(model)) return 'minimax';
  if (r?.agent === 'codex') return 'codex';
  if (r?.agent === 'minimax') return 'minimax';
  return null;
}

// A fresh output entry for one plan: every window it reports, at 0, with the span it covers.
function seeded(plan, now, floor, retentionDays) {
  const seedWindows = (windows) => Object.fromEntries((windows || []).flatMap((w) => {
    const span = windowSpan(w);
    // since: where the count really starts -- the window's own start, or the ledger's retention edge when the window
    // opened before it (then the sum covers less than the whole window, and the sheet says so).
    return span ? [[w.name, { tokens: 0, fresh: 0, cache: 0, calls: 0, since: Math.max(span.from, floor), ...(span.from < floor ? { partial: true, retentionDays } : {}) }]] : [];
  }));
  if (plan.accounts?.length) {
    return { accounts: Object.fromEntries(plan.accounts.map((a) => [a.id, { windows: seedWindows(a.windows) }])) };
  }
  return { windows: seedWindows(plan.windows) };
}

// records: usage ledger rows; plans: the quota poll's snapshot ({plan, windows, accounts?}); accountMap: session ->
// [{account, at, exact?}]. -> { at, plans: { codex: { windows: {...} }, claude: { accounts: { id: { windows } } } } }.
// Each window entry: { tokens, fresh, cache, calls, since, partial?, approx?, approxTokens?, unattributed? }.
//   partial      the window opened before the ledger's retained range (backfillDays): the sum is a floor.
//   approx       a seat switched inside the window, so the split between the seats is not exact; approxTokens is how
//                much of this window may sit on the neighbouring seat.
//   unattributed rows in the window that could not be attributed to a seat at all: every seat's sum is a floor.
export function windowTokenSums(records, plans, accountMap = {}, { now = Date.now(), backfillDays = 14 } = {}) {
  const floor = now - backfillDays * DAY_MS;
  const byPlan = new Map((plans || []).filter((p) => p?.plan).map((p) => [p.plan, p]));
  const out = { at: now, plans: {} };
  const spansOf = new Map();   // plan -> [{ name, span }] (or per account)
  for (const [id, p] of byPlan) {
    out.plans[id] = seeded(p, now, floor, backfillDays);
    spansOf.set(id, p.accounts?.length
      ? new Map(p.accounts.map((a) => [a.id, (a.windows || []).flatMap((w) => { const s = windowSpan(w); return s ? [{ name: w.name, span: s }] : []; })]))
      : (p.windows || []).flatMap((w) => { const s = windowSpan(w); return s ? [{ name: w.name, span: s }] : []; }));
  }
  for (const r of records || []) {
    if (!Number.isFinite(r?.ts)) continue;
    const planId = planOfRow(r);
    const plan = planId && byPlan.get(planId);
    if (!plan) continue;
    const fresh = freshTokensOf(r), cache = cacheTokensOf(r);
    const tok = fresh + cache;
    if (!tok) continue;
    if (plan.accounts?.length) {
      const seat = seatAt(accountMap, r.session, r.ts);
      if (!seat.account) {
        // No seat to count it on: every window that holds the row is a floor, since the tokens belong to one of them.
        for (const [id, spans] of spansOf.get(planId)) for (const { name, span } of spans) {
          if (r.ts > span.from && r.ts <= span.to) {
            const e = out.plans[planId].accounts[id]?.windows?.[name];
            if (e) e.unattributed = (e.unattributed || 0) + tok;
          }
        }
        continue;
      }
      const bucket = out.plans[planId].accounts?.[seat.account]?.windows;
      const spans = spansOf.get(planId).get(seat.account);
      if (!bucket || !spans) continue;
      for (const { name, span } of spans) if (r.ts > span.from && r.ts <= span.to) {
        const e = bucket[name];
        e.tokens += tok; e.fresh += fresh; e.cache += cache; e.calls++;
        if (seat.uncertain) { e.approx = true; e.approxTokens = (e.approxTokens || 0) + tok; }
      }
    } else {
      const bucket = out.plans[planId].windows;
      const spans = spansOf.get(planId);
      if (!bucket || !spans) continue;
      for (const { name, span } of spans) if (r.ts > span.from && r.ts <= span.to) {
        const e = bucket[name];
        e.tokens += tok; e.fresh += fresh; e.cache += cache; e.calls++;
      }
    }
  }
  return out;
}

// The quota poll's snapshot of the windows, or null (never written yet / half-written / a foreign shape).
export async function readQuotaPlans(file, fs = fsp) {
  if (!file) return null;
  try {
    const j = JSON.parse(await fs.readFile(file, 'utf8'));
    return Array.isArray(j?.plans) ? j.plans : null;
  } catch { return null; }
}
