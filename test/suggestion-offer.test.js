// Owner 2026-12-04: "when offering suggestions i should see each of them at the end, not to scroll and find".
// The ask the session writes says "improvement suggestions above", so the harness shows the numbered items with the offer:
// the ledger keeps the parked ones (suggestions.pendingOf, hold 'parked') and the surfaces render them (suggestion-offer.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { createSuggestions } from '../suggestions.js';
import { offerItems, offerText, offerQuestion, askedItems, OFFER_HEAD } from '../public/suggestion-offer.js';
import { needsDetail } from '../public/needs-detail.js';
import { deriveButtons } from '../public/buttons.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIST = [
  'Leftovers: none', '', 'Suggestions:', 'Worth doing:',
  '1. add a unit test for two catch-ups at once',
  '2. rework the whole lease view as a new product page',
  'Smaller:', '3. rename journal rows to shorter words',
  'STATUS: needs-owner: improvement suggestions above, nothing built — should I do 1, 2, 3?',
].join('\n');

test('the offer the owner reads carries every suggestion, numbered', () => {
  const l = createSuggestions({ stateDir: tmp('offer-') });
  l.observe('s1', LIST);
  const items = l.pendingOf('s1');
  assert.deepEqual(items.map((i) => i.n), [1, 2, 3]);
  const text = offerText(items);
  assert.ok(text.startsWith(OFFER_HEAD), text);
  assert.match(text, /^1\. add a unit test for two catch-ups at once$/m);
  assert.match(text, /^3\. rename journal rows to shorter words$/m);
  // the question of the popup: the items with the ask, never the bare "above"
  assert.equal(offerQuestion({ suggestions: { state: 'open', open: 3, items } }, 'STATUS: needs-owner: improvement suggestions above'), text);
  assert.equal(offerQuestion({ suggestions: { state: 'open', open: 3, items } }, 'bare'), text);
});

test('a session that offers nothing keeps the question it had', () => {
  assert.equal(offerQuestion({ suggestions: { state: 'pending' } }, 'bare'), 'bare');
  assert.equal(offerQuestion({}, 'bare'), 'bare');
  assert.deepEqual(offerItems({ suggestions: { state: 'open', items: [] } }), []);
  assert.equal(offerText([]), '');
});

// Owner 2026-12-05: the summary card says "should I do 1?" — the item itself is printed under the STATUS line, not up the discussion.
test('the summary card prints the suggestion its ask names, under the STATUS line', () => {
  const st = { suggestions: { state: 'open', open: 2, items: [{ n: 1, text: 'extend the left-align rule to tablets' }, { n: 2, text: 'rename journal rows' }] } };
  assert.deepEqual(askedItems(st, 'STATUS: needs-owner: improvement suggestions above, nothing built — should I do 1?').map((i) => i.n), [1]);
  assert.deepEqual(askedItems(st, 'STATUS: needs-owner: improvement suggestions above — should I do 1, 2?').map((i) => i.n), [1, 2]);
  assert.deepEqual(askedItems(st, 'STATUS: needs-manager: should I do them?').map((i) => i.n), [1, 2]);   // "them" names no number: every offered item
  assert.deepEqual(askedItems(st, 'STATUS: done: 2 tests pass, merged as int-1'), []);                    // no ask: nothing printed
  assert.deepEqual(askedItems(st, 'STATUS: needs-owner: should I do 3?'), []);                            // an item the offer no longer shows stays out
  assert.deepEqual(askedItems({ suggestions: { state: 'pending' } }, 'should I do 1?'), []);
  // the reader renders them inside the closing frame, once, on the turn's last STATUS line
  const app = readFileSync(join(root, 'public', 'app.js'), 'utf8');
  assert.match(app, /askedItems\(state\.status\?\.\[session\], t\)/);
  assert.match(app, /li === lastStatusAt/);
  assert.match(app, /class="rd-close-sug"/);
  assert.match(readFileSync(join(root, 'public', 'style.css'), 'utf8'), /\.reader \.rd-close-sug\{/);
});

test('the items the triage parked with the owner travel with the offer', () => {
  const l = createSuggestions({ stateDir: tmp('offer-parked-') });
  l.observe('s1', LIST);
  l.triaged('s1', [{ n: 1, decision: 'yes', why: 'cheap' }, { n: 3, decision: 'no', why: 'churn' }, { n: 2, decision: 'owner', why: 'a product choice' }]);
  assert.deepEqual(l.openOf('s1'), []);           // Opus answered them all
  assert.deepEqual(l.pendingOf('s1').map((i) => i.n), [2]);   // only the one that waits for the owner
  const held = l.hold('s1', LIST);
  assert.equal(held.state, 'parked');
  assert.deepEqual(held.items.map((i) => i.n), [2]);
  assert.equal(held.open, 0);
  // and the offer the owner reads is the parked item
  assert.match(offerText(held.items), /^2\. rework the whole lease view as a new product page$/m);
});

test('the Needs you list shows one line per suggestion', () => {
  const rows = needsDetail({ suggestions: { state: 'open', open: 2, items: [{ n: 1, text: 'add a unit test' }, { n: 2, text: 'rename journal rows' }] } });
  const sugg = rows.filter((r) => r.label.startsWith('Suggestion'));
  assert.deepEqual(sugg.map((r) => r.label), ['Suggestion 1', 'Suggestion 2']);
  assert.equal(sugg[1].text, 'rename journal rows');
  // a session with no suggestions keeps its rows as they were
  assert.equal(needsDetail({ suggestions: { state: 'pending' } }).filter((r) => r.label.startsWith('Suggestion')).length, 0);
});

test('the parked offer answers exactly the items it shows', () => {
  const stall = { case: 'owner_decision', status: 'needs-owner', question: 'improvement suggestions above, nothing built' };
  const b = deriveButtons({ state: 'done', stall, suggestions: { state: 'parked', open: 0, items: [{ n: 2, text: 'rework the lease view' }] } });
  assert.deepEqual(b.buttons.map((x) => [x.id, x.label, x.text]), [
    ['yes', 'Yes to all 1', 'yes 2'],   // the item is named: an item the owner was not shown is never approved by a tap
    ['no', 'No to all 1', 'no 2'],
    ['reply', '✎ yes / no per item…', undefined],
  ]);
  // the open ones keep their wording
  const o = deriveButtons({ state: 'done', stall, suggestions: { state: 'open', open: 3, items: [{ n: 1, text: 'a' }, { n: 2, text: 'b' }, { n: 3, text: 'c' }] } });
  assert.deepEqual(o.buttons.map((x) => x.text), ['yes all', 'no all', undefined]);
});

test('the surfaces that show the offer use the items', () => {
  const popup = readFileSync(join(root, 'public', 'ask-popup.js'), 'utf8');
  assert.match(popup, /offerItems\(st\)/);
  assert.match(popup, /offerText\(v\.offer\)/);
  assert.match(popup, /<span class="ap-q-n">\$\{esc\(i\.n\)\}\.<\/span>/);   // the number of each suggestion is shown, not only the text
  const server = readFileSync(join(root, 'server.js'), 'utf8');
  assert.match(server, /plainSuggestionAsk\(stall\.question, suggestions\.pendingOf\(session\)\)/);
});
