// Goal check (owner 2026-11-11, goal-check.js): the owner's "did you reach the goal?" asked by the harness, fix-first for filed leftovers,
// at most 2 bounces per session per day. The example done line from the owner's report is replayed through the gate and must bounce.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createGoalGate, createGoalStore, goalReplyOf, taskPartsOf, partsWithoutEvidence, leftoverIdsOf, touchedLeftovers, evidenceOf, goalQuestion, BOUNCES_PER_DAY } from '../goal-check.js';
import { createDoneCheck } from '../done-check.js';

// the owner's example (2026-11-11): it passed the closing-review and STATUS-vocabulary checks
const EXAMPLE = 'Fixed three bugs in the lease lane.\n\nSTATUS: done — resolved bug-3fbdd970, bug-430a348e, bug-b6a0056d · closing review: docs none needed · leftovers bug-827764ef, bug-2f32e7a7, bug-8fc8fc0d, bug-03ccc6a7, bug-80bdcdc1 · unverified: none · bugs: none';
const LEFT = ['bug-827764ef', 'bug-2f32e7a7', 'bug-8fc8fc0d', 'bug-03ccc6a7', 'bug-80bdcdc1'];
const GOAL = 'Fix the lease deploy catch-up so a strict multi-host catch-up no longer blocks claims on every host';
const CLEAN = 'STATUS: done — catch-up fixed · goal: achieved · evidence: int-1a1cbfa071 · closing review: docs REFERENCE.md · leftovers none · unverified none · bugs: none';
const day0 = Date.parse('2026-11-11T09:00:00Z');

function gate({ bugs = [], touched = [], goal = GOAL, now } = {}) {
  const records = [];
  const g = createGoalGate({ stateDir: tmp('goal-check-'), goalOf: async () => goal, bugsOf: async () => bugs, touchedOf: async () => touched, record: async (e) => { records.push(e); }, now });
  return { g, records };
}

test('parsing: the example line lists five filed leftovers; none / text lists give none', () => {
  assert.deepEqual(leftoverIdsOf(EXAMPLE), LEFT);
  assert.deepEqual(leftoverIdsOf(CLEAN), []);
  assert.deepEqual(leftoverIdsOf('STATUS: waiting: int-1a2b3c4d · leftovers bug-827764ef, bug-2f32e7a7'), [], 'only a done line counts');
});

test('touched area: filed by the session or naming a changed file; host / credentials / owner-floor reasons and resolved bugs do not count', () => {
  const bugs = [
    { id: 'bug-827764ef', session: 'lease-fix', why: 'large', reason: 'needs a refactor', title: 'catch-up queue' },
    { id: 'bug-2f32e7a7', session: 'other', why: 'other-area', title: 'lease-service.js readyCatchUp holds every host' },
    { id: 'bug-8fc8fc0d', session: 'lease-fix', why: 'host-or-device', title: 'vpt-pi3 down' },
    { id: 'bug-03ccc6a7', session: 'lease-fix', why: 'large', resolved: true, title: 'x' },
    { id: 'bug-80bdcdc1', session: 'someone', why: 'large', title: 'unrelated dashboard css' },
  ];
  const got = touchedLeftovers(LEFT, { bugs, touched: ['lease-service.js', 'test/lease-service.test.js'], name: 'lease-fix' }).map((x) => x.id);
  assert.deepEqual(got, ['bug-827764ef', 'bug-2f32e7a7']);
  assert.equal(touchedLeftovers(['bug-deadbeef1'], {}).length, 1, 'an id the store does not know counts: the session named it');
});

