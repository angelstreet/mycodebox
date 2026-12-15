// Rotate a long session (owner 2026-12-05): the successor's name, the handover prompt and the model a fresh session
// starts on. Pure; the parking and the start are the server's own routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { successorName, rotatePrompt, rotateRefusal, rotateModel, modelFromLabel, timeBoxText, seatAgentOf, rotateProvider, NAME_MAX } from '../rotate-session.js';
import { goalOf } from '../status-honesty.js';
import { taskPartsOf, taskLinesOf } from '../goal-check.js';

test('successor name: -r2, then the next number when a rotated name is rotated again', () => {
  assert.equal(successorName('cockpit'), 'cockpit-r2');
  assert.equal(successorName('cockpit-r2'), 'cockpit-r3');
  assert.equal(successorName('cockpit-r7'), 'cockpit-r8');
  assert.equal(successorName('cockpit', ['cockpit-r2']), 'cockpit-r3', 'a live -r2 is skipped');
});

test('successor name: collisions move on, and the result always fits the 40-char name limit', () => {
  assert.equal(successorName('a', ['a-r2', 'a-r3']), 'a-r4');
  const long = 'x'.repeat(60);
  const out = successorName(long, []);
  assert.ok(out.length <= NAME_MAX, out);
  assert.match(out, /-r2$/);
  assert.equal(successorName('a b/c'), 'a-b-c-r2');
});

test('refusals: no session, a remote one, the manager', () => {
  assert.equal(rotateRefusal({ exists: false }), 'no such session');
  assert.match(rotateRefusal({ remote: true }), /cloud or Mac/);
  assert.match(rotateRefusal({ manager: true }), /manager restarts itself/);
  assert.equal(rotateRefusal({}), null);
});

test('model: a Claude session keeps a Claude model, never a seat model; a footer label is the fallback', () => {
  assert.equal(rotateModel('claude', 'opus'), 'opus');
  assert.equal(rotateModel('claude', 'claude-opus-5-5'), 'claude-opus-5-5');
  assert.equal(rotateModel('claude', 'MiniMax-M3', 'Opus 5.5'), 'opus');
  assert.equal(rotateModel('claude', null, 'Sonnet 5.5'), 'sonnet');
  assert.equal(rotateModel('minimax', 'MiniMax-M3'), 'MiniMax-M3');
  assert.equal(rotateModel('codex', null, 'Opus 5.5'), null);
  assert.equal(modelFromLabel('GPT-6.1'), null);
});

test('provider: a live seat names the provider the fresh session starts on; a Claude account seat is plain Claude', () => {
  assert.equal(seatAgentOf('minimax:main'), 'minimax');
  assert.equal(seatAgentOf('codex:main'), 'codex');
  assert.equal(seatAgentOf('opencode-go:main'), 'opencode');
  assert.equal(seatAgentOf('openrouter:main'), 'openrouter');
  assert.equal(seatAgentOf('claude:seat-a'), null);
  assert.equal(seatAgentOf(null), null);
});

test('a provisional shell history entry never rotates into a bare shell', () => {
  assert.equal(rotateProvider(null, 'bash', 'bash'), 'claude');
  assert.equal(rotateProvider(null, 'bash', 'codex'), 'codex');
  assert.equal(rotateProvider(null, 'unknown', null), 'claude');
  assert.equal(rotateProvider(null, 'minimax', 'bash'), 'minimax');
  assert.equal(rotateProvider(seatAgentOf('opencode-go:main'), 'claude', 'claude'), 'opencode');
});

test('time box: the documented hours and minutes the harness reads back', () => {
  assert.equal(timeBoxText(2 * 3600e3), '2 h');
  assert.equal(timeBoxText(90 * 60e3), '90 min');
  assert.equal(timeBoxText(30 * 60e3), '30 min');
  assert.equal(timeBoxText(null), '');
  assert.equal(timeBoxText(5e3), '');
});

test('prompt: goal, Done-when lines, the last STATUS, the task doc and the leases are all there', () => {
  const p = rotatePrompt({ from: 'cockpit', goal: 'Ship the rotate button.',
    doneWhen: ['the button exists', 'the route parks and starts'], timeBoxMs: 90 * 60e3, status: 'needs-manager: approve the deploy',
    question: 'Approve the deploy?', closing: 'Summary:\n- the branch is pushed\nSTATUS: needs-manager: approve the deploy',
    cwd: '/home/u/wt', branch: 'feat/rotate', dirty: true, taskDocs: ['/home/u/wt/docs/tasks/TASK-1.md'],
    leases: ['vpt-mf1'], sessionId: 'abc-123' });
  assert.match(p, /Take over the work of the session `cockpit`/);
  assert.match(p, /^Goal: Ship the rotate button\.$/m);
  assert.match(p, /^Done when:\n1\. the button exists\n2\. the route parks and starts$/m);
  assert.match(p, /^Time box: 90 min$/m);
  assert.match(p, /STATUS: needs-manager: approve the deploy/);
  assert.match(p, /It was stopped on: Approve the deploy\?/);
  assert.match(p, /Its closing note:[\s\S]*the branch is pushed/);
  assert.match(p, /Folder: `\/home\/u\/wt` on branch `feat\/rotate`, with uncommitted changes/);
  assert.match(p, /Task doc: `\/home\/u\/wt\/docs\/tasks\/TASK-1\.md`/);
  assert.match(p, /lease `vpt-mf1`/);
  assert.match(p, /conversation id is `abc-123`/);
  assert.match(p, /STATUS line/);
});

test('prompt: the harness itself reads the goal and the Done-when lines out of the handover', () => {
  const p = rotatePrompt({ from: 'cockpit', goal: 'Ship the rotate button.', doneWhen: ['the button exists', 'the route parks and starts'], timeBoxMs: 2 * 3600e3 });
  assert.equal(goalOf(p), 'Ship the rotate button.');
  assert.deepEqual(taskLinesOf(p), ['the button exists', 'the route parks and starts']);
  assert.equal(taskPartsOf(p).length, 2);
});

test('prompt: every recorded Done-when line is kept, up to the harness limit of 8', () => {
  const lines = Array.from({ length: 9 }, (_, i) => `part ${i + 1}`);
  const p = rotatePrompt({ from: 'cockpit', goal: 'g', doneWhen: lines });
  assert.equal(taskLinesOf(p).length, 8);
  assert.match(p, /^8\. part 8$/m);
  assert.doesNotMatch(p, /part 9/);
});

test('prompt: a session with no recorded status still says what to do, and a huge closing note is cut', () => {
  const bare = rotatePrompt({ from: 'x', cwd: '/home/u' });
  assert.match(bare, /no closing line was recorded/);
  assert.match(bare, /^Goal: continue the work x left unfinished/m);
  assert.equal(goalOf(bare), 'continue the work x left unfinished (its task doc and the git state say what is left)');
  assert.doesNotMatch(bare, /^Time box:/m);
  const long = rotatePrompt({ from: 'x', closing: 'z'.repeat(20000) });
  assert.ok(long.length <= 6000, String(long.length));
});
