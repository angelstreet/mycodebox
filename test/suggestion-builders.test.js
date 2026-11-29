// Suggestions handled to the end (owner 2026-11-29): an Opus doubt with no floor gets one Fable read; approved items whose session is gone
// become a backlog the manager closes (built, or dropped with a reason).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createSuggestions } from '../suggestions.js';
import { createSuggestionTriage } from '../suggestion-triage.js';
import { ASK_WORDS } from '../reflection.js';

const LIST = ['Suggestions:', 'Worth doing:',
  '1. add a unit test for two catch-ups at once',
  '2. rework the lease view layout into two columns',
  '3. buy a paid Sentry plan to catch these errors',
  'Smaller:', '4. split the journal reader into its own module',
  `STATUS: needs-manager: ${ASK_WORDS} — should I do 1?`].join('\n');
const OPUS = ['1: YES - cheap test', '2: DOUBT - layout taste', '3: YES - better errors', '4: DOUBT - unclear value'].join('\n');
const t0 = Date.parse('2026-11-29T09:00:00Z');

function rig({ second = { ok: true, text: '2: YES - two columns fit the phone too\n4: DOUBT - depends on the refactor plan' } } = {}) {
  const dir = tmp('sugg-b-');
  let t = t0;
  const ledger = createSuggestions({ stateDir: dir, now: () => t });
  const seconds = [], owner = [], reconsidered = [];
  const tri = createSuggestionTriage({ stateDir: dir, ledger, now: () => t, mode: () => 'live',
    ask: async () => ({ ok: true, text: OPUS }),
    askSecond: async (p) => { seconds.push(p); return typeof second === 'function' ? second(p) : second; },
    apply: async (name, ds) => { ledger.triaged(name, ds); },
    send: async () => {}, ownerItems: (name, rows, ds) => owner.push({ name, rows, ds }),
    onReconsidered: (name, answered) => reconsidered.push({ name, answered }),
    goalOf: async () => 'Fix the lease catch-up' });
  return { dir, ledger, tri, seconds, owner, reconsidered, tick: (ms) => { t += ms; } };
}
const asks = (dir) => readFileSync(join(dir, 'manager-asks.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a.point === 'suggestion-triage');

test('an Opus doubt with no floor goes to Fable once; a Fable yes answers it, a Fable doubt stays with the owner, a floor item never reaches Fable', async () => {
  const r = rig();
  r.ledger.observe('s1', LIST);
  await r.tri.triage('s1');
  assert.equal(r.seconds.length, 1);
  assert.match(r.seconds[0], /2\. \[worth\] rework/); assert.match(r.seconds[0], /4\. \[smaller\] split/);
  assert.doesNotMatch(r.seconds[0].split('>>>').at(-1), /Sentry/);   // money floor: the owner's alone (the closing text above is context only)
  const it = (n) => r.ledger.get('s1').items.find((i) => i.n === n);
  assert.equal(it(2).answer, 'yes'); assert.equal(it(2).by, 'fable'); assert.equal(it(2).fable, 'yes');
  assert.equal(it(4).answer, 'owner'); assert.equal(it(4).fable, 'doubt');
  assert.equal(it(3).answer, 'owner'); assert.equal(it(3).floor, 'money'); assert.equal(it(3).fable, undefined);
  // the owner sees only the Fable doubt and the floor item
  assert.deepEqual(r.owner[0].ds.map((d) => d.n).sort(), [3, 4]);
  const rec = asks(r.dir);
  assert.equal(rec.find((a) => a.n === 2).fable, 'yes'); assert.equal(rec.find((a) => a.n === 2).opusWhy, 'layout taste');
});

test('a Fable error leaves the doubt with the owner, as before', async () => {
  const r = rig({ second: { ok: false, error: 'limit' } });
  r.ledger.observe('s1', LIST);
  await r.tri.triage('s1');
  const two = r.ledger.get('s1').items.find((i) => i.n === 2);
  assert.equal(two.answer, 'owner'); assert.equal(two.fable, 'error');
});

test('items parked before the Fable step get one Fable pass: yes / no answers them, a doubt is never asked again', async () => {
  const r = rig({ second: { ok: false, error: 'off' } });   // triage as it was: Fable unreachable, both doubts parked
  r.ledger.observe('s1', LIST);
  await r.tri.triage('s1');
  // simulate items parked by the old flow (no fable mark)
  for (const i of r.ledger.get('s1').items) delete i.fable;
  assert.deepEqual(r.ledger.toReconsider().map((x) => [x.session, x.items.map((i) => i.n)]), [['s1', [2, 4]]]);
  const r2 = createSuggestionTriage({ stateDir: r.dir, ledger: r.ledger, mode: () => 'live', ask: async () => ({ ok: true, text: '' }),
    askSecond: async () => ({ ok: true, text: '2: NO - churn\n4: DOUBT - unsure' }), onReconsidered: (n, a) => r.reconsidered.push({ n, a }) });
  const out = await r2.reconsider();
  assert.deepEqual(out[0].decisions.map((d) => `${d.n}:${d.decision}`), ['2:no', '4:owner']);
  const it = (n) => r.ledger.get('s1').items.find((i) => i.n === n);
  assert.equal(it(2).answer, 'no'); assert.equal(it(2).by, 'fable'); assert.equal(it(2).via, 'second-opinion');
  assert.equal(it(4).answer, 'owner'); assert.equal(it(4).fable, 'doubt');
  assert.equal(it(3).answer, 'owner');   // the floor item is untouched
  assert.deepEqual(r.reconsidered[0].a.map((i) => i.n), [2]);
  assert.deepEqual(r.ledger.toReconsider(), []);   // nothing is read twice
  assert.deepEqual(await r2.reconsider(), []);
  // the owner's chip count fell by one
  assert.equal(r.ledger.ownerItems().length, 2);
});

test('a Fable error in the pass leaves the items for the next sweep', async () => {
  const r = rig({ second: { ok: false, error: 'off' } });
  r.ledger.observe('s1', LIST);
  await r.tri.triage('s1');
  for (const i of r.ledger.get('s1').items) delete i.fable;
  const r2 = createSuggestionTriage({ stateDir: r.dir, ledger: r.ledger, mode: () => 'live', ask: async () => ({}), askSecond: async () => ({ ok: false, error: 'limit' }) });
  assert.equal((await r2.reconsider())[0].error, true);
  assert.equal(r.ledger.toReconsider().length, 1);
});

test('approved, unbuilt items of a gone session form the backlog; the manager closes each as built or dropped with a reason', async () => {
  const r = rig();
  r.ledger.observe('s1', LIST);
  await r.tri.triage('s1');   // 1 yes (Opus), 2 yes (Fable)
  assert.deepEqual(r.ledger.backlog(() => true), []);   // the session still runs: it builds them itself
  const b = r.ledger.backlog(() => false);
  assert.deepEqual(b.map((x) => x.n), [1, 2]);
  assert.equal(b[0].told, null);
  r.ledger.backlogTold(b);
  assert.ok(r.ledger.backlog(() => false).every((x) => x.told));
  assert.equal(r.ledger.closeItem('s1', 1, { outcome: 'dropped' }), null);   // a drop needs its why
  assert.ok(r.ledger.closeItem('s1', 1, { outcome: 'dropped', why: 'covered by the lease rewrite' }));
  assert.ok(r.ledger.closeItem('s1', 2, { outcome: 'built', by: 'manager-agent' }));
  assert.deepEqual(r.ledger.backlog(() => false), []);
  assert.equal(r.ledger.closeItem('s1', 2, { outcome: 'built' }), null);   // closed once
});

test('a reused name moves the old approved work to the backlog instead of losing it', async () => {
  const r = rig();
  r.ledger.observe('s1', LIST);
  await r.tri.triage('s1');
  r.ledger.drop('s1');
  assert.equal(r.ledger.get('s1') ?? null, null);
  const b = r.ledger.backlog(() => true);
  assert.deepEqual(b.map((x) => [x.session, x.n, x.gone]), [['s1', 1, true], ['s1', 2, true]]);
  r.ledger.backlogTold(b);
  assert.ok(r.ledger.backlog(() => true).every((x) => x.told));
  assert.ok(r.ledger.closeItem('s1', 2, { outcome: 'dropped', why: 'no longer needed' }));
  assert.deepEqual(r.ledger.backlog(() => true).map((x) => x.n), [1]);
  // it survives a reload
  const again = createSuggestions({ stateDir: r.dir });
  assert.deepEqual(again.backlog(() => true).map((x) => x.n), [1]);
});

test('a device state ("already plugged in") is not the physical floor; asking for a hand still is (2026-11-29, vpt-stream item 1)', async () => {
  const { floorMatchOf } = await import('../suggestion-triage.js');
  assert.equal(floorMatchOf("Start G2 now with the grabber already plugged in: read the 345f:2131's video formats. I can start it before the MS2109 is plugged in."), null);
  assert.match(floorMatchOf('Plug the MS2109 into the USB3 port of vpt-pi4, then start G2.')?.floor || '', /owner floor/);
  assert.match(floorMatchOf('Ask the owner to replug the grabber.')?.floor || '', /owner floor/);
});

test('the owner question on suggestions names each item in its own words, not only its number (2026-11-29)', async () => {
  const { plainSuggestionAsk } = await import('../suggestions.js');
  const q = 'improvement suggestions above, nothing built — should I do 8, 9?';
  const out = plainSuggestionAsk(q, [{ n: 8, text: 'Add a small  health line for the grabber' }, { n: 9, text: 'x'.repeat(200) }]);
  assert.match(out, /^Improvement suggestions, nothing built: yes or no for each\?\n8\. Add a small health line for the grabber\n9\. x{109}…$/);
  assert.equal(plainSuggestionAsk(q, []), q);
});
