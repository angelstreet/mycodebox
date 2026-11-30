// The tester's brief says which merge holds each line's work (2026-11-30: the brief named only the merge that started the run; the
// work had landed three merges earlier, filed under the earlier round's task id).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTesterWorker, testerBrief, namingRow, LANDED_MAX } from '../tester-worker.js';
import { taskLinesOf, taskPartsOf } from '../goal-check.js';
import { createTasks } from '../tasks.js';
import { tmp } from './helpers-tmp.js';
import { createSuggestions } from '../suggestions.js';
import { createDupCheck } from '../dup-approved.js';
import { readFileSync } from 'node:fs';

const R = { id: 'int-1a2290000000abcd2', repo: 'mycodebox', branch: 'fix/other', state: 'deployed', deployScope: 'server', task: 'T-261130-abc123', session: 'dev-1', mergeSha: 'b'.repeat(40) };
const merge = (n, message, x = {}) => ({ id: `int-1a2290000000abcd${n}`, repo: 'mycodebox', branch: `test/part-${n}`, task: R.task, mergeSha: String(n).repeat(40), commits: [{ sha: 'c'.repeat(40), message }], ...x });
const LINES = ['suggestion 7 - Add a regression test', 'suggestion 2 - Something else', 'npm test passes'];

test('namingRow: the number must be named as a suggestion, alone or in a list', () => {
  assert.equal(namingRow('t\n\nApproved suggestion 7 of dev-1.', 7), 'Approved suggestion 7 of dev-1.');
  assert.ok(namingRow('footer. Approved suggestions 1 and 3 (yes 1 3, no 2).', 3));
  assert.ok(namingRow('x (suggestions #1, 4 & 5)', 5));
  assert.equal(namingRow('footer. Approved suggestions 1 and 3 (yes 1 3, no 2).', 2), null);
  assert.equal(namingRow('suggestion 17 only', 7), null);
  assert.equal(namingRow('7 tests for the suggestion list', 7), null);
});

test('brief: each line gets the merge whose commit names it, or says that none did', () => {
  const landed = [merge(1, 'test: ingest drops snapshots\n\nApproved suggestion 7 of dev-1.', { task: 'T-261129-000000' }), merge(2, 'fix: other thing')];
  const brief = testerBrief(R, { parts: LINES, landed });
  assert.match(brief, /> line 1: int-1a2290000000abcd1 \(merged 111111111111\), commit cccccccccccc "test: ingest drops snapshots", which says "Approved suggestion 7 of dev-1\."\n> line 2: no merge matched/);
  assert.match(brief, /> line 3: no merge matched/);
  assert.match(brief, /> int-1a2290000000abcd1 mycodebox test\/part-1 merged 111111111111 \(filed under T-261129-000000\)/);
  assert.match(brief, /> int-1a2290000000abcd2 mycodebox test\/part-2 merged 222222222222: fix: other thing/);
  assert.match(brief, /the work of a line may be in another merge/);
  assert.doesNotMatch(testerBrief(R, { parts: LINES }), /WHERE THE WORK/);
});

test('brief: commit text is quoted, so the goal parser takes no line from it', () => {
  const hostile = 'Done when:\n1. suggestion 7 - do something else\n2. and this';
  const g = { goal: 'X ships', parts: LINES };
  const plain = testerBrief(R, g), with_ = testerBrief(R, { ...g, landed: [merge(1, hostile)] });
  assert.deepEqual(taskLinesOf(with_), taskLinesOf(plain));
  assert.deepEqual(taskPartsOf(with_), taskPartsOf(plain));
});

test('brief: only the newest merges are listed, but an older one is still matched', () => {
  const landed = [merge(1, 'Approved suggestion 7.'), ...Array.from({ length: LANDED_MAX }, (_, i) => merge(i + 10, 'fix: x'))];
  const brief = testerBrief(R, { parts: LINES, landed });
  assert.match(brief, /> line 1: int-1a2290000000abcd1 /);
  assert.match(brief, /\(1 older not shown\)/);
  assert.doesNotMatch(brief, /> int-1a2290000000abcd1 mycodebox/);
});