test('REPLAY: the owner\'s example done line bounces with the fix-first rule and each bug\'s why-not-fixed text', async () => {
  const bugs = LEFT.map((id, i) => ({ id, session: 'lease-fix', why: i % 2 ? 'other-area' : 'large', reason: `reason ${i}`, title: `leftover ${i}` }));
  const { g } = gate({ bugs, now: () => day0 });
  const d = await g.evaluate({ name: 'lease-fix', text: EXAMPLE, doneAt: day0 });
  assert.equal(d.kind, 'fix-first');
  assert.equal(d.bounce, true);
  assert.deepEqual(d.leftovers, LEFT);
  assert.match(d.message, /lists 5 filed leftovers in the area you touched/);
  assert.match(d.message, /bug-827764ef \(why-not-fixed: large — "reason 0"/);
  assert.match(d.message, /small and you have the repro/);
  assert.match(d.message, /found-bug --claim <id>/);
  // the same replay with an empty bug store (Mac, or ids the store does not know) bounces too
  const { g: g2 } = gate({ now: () => day0 });
  assert.equal((await g2.evaluate({ name: 'mac:x-abc123', text: EXAMPLE, doneAt: day0, remote: true })).kind, 'fix-first');
});

test('the owner\'s question: asked once per done, quoting the goal; the reply needs the goal restated and evidence', async () => {
  let t = day0;
  const { g } = gate({ now: () => t });
  const s = { name: 'lease-fix', text: CLEAN, doneAt: t };
  const q = await g.evaluate(s);
  assert.equal(q.kind, 'ask');
  assert.equal(q.message, goalQuestion(GOAL));
  assert.match(q.message, /^Goal check: Goal as given: "Fix the lease deploy catch-up .*". Did you reach it\? Quote the evidence for each part.*If not, continue/);
  await g.sent('lease-fix', q);
  assert.equal(await g.evaluate(s), null, 'once per done: the same turn is not asked again');
  // the reply: "yes" with no restatement and no evidence -> bounced
  t += 60e3;
  const bad = await g.evaluate({ name: 'lease-fix', text: 'Yes, all done.\nSTATUS: done — catch-up fixed · goal: achieved · closing review: docs none needed · leftovers none · unverified none · bugs: none', doneAt: t });
  assert.equal(bad.kind, 'reply-rejected');
  assert.match(bad.message, /restatement of the goal/);
  assert.match(bad.message, /evidence for each part/);
  await g.sent('lease-fix', bad);
  // the reply that restates the goal and cites evidence -> accepted
  t += 60e3;
  const good = `Goal as given: fix the lease deploy catch-up so a strict multi-host catch-up no longer blocks claims on every host.
1. catch-up queued per skipped host: lease-service.js:412, test/lease-service.test.js 14/14 tests pass
2. claims on other hosts not blocked: integration int-1a1cbfa071dec326e merged, commit 3fa1004
STATUS: done — catch-up fixed · goal: achieved · evidence: int-1a1cbfa071dec326e · closing review: docs none needed · leftovers none · unverified none · bugs: none`;
  const ok = await g.evaluate({ name: 'lease-fix', text: good, doneAt: t });
  assert.equal(ok.kind, 'accepted');
  assert.ok(ok.evidence.includes('file') && ok.evidence.includes('run id'));
  assert.equal(ok.reflect, undefined, 'goal met: nothing rides on the acceptance (no reflection round)');
  await g.sent('lease-fix', ok);
  assert.equal(await g.evaluate({ name: 'lease-fix', text: good, doneAt: t }), null, 'accepted: quiet');
  // bug-724947cb: the server re-stamps doneAt of the same finished turn; the same text is not asked again
  assert.equal(await g.evaluate({ name: 'lease-fix', text: good, doneAt: t + 10 * 60e3 }), null, 'same text, later doneAt: quiet');
  assert.equal(await g.evaluate({ name: 'lease-fix', text: good.replace(/\n/g, '\n  '), doneAt: t + 20 * 60e3 }), null, 'rewrapped pane text: quiet');
  const snap = await g.snapshot();
  assert.equal(snap.sessions['lease-fix'].bouncedToday, 1, 'the question itself is not a bounce; the rejected reply is');
});

test('a reply that says part of the goal is not reached is not accepted, even with evidence', () => {
  const r = goalReplyOf('Goal: fix the lease deploy catch-up for multi-host claims. Part 2 is not yet verified, lease-service.js:412 changed.', GOAL);
  assert.equal(r.ok, false);
  assert.match(r.missing.join(' '), /not yet verified/);
  assert.deepEqual(evidenceOf('p95 1.8 s on stb4, screenshot frame_0012.png'), ['screenshot', 'KPI number']);
  assert.equal(goalReplyOf('Goal: ship the thing. Evidence: https://example.test/report/1', '').ok, true, 'no goal recorded: an explicit "Goal:" line restates it');
});

test('max 2 bounces per session per day, then the manager is told once; a new day starts again; nothing is closed', async () => {
  let t = day0;
  const { g, records } = gate({ now: () => t });
  for (let i = 0; i < BOUNCES_PER_DAY; i++) {
    t += 60e3;
    const d = await g.evaluate({ name: 's1', text: EXAMPLE.replace('Fixed', `Fixed ${i}`) + ` #${i}`, doneAt: t });
    assert.equal(d.kind, 'fix-first');
    await g.sent('s1', d);
  }
  t += 60e3;
  const c = await g.evaluate({ name: 's1', text: EXAMPLE + ' again', doneAt: t });
  assert.equal(c.kind, 'capped');
  assert.equal(c.message, undefined, 'nothing is typed once capped');
  assert.equal(records.length, 1);
  assert.match(records[0].title, /s1: done bounced 2 times today by the goal check/);
  t += 60e3;
  await g.evaluate({ name: 's1', text: EXAMPLE + ' once more', doneAt: t });
  assert.equal(records.length, 1, 'the manager is told once per day');
  assert.deepEqual((await g.snapshot()).sessions.s1, { bouncedToday: 2, capped: true, waitingForReply: false });
  t += 24 * 3600e3;
  assert.equal((await g.evaluate({ name: 's1', text: EXAMPLE + ' next day', doneAt: t })).kind, 'fix-first');
});

test('a Mac stop under the loop guard (stop_hook_active) is never answered; a bounce goes to the manager', async () => {
  const { g, records } = gate({ now: () => day0 });
  const d = await g.evaluate({ name: 'mac:x-abc123', text: EXAMPLE, doneAt: day0, remote: true, canAnswer: false });
  assert.equal(d.message, null);
  assert.equal(d.unanswerable, true);
  assert.equal(records.length, 1);
});

test('goal store: captured at start from the prompt (preamble skipped); the first capture wins unless a later one is an explicit Goal: line', () => {
  const store = createGoalStore({ stateDir: tmp('goals-') });
  const prompt = 'Ship rule (owner 2026-11-11): after a change run the touched tests.\nFix the Apple TV menu edge on appletv-orchtnet. More text.\nYour worktree is ready: /w';
  assert.equal(store.capture('s', prompt, 'cbsession').goal, 'Fix the Apple TV menu edge on appletv-orchtnet.');
  assert.equal(store.capture('s', 'something else', 'mac').goal, 'Fix the Apple TV menu edge on appletv-orchtnet.');
  assert.equal(store.capture('s', '# T\nGoal: the menu edge passes 3/3 runs', 'handover').goal, 'the menu edge passes 3/3 runs');
  assert.equal(store.get('s').source, 'handover');
  assert.equal(store.get('nobody'), null);
});

test('done-check (H): the example line on a codebox pane gets the fix-first push; a clean line gets the question; counts in the snapshot', async () => {
  const dir = tmp('done-goal-');
  const sent = [];
  const { g } = gate({ now: () => day0 });
  const sessions = [
    { name: 'lease-fix', cwd: '/w/none', text: EXAMPLE, doneAt: day0 },
    { name: 'clean', cwd: '/w/none', text: CLEAN, doneAt: day0 },
    { name: 'busy', cwd: '/w/none', text: CLEAN, doneAt: day0, working: true },
  ];
  const dc = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('not a repo'); }, listDone: async () => sessions, send: async (n, x) => { sent.push([n, x]); }, now: () => day0, goalGate: g });
  const r = await dc.tick();
  assert.deepEqual(sent.map(([n]) => n), ['lease-fix', 'clean']);
  assert.match(sent[0][1], /^Goal check: your done line lists 5 filed leftovers/);
  assert.match(sent[1][1], /^Goal check: Goal as given: /);
  assert.deepEqual(r.goalCheck.bounced, ['lease-fix']);
  assert.deepEqual(r.goalCheck.asked, ['clean']);
  const r2 = await dc.tick();
  assert.equal(sent.length, 2, 'once per done turn');
  assert.deepEqual(r2.goalCheck.asked, []);
  assert.equal((await g.snapshot()).sessions['lease-fix'].bouncedToday, 1);
  assert.ok(JSON.parse(readFileSync(join(dir, 'done-check.json'), 'utf8')));
});

