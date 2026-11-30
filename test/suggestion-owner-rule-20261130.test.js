// Owner rule 2026-11-30 (suggestion-triage.js SYSTEM): "opus must be smart enough to decide if we do the suggestions or not; if technical opus
// does, if it is a new feature or impacts the frontend in terms of adding or removing, I am asked". The owner list had grown to 30, most of
// them technical. Opus and Fable are fakes here: no model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createSuggestions } from '../suggestions.js';
import { createSuggestionTriage, parseVerdicts, promptOf, ownerRow, SYSTEM } from '../suggestion-triage.js';
import { ASK_WORDS } from '../reflection.js';

const LIST = ['Suggestions:', 'Worth doing:',
  '1. add a regression test that the ingest parser drops request-snapshot lines',
  '2. add a "page rm <slug>" command to unpublish a page',
  '3. add a new Billing tab on the dashboard with a cost chart',
  '4. buy a paid Sentry plan to catch these errors',
  '5. run the merge queue separately from the dashboard process',
  `STATUS: needs-manager: ${ASK_WORDS} — should I do 1?`].join('\n');

function rig({ opus, fable } = {}) {
  const dir = tmp('sugg-1130-');
  const ledger = createSuggestions({ stateDir: dir });
  const owner = [], sent = [], prompts = [], second = [], approved = [];
  const reply = (x, p) => (typeof x === 'function' ? x(p) : x);
  const tri = createSuggestionTriage({ stateDir: dir, ledger, mode: () => 'live',
    ask: async (p) => { prompts.push(p); return reply(opus, p); },
    askSecond: fable === undefined ? null : async (p) => { second.push(p); return reply(fable, p); },
    apply: async (name, ds) => { ledger.triaged(name, ds); }, send: async (name, text) => { sent.push(text); },
    onApproved: async (name, items) => { approved.push(...items.map((i) => i.n)); },
    ownerItems: (name, rows, ds) => owner.push(...rows) });
  return { dir, ledger, tri, owner, sent, prompts, second, approved, it: (n, s = 's1') => ledger.get(s).items.find((i) => i.n === n) };
}
const ok = (text) => ({ ok: true, text });

