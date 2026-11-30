// The tester judges whole "Done when" lines, not the goal check's short labels. Fake names only.
import { test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createGoalStore, approvedRound, taskPartsOf, taskLinesOf, fullLinesOf, quotedGoalOf, OLD_GOAL_MAX, OLD_GOAL_UNTIL } from '../goal-check.js';
import { goalOf, markCut, CUT_MARK } from '../status-honesty.js';
import { suggestionsIn, createSuggestions, saysBuilt, ITEM_MAX } from '../suggestions.js';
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

test('close reasons the old code cut at 300 are restored from the journal once; others stay (bug-761c92fc)', () => {
  const stateDir = tmp('close-why-old-'), file = join(stateDir, 'suggestions.json');
  const full = 'the whole reason '.repeat(30).trim(), cut = full.slice(0, 300), whole = 'y'.repeat(300);
  writeFileSync(file, JSON.stringify({ since: 1, cutMarked: 2, other: 'kept', s: { 'zz-dev': { items: [{ n: 1, text: 'a', closeWhy: cut }, { n: 2, text: 'b', closeWhy: whole }, { n: 3, text: 'c', closeWhy: 'short' }] } },
    backlog: [{ session: 'zz-gone', n: 1, text: 'd', closed: true, closeWhy: cut }] }));
  const row = (session, n, why) => JSON.stringify({ session, n, closed: 'built', why });
  writeFileSync(join(stateDir, 'suggestions.jsonl'), ['not json', row('zz-dev', 1, full), row('zz-dev', 2, whole), row('zz-gone', 1, full)].join('\n') + '\n');
  createSuggestions({ stateDir, log: {} });
  const d = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(d.s['zz-dev'].items.map((i) => i.closeWhy), [full, whole, 'short']);
  assert.equal(d.backlog[0].closeWhy, full);
  assert.equal(d.other, 'kept');
  assert.ok(d.cutWhys);
});

test('a negated or conditional "built" is not a report that the item is built (2026-11-30)', () => {
  for (const t of ["Ask before a yes: you could answer about work that's already done, and a no wouldn't undo it.", 'Skip the parts which are already merged.', 'List what is already shipped on the page.'])
    assert.equal(saysBuilt(t), false, `${t} (bug-06847111: other work, not this item)`);
  for (const t of ['Nothing is built into the live records.', 'This is not already built.', 'It was never merged, it is not done: nothing got shipped.', 'Wait until it is built.', 'This small fix would help even if no new design is built.', "It isn't already merged.", 'Check it once the page is shipped.'])
    assert.equal(saysBuilt(t), false, t);
  for (const t of ['Built and merged.', 'The check is already built.', 'If you say no I revert it. Already built on a yes.', 'Not needed any more: it was shipped.', 'It was not there before, now merged.', 'Nothing is built for the page; the check got merged.'])
    assert.equal(saysBuilt(t), true, t);
});

test('only the one record wrongly marked built is put back to an approved, unbuilt item', () => {
  const stateDir = tmp('built-correct-'), file = join(stateDir, 'suggestions.json');
  const wrong = () => ({ n: 1, text: 'Restore them. Nothing is built into the live records.', answer: 'built', by: 'session', via: 'listed', built: true });
  writeFileSync(file, JSON.stringify({ since: 1, cutMarked: 2, cutWhys: 3, s: { 'owner-yes-mycodebox-20261130': { items: [wrong()], clear: { at: 1, how: 'built' } }, 'zz-other': { items: [wrong()], clear: { at: 1, how: 'built' } } } }));
  const s = createSuggestions({ stateDir, log: {} });
  const d = JSON.parse(readFileSync(file, 'utf8')), mine = d.s['owner-yes-mycodebox-20261130'];
  assert.deepEqual([mine.items[0].answer, mine.items[0].by, mine.items[0].built, mine.clear], ['yes', 'manager', undefined, undefined]);
  assert.deepEqual(d.s['zz-other'], { items: [wrong()], clear: { at: 1, how: 'built' } });
  assert.ok(s.closeItem('owner-yes-mycodebox-20261130', 1, { outcome: 'built', why: 'done' }));
});