// bug-15b77282: evidence per numbered part of the task, not one reference for the whole reply
const TASK = `Ship rule (owner 2026-11-11): after a change run the touched tests.
Owner (2026-11-11): agents say done too early.
Build (mycodebox repo):
1. Goal-check gate in the done-check: before a done line is accepted, ask the owner's question.
2. Capture the goal at session start so the question quotes it.
3. Works for codebox sessions and the Mac hook; count of bounced dones shown in manager-status-scan.
Report with evidence.
Your worktree is ready: /w

0. First command: git worktree list
1. Read the handover: x
2. Write a short summary of the current state
3. Then do the work`;

test('task parts: the first numbered list of the task, not the cbsession preamble steps; labels before a colon', () => {
  assert.deepEqual(taskPartsOf(TASK), ['Goal-check gate in the done-check', 'Capture the goal at session start so the question quotes it.', 'Works for codebox sessions and the Mac hook; count of bounced dones shown in manager-status-scan.']);
  assert.deepEqual(taskPartsOf('Fix the menu edge. 1. only one item'), []);
  // the store keeps a bare list only for a written brief: one with a `Goal:` line or a `Done when:` block (2026-12-11)
  assert.equal(createGoalStore({ stateDir: tmp('goals-p-') }).capture('s', `Goal: agents stop saying done too early\n${TASK}`).parts.length, 3);
  assert.equal(createGoalStore({ stateDir: tmp('goals-p-') }).capture('s', TASK).parts.length, 0);
});

