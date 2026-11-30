// Reads the decision records for session-decisions.js and keeps the merged list for a few seconds: together they are tens of MB.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { allDecisions, pickDecisions } from './session-decisions.js';
import { decidedItems } from './decided.js';

export async function readJsonLines(file) {
  let text = '';
  try { text = await readFile(file, 'utf8'); } catch { return []; }   // no record of that kind yet
  const out = [];
  for (const line of text.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch { /* one bad line never hides the others */ } }
  return out;
}

export function createDecisionStore({ stateDir, stallRecs, readJournal, ttlMs = 20000, now = Date.now }) {
  let at = -Infinity, job = null;
  async function load() {
    const [actions, asks, ledger, finals, recs, journal] = await Promise.all([
      ...['manager-actions', 'manager-asks', 'suggestions', 'accepted-final'].map((f) => readJsonLines(join(stateDir, `${f}.jsonl`))),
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
