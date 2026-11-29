// `--why-not-fixed fixing-now`: a bug number for a fix made on the spot. Held for its filer only while that session is live and for
// FIXING_NOW_MS at most; then it is handled like any filed bug.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFoundBugs, sendBackOf, sweepGroups, followUpLapsed, FIXING_NOW_MS } from '../found-bugs.js';
import { skipReason, cannotStart, FILER_FIXING } from '../scripts/bug-drain-tick.js';
import { tmp } from './helpers-tmp.js';

const T0 = Date.parse('2026-01-01T00:00:00Z'), H = 3600e3;
const bug = (over = {}) => ({ id: 'bug-1', title: 'a card shows the wrong count', why: 'fixing-now', session: 'filer', at: new Date(T0).toISOString(), repro: 'open the page and read the card', error: 'count is 2, wants 1', reason: 'fixing it now', blocking: false, ...over });
const skip = (b, now, live = ['filer']) => skipReason(b, { live: new Set(live), now });

test('the report is accepted with its own reason and no --tried; other reasons still need it', async () => {
  const store = createFoundBugs({ stateDir: tmp('fn-'), proof: async () => '' });
  const base = { title: 'x broke', session: 'filer', reason: 'fixing it now', checkedMain: 'abc1234', error: 'boom at x' };
  const a = await store.add({ ...base, why: 'fixing-now' });
  assert.equal(a.ok, true, a.error); assert.equal(a.bug.why, 'fixing-now');
  const b = await store.add({ ...base, title: 'y broke', why: 'other-area' });
  assert.match(b.error, /--tried/);
});

test('while the filer is live and in time: no follow-up, no sweep, no drain worker, also when blocking', () => {
  for (const b of [bug(), bug({ blocking: true })]) {
    assert.equal(sendBackOf(b, { now: T0 }), false);
    assert.equal(skip(b, T0), FILER_FIXING);
    assert.equal(skip(b, T0 + FIXING_NOW_MS - 1000), FILER_FIXING);
  }
  assert.deepEqual(sweepGroups([bug({ at: new Date().toISOString() })], ['filer']), []);
  assert.deepEqual(cannotStart({ considered: [bug({ blocking: true })], p: { start: [], skipped: [{ id: 'bug-1', why: FILER_FIXING }] }, startedIds: new Set() }), []);
});

test('the filer session ended: the drain takes it at once, even with the filer\'s own claim still running', () => {
  const claim = { by: 'filer', at: new Date(T0).toISOString(), until: new Date(T0 + 2 * H).toISOString() };
  assert.equal(skip(bug(), T0 + 60e3, []), '');
  assert.equal(skip(bug({ claim }), T0 + 60e3, []), '');
  assert.equal(skip(bug({ claim: { ...claim, by: 'someone' } }), T0 + 60e3, []), 'claimed by someone');
  assert.equal(skip(bug({ why: 'other-area', claim }), T0 + 60e3, []), 'claimed by filer');   // other reasons keep their claim
});

test('a Mac filer cannot be seen as live: its claim holds the bug until the limit, without one the drain handles it as usual', () => {
  const session = 'work@mac-laptop', claim = (at) => ({ by: session, at: new Date(at).toISOString(), until: new Date(at + 2 * H).toISOString() });
  assert.equal(skip(bug({ session, claim: claim(T0) }), T0 + 60e3, []), `claimed by ${session}`);
  assert.equal(skip(bug({ session, claim: claim(T0 + FIXING_NOW_MS) }), T0 + FIXING_NOW_MS + 60e3, []), '');
  assert.equal(skip(bug({ session }), T0 + 60e3, []), '');
});

test('still open after the limit with a live filer: normal handling again (drain, sweep, one follow-up)', async () => {
  const later = T0 + FIXING_NOW_MS + 1000;
  const claim = { by: 'filer', at: new Date(later - 60e3).toISOString(), until: new Date(later + 2 * H).toISOString() };
  assert.equal(skip(bug(), later), '');
  assert.equal(skip(bug({ claim }), later), '');
  assert.equal(sendBackOf(bug(), { now: later }), true);
  assert.equal(sweepGroups([bug()], ['filer']).length, 1);   // T0 is long past by the real clock

  let t = T0;
  const store = createFoundBugs({ stateDir: tmp('fn-'), now: () => t }), told = [];
  const open = (await store.add({ title: 'still open', session: 'filer', why: 'fixing-now', reason: 'r', repro: 'steps' })).bug;
  const done = (await store.add({ title: 'already fixed', session: 'filer', why: 'fixing-now', reason: 'r', repro: 'steps' })).bug;
  await store.resolve(done.id, { commit: 'abc1234' });
  const run = (live) => followUpLapsed(store, { live, wake: (w) => told.push(w), now: t });
  assert.deepEqual(await run(['filer']), []);
  t = later;
  assert.deepEqual(await run([]), []);   // an ended session gets nothing: the drain has the bug
  assert.deepEqual(await run(['filer']), [open.id]);
  assert.match(told[0].text, new RegExp(`${open.id} was filed as a fix you were making on the spot and is still open after 4 h`));
  assert.deepEqual(await run(['filer']), []);   // once
  assert.equal(told.length, 1);
});