test('bar-alert item 1, never answered, is open again; every other record stays', () => {
  const stateDir = tmp('built-reopen-'), file = join(stateDir, 'suggestions.json');
  const wrong = () => ({ n: 1, text: 'Show it only once. This small fix would help even if no new design is built.', answer: 'built', by: 'session', via: 'listed', built: true, answeredAt: 5 });
  const no = { n: 2, text: 'Add a count.', answer: 'no', by: 'opus', via: 'triage' };
  writeFileSync(file, JSON.stringify({ since: 1, cutMarked: 2, cutWhys: 3, s: { 'bar-alert': { items: [wrong(), no], clear: { at: 1, how: 'triaged' } }, 'zz-other': { items: [wrong()], clear: { at: 1, how: 'built' } } } }));
  const s = createSuggestions({ stateDir, log: {} });
  assert.deepEqual(s.openOf('bar-alert').map((i) => [i.n, i.answer, i.by, i.via, i.built, i.answeredAt]), [[1, undefined, undefined, undefined, undefined, undefined]]);
  const d = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(d.s['bar-alert'].clear, undefined);
  assert.deepEqual(d.s['bar-alert'].items[1], no);
  assert.deepEqual(d.s['zz-other'], { items: [wrong()], clear: { at: 1, how: 'built' } });
  assert.deepEqual(createSuggestions({ stateDir, log: {} }).openOf('bar-alert').map((i) => i.n), [1], 'a second start changes nothing');
});

test('tester-0bcef1fce7 item 1, never answered, is open again; other records stay (bug-06847111)', () => {
  const stateDir = tmp('built-reopen2-'), file = join(stateDir, 'suggestions.json');
  const wrong = () => ({ n: 1, text: "Say so. Without that, you could answer about work that's already done, and a no wouldn't undo it.", answer: 'built', by: 'session', via: 'listed', built: true, answeredAt: 5 });
  writeFileSync(file, JSON.stringify({ since: 1, cutMarked: 2, cutWhys: 3, s: { 'tester-0bcef1fce7': { items: [wrong()], clear: { at: 1, how: 'built' } }, 'zz-other': { items: [wrong()], clear: { at: 1, how: 'built' } } } }));
  const s = createSuggestions({ stateDir, log: {} });
  assert.deepEqual(s.openOf('tester-0bcef1fce7').map((i) => [i.n, i.answer, i.built]), [[1, undefined, undefined]]);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).s['zz-other'], { items: [wrong()], clear: { at: 1, how: 'built' } });
});

test('tester-c1efc8aa2b item 1, misread as built, is recorded as the duplicate of tester-0bcef1fce7 item 1 (bug-06847111)', () => {
  const stateDir = tmp('built-dup-'), file = join(stateDir, 'suggestions.json');
  const wrong = () => ({ n: 1, text: 'When a withdrawn approval comes back to you, show on its row that the session has reported done since the approval.', answer: 'built', by: 'session', via: 'listed', built: true, answeredAt: 5 });
  writeFileSync(file, JSON.stringify({ since: 1, cutMarked: 2, cutWhys: 3, s: { 'tester-c1efc8aa2b': { items: [wrong()], clear: { at: 1, how: 'built' } }, 'zz-other': { items: [wrong()] } } }));
  createSuggestions({ stateDir, log: {} });
  const d = JSON.parse(readFileSync(file, 'utf8'));
  const i = d.s['tester-c1efc8aa2b'].items[0];
  assert.deepEqual([i.answer, i.built], ['duplicate', undefined]); assert.match(i.why, /tester-0bcef1fce7 item 1/);
  assert.deepEqual(d.s['zz-other'], { items: [wrong()] });
});
