// Reads the decision records for session-decisions.js and keeps the merged list for a few seconds: together they are tens of MB.
import { join } from 'node:path';
import { allDecisions, pickDecisions } from './session-decisions.js';
import { decidedItems } from './decided.js';
import { createJsonlAppendReader } from './json-file-cache.js';

export function createDecisionStore({ stateDir, stallRecs, readJournal, ttlMs = 20000, now = Date.now }) {
  let at = -Infinity, job = null;
  // the records only grow: each load reads what was appended since the last one (the rows are shared, nothing here changes them)
  const records = ['manager-actions', 'manager-asks', 'suggestions', 'accepted-final'].map((f) => createJsonlAppendReader(join(stateDir, `${f}.jsonl`)));
  async function load() {
    const [actions, asks, ledger, finals, recs, journal] = await Promise.all([
      ...records.map((r) => r.read().catch(() => [])),
      stallRecs().catch(() => []), readJournal(),
    ]);
    return allDecisions({ actions, asks, ledger, finals, decided: decidedItems({ recs, journal }), journal });
  }
  async function get(opts) {
    if (!job || now() - at > ttlMs) { at = now(); job = load(); job.catch(() => { job = null; }); }
    return pickDecisions(await job, opts);
  }
  return { get };
}
