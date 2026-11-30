import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leftoversOf, pushableItems, createLeftovers, IDLE_MS } from '../done-leftovers.js';

const REVISE = `Shipped the reviser to main and deployed.

Left to do:
- wire the retry counter into the status page
- add the doc line to REFERENCE.md
- owner: buy the extra seat for the account

STATUS: done — ft-revise merged; open: retry counter; docs line`;

test('leftoversOf: ft-revise style closing text yields the list, split into actionable and owner-only', () => {
  const r = leftoversOf(REVISE);
  assert.ok(r.items.includes('wire the retry counter into the status page'));
  assert.ok(r.items.includes('retry counter'));
  assert.deepEqual(r.ownerOnly, ['owner: buy the extra seat for the account']);
  assert.equal(r.actionable.length, r.items.length - 1);
});

test('leftoversOf: a clean STATUS: done and non-done statuses are not leftovers', () => {
  assert.equal(leftoversOf('all merged\nSTATUS: done — branch x merged and deployed'), null);
  assert.equal(leftoversOf('Left to do:\n- a thing\nSTATUS: blocked — x'), null);
  assert.equal(leftoversOf('STATUS: done — open: none'), null);
  assert.equal(leftoversOf('The remaining time is short.\nSTATUS: done'), null);
  assert.equal(leftoversOf(''), null);
});

test('pushableItems: a done whose open items are all owner-only is not pushed', () => {
  assert.equal(pushableItems('STATUS: done — open: owner: replug the capture card; owner: pay the invoice'), null);
  assert.equal(pushableItems('STATUS: done — open: credentials for the vendor account'), null);
  assert.deepEqual(pushableItems('STATUS: done — open: write the test; owner: press the reset button'), ['write the test']);
});

test('leftoversOf: Remaining header with inline text', () => {
  assert.deepEqual(leftoversOf('Remaining: add a test; update docs\nSTATUS: done').items, ['add a test', 'update docs']);
});

function harness(rows, over = {}) {
  let t = 1e9; const events = [];
  const w = createLeftovers({ listIdle: async () => rows, record: async (e) => { events.push(e); }, now: () => t, log: { error() {} }, ...over });
  return { w, events, advance: (ms) => { t += ms; } };
}
const row = (o = {}) => ({ name: 's1', text: REVISE, idleMs: IDLE_MS + 1, ...o });

test('tick: emits one leftovers event per turn, with items, for an idle done session', async () => {
  const h = harness([row()]);
  await h.w.tick(); await h.w.tick();
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].key, 's1:leftovers');
  assert.ok(h.events[0].items.length >= 2);
});

test('tick: gates (idle < 10 min, draft, paused, held, manager, working) send nothing', async () => {
  const h = harness([row({ idleMs: 1000 }), row({ name: 'd', draft: true }), row({ name: 'p', paused: true }), row({ name: 'h', held: true }), row({ name: 'm', manager: true }), row({ name: 'w', working: true })]);
  await h.w.tick();
  assert.equal(h.events.length, 0);
});

test('tick: a new turn re-fires, capped at 4 events per hour per session', async () => {
  const rows = [row()];
  const h = harness(rows);
  for (let i = 0; i < 6; i++) { rows[0] = row({ turnAt: i }); await h.w.tick(); }
  assert.equal(h.events.length, 4);
  h.advance(3600 * 1000 + 1);
  rows[0] = row({ turnAt: 99 }); await h.w.tick();
  assert.equal(h.events.length, 5);
});

test('tick: mode off sends nothing', async () => {
  const h = harness([row()], { mode: () => 'off' });
  await h.w.tick();
  assert.equal(h.events.length, 0);
});

