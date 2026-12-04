// The open questions a session asks the owner in its own words (owner 2026-12-03): the "Open questions" block of its reply.
// The panel's QUESTIONS section shows them, so a session that asks seven questions shows seven, with their options.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openQuestionsOf } from '../public/open-questions.js';

// the shape of a real reply (owner 2026-12-03): a heading, seven numbered questions, the first one with three options
const GROK = `**Open questions**

1. **Reply backend** — which one to build first?
   - (a) The local tool. **Cheapest.**
   - (b) A webhook service.
   - (c) Both — local first. **Recommendation: (c).**

2. **Keep the old bot?** — as one preset of the webhook service, or drop it entirely?

3. **Are the tools local or remote?** (Decides local vs webhook.)

4. **Mockups** — where are they? They are not on this host.

5. **Sandbox** — approve creating it (private)? Or switch to the callback channel to avoid it?

6. **Access token** — classic or app, and who creates/stores it?

7. **Phone UI** — accept overflow-only for the first cut, or require phone mockups + phone acceptance rows (repo is phone-first)?

STATUS: needs-owner: answer open questions 1–7 — nothing built.
`;

test('the questions of a reply are read, with their options and the recommended one', () => {
  const qs = openQuestionsOf(GROK);
  assert.equal(qs.items.length, 7);
  assert.deepEqual(qs.items.map((q) => q.n), ['1', '2', '3', '4', '5', '6', '7']);
  assert.equal(qs.items[0].what, 'Reply backend — which one to build first?');
  assert.deepEqual(qs.items[0].options.map((o) => o.n), ['a', 'b', 'c']);
  assert.deepEqual(qs.items[0].options.map((o) => o.rec), [false, false, true]);
  assert.match(qs.items[0].options[0].label, /^The local tool\. Cheapest\.$/);
  assert.equal(qs.items[1].what, 'Keep the old bot? — as one preset of the webhook service, or drop it entirely?');
  assert.equal(qs.items[2].what, 'Are the tools local or remote? (Decides local vs webhook.)');
  assert.equal(qs.items[2].options.length, 0);
});

test('a wrapped line is the tail of the line above, not a new question', () => {
  const qs = openQuestionsOf(`Open questions\n\n1. Phone UI — accept overflow-only for the first cut, or require phone mockups + phone\n   acceptance rows (repo is phone-first)?\n\nSTATUS: needs-owner: answer 1\n`);
  assert.equal(qs.items.length, 1);
  assert.equal(qs.items[0].what, 'Phone UI — accept overflow-only for the first cut, or require phone mockups + phone acceptance rows (repo is phone-first)?');
});

test('numbered suggestions and Q-labeled questions appear without an Open questions heading', () => {
  const suggestions = openQuestionsOf('Suggestions:\nWorth doing:\n1. Cache repeated reads\n2. Bound each turn\nSmaller:\n3. Retry once\nSTATUS: needs-owner: should I do 1, 2, 3?');
  assert.deepEqual(suggestions.items.map((q) => [q.n, q.what]), [['1', 'Cache repeated reads'], ['2', 'Bound each turn'], ['3', 'Retry once']]);
  const labeled = openQuestionsOf('Q1 What should ship first?\nQ2 Which option is safer\n\nVerification:\n1. Can the test pass?\nSTATUS: needs-owner: answer both');
  assert.deepEqual(labeled.items.map((q) => q.n), ['Q1', 'Q2']);
});

test('plain-word summary choices become separate panel questions', () => {
  const reply = `Summary:\nWhat happened: the turn stopped at its cap.\nYou decide: which changes to build: 1 cache repeats, 2 cap retries, 3 switch provider, 4 retrain.\nChoice 1: a small change, followed by a check.\nChoice 2: works across models.\nI recommend: 1 and 2.\nIf you do nothing: nothing breaks.\n\nVerification:\n1. Calls were logged.\nSTATUS: needs-owner: improvement suggestions above — should I do 1, 2, 3, 4?`;
  const qs = openQuestionsOf(reply);
  assert.equal(qs.items.length, 4);
  assert.deepEqual(qs.items.map((q) => q.n), ['1', '2', '3', '4']);
  assert.match(qs.items[0].what, /a small change/);
  assert.equal(qs.items[2].what, 'switch provider');
  assert.equal(openQuestionsOf(reply.replace('needs-owner', 'done')), null, 'answered turns cannot show open questions');
});

test('no question block means no questions', () => {
  assert.equal(openQuestionsOf('All done.\n\nSTATUS: done — ok'), null);
  assert.equal(openQuestionsOf(''), null);
  assert.equal(openQuestionsOf('Open questions\n\nSTATUS: needs-owner: none after all'), null, 'a heading with no item is not a list');
});

test('a heading without the word "questions" is not read as one', () => {
  assert.equal(openQuestionsOf('Questions about the API\n\n1. Is it stable?\n'), null);
});
