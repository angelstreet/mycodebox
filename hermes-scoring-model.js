// The deterministic scoring model: stored state + the live view (buildScoringView) -> the payloads of one run. Pure.
import { isoWeekOf, weekKey, dayKey, monthKey } from './bot-scoring.js';
import { HERMES_SOURCE, SCORED_BOTS, USAGE, AUTONOMY, ALIGNMENT, DELIVERY, PULSE_OK_FROM, PILLARS } from './hermes-scoring-constants.js';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clamp = (v, max) => Math.max(0, Math.min(max, v));
const total = (s) => (PILLARS.every((k) => num(s?.[k]) != null) ? PILLARS.reduce((a, k) => a + s[k], 0) : null);

// The latest stored weekly value of `key` before `week` (week keys YYYY-Www sort as text).
function previousWeekly(state, bot, week, key) {
  const weeks = Object.keys(state.weekly).filter((w) => w < week).sort().reverse();
  for (const w of weeks) {
    const v = num(state.weekly[w]?.[bot]?.[key]);
    if (v != null) return v;
  }
  return null;
}

// Delivery is carried: base (the last value Hermes did not compute) minus 1 per user bug session not yet in that base.
// The base is kept in the Hermes snapshot, so a re-run never subtracts the same bug twice.
function deliveryOf(state, bot, week, userBugs) {
  const cur = state.weekly[week]?.[bot];
  let base = null;
  if (cur?.source === HERMES_SOURCE && cur.deliveryBase) base = cur.deliveryBase;
  else if (num(cur?.delivery) != null) base = { delivery: cur.delivery, userBugs: num(cur.userBugs) ?? userBugs };
  else {
    const delivery = previousWeekly(state, bot, week, 'delivery');
    if (delivery != null) base = { delivery, userBugs: 0 };
  }
  if (!base) return { delivery: null, deliveryBase: null };
  const penalty = Math.max(0, userBugs - base.userBugs) * DELIVERY.penaltyPerUserBug;
  return { delivery: clamp(base.delivery - penalty, DELIVERY.max), deliveryBase: base };
}

function usageOf(state, bot, week, fill) {
  if (fill != null) return clamp(Math.round(USAGE.base + (USAGE.span * fill) / 100), USAGE.max);
  return num(state.weekly[week]?.[bot]?.usage) ?? previousWeekly(state, bot, week, 'usage');   // no quota reading: carried
}

const autonomyOf = (archivedPct) => (archivedPct == null ? AUTONOMY.unknown : Math.round(AUTONOMY.base + (AUTONOMY.span * archivedPct) / 100));

function alignmentOf(state, bot, now) {
  const from = now - ALIGNMENT.windowDays * 86400000;
  const mine = state.alignment.filter((e) => e?.bot === bot && Date.parse(e.at) >= from && Date.parse(e.at) <= now);
  const approved = mine.filter((e) => e.decision === 'approved').length;
  const decided = approved + mine.filter((e) => e.decision === 'refused').length;
  return decided ? Math.round((ALIGNMENT.max * approved) / decided) : ALIGNMENT.neutral;
}

// The 4 slots of the UTC calendar month (the key the page reads): its last 4 ISO weeks, by Thursday.
export function monthWeeks(now) {
  const month = monthKey(now);
  const [y, m] = month.split('-').map(Number);
  const weeks = [];
  for (let day = 1; day <= new Date(Date.UTC(y, m, 0)).getUTCDate(); day++) {
    const t = Date.UTC(y, m - 1, day);
    if (new Date(t).getUTCDay() !== 4) continue;
    const { year, week } = isoWeekOf(new Date(t));
    weeks.push(`${year}-W${String(week).padStart(2, '0')}`);
  }
  return { month, weeks: weeks.slice(-4) };
}

// The current week's slot. A week outside the slots (first or last days of a month) takes the nearest end slot.
function slotOf(slots, week) {
  const i = slots.indexOf(week);
  if (i >= 0) return i;
  return week < slots[0] ? 0 : slots.length - 1;
}

export function computeScores({ state, view, now }) {
  const date = dayKey(now), week = weekKey(now);
  const { month, weeks: slots } = monthWeeks(now);
  const fill = num(view.kpis?.quotaFillPct);
  const out = { date, week, month, daily: {}, weekly: {}, monthly: {} };

  for (const bot of SCORED_BOTS) {
    const live = view.bots.find((b) => b.id === bot).live;
    const userBugs = live.userBugSessions.week;
    const archivedPct = live.archived.week.pct;
    const { delivery, deliveryBase } = deliveryOf(state, bot, week, userBugs);
    const pillars = { delivery, usage: usageOf(state, bot, week, fill), autonomy: autonomyOf(archivedPct), alignment: alignmentOf(state, bot, now) };
    const score = total(pillars);
    const prevWeek = Object.keys(state.weekly).filter((w) => w < week && total(state.weekly[w]?.[bot]) != null).sort().pop();
    const known = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

    out.weekly[bot] = known({
      ...pillars, deliveryBase,
      delta: score != null && prevWeek ? score - total(state.weekly[prevWeek][bot]) : null,
      goals: live.sessions.week, userBugs, quota: fill, archivedPct,
    });
    out.daily[bot] = known({
      score, pulse: score == null ? null : score >= PULSE_OK_FROM ? 'ok' : 'watch',
      goals: live.sessions.today, userBugs: live.userBugSessions.today, quota: fill, archivedPct: live.archived.today.pct,
    });

    const kept = state.monthly[month]?.[bot]?.weeks;
    const current = slotOf(slots, week);
    const values = slots.map((w, i) => (i === current ? score : num(kept?.[i]) ?? total(state.weekly[w]?.[bot])));
    if (values.some((v) => v != null)) out.monthly[bot] = { weeks: values };
  }
  return out;
}
