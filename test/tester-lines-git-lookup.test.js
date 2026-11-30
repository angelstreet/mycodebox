// The tester judges whole "Done when" lines, not the goal check's short labels. Fake names only.
import { test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createGoalStore, approvedRound, taskPartsOf, taskLinesOf, fullLinesOf, quotedGoalOf, OLD_GOAL_MAX, OLD_GOAL_UNTIL } from '../goal-check.js';
import { goalOf, markCut, CUT_MARK } from '../status-honesty.js';
import { suggestionsIn, createSuggestions, ITEM_MAX } from '../suggestions.js';
import { testerBrief } from '../tester-worker.js';

const LONG = 'On the live dashboard, no item of the other project shows under Needs you or the suggestions list, and an item of this project still does, with a screenshot of each';
const LABELLED = 'The fake page: it loads in both themes';
const PROMPT = `Goal: keep the fake page right\nDone when:\n1. ${LONG}\n   after a reload too.\n2. ${LABELLED}\n\nThen stop.\n`;
const WHOLE = [`${LONG} after a reload too.`, LABELLED];

test('a long, wrapped or labelled "Done when" line reaches the tester brief uncut', () => {
  assert.deepEqual(taskLinesOf(PROMPT), WHOLE);
  assert.deepEqual(taskPartsOf(PROMPT), [LONG.slice(0, 120), 'The fake page'], 'the goal check keeps its short labels');
  const store = createGoalStore({ stateDir: tmp('tester-lines-') });
  store.capture('dev', PROMPT);
  const g = store.get('dev');
  const brief = testerBrief({ id: 'int-fake', task: 'T-fake', repo: 'fake', branch: 'b', session: 'dev', state: 'deployed' }, { goal: g.goal, parts: fullLinesOf(g) });
  assert.ok(brief.includes(`1. ${WHOLE[0]}\n2. ${WHOLE[1]}\n`), brief);
});

test('a numbered list without a "Done when" heading keeps its wrapped lines too', () => {
  assert.deepEqual(taskLinesOf('Do:\n1. first part\n   goes on here\n2. second part\n'), ['first part goes on here', 'second part']);
});

test('a goal stored before the lines were kept takes them from the prompt that gives the same labels, never from another', () => {
  const old = { parts: taskPartsOf(PROMPT) };
  assert.deepEqual(fullLinesOf(old, ['', 'Done when:\n1. something else\n2. and more\n', PROMPT]), WHOLE);
  assert.deepEqual(fullLinesOf(old, ['Done when:\n1. something else\n']), [`${old.parts[0]}${CUT_MARK}`, old.parts[1]]);
  assert.deepEqual(fullLinesOf(null, [PROMPT]), []);
});

test('a suggestions round stored before the lines were kept is rebuilt from the ledger items, and left short when two could be it', async () => {
  const store = createGoalStore({ stateDir: tmp('tester-round-') });
  const items = [{ n: 1, text: `Fake fix: ${LONG}` }, { n: 2, text: 'Keep the **fake** page' }];
  await approvedRound({ goals: store, gate: { closedAt: async () => null, drop: async () => {} }, ledger: { newRound() {} }, name: 'dev', approved: items });
  const { lines, ...old } = store.get('dev');
  assert.equal(lines[0], `suggestion 1 - Fake fix - ${LONG}`);
  assert.deepEqual(fullLinesOf(old, [''], items), lines);
  assert.deepEqual(fullLinesOf(old, [''], [...items, { n: 1, text: `${items[0].text} and something else` }]), [`${old.parts[0]}${CUT_MARK}`, lines[1]]);
  assert.deepEqual(fullLinesOf(old, [''], undefined), [`${old.parts[0]}${CUT_MARK}`, old.parts[1]]);
});

test('a suggestion longer than a limit reaches the tester brief whole, or marked as cut', () => {
  const say = (item) => `Suggestions:\nWorth doing:\n1. ${item}\n\nSTATUS: needs-owner: improvement suggestions above, nothing built — should I do 1?`;
  const long = `Close an old failed check once its line passes - ${'when a tester passes the line but reports a separate bug the earlier reopen stays open '.repeat(4)}END-OF-ITEM`;
  assert.ok(long.length > 300);
  assert.equal(suggestionsIn(say(long))[0].text, long);
  // from the ledger item through the approved round's goal to the brief
  const goals = createGoalStore({ stateDir: tmp('tester-cut-') });
  const entry = goals.capture('zz-dev', `Goal: build it\nDone when:\n1. suggestion 1 - ${long}`, 'suggestions');
  const brief = testerBrief({ id: 'int-zz', task: 'T-261130-aaaaaa', session: 'zz-dev' }, { goal: entry.goal, parts: fullLinesOf(entry) });
  assert.ok(brief.includes(`1. suggestion 1 - ${long}`));
  // past a limit: a whole last word and the mark, within the limit; also across wrapped rows
  const huge = 'wording '.repeat(400).trim();
  for (const text of [suggestionsIn(say(huge))[0].text, suggestionsIn(say(`${huge.slice(0, 1400)}\n   ${huge.slice(0, 400)}\n   and a last row`))[0].text]) {
    assert.ok(text.length <= ITEM_MAX && text.endsWith(`wording${CUT_MARK}`), text.slice(-40));
    assert.equal(text.split(CUT_MARK).length, 2, 'one mark');
  }
  assert.ok(taskLinesOf(`Done when:\n1. ${huge}`)[0].endsWith(`wording${CUT_MARK}`));
  assert.ok(goalOf(`Goal: ${huge}`).endsWith(`wording${CUT_MARK}`));
  const label = taskPartsOf(`Done when:\n1. ${huge}`)[0];
  assert.deepEqual(fullLinesOf({ parts: [label] }), [`${label}${CUT_MARK}`], 'a label standing in for its line says so');
  assert.deepEqual(fullLinesOf({ parts: ['A short part'] }), ['A short part']);
  assert.equal(markCut('short', 300), 'short');
});

