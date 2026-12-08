// public/bot-choices.js: a bot reply's ```choices block (Claude Code's AskUserQuestion shape) becomes a clickable dialog.
import test from 'node:test';
import assert from 'node:assert/strict';
import { choicesOf, answerOf, sendsOnClick, choicesHtml } from '../public/bot-choices.js';
import { messagesHtml } from '../public/bots-view.js';

const BLOCK = (o) => `Two things to settle.\n\n\`\`\`choices\n${JSON.stringify(o)}\n\`\`\`\n`;
const TWO = { questions: [
  { question: 'Who owns the repo?', header: 'Owner', options: [{ label: 'My account', description: 'private first' }, { label: 'An org' }] },
  { question: 'What goes in?', header: 'Content', multiSelect: true, options: ['Source', 'README', 'Tests'] },
] };

test('a choices block: parsed, cleaned and cut out of the text', () => {
  const r = choicesOf(BLOCK(TWO));
  assert.equal(r.body, 'Two things to settle.');
  assert.equal(r.questions.length, 2);
  assert.deepEqual(r.questions[0].options[0], { label: 'My account', description: 'private first' });
  assert.equal(r.questions[1].multi, true);
  assert.deepEqual(r.questions[1].options.map((o) => o.label), ['Source', 'README', 'Tests']);
  // a bare array, too
  assert.equal(choicesOf(BLOCK(TWO.questions)).questions.length, 2);
});

test('a broken block or a one-option question stays text: nothing lost, no dialog', () => {
  const bad = 'Hi\n```choices\n{not json\n```\n';
  assert.deepEqual(choicesOf(bad), { body: bad, questions: [] });
  const one = BLOCK({ questions: [{ question: 'Ok?', options: ['Yes'] }] });
  assert.equal(choicesOf(one).questions.length, 0);
  assert.equal(choicesOf('Just an answer.').questions.length, 0);
});

test('fallback: an "Open questions" list with options gives the same dialog, recommendation marked', () => {
  const r = choicesOf('Done reading.\n\nOpen questions\n1. Visibility of the repo?\n   - (a) Private\n   - (b) Public\n   Recommendation: (a).\n');
  assert.equal(r.questions.length, 1);
  assert.deepEqual(r.questions[0].options.map((o) => [o.label, !!o.rec]), [['Private', true], ['Public', false]]);
});

test('the answer: the label alone for one question; one line each for several; Other text counts; incomplete = ""', () => {
  const { questions } = choicesOf(BLOCK(TWO));
  assert.equal(answerOf(questions, [{ picked: [0] }, { picked: [] }]), '');
  assert.equal(answerOf(questions, [{ picked: [0] }, { picked: [0, 2], other: ' docs ' }]), 'Owner: My account\nContent: Source, Tests, docs');
  assert.equal(answerOf(questions.slice(0, 1), [{ picked: [], other: 'A friend' }]), 'A friend');
  assert.equal(sendsOnClick(questions.slice(0, 1)), true);
  assert.equal(sendsOnClick(questions), false);
  assert.equal(sendsOnClick(questions.slice(1)), false);
});

test('rendered: escaped buttons, an Other field and Send; a past dialog has no live controls', () => {
  const { questions } = choicesOf(BLOCK({ questions: [{ question: 'Pick <b>', options: ['<x>', 'y'] }] }));
  const h = choicesHtml(questions, { msgId: 'm1' });
  assert.match(h, /data-ask="m1"/); assert.match(h, /data-opt="0:0"/); assert.match(h, /data-other="0"/); assert.match(h, /data-ask-send disabled>Send</);
  assert.doesNotMatch(h, /<b>|<x>/);
  const p = choicesHtml(questions, { live: false });
  assert.match(p, /bt-ask past/); assert.match(p, /disabled/); assert.doesNotMatch(p, /data-other|data-ask-send/);
});

test('in the thread: the last reply carries the live dialog, an older one a past one, the JSON never shows', () => {
  const ask = { id: 'b1', from: 'bot', text: BLOCK(TWO), at: '2026-12-08T08:00:00Z' };
  const live = messagesHtml([{ id: 'o1', from: 'owner', text: 'hi', at: ask.at }, ask]);
  assert.match(live, /bt-ask" data-ask="b1"/); assert.doesNotMatch(live, /questions&quot;|"questions"/);
  const past = messagesHtml([ask, { id: 'o2', from: 'owner', text: 'My account', at: ask.at }]);
  assert.match(past, /bt-ask past/);
  assert.match(messagesHtml([ask], { working: true }), /bt-ask past/);
});