test('per-part evidence: one reference for the whole reply is not enough when the task has numbered parts; the question lists the parts', async () => {
  const parts = taskPartsOf(TASK);
  const goal = 'agents say done too early';
  const one = 'Goal: agents say done too early is fixed.\n1. gate: goal-check.js:150\n2. goal captured at start\n3. Mac hook works\nSTATUS: done';
  const r = goalReplyOf(one, goal, parts);
  assert.equal(r.ok, false);
  assert.deepEqual(r.partsMissing, [2, 3]);
  assert.match(r.missing.join(' '), /evidence for part 2 \(Capture the goal at session start/);
  const all = 'Goal: agents say done too early is fixed.\n1. gate: goal-check.js:150\n2. goal captured at session start: server.js:1040, test/goal-check.test.js\n- Mac hook and manager-status-scan count: int-1a1cc3a35a24de13d\nSTATUS: done';
  assert.deepEqual(partsWithoutEvidence(all, parts), [], 'by number or by two of the part\'s words');
  assert.equal(goalReplyOf(all, goal, parts).ok, true);
  const g2 = createGoalGate({ stateDir: tmp('goal-p-'), goalOf: async () => goal, partsOf: async () => parts });
  const q = await g2.evaluate({ name: 'p', text: CLEAN, doneAt: day0 });
  assert.match(q.message, /Parts: 1\. Goal-check gate in the done-check 2\. Capture the goal/);
  await g2.sent('p', q);
  assert.equal((await g2.evaluate({ name: 'p', text: one, doneAt: day0 + 60e3 })).kind, 'reply-rejected');
});

// harness-done-honest (2026-11-11): the goal check judges evidence per Done-when item, not a count of goal words
import { taskPartsOf as _parts, goalReplyOf as _reply } from '../goal-check.js';
test('Done when items are the parts; a reply with one evidenced line per item is accepted whatever words it uses', () => {
  const prompt = 'Goal: A session can no longer end on STATUS: done while its own line says the work is not done, on codebox and on the Mac\nDone when:\n1. A done line with a not-done phrase is refused. Replay: 27 caught.\n2. The goal check asks for evidence per Done-when item.\n3. cbsession requires Goal + Done when.\n';
  const parts = _parts(prompt);
  assert.equal(parts.length, 3);
  const reply = '1. refusal: status-honesty.js:60, replay 26 caught (int-1a1cc5388f884ffdb)\n2. goal-check.js:121, test/goal-check.test.js 33/33 tests pass\n3. cbsession brief check, commit 3fa1004ab\nSTATUS: done — x · goal: achieved · evidence: int-1a1cc5388f884ffdb';
  const r = _reply(reply, prompt.split('\n')[0].slice(6), parts);
  assert.equal(r.ok, true, r.missing.join('; '));
  assert.equal(_reply('1. refusal: status-honesty.js:60\n2. goal-check.js:121', 'x'.repeat(5), parts).ok, false, 'part 3 has no evidence');
});

test('goal reply: a "Goal:" line whose first word is short still restates the goal', () => {
  const r = goalReplyOf('Goal: in read mode, one click jumps to your last request. 1. pass, public/app.js:2244, int-1a20385ab231e9ec6', '');
  assert.equal(r.restated, true);
  assert.equal(r.ok, true);
  assert.equal(goalReplyOf('STATUS: done · goal: achieved · evidence: public/app.js:1', '').restated, false, '"goal: achieved" is not a restatement');
});

test('a restatement is judged on meaning, not exact words (suggestion 2, 2026-12-05)', () => {
  // too-ping-pong-duplicated's goal, replayed: the accepted reply at 08:20 named 2 of the words an exact count wanted 3 of.
  const goal = '@/home/u/up/a.png too many ping pong duplicated summary in int-wordy session explain why';
  const replied = 'The int-wordy session repeated its summaries because two checks disagreed. Evidence: plain-ask.js:47, int-1a2453c506130e3f5';
  const r = goalReplyOf(replied, goal);
  assert.equal(r.restated, true, r.missing.join('; '));
  assert.equal(r.ok, true);
  assert.equal(goalReplyOf('The summary alone. Evidence: plain-ask.js:47', goal).restated, false, 'one meaningful word is not a restatement');
  assert.equal(goalReplyOf('too many things. Evidence: plain-ask.js:47', goal).restated, false, 'generic words every reply can carry do not count');
  assert.equal(goalReplyOf('The weather is fine. Evidence: plain-ask.js:47', goal).restated, false);
});

test('a goal that is only an uploaded screenshot is restated by any reply with evidence (2026-11-25)', () => {
  const goal = '@/home/jndoye/.ghosty/uploads/1795591337138-34375f-Screenshot_2026-11-25_at_08.22.10.png';
  const r = goalReplyOf('Key 1 and mute now match key 2 height. Evidence: /tmp/shots/ble-panel-after.png, int-1a2147ed25cab35f7', goal);
  assert.equal(r.restated, true);
  assert.equal(r.ok, true);
  assert.equal(goalReplyOf('Fixed it.', goal).ok, false, 'still needs evidence');
  const mixed = goalReplyOf('Done. Evidence: /tmp/x.png', '@/home/u/up/a.png reduce height of key mute and key zero');
  assert.equal(mixed.restated, false, 'a goal with words beside the screenshot still needs them restated');
});

test('a `Reopens task:` line is followed only while that task is reopened', () => {
  const asked = [];
  const open = new Set(['T-261130-aaaaaa']);
  const events = [];
  const store = createGoalStore({ stateDir: tmp('goals-reopen-'), newTask: () => 'T-261130-bbbbbb', isReopened: (t) => (asked.push(t), open.has(t)), onTask: (name, e) => events.push([name, e.task]) });
  const brief = (id) => `Goal: fix the reopened thing.\nReopens task: ${id}\nDone when:\n1. it works`;
  assert.equal(store.capture('a', brief('T-261130-aaaaaa')).task, 'T-261130-aaaaaa');
  assert.equal(store.taskOf('a'), 'T-261130-aaaaaa', 'what the lane stamps on its requests');
  assert.equal(store.capture('b', brief('T-261130-cccccc')).task, 'T-261130-bbbbbb', 'closed or unknown: a new task');
  assert.equal(store.capture('c', 'Goal: fix it.\nThe line `Reopens task: T-261130-aaaaaa` is how a follow-up names it.').task, 'T-261130-bbbbbb', 'quoted in prose: not followed');
  assert.deepEqual(asked, ['T-261130-aaaaaa', 'T-261130-cccccc']);
  assert.deepEqual(events[0], ['a', 'T-261130-aaaaaa']);
  const off = createGoalStore({ stateDir: tmp('goals-reopen-off-'), newTask: () => 'T-261130-bbbbbb', taskIds: () => false, isReopened: () => true });
  assert.equal(off.capture('a', brief('T-261130-aaaaaa')).task, undefined, 'taskIds off: no id at all');
});

// suggestion 6: a session that starts from another session's closing text took its three result rows as its own "Done when" lines,
// and the done check judged it against them. The rows of a Verification block answer the list; they never are the list.
test('the numbered rows of a Verification block are results, not the Done-when list (suggestion 6)', () => {
  const pasted = 'Submitted documentation only.\n\nVerification:\n\n1. pass — Number in filename and heading.\n2. pass — Links and task title updated.\n3. not checked — Link tests passed; merge pending.\n\nSTATUS: waiting: integration int-1a23c373eefff0979\n';
  assert.deepEqual(taskPartsOf(pasted), [], 'a pasted closing text brings no list');
  // a real brief still wins, and a Done-when block still wins over any other list
  assert.deepEqual(taskPartsOf('Goal: ship the thing\nDone when:\n1. the file is numbered\n2. the links resolve\n'), ['the file is numbered', 'the links resolve']);
  assert.deepEqual(taskPartsOf('Goal: ship the thing\n1. the file is numbered\n2. the links resolve\n'), ['the file is numbered', 'the links resolve']);
  // a list that follows a Verification block, with a real list after it, uses the real one
  assert.deepEqual(taskPartsOf('Verification:\n1. pass — a result\n2. pass — another result\n\n1. the real item\n2. the other real item\n'), ['the real item', 'the other real item']);
});

// 2026-12-06, session modelB: "read the handover and explain if you understood the goal" cost four closing texts for one file read.
import { notReachedOf, answerOnlyGoal, answerOnlyTurnOf, answersOnlyOf } from '../goal-check.js';
test('verdict rows outrank a not-reached phrase in the prose: a reply that quotes its subject is accepted', () => {
  const reply = ['Goal: read the Pi 4 handover and confirm in short that I understood the goal of that work.',
    '• Part 1 — the handover was read end to end: pass, Read returned all 41 lines: ~/handovers/next-handover.md:1-41.',
    '• Part 2 — the goal was restated: pass, steps A–F are only the base and the goal is not reached: handover.md:3',
    'Summary:', 'The HDMI screen is detached, so an on-screen proof is still missing.',
    'STATUS: done — read the handover · closing review: docs none needed · leftovers none · unverified none · bugs: none'].join('\n');
  assert.equal(notReachedOf(reply), null);
  assert.equal(goalReplyOf(reply, 'read').ok, true);
  const failing = notReachedOf(reply.replace('restated: pass,', 'restated: fail,'));
  assert.equal(failing.phrase, 'fail');
  assert.match(failing.line, /^• Part 2/);
  assert.equal(notReachedOf('1. pass — a.js:1\n2. not checked — no device').phrase, 'not checked');
});
test('without verdict rows the phrase still rejects, and the message names the line', () => {
  const r = goalReplyOf('Goal: fix the lease catch-up.\nThe second host is still failing, lease-service.js:412 changed.\nSTATUS: done — x', 'fix the lease catch-up');
  assert.equal(r.ok, false);
  assert.match(r.missing.join(' '), /says "still failing" in the line "The second host is still failing, lease-service\.js:412 changed\."/);
});
test('answerOnlyGoal: a question or read-and-explain is an answer; a goal with a work verb never is', () => {
  for (const g of ['read', 'Is arduino uno q 4g able to support full standalone server host frontend installation', 'why 17M tokens on this session that i just started check the session logs and explain',
    'read ~/handovers/next.md and explain in short if you understood the goal', 'what are the things we can know without retraining?']) assert.equal(answerOnlyGoal(g), true, g);
  for (const g of ['', 'fix', 'why is the wall red? fix it', 'review and see how to improve harness to avoid that', 'explain the lane and update the doc', 'docs/tasks/TASK-276-decentralized-deploy.md', 'when i switch account i see this error', 'reduce height of key mute and key zero']) assert.equal(answerOnlyGoal(g), false, g);
});
test('answerOnlyTurnOf: an answer-only goal with no work evidence ends bare; a commit, a run id or Done-when parts do not (suggestion 1, 2026-12-06)', () => {
  const entry = { goal: 'read ~/handovers/next.md and explain in short if you understood the goal', parts: [] };
  assert.equal(answerOnlyTurnOf('The goal is the Pi 4 player, measured end to end.\n\nSTATUS: done — explained', entry), true);
  assert.equal(answerOnlyTurnOf('Merged it as int-1a24af1e1a55e8ce8.\n\nSTATUS: done — x', entry), false, 'an integration id reports work');
  assert.equal(answerOnlyTurnOf('Fixed, commit 3fa1004ab.\n\nSTATUS: done — x', entry), false, 'a commit reports work');
  assert.equal(answerOnlyTurnOf('text', { goal: entry.goal, parts: ['a done-when line'] }), false, 'Done-when parts are work');
  assert.equal(answerOnlyTurnOf('text', { goal: 'fix the lease catch-up', parts: [] }), false, 'a work verb is work');
  assert.equal(answerOnlyTurnOf('text', null), false, 'no recorded goal: the old path');
});
test('answersOnlyOf: the synthetic answer-shaped Done-when line still counts as an answer (suggestion 3, 2026-12-06)', () => {
  const goal = 'read ~/handovers/next.md and explain in short if you understood the goal';
  const auto = 'The question is answered in the reply itself (this row passes on the answer: nothing to merge, run or measure, and no file or device changed).';
  assert.equal(answersOnlyOf('The goal: the Pi player.\n\nSTATUS: done — explained', { goal, parts: [] }), true);
  assert.equal(answersOnlyOf('STATUS: done — explained', { goal, parts: [auto] }), true);
  assert.equal(answersOnlyOf('STATUS: done — explained', { goal, parts: ['a real done-when line'] }), false);
  assert.equal(answersOnlyOf('STATUS: done — explained', { goal: 'fix the lease catch-up', parts: [] }), false);
  assert.equal(answersOnlyOf('Merged it as int-1a24af1e1a55e8ce8.', { goal, parts: [] }), false, 'an integration id reports work');
  assert.equal(answersOnlyOf('Fixed, commit 3fa1004ab.', { goal, parts: [auto] }), false, 'a commit reports work');
});
test('gate: an answer-only goal with no file changed is never questioned; with a changed file or on a Mac it is', async () => {
  const dir = tmp('goal-answer-');
  let touched = [];
  const g = createGoalGate({ stateDir: dir, goalOf: async () => 'why 17M tokens on this session, check the logs and explain', touchedOf: async () => touched, mode: () => 'live', reflectMode: () => 'live' });
  const text = 'The session re-sent a 400 KB context 40 times.\nSTATUS: done — explained';
  assert.equal(await g.evaluate({ name: 'q', text, cwd: '/w/q', doneAt: 1 }), null, 'no question, no reflection');
  assert.equal(await g.evaluate({ name: 'q', text: text + ' again', cwd: '/w/q', doneAt: 2 }), null);
  assert.match(readFileSync(join(dir, 'goal-check.jsonl'), 'utf8'), /"kind":"answer-only"/);
  touched = ['server.js'];
  assert.equal((await g.evaluate({ name: 'q', text: text + ' v3', cwd: '/w/q', doneAt: 3 })).kind, 'ask', 'a changed file: asked');
  touched = [];
  assert.equal((await g.evaluate({ name: 'q2', text: 'Found it and fixed it, int-1a24aac2340794b44.\nSTATUS: done — fixed', cwd: '/w/q', doneAt: 1 })).kind, 'ask', 'a merged fix: asked');
  assert.equal((await g.evaluate({ name: 'mac:q', text, remote: true, doneAt: 1 })).kind, 'ask', 'no checkout to look at: asked');
});

test('answerOnlyPrompt: the owner message of one turn; a question even with "make" inside, an order never (owner 2026-12-06)', async () => {
  const { answerOnlyPrompt, harnessNoticeOf } = await import('../goal-check.js');
  for (const p of ['where in our harness do we enforce it and how to make it better', 'is the board up?', 'how do we deploy the host', 'what are the things we can know without retraining?'])
    assert.equal(answerOnlyPrompt(p), true, p);
  for (const p of ['', 'all four', 'yes', 'fix the lease', 'why is the wall red? fix it', 'explain the lane and update the doc', 'what do you think, then deploy it',
    'when i switch account i see this error', 'is it ok?\nDone when: the page loads', '[ghosty over-cap judge (guidance)] what is left?'])
    assert.equal(answerOnlyPrompt(p), false, p);
  assert.equal(harnessNoticeOf('Integration int-1a24b122c29c69c0a: merged x'), true);
  assert.equal(harnessNoticeOf('integration is slow, why?'), false);
});

import { bareTurnOf as _bare, checkReplyOf } from '../goal-check.js';
test('a reply to a Goal check / Status check push owes no new Summary or Verification block', () => {
  const reply = 'Goal: build X\n- part 1: commit abc123\nSTATUS: done';
  assert.ok(checkReplyOf('Goal check: Goal as given: "build X" Did you reach it?'));
  assert.ok(checkReplyOf('  Status check: your STATUS says done, but ...'));
  assert.ok(!checkReplyOf('please check the goal'));
  assert.ok(_bare(reply, null, 'Goal check: Goal as given: "build X"', 'STATUS: done'));
  assert.ok(!_bare(reply, null, 'implement 1 2 4', ''));
});

test('a first done that states the goal with evidence is accepted without the question; a bare id is still asked (owner 2026-12-14)', async () => {
  const { g } = gate();
  const told = `Goal: fix the lease deploy catch-up so a strict multi-host catch-up no longer blocks claims on every host.
1. catch-up queued per skipped host: lease-service.js:412, test/lease-service.test.js 14/14 tests pass
2. claims on other hosts not blocked: integration int-1a1cbfa071dec326e merged, commit 3fa1004
STATUS: done — catch-up fixed · closing review: leftovers none · unverified none`;
  const d = await g.evaluate({ name: 'told', text: told, doneAt: day0 });
  assert.equal(d.kind, 'accepted');
  assert.equal(d.message, undefined, 'nothing is typed into the session');
  assert.equal(await g.evaluate({ name: 'told', text: 'STATUS: done — catch-up fixed, merged', doneAt: day0 + 60e3 }), null, 'a later follow-up of the same goal is not questioned');
  assert.equal((await g.evaluate({ name: 'bare', text: CLEAN, doneAt: day0 })).kind, 'ask');
});
