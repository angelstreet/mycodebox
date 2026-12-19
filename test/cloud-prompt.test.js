// The cloud prompt box in a card's reader (public/cloud-prompt.js): pure HTML, no DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudPromptHtml, picksComplete, answersOf } from '../public/cloud-prompt.js';

const perm = { requestId: 'r1', tool: 'mcp__x__add_repo', display: 'Add Repo', server: 'x', fields: [['repo', '<b>demo</b>']], questions: null };
const ask = { requestId: 'r2', tool: 'AskUserQuestion', fields: [], questions: [
  { question: 'Q1?', header: 'One', multi: false, options: [{ label: 'A', description: 'a' }, { label: 'B' }] },
  { question: 'Q2?', multi: true, options: [{ label: 'X' }, { label: 'Y' }] }] };

test('a permission shows its tool and escaped fields with Allow and Deny', () => {
  const h = cloudPromptHtml([perm]);
  assert.match(h, /Permission: x — Add Repo/);
  assert.match(h, /&lt;b&gt;demo&lt;\/b&gt;/);
  assert.match(h, /data-cpa="allow" data-req="r1">Allow/);
  assert.match(h, /data-cpa="deny" data-req="r1">Deny/);
  assert.equal(cloudPromptHtml([]), '');
});

test('questions: options are buttons, the picked one is on, Send waits for every question', () => {
  assert.match(cloudPromptHtml([ask]), /Send answer/);
  assert.match(cloudPromptHtml([ask]), /disabled>Send answer/);
  const picks = new Map([['r2', { 'Q1?': ['B'], 'Q2?': ['X', 'Y'] }]]);
  const h = cloudPromptHtml([ask], picks);
  assert.match(h, /class="cpa-opt on"[^>]*data-label="B"/);
  assert.doesNotMatch(h, /disabled>Send answer/);
  assert.equal(picksComplete(ask, picks.get('r2')), true);
  assert.equal(picksComplete(ask, { 'Q1?': ['A'] }), false);
  assert.deepEqual(answersOf(ask, picks.get('r2')), { 'Q1?': 'B', 'Q2?': 'X, Y' });
  const single = { ...ask, questions: [ask.questions[0]] };
  assert.doesNotMatch(cloudPromptHtml([single]), /Send answer/, 'one plain question sends on the tap');
});
