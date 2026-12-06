// Session goalenclosure (2026-12-06): a good answer to the goal question was replaced by a Stop hook resend, then the owner asked
// something else, and that newer reply was graded against the old question.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createGoalGate, createGoalStore } from '../goal-check.js';
import { goalExchangeOf } from '../conversation.js';

const GOAL = 'if in reader we see the goal mentioned before summary better to put it in the same enclosure';
const FIRST = 'Summary:\n- The Goal now sits in the box.\n\nSTATUS: done — Goal inside the box';
const GOOD = 'Goal: put the reader goal in the summary enclosure. Reached: public/app.js:3689, commit 91a58f20.\n\nSTATUS: done — Goal inside the box, deployed';
const RESEND = 'Summary:\n- The Goal now sits in the box.\n\nSTATUS: done — Goal inside the box, deployed';
const NEWER = 'Summary:\n- A repeated line is shown once.\n\nSTATUS: done — repeated line shown once';

const user = (text, extra = {}) => JSON.stringify({ type: 'user', message: { content: text }, ...extra });
const agent = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const QUESTION = user('Goal check: Goal as given: "x". Did you reach it?');
const HOOK = user('Stop hook feedback:\nClosing check: add `Summary:`', { isMeta: true });

test('exchange: the reply before a Stop hook resend is kept; harness messages are not a new ask, the owner\'s are', () => {
  const rows = [user('the task'), agent(FIRST), QUESTION, agent(GOOD), HOOK, agent(RESEND), user('Integration int-1a24c858878529460: merged')];
  assert.deepEqual(goalExchangeOf(rows.join('\n')), { replies: [GOOD, RESEND], newAsk: false });
  const typed = [{ sig: 'your summary is missing, add it', by: 'harness' }];
  assert.equal(goalExchangeOf([...rows, user('Your summary is missing, add it')].join('\n'), typed).newAsk, false);
  assert.deepEqual(goalExchangeOf([...rows, user('<pasted_content id="1">\nalso hide the duplicate line\n</pasted_content id="1">'), agent(NEWER)].join('\n')), { replies: [GOOD, RESEND], newAsk: true });
  assert.equal(goalExchangeOf([user('the task'), agent(FIRST)].join('\n')), null);
});

async function asked(exchange) {
  const g = createGoalGate({ stateDir: tmp('goal-ex-'), goalOf: async () => GOAL, exchangeOf: async () => exchange });
  const d = await g.evaluate({ name: 's', text: FIRST, doneAt: 1000 });
  assert.equal(d.kind, 'ask');
  await g.sent('s', d);
  assert.equal(g.waiting('s'), true);
  return g;
}

test('gate: an earlier reply with evidence is accepted although the resend dropped it', async () => {
  const g = await asked({ replies: [GOOD, RESEND], newAsk: false });
  assert.equal((await g.evaluate({ name: 's', text: RESEND, doneAt: Date.now() + 5000 })).kind, 'accepted');
  assert.equal(g.waiting('s'), false);
});

test('gate: after a new message of the owner the question is dropped, and the newer reply is not graded', async () => {
  const g = await asked({ replies: [RESEND], newAsk: true });
  assert.equal(await g.evaluate({ name: 's', text: NEWER, doneAt: Date.now() + 5000 }), null);
  assert.equal(g.waiting('s'), false);
  assert.equal(await g.evaluate({ name: 's', text: `${NEWER} again`, doneAt: Date.now() + 9000 }), null, 'not asked again about the old goal');
});

test('gate: with no new message and no evidence anywhere the reply is still bounced', async () => {
  const g = await asked({ replies: [RESEND], newAsk: false });
  assert.equal((await g.evaluate({ name: 's', text: RESEND, doneAt: Date.now() + 5000 })).kind, 'reply-rejected');
});

test('a Goal inside a pasted transcript is not the task; a written Goal still is', () => {
  const store = createGoalStore({ stateDir: tmp('goal-q-') });
  const q = 'when is the ai check done, it seems it triggered early\n\ndont edit code, explain\n\nSTATUS: done — box moved\nGoal: hide a STATUS line shown outside the box.';
  assert.match(store.capture('q', q).goal, /^when is the ai check done/);
  assert.equal(store.capture('w', 'Goal: fix the reader.\nEnd with STATUS: done.').goal, 'fix the reader.');
});
