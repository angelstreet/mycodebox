// (C2) close what you opened (owner 2026-12-28): a done parent is sent back once per finished, still open child.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createDoneCheck } from '../done-check.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const DONE = 'STATUS: done — closing review: leftovers none · unverified none';
const child = (name, over = {}) => ({ name, opener: 'parent', requestedBy: null, state: 'idle', busy: false, text: DONE, ...over });

function harness(t, childRows, parent = {}) {
  const dir = makeTmp('done-children-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('not a repo'); }, log: { error() {} },
    pressure: () => ({ loadPerCore: 0, ramAvailPct: 90 }), listDone: async () => [{ name: 'parent', cwd: '/x', text: DONE, ...parent }],
    ruleOn: (id) => id === 'donecheck.openChildren', childRows, send: async (n, x) => { sent.push([n, x]); } });
  return { w, sent };
}
const asked = (sent) => sent.filter(([, x]) => /you opened/.test(x));

test('a finished child: the parent is sent back once, with its name and the park call', async (t) => {
  const h = harness(t, async () => [{ name: 'parent' }, child('kid-a')]);
  await h.w.tick(); await h.w.tick();
  assert.equal(asked(h.sent).length, 1);
  assert.equal(h.sent[0][0], 'parent');
  assert.match(h.sent[0][1], /you opened kid-a.*\/api\/sessions\/kid-a\/park.*-d '\{\}'/);
});

test('a second child that finishes later is told once more; a closed parent child list is quiet', async (t) => {
  let rows = [{ name: 'parent' }, child('kid-a')];
  const h = harness(t, async () => rows);
  await h.w.tick();
  rows = [{ name: 'parent' }, child('kid-a'), child('kid-b')];
  await h.w.tick();
  assert.equal(asked(h.sent).length, 2);
  rows = [{ name: 'parent' }];
  await h.w.tick();
  assert.equal(asked(h.sent).length, 2);
});

for (const [what, over] of [
  ['working', { state: 'working' }], ['running a job', { busy: true }], ['waiting', { text: 'STATUS: waiting: integration int-1' }],
  ['not started', { text: '' }], ['asking the owner', { text: 'STATUS: needs-owner: pay?' }],
  ['-O (the owner asked)', { requestedBy: 'owner' }], ["someone else's", { opener: 'other' }], ['started by the dashboard', { opener: 'owner' }],
  ['attached', { attached: true }], ['paused', { skip: true }],
]) {
  test(`no message for a child ${what}`, async (t) => {
    const h = harness(t, async () => [{ name: 'parent' }, child('kid', over)]);
    await h.w.tick();
    assert.equal(asked(h.sent).length, 0);
  });
}

test('an unreachable session list never blocks the turn', async (t) => {
  const h = harness(t, async () => { throw new Error('ECONNREFUSED'); });
  const r = await h.w.tick();
  assert.equal(r.error, undefined);
  assert.equal(h.sent.length, 0);
});

test('a parent that says running is not asked', async (t) => {
  const h = harness(t, async () => [{ name: 'parent' }, child('kid')], { text: 'STATUS: running: waiting for kid' });
  await h.w.tick();
  assert.equal(asked(h.sent).length, 0);
});

test('a done already accepted is asked when its child finishes later, but not while another child still works', async (t) => {
  let rows = [{ name: 'parent' }, child('kid-a'), child('kid-b', { state: 'working' })];
  const dir = makeTmp('done-children-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('not a repo'); }, log: { error() {} }, pressure: () => ({ loadPerCore: 0, ramAvailPct: 90 }),
    listDone: async () => [{ name: 'parent', cwd: '/x', text: DONE, doneAt: Date.now() - 1000 }], goalEntryOf: () => ({ accepted: true, acceptedAt: Date.now() }),
    ruleOn: (id) => id === 'donecheck.openChildren', childRows: async () => rows, send: async (n) => { sent.push(n); } });
  await w.tick();
  assert.deepEqual(sent, []);
  rows = [{ name: 'parent' }, child('kid-a'), child('kid-b')];
  await w.tick(); await w.tick();
  assert.deepEqual(sent, ['parent']);
});