test('an item stored cut at the old 300 limit is marked once; a whole item of 300 saved later is left alone', () => {
  const stateDir = tmp('tester-cut-old-'), file = join(stateDir, 'suggestions.json');
  const old = 'x'.repeat(300);
  writeFileSync(file, JSON.stringify({ since: 1, s: { 'zz-dev': { items: [{ n: 1, text: old }, { n: 2, text: 'short' }] } }, backlog: [{ session: 'zz-gone', n: 1, text: old }] }));
  const texts = () => createSuggestions({ stateDir }).get('zz-dev').items.map((i) => i.text);
  assert.deepEqual(texts(), [`${old}${CUT_MARK}`, 'short']);
  assert.deepEqual(texts(), [`${old}${CUT_MARK}`, 'short'], 'a reload does not mark twice');
  writeFileSync(file, JSON.stringify({ since: 1, cutMarked: 2, s: { 'zz-dev': { items: [{ n: 1, text: old }] } } }));
  assert.deepEqual(texts(), [old]);
});

test('a goal stored at the old 300 limit says it was cut in the tester brief; others are quoted as stored', () => {
  const old = `${'build the approved improvement suggestions '.repeat(8)}`.slice(0, OLD_GOAL_MAX), at = '2026-11-29T22:20:29.990Z';
  assert.equal(quotedGoalOf({ goal: old, at }), `${old}${CUT_MARK}`);
  assert.ok(testerBrief({ id: 'int-x', task: 'T-x', session: 's' }, { goal: quotedGoalOf({ goal: old, at }) }).includes(`Goal of the task: ${old}${CUT_MARK}\n`));
  assert.equal(quotedGoalOf({ goal: old, at: OLD_GOAL_UNTIL }), old);   // stored under the longer limit
  assert.equal(quotedGoalOf({ goal: old.slice(1), at }), old.slice(1));
  assert.equal(quotedGoalOf(null), '');
});

test('a close reason is kept whole, or says it was cut (bug-761c92fc)', () => {
  const stateDir = tmp('close-why-'), file = join(stateDir, 'suggestions.json');
  const open = (n) => ({ n, text: `item ${n}`, answer: 'yes' });
  writeFileSync(file, JSON.stringify({ since: 1, cutMarked: 2, cutWhys: 3, s: {}, backlog: [1, 2].map((n) => ({ session: 'zz-gone', ...open(n) })) }));
  const s = createSuggestions({ stateDir }), stored = () => JSON.parse(readFileSync(file, 'utf8')).backlog.map((i) => i.closeWhy);
  const long = 'the evidence goes on '.repeat(25).trim(), huge = 'word '.repeat(600);
  assert.ok(s.closeItem('zz-gone', 1, { outcome: 'built', why: long }));
  assert.ok(s.closeItem('zz-gone', 2, { outcome: 'built', why: huge }));
  assert.equal(stored()[0], long);
  assert.ok(stored()[1].length <= ITEM_MAX && stored()[1].endsWith(CUT_MARK));
});

test('close reasons stored cut at 300 are restored from the journal once, else marked (bug-761c92fc)', () => {
  const stateDir = tmp('close-why-old-'), file = join(stateDir, 'suggestions.json');
  const full = 'the whole reason '.repeat(30).trim(), cut = full.slice(0, 300), lost = 'y'.repeat(300);
  writeFileSync(file, JSON.stringify({ since: 1, cutMarked: 2, s: { 'zz-dev': { items: [{ n: 1, text: 'a', closeWhy: cut }, { n: 2, text: 'b', closeWhy: lost }, { n: 3, text: 'c', closeWhy: 'short' }] } } }));
  writeFileSync(join(stateDir, 'suggestions.jsonl'), `not json\n${JSON.stringify({ session: 'zz-dev', n: 1, closed: 'built', why: full })}\n`);
  const whys = () => createSuggestions({ stateDir }).get('zz-dev').items.map((i) => i.closeWhy);
  assert.deepEqual(whys(), [full, `${lost}${CUT_MARK}`, 'short']);
});
