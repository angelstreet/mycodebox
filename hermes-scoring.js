// Action: one Hermes scoring run. Reads and writes through the bot-scoring store; a dry run writes nothing.
// A run replaces its period's values, so running it again never appends or grows the file.
import { computeScores } from './hermes-scoring-model.js';
import { dayKey } from './bot-scoring.js';
import { HERMES_SOURCE, SCORED_BOTS } from './hermes-scoring-constants.js';

function apply(state, result, computedAt) {
  const stamp = { source: HERMES_SOURCE, computedAt };
  for (const kind of ['daily', 'weekly', 'monthly']) {
    const period = kind === 'daily' ? result.date : kind === 'weekly' ? result.week : result.month;
    for (const [bot, values] of Object.entries(result[kind])) {
      const bucket = (state[kind][period] ||= {});
      bucket[bot] = { ...bucket[bot], ...values, ...stamp };   // fields Hermes does not compute (perTask, overrides, ...) stay
    }
  }
}

// What is stored now for the periods of a run: a dry run returns it beside the computed values, for comparison.
function storedFor(state, result) {
  const pick = (kind, period) => Object.fromEntries(SCORED_BOTS.filter((b) => state[kind][period]?.[b]).map((b) => [b, state[kind][period][b]]));
  return { daily: pick('daily', result.date), weekly: pick('weekly', result.week), monthly: pick('monthly', result.month) };
}

// view: async (state, now) => buildScoringView(...) over the server's live data
export function createHermesScoring({ store, view, now = () => Date.now() }) {
  return {
    async run({ dryRun = false } = {}) {
      const at = now();
      const computedAt = new Date(at).toISOString();
      if (dryRun) {
        const state = await store.get();
        const result = computeScores({ state, view: await view(state, at), now: at });
        return { dryRun, source: HERMES_SOURCE, computedAt, ...result, stored: storedFor(state, result) };
      }
      const result = await store.update(async (state) => {
        const computed = computeScores({ state, view: await view(state, at), now: at });
        apply(state, computed, computedAt);
        return computed;
      });
      return { dryRun, source: HERMES_SOURCE, computedAt, ...result };
    },
    async hasToday() {
      const today = (await store.get()).daily[dayKey(now())] || {};
      return Object.values(today).some((s) => s?.source === HERMES_SOURCE);
    },
  };
}