// Shape of the real ft-revise stall (2026-10-28): numbered "Left to do" list with pane-wrapped lines, comma-separated `open:`
// list on the STATUS line where one item is tagged "(owner)" and a physical item wraps mid-phrase. Sanitised: no real names.
const WRAPPED = `Left to do, in your order:
  1. rerun the web builds on the remaining
     nodes
  2. FT-02 replay-pause check
  3. device IR replug (owner)

STATUS: done — revise shipped; open: device IR re
  plug and Sauce plan (owner), account for web/mobile, remaining node builds on web/btel/mobile, FT-02 replay-pause check`;

test('leftoversOf: wrapped numbered list, comma-separated open list, (owner) tags only its own item', () => {
  const r = leftoversOf(WRAPPED);
  assert.ok(r.actionable.includes('rerun the web builds on the remaining nodes'));
  assert.ok(r.actionable.includes('remaining node builds on web/btel/mobile'));
  assert.ok(r.actionable.includes('FT-02 replay-pause check'));
  assert.ok(r.ownerOnly.some((x) => /IR re ?plug/.test(x)), 'the wrapped physical item is owner-only');
  assert.ok(!r.actionable.some((x) => /replug|re plug|Sauce|account for/i.test(x)));
});

test('leftoversOf: a physical item alone, cut by the wrap, is not pushable', () => {
  assert.equal(pushableItems('STATUS: done — open: stb3 IR re\n  plug'), null);
});

test('a combined "Leftovers and unverified items: none" line is not work left (bug-f2f6f40b)', () => {
  const done = 'STATUS: done — x';   // no closing review: the prose is all there is to read
  const of = (prose) => pushableItems(`${prose}\n\n${done}`);
  assert.equal(of('- **Leftovers and unverified items:** none. I found no new bugs.'), null);
  assert.equal(of('Leftovers: none. No new bugs.'), null);
  assert.deepEqual(of('- **Leftovers and unverified items:** write the test'), ['write the test']);
  assert.ok(of('Leftovers: none. The release note still needs writing.'));
  assert.ok(of('Leftovers: none. I found no bugs but the test is missing.'));
});

// 2026-11-30 (tester-1484ba81a0): the explanation above `leftovers none` was sent back as open work.
const EXPLAINED = [
  '**Closing review**', '- **Docs:** none need updating.', '- **Leftovers:** I have none. The verdict and its note are recorded, and nothing of mine is still running.',
  '- **Not verified:** nothing remains to check for my verdict.', '- **Bugs:** I found none.', '',
].join('\n');
const doneWith = (left) => `${EXPLAINED}\nSTATUS: done — tester verdict pass · closing review: docs none needed · leftovers ${left} · unverified none · bugs: none`;

test('leftoversOf: with a bare "leftovers none" on the STATUS line, the explanation above is not read as open work', () => {
  assert.equal(leftoversOf(doneWith('none')), null);
  assert.equal(leftoversOf(doneWith('none (checked: verdict and note recorded)')), null);
  assert.equal(leftoversOf(doneWith('**none**')), null);
  // a wrapped STATUS line, as a pane shows it
  assert.equal(leftoversOf(`${EXPLAINED}\nSTATUS: done — x · closing review: docs none needed ·\n  leftovers none · unverified none · bugs: none`), null);
});

test('leftoversOf: real open items are still detected', () => {
  // anything but a bare none on the line, no closing review, or an earlier line's "none": the list above still counts
  for (const left of ['none for me (the deploy waits)', 'none beyond the open row', 'retry the deploy later']) {
    assert.ok(pushableItems(`Left to do:\n- run the validation\n\n${doneWith(left).slice(EXPLAINED.length + 1)}`), left);
  }
  assert.deepEqual(pushableItems('Left to do:\n- run the validation\n\nSTATUS: done'), ['run the validation']);
  assert.deepEqual(pushableItems(`${doneWith('none')}\n\nLeft to do:\n- run the validation\n\nSTATUS: done`).slice(-1), ['run the validation']);
  // what the STATUS line itself lists as open is a field of that line
  assert.match(pushableItems('STATUS: done — open: write the test · closing review: docs none needed · leftovers none · unverified none')[0], /^write the test/);
});
