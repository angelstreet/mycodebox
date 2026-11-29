// The scorecard takes stalls.jsonl from the server's shared append-only reader (codebox load 2026-11-29): its window filter must keep
// exactly the records the streamed read with `since` keeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonl, sinceFilter, loadScorecardDays } from '../scorecard.js';
import { parseJsonl } from '../manager-wakes.js';
import { tmp } from './helpers-tmp.js';

test('sinceFilter keeps what readJsonl({since}) keeps, and the scorecard is the same with the shared reader', async () => {
  const dir = tmp('sc-stalls-');
  const now = Date.now(), since = now - 3 * 86400000;
  const recs = [
    { type: 'stall', id: 'old', at: new Date(now - 9 * 86400000).toISOString() },
    { type: 'stall', id: 'new', at: new Date(now - 3600000).toISOString(), session: 's1' },
    { type: 'outcome', id: 'new', at: new Date(now - 60000).toISOString(), outcome: 'sent' },
    { type: 'send', ts: now - 10 * 86400000, at: new Date(now).toISOString() },
    { type: 'send', ts: now - 1000 },
    { type: 'label', id: 'x' },
  ];
  writeFileSync(join(dir, 'stalls.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\nnot json\n');
  const streamed = await readJsonl(join(dir, 'stalls.jsonl'), { silent: true, since });
  assert.deepEqual(sinceFilter(parseJsonl(recs.map((r) => JSON.stringify(r)).join('\n')), since), streamed);
  const env = { GHOSTY_STATE_DIR: dir };
  const shared = async () => parseJsonl(recs.map((r) => JSON.stringify(r)).join('\n'));
  const a = await loadScorecardDays({ days: 2, env }), b = await loadScorecardDays({ days: 2, env, stalls: shared });
  const clockFree = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'planWeek' || k === 'generatedAt' ? 0 : v)));   // the rolling plan week moves with the clock
  assert.deepEqual(clockFree(b), clockFree(a));
});
