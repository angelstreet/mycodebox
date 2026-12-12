// The left list shows the session's age, the same number the single card's header shows (owner 2026-12-03: the list
// showed "14s" where the card said "27m"), and the working turn's timer no longer restarts on every flicker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fmtAge, fmtAgeShort } from '../public/state.js';
import { nextWorkingSince, WORKING_GAP_MS } from '../pane-state.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the list reads the age in the same words as the card header, up to an hour', () => {
  assert.equal(fmtAgeShort(40), fmtAge(40));
  assert.equal(fmtAgeShort(12 * 60 + 5), fmtAge(12 * 60 + 5));
  assert.equal(fmtAgeShort(40), '40s');
  assert.equal(fmtAgeShort(27 * 60), '27m');
});

test('the list keeps the age short enough for its narrow column', () => {
  assert.equal(fmtAgeShort(3 * 3600 + 5 * 60), '3h05');
  assert.equal(fmtAgeShort(2 * 86400 + 4 * 3600), '2d04h');
  for (const sec of [40, 27 * 60, 3 * 3600 + 5 * 60, 2 * 86400 + 4 * 3600]) {
    assert.ok(fmtAgeShort(sec).length <= 5, `${fmtAgeShort(sec)} fits the column`);
  }
});

test('the list cell is the age, not the state timer', () => {
  // the cell is filled by syncAgeCell, which reads openedAt (the session's first open)
  assert.match(app, /function syncAgeCell\(el, name\) \{[\s\S]*?openedAt/);
  assert.match(app, /const at = \(state\.status\[name\] \|\| \{\}\)\.openedAt;\s*\n\s*return at \? fmtAgeShort\(\(Date\.now\(\) - at\) \/ 1000\) : badgeText\(name\);/);
  // the row and the tick both use it, and neither reads the state's own timer for the cell
  assert.match(app, /syncAgeCell\(li\.querySelector\('\.sst'\), n\)/);
  assert.match(app, /syncAgeCell\(st, li\.dataset\.session\)/);
  assert.doesNotMatch(app, /querySelector\('\.sst'\)\.textContent = badgeText\(/);
  // the state's own time moves into the row's tooltip
  assert.match(app, /function sessionAgeTip\(name\)/);
});

test('the working timer survives a flicker and ends with the turn', () => {
  const now = 1_000_000;
  const start = now - 27 * 60 * 1000;   // the turn started 27 minutes ago
  // the pane goes quiet for a few seconds: the same turn, the timer keeps its start
  let since = nextWorkingSince({ state: 'working', now, workingSince: start, lastWorkAt: now });
  assert.equal(since, start);
  since = nextWorkingSince({ state: 'done', now: now + 5000, workingSince: since, lastWorkAt: now });
  assert.equal(since, start, 'a short quiet gap is the same turn');
  since = nextWorkingSince({ state: 'working', now: now + 6000, workingSince: since, lastWorkAt: now + 5000 });
  assert.equal(since, start, 'and the work goes on from the same start');
});

test('a quiet gap longer than the window ends the turn, the next one starts its own', () => {
  const now = 2_000_000;
  const start = now - 60_000;
  const after = nextWorkingSince({ state: 'done', now: now + WORKING_GAP_MS + 1000, workingSince: start, lastWorkAt: now });
  assert.equal(after, null, 'the turn is over');
  // a turn with no start yet starts now
  assert.equal(nextWorkingSince({ state: 'working', now, workingSince: null, lastWorkAt: 0 }), now);
});