test('the prompt states the rule: Opus decides technical items, only a new feature, a visible add / remove or a real floor is the owner\'s', () => {
  assert.match(SYSTEM, /decide everything technical yourself/);
  assert.match(SYSTEM, /NEW FEATURE/); assert.match(SYSTEM, /ADDS or REMOVES/);
  assert.match(SYSTEM, /Never answer doubt/);
  // the keyword floors are shown to Opus as a hint, not applied
  const p = promptOf([{ n: 1, text: 'add a regression test that the ingest parser drops request-snapshot lines' }, { n: 2, text: 'add a page rm <slug> command' }]);
  assert.doesNotMatch(p.split('\n')[1], /keyword check/);
  assert.match(p, /2\. add a page rm <slug> command \[keyword check: "rm/);
  const v = parseVerdicts('1: YES - test\n2: OWNER frontend proposed no - new button\n3: OWNER feature - new tab\n4: OWNER floor proposed yes - money', [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
  assert.deepEqual([v[1].verdict, v[2].verdict, v[2].kind, v[2].proposed, v[3].kind, v[3].proposed, v[4].kind], ['yes', 'owner', 'frontend', 'no', 'feature', 'yes', 'floor']);
});

test('technical items are decided; a keyword-flagged YES is confirmed by Fable; only the feature and the real floor reach the owner', async () => {
  const r = rig({ opus: ok('1: YES - cheap test\n2: YES - removes a manual step\n3: OWNER feature proposed no - new tab\n4: OWNER floor proposed no - money\n5: NO - big for its value'),
    fable: ok('2: YES - page command, deletes only a published page copy') });
  r.ledger.observe('s1', LIST);
  await r.tri.triage('s1');
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => r.it(n).answer), ['yes', 'yes', 'owner', 'owner', 'no']);
  const asked = r.second[0].split('\nSuggestions:\n').at(-1);
  assert.equal(r.second.length, 1); assert.match(asked, /^2\. \[worth\] add a "page rm/m); assert.doesNotMatch(asked, /^1\./m);   // item 1 has no keyword hit ("drops" lines is masked)
  assert.equal(r.it(3).ownerKind, 'feature'); assert.equal(r.it(4).ownerKind, 'floor'); assert.equal(r.it(4).floor, 'money');
  assert.equal(r.owner.length, 2);
  assert.match(r.owner.find((x) => x.includes('3. add a new Billing')), /\| new feature: new tab \| no \|$/);
  assert.match(r.owner.find((x) => x.includes('4. buy')), /floor: money/);
});

test('an Opus doubt is decided by Fable; Fable unsure or down: the proposed answer, never the owner; a flagged YES Fable cannot confirm stays with the owner', async () => {
  const opus = ok('1: DOUBT proposed yes - x\n2: YES - x\n3: DOUBT - unclear\n4: NO - x\n5: DOUBT proposed no - x');
  const a = rig({ opus, fable: ok('1: NO - not worth it\n2: OWNER floor - deletes published data\n3: DOUBT proposed yes - maybe') });
  a.ledger.observe('s1', LIST);
  await a.tri.triage('s1');
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => a.it(n).answer), ['no', 'owner', 'yes', 'no', 'no']);
  assert.equal(a.it(2).ownerKind, 'floor');
  const b = rig({ opus, fable: { ok: false, error: 'timeout' } });
  b.ledger.observe('s1', LIST);
  await b.tri.triage('s1');
  assert.deepEqual([1, 2, 3].map((n) => b.it(n).answer), ['yes', 'owner', 'no']);   // 1: Opus proposed yes; 2: flagged YES unconfirmed; 3: no proposal
  const rec = readFileSync(join(b.dir, 'manager-asks.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((x) => x.n === 1);
  assert.equal(rec.fable, 'error'); assert.equal(rec.verdict, 'yes');
});

test('items parked with the owner or the manager before the rule are judged once under it; a yes starts a round, a kept one is never judged again', async () => {
  // the old triage parked everything technical: simulate that state
  const r = rig({ opus: ok('1: DOUBT proposed yes - old\n2: DOUBT proposed yes - old\n3: DOUBT proposed yes - old\n4: DOUBT proposed yes - old\n5: DOUBT proposed yes - old'), fable: { ok: false, error: 'old flow' } });
  r.ledger.observe('s1', LIST);
  const parked = [1, 2, 3, 4, 5].map((n) => ({ n, decision: n === 5 ? 'manager' : 'owner', proposed: 'yes', why: 'old doubt', ...(n === 4 ? { floor: 'money' } : {}) }));
  r.ledger.triaged('s1', parked.map((d) => ({ ...d, text: r.it(d.n).text })));
  assert.equal(r.ledger.toRejudge()[0].items.length, 5);
  // now the new rule: Opus decides
  r.prompts.length = 0;
  const s = rig();
  const tri = createSuggestionTriage({ stateDir: r.dir, ledger: r.ledger, mode: () => 'live',
    ask: async (p) => { r.prompts.push(p); return ok('1: YES - x\n2: NO - x\n3: OWNER feature proposed no - new tab\n4: OWNER floor - money\n5: YES - x'); },
    askSecond: null, apply: async () => {}, send: async (n, t) => { r.sent.push(t); }, onApproved: async (n, items) => { r.approved.push(...items.map((i) => i.n)); } });
  const out = await tri.reconsider();
  assert.equal(out.length, 1); assert.equal(r.prompts.length, 1);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => r.it(n).answer), ['yes', 'no', 'owner', 'owner', 'yes']);
  assert.deepEqual(r.approved.sort(), [1, 5]);
  assert.match(r.sent.at(-1), /YES, build now: 1\..*5\./);
  assert.equal(r.it(3).ownerKind, 'feature');
  assert.deepEqual(r.ledger.toRejudge(), []);   // judged once
  assert.deepEqual((await tri.reconsider()), []);
  // item 3 is the owner's, but Opus proposes no: recorded and hidden like any proposed-no owner item (owner 2026-11-27)
  assert.deepEqual(r.ledger.ownerItems().map((i) => [i.n, i.ownerKind]), [[4, 'floor']]);
  void s;
});

test('a rejudge that errors leaves the items for the next sweep', async () => {
  const r = rig({ opus: ok('1: DOUBT proposed yes - old'), fable: { ok: false, error: 'x' } });
  r.ledger.observe('s1', LIST);
  r.ledger.triaged('s1', [{ n: 1, text: r.it(1).text, decision: 'owner', proposed: 'yes', why: 'old' }]);
  const tri = createSuggestionTriage({ stateDir: r.dir, ledger: r.ledger, mode: () => 'live', ask: async () => ({ ok: false, error: 'limit' }), apply: async () => {}, send: async () => {} });
  const out = await tri.reconsider();
  assert.equal(out[0].error, true);
  assert.equal(r.it(1).answer, 'owner');
  assert.equal(r.ledger.toRejudge().length, 1);
});

test('the owner row names why it is the owner\'s', () => {
  assert.match(ownerRow('s', { n: 2, text: 'add a Billing tab', ownerKind: 'frontend', why: 'adds a tab', proposed: 'yes' }), /\| adds or removes on screen: adds a tab \| yes \|$/);
  assert.match(ownerRow('s', { n: 2, text: 'buy a plan', ownerKind: 'floor', floor: 'money', why: 'x', proposed: 'no' }), /\| floor: money \| no \|$/);
});

test('an internal publish (userinterface dev -> prod, a dashboard page) is not the publishing floor; a public one still is', async () => {
  const { floorMatchOf } = await import('../suggestion-triage.js');
  // task263-web-player item 3, parked with the owner on the word "published" alone (2026-11-30 10:08 UTC)
  for (const t of ["Run a repair pass on the 9 failing web items: TV guide tomorrow, filter and player, saved lists, search, account settings and VOD detail. Their newer dev changes can't be published until they pass.",
    'publish the userinterface from dev to prod once green', 'publish the trees to prod after the retest', 'page publish the report for the owner']) assert.equal(floorMatchOf(t), null, t);
  for (const t of ['publish the video on youtube', 'publish the release notes on the blog', 'announce it on linkedin', 'publish to the app store', 'publish the package to npm', 'publish it'])
    assert.equal(floorMatchOf(t)?.floor, 'publishing', t);
});