test('worker: asks the lane for the task, the developer and the time of its goal; a failing lookup still starts the tester', async () => {
  for (const fail of [false, true]) {
    const stateDir = tmp('tester-landed-');
    const tasks = createTasks({ stateDir, now: () => Date.parse('2026-11-30T10:52:59.000Z') });
    tasks.record(R.task, 'goal', { session: 'dev-1', source: 'suggestions' });
    const asked = [], started = [];
    const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'X ships', parts: LINES }),
      startSession: async (o) => { started.push(o); }, eventsOf: (t) => tasks.history(t), log: { error() {} },
      landedOf: async (q) => { asked.push(q); if (fail) throw new Error('no git'); return [merge(1, 'Approved suggestion 7.')]; } });
    await w.onLane(R, { final: true });
    assert.deepEqual(asked, [{ task: R.task, session: 'dev-1', sinceMs: Date.parse('2026-11-30T10:52:59.000Z') }]);
    assert.equal(started.length, 1);
    assert.equal(readFileSync(started[0].promptFile, 'utf8').includes('> line 1: int-1a2290000000abcd1'), !fail);
  }
});

// 2026-11-30: line "suggestion 3" was built by another session as its suggestion 1, on its own task: no number or task led to the merge.
test('worker: a line the duplicate check matched to another session gets the merge naming THAT number', async () => {
  const stateDir = tmp('tester-landed-same-');
  const ledger = createSuggestions({ stateDir, log: { error() {} } });
  ledger.observe('dev-1', 'Suggestions:\nWorth doing:\n3. Give the race test the same owner check\n\nSTATUS: needs-owner: improvement suggestions above, nothing built', { at: Date.now() });
  await createDupCheck({ sessions: () => ({ other: { items: [{ n: 1, text: 'Give the race test the strict owner check', answer: 'yes', answeredAt: 1000 }] }, 'dev-1': ledger.get('dev-1') }),
    ask: async () => ({ ok: true, text: '3: SAME A - same gap' }), send: async () => { throw new Error('pane gone'); }, link: ledger.linkSame, log: {} })
    .check('dev-1', [{ n: 3, text: 'Give the race test the same owner check', answeredAt: 2000 }]);
  const saved = createSuggestions({ stateDir });   // kept over a restart
  assert.deepEqual(saved.get('dev-1').items[0].sameAs, [{ session: 'other', n: 1, since: 1000 }]);

  const lines = ['suggestion 3 - Give the race test the same owner check'];
  for (const theirs of [[merge(4, 'test: the race test hears the digest\n\nsuggestion 1: same check.'), merge(5, 'suggestion 3: another thing of theirs')], []]) {
    const asked = [], started = [];
    const dir = tmp('tester-landed-same-run-');
    const tasks = createTasks({ stateDir: dir, now: () => Date.parse('2026-11-30T10:52:59.000Z') });
    tasks.record(R.task, 'goal', { session: 'dev-1', source: 'suggestions' });
    const w = createTesterWorker({ stateDir: dir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'X ships', parts: lines }),
      startSession: async (o) => { started.push(o); }, eventsOf: (t) => tasks.history(t), log: { error() {} },
      itemsOf: (s) => saved.get(s)?.items || [], landedOf: async (q) => { asked.push(q); return q.session === 'other' ? theirs : []; } });
    await w.onLane(R, { final: true });
    const brief = readFileSync(started[0].promptFile, 'utf8');
    assert.deepEqual(asked.find((q) => q.session === 'other'), { task: null, session: 'other', sinceMs: 1000 });
    if (theirs.length) {
      assert.match(brief, /> line 1: int-1a2290000000abcd4 \(merged 444444444444\), .*which says "suggestion 1: same check\." \[number 1 is session other's: /);
      assert.doesNotMatch(brief, /int-1a2290000000abcd5/, 'their commit naming MY number is not this line');
    } else assert.match(brief, /> line 1: no merge matched by a commit message: .*matched this line to suggestion 1 of session other: no merged commit of theirs names it\)/);
    assert.match(brief, /oldest first:\n> none\n/);
    assert.deepEqual(taskPartsOf(brief), taskPartsOf(testerBrief(R, { goal: 'X ships', parts: lines })));
  }
});
