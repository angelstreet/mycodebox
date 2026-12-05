// An approval for a Mac session counts as delivered only once that is confirmed (approved suggestion, 2026-11-30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createSuggestions } from '../suggestions.js';
import { suggestionsModel } from '../public/status-tiles.js';
import { undeliveredRowsHtml } from '../public/parked-view.js';

const TURN = ['Leftovers: none', '', 'Suggestions:', 'Worth doing:', '1. add a unit test for two catch-ups at once (the race was only covered by hand)',
  '2. log every refused lease claim with the name of its holder', '3. rename journal rows to shorter words',
  'Recommendation: 1 2 3. Should I do them?', '', 'STATUS: needs-owner: improvement suggestions above, nothing built - should I do 1 2 3?'].join('\n');
const MAC = 'mac:demo-abc123';
function make(name = MAC) {
  const dir = tmp('macund-');
  const l = createSuggestions({ stateDir: dir });
  l.observe(name, TURN);
  return { dir, l };
}
const open = (l) => l.undelivered().map((u) => `${u.session}:${u.n}`);

test('every approval path leaves a Mac approval undelivered; a no and a tmux session are never listed', () => {
  const paths = {
    answer: (l) => l.answer(MAC, { 1: 'yes', 2: 'no' }),
    manager: (l) => { l.triaged(MAC, [{ n: 1, decision: 'manager', why: 'x' }, { n: 2, decision: 'no' }]); l.answer(MAC, { 1: 'yes' }, { by: 'manager', via: 'manager-parked' }); },
    dashboardWords: (l) => l.ownerMessage(MAC, 'yes 1, no 2', { via: 'dashboard' }),
    triage: (l) => l.triaged(MAC, [{ n: 1, decision: 'yes' }, { n: 2, decision: 'no' }]),
    secondOpinion: (l) => { l.triaged(MAC, [{ n: 1, decision: 'owner', why: 'x' }]); l.reconsidered(MAC, [{ n: 1, decision: 'yes' }]); },
    rejudge: (l) => { l.triaged(MAC, [{ n: 1, decision: 'owner', why: 'x' }]); l.rejudged(MAC, [{ n: 1, decision: 'yes' }]); },
  };
  for (const [path, run] of Object.entries(paths)) {
    const { l } = make(); run(l);
    assert.deepEqual(open(l), [`${MAC}:1`], path);
  }
  const t = make('local-session'); t.l.answer('local-session', { 1: 'yes' });
  assert.deepEqual(open(t.l), []);
});

test('only a confirmation for that session, or closing the item, clears it; both survive a restart and a dropped row', () => {
  const { dir, l } = make();
  l.answer(MAC, { 1: 'yes', 2: 'yes', 3: 'yes' });
  l.newRound(MAC, [1, 2, 3]);   // the approved round starting says nothing about delivery
  assert.equal(open(l).length, 3);
  assert.equal(l.markDelivered(MAC, 1, { how: '   ' }), null, 'a confirmation says what shows it');
  assert.equal(l.markDelivered('mac:other-ffffff', 1, { how: 'sent' }), null, 'another session confirms nothing');
  assert.ok(l.markDelivered(MAC, 1, { how: 'SendMessage to the session returned sent', by: 'manager-agent' }));
  assert.equal(l.markDelivered(MAC, 1, { how: 'again' }), null);
  l.drop(MAC);   // the row is gone: what never arrived stays listed
  let again = createSuggestions({ stateDir: dir });
  assert.deepEqual(open(again), [`${MAC}:2`, `${MAC}:3`]);
  assert.ok(again.markDelivered(MAC, 2, { how: 'the session replied with it' }));
  assert.ok(again.closeItem(MAC, 3, { outcome: 'dropped', why: 'not needed any more' }));
  assert.deepEqual(open(createSuggestions({ stateDir: dir })), []);
});

test('closing as built clears it, and a delivered item stays delivered after its row is dropped', () => {
  const a = make(); a.l.answer(MAC, { 1: 'yes', 2: 'yes' });
  a.l.closeItem(MAC, 1, { outcome: 'built' });
  a.l.markDelivered(MAC, 2, { how: 'sent' });
  assert.deepEqual(open(a.l), []);
  a.l.drop(MAC);
  assert.deepEqual(open(a.l), []);
});

test('a yes typed in the Mac session itself is delivered', () => {
  const { l } = make();
  l.ownerMessage(MAC, 'yes 1, no 2', { via: 'mac' });
  assert.deepEqual(open(l), []);
});

test('the dashboard tile and its rows show what is not delivered', () => {
  const undelivered = [{ session: MAC, n: 1, text: 'add <a> test' }];
  const alone = suggestionsModel([], { undelivered });
  assert.equal(alone.idle, false);
  assert.equal(alone.count, 1);
  assert.equal(alone.meta, '1 not delivered');
  assert.equal(suggestionsModel([{ session: 's', n: 1, text: 't' }], { undelivered }).meta, '1 not delivered');
  assert.notEqual(suggestionsModel([], { undelivered }).key, suggestionsModel([], {}).key);
  const html = undeliveredRowsHtml(undelivered);
  assert.match(html, /<b>1\.<\/b> add &lt;a&gt; test/);   // the suggestion on its own line, number first
  assert.match(html, /title="Approved by unknown · not delivered yet[^"]*If you do nothing: it stays approved/);
  assert.doesNotMatch(html, /class="undtag"|class="undnote">Not delivered/);   // both facts stay in the hover text only
  assert.equal(suggestionsModel([], {}).idle, true);
});

test('a row says who approved it in its hover text; and takes the owner\'s yes / no', () => {
  const row = (by) => undeliveredRowsHtml([{ session: MAC, n: 2, text: 't', by }]);
  assert.match(row('opus'), /title="Approved by Opus[^"]*".*data-a="yes".*data-a="no"/);
  assert.match(row('manager'), /title="Approved by the manager[^"]*".*data-a="no"/);
  assert.doesNotMatch(row('opus'), /class="undtag"/);
});

test('the owner review: yes makes the approval theirs, no drops it; an owner or delivered one cannot be reviewed', () => {
  const { l } = make();
  l.triaged(MAC, [{ n: 1, decision: 'yes', why: 'technical' }, { n: 2, decision: 'yes', why: 'technical' }, { n: 3, decision: 'yes', why: 'technical' }]);
  assert.equal(l.ownerReview(MAC, 1, 'yes').by, 'owner');
  assert.equal(l.ownerReview(MAC, 1, 'no'), null);
  assert.equal(l.ownerReview(MAC, 2, 'no').dropped, true);
  l.markDelivered(MAC, 3, { how: 'sent' });
  assert.equal(l.ownerReview(MAC, 3, 'no'), null);
  assert.deepEqual(l.undelivered().map((i) => [i.n, i.by]), [[1, 'owner']]);
});
