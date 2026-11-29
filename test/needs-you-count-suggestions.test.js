// The NEEDS YOU headline counts sessions and manager questions only; the parked-suggestions chip is quiet (owner 2026-11-27) and
// must not add 1 (owner 2026-11-28: "needs you shows 1 when should show 0").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'), 'utf8');

test('renderAttention total does not count the suggestions chip', () => {
  const m = app.match(/const total = ([^;\n]+);/g).find((l) => l.includes('mgrAsks'));
  assert.ok(m, 'total line found');
  assert.doesNotMatch(m, /parked/);
  assert.match(app, /needsModel\(\{[\s\S]{0,400}mgrAsks, parked,/);   // the suggestions are still a row in the Needs you tile (status-tiles.js)
});

test('a count of 0 with suggestions keeps the Needs you tile active (quiet), not idle (desktop)', async () => {
  const { needsModel } = await import('../public/status-tiles.js');
  const m = needsModel({ parked: [{ session: 's', n: 1 }] });
  assert.deepEqual([m.count, m.idle, m.quiet], [0, false, true]);
});
