// The NEEDS YOU headline counts sessions and manager questions only; the parked suggestions must not add 1 (owner 2026-11-28:
// "needs you shows 1 when should show 0"). Since 2026-11-29 they have their own Suggestions tile.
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
  assert.doesNotMatch(app, /needsModel\(\{[\s\S]{0,400}mgrAsks, parked/);   // not passed to the Needs you tile
  assert.match(app, /suggestionsModel\(namedItems\(state\.parked\)/);   // the Suggestions tile has them
});

test('suggestions alone leave Needs you idle (hidden) and fill the Suggestions tile', async () => {
  const { needsModel, suggestionsModel } = await import('../public/status-tiles.js');
  const m = needsModel({ parked: [{ session: 's', n: 1 }] });
  assert.deepEqual([m.count, m.idle], [0, true]);
  const g = suggestionsModel([{ session: 's', n: 1, text: 't' }]);
  assert.deepEqual([g.count, g.idle], [1, false]);
});
