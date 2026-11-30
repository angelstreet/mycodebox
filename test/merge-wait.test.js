import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';

const dir = tmp('ghosty-mergewait-');
Object.assign(process.env, { GHOSTY_STATE_DIR: dir, STALL_SETTLE_MS: '1000', JEV_URL: '', JEV_API_KEY: '' });
const m = await import('../manager.js');
const sent = [], pushes = [], items = [], enq = [];
let repo = 'mycodebox';
let listed = [];
const integration = { repoForCwd: async () => repo, list: () => listed, enqueue: (r) => { enq.push(r); return { id: 'int-fake01', position: 1, repo: r.repo }; } };
await m.initManager({ onOwnerNeeded: (s) => pushes.push(s), onManagerItem: (it) => items.push(it), integration, sendKeys: async (name, text) => { sent.push({ name, text }); }, sendKey: async () => {} });
await m.setManagerConfig({ aiTriage: 'off', routerShadow: false, wakeShadow: false, autoSend: true });

const RULE = '─'.repeat(40);
const pane = (body) => [...body.split('\n'), '✻ Baked for 1m · done 3:59 PM', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = () => (existsSync(join(dir, 'stalls.jsonl')) ? readFileSync(join(dir, 'stalls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const tick = (name, state, plain, now, cwd = '/nonexistent') => m.observe({ name, state, agent: 'claude', plain, raw: plain, changed: true, realWork: state === 'working', project: 'p', now, cwd });
async function stop(name, body, until, cwd) {
  tick(name, 'working', ['busy'], 0, cwd); tick(name, 'done', pane(body), 1000, cwd); tick(name, 'done', pane(body), 2500, cwd);
  const end = Date.now() + 4000;
  while (Date.now() < end) { const e = log().find((r) => until(r) && r.session === name); if (e) return e; await wait(25); }
  throw new Error(`no event for ${name}`);
}

test('merge_wait with a lane repo: enqueues, tells the session the id, never asks the owner', async () => {
  await stop('mw1', 'Pushed v2/x.\nSTATUS: waiting — your merge decision on PR #22 (branch v2/x)', (r) => r.type === 'merge_handoff');
  assert.deepEqual(enq[0], { repo: 'mycodebox', branch: 'v2/x', session: 'mw1', by: 'manager', handoff: true });
  await wait(50);
  assert.match(sent.find((x) => x.name === 'mw1').text, /queued integration int-fake01.*STATUS: waiting: integration int-fake01 only when nothing else is left/);
  assert.equal(pushes.length, 0);
  assert.equal(items.length, 0);
  assert.ok(!log().some((r) => r.type === 'escalated' && r.session === 'mw1'));
  const ans = log().find((r) => r.type === 'answer' && r.session === 'mw1');   // finding 5: the hand-off is an answer joined to the lane's verdict record
  assert.equal(ans.case, 'merge_wait'); assert.deepEqual(ans.decision_ids, ['lane-merge-int-fake01']);
});

test('finding 6: autoSend off or an owner draft: nothing is enqueued, the stop goes on to the owner', async () => {
  repo = 'mycodebox';
  const n = enq.length;
  await m.setManagerConfig({ autoSend: false });
  try {
    const e = await stop('mw-off', 'Pushed v2/y.\nSTATUS: waiting — your merge decision on PR #30 (branch v2/y)', (r) => r.type === 'escalated' || r.type === 'merge_handoff');
    assert.notEqual(e.type, 'merge_handoff'); assert.equal(enq.length, n);
  } finally { await m.setManagerConfig({ autoSend: true }); }
});

test('merge_wait without a lane repo: the merge evaluation runs; its failure is a manager item of kind merge, not an owner ask', async () => {
  repo = null;
  const e = await stop('mw2', 'Done.\nSTATUS: needs-owner: merge PR #23?', (r) => r.type === 'escalated');
  assert.equal(e.target, 'manager');
  assert.equal(e.kind, 'merge');
  assert.equal(items.at(-1).kind, 'merge');
  assert.equal(pushes.length, 0);
  assert.equal(enq.length, 1);
  const journal = readFileSync(join(dir, 'manager-decisions.jsonl'), 'utf8');
  assert.ok(journal.includes('mw2'));
});

test('merge_wait with a hard word (force-push) still goes to the owner', async () => {
  repo = 'mycodebox';
  const e = await stop('mw3', 'Done.\nSTATUS: needs-owner: merge PR #24 and force-push main?', (r) => r.type === 'escalated');
  assert.notEqual(e.target, 'manager');
  assert.equal(enq.length, 1);
});

test('a branch the lane just answered "already in the target" is not queued again (re-queue loop, 2026-11-21)', async () => {
  repo = 'mycodebox';
  listed = [{ id: 'int-old01', repo: 'mycodebox', branch: 'v2/loop', alreadyMerged: true, updatedAt: new Date().toISOString() }];
  const n = enq.length;
  try {
    const e = await stop('mw-loop', 'Waiting.\nSTATUS: waiting — your merge decision on PR #31 (branch v2/loop)', (r) => r.type === 'merge_handoff_skipped' || r.type === 'merge_handoff');
    assert.equal(e.type, 'merge_handoff_skipped'); assert.equal(enq.length, n);
  } finally { listed = []; }
});

test('a branch with a queued request is not queued again: the session is told that request (2026-11-30)', async () => {
  repo = 'mycodebox';
  listed = [{ id: 'int-queued1', branch: 'v2/q', state: 'queued' }, { id: 'int-revert1', branch: 'v2/r', state: 'queued', revertOf: 'abc' }, { id: 'int-running1', branch: 'v2/r', state: 'running' }];
  const n = enq.length;
  try {
    const e = await stop('mw-q', 'Pushed v2/q.\nSTATUS: waiting — your merge decision on PR #40 (branch v2/q)', (r) => r.type === 'merge_handoff_skipped');
    assert.equal(e.reason, 'already queued (int-queued1)');
    await wait(50);
    assert.equal(enq.length, n, 'nothing enqueued');
    assert.match(sent.find((x) => x.name === 'mw-q').text, /already queued as integration int-queued1.*STATUS: waiting: integration int-queued1 only/);
    assert.deepEqual(log().find((r) => r.type === 'answer' && r.session === 'mw-q').decision_ids, ['lane-merge-int-queued1']);
    // a queued revert or a running request is not this branch's queued request: handed off as before
    await stop('mw-r', 'Pushed v2/r.\nSTATUS: waiting — your merge decision on PR #41 (branch v2/r)', (r) => r.type === 'merge_handoff');
    assert.equal(enq.length, n + 1);
  } finally { listed = []; }
});

test('a branch that is not on origin yet is not queued; once pushed it is (2026-11-30)', async () => {
  repo = 'mycodebox';
  const origin = tmp('mw-origin-'), work = tmp('mw-work-');
  const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { stdio: 'pipe' });
  git(origin, 'init', '-q', '--bare');
  git(work, 'init', '-q', '-b', 'test/unpushed');
  git(work, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(work, 'remote', 'add', 'origin', origin);
  const n = enq.length;
  // the line names no branch the matcher reads: the worktree's own branch is the guess
  const body = 'Waiting.\nSTATUS: waiting: your merge decision';
  const e = await stop('mw-unpushed', body, (r) => r.type === 'merge_handoff_skipped' || r.type === 'merge_handoff', work);
  assert.equal(e.type, 'merge_handoff_skipped');
  assert.equal(e.reason, 'test/unpushed is not on origin');
  await wait(50);
  assert.equal(enq.length, n, 'nothing enqueued');
  assert.ok(!sent.some((x) => x.name === 'mw-unpushed'), 'nothing typed into the session');
  git(work, 'push', '-q', 'origin', 'test/unpushed');
  await stop('mw-pushed', body, (r) => r.type === 'merge_handoff', work);
  assert.equal(enq.length, n + 1);
});

test("a wait on another session's merge is a plain wait: the session's own branch is not queued (2026-11-30)", async () => {
  repo = 'mycodebox'; listed = [];
  tick('peer-known', 'working', ['busy'], 0);   // a session the manager watches: its bare name is enough
  tick('lane', 'working', ['busy'], 0);
  const n = enq.length;
  const lines = {
    'mw-peer1': 'waiting: session harness-audit-1 (integration id for fix/x, then its merge to main)',   // the word "session": also one that is gone
    'mw-peer2': 'waiting: peer-known (its merge to main)',
    'mw-peer3': 'blocked: on the worker `build-fix-2`, which has to merge its change first · tried: asked it · need: its merge',
  };
  for (const [name, line] of Object.entries(lines)) {
    const e = await stop(name, `Waiting.\nSTATUS: ${line}`, (r) => r.type === 'stall' || r.type === 'merge_handoff');
    assert.equal(e.type, 'stall', name);
    assert.notEqual(e.case, 'merge_wait', name);
  }
  await wait(300);
  assert.equal(enq.length, n, 'nothing enqueued');
  for (const name of Object.keys(lines)) {
    assert.ok(!sent.some((x) => x.name === name), `nothing typed into ${name}`);
    assert.ok(!log().some((r) => r.session === name && /^merge_/.test(r.type)), `no handoff for ${name}`);
  }
});

test('still handed off: the manager is no peer, an unknown bare name is not one, and a later mention of a session does not count', async () => {
  repo = 'mycodebox'; listed = [];
  const lines = {
    'mw-own1': 'waiting: session manager-agent, for the merge decision on branch v2/own1',
    'mw-own2': 'waiting: re-review, then the merge of branch v2/own2',
    'mw-own3': 'waiting: your merge decision on branch v2/own3 (session peer-known reviewed it)',
    'mw-own4': 'needs-owner: peer-known reviewed it, merge branch v2/own4?',
    'mw-own5': 'waiting: lane to merge branch v2/own5',   // a plain word is no session name, even when one is called that
  };
  for (const [name, line] of Object.entries(lines)) {
    const n = enq.length;
    await stop(name, `Pushed.\nSTATUS: ${line}`, (r) => r.type === 'merge_handoff');
    assert.equal(enq.length, n + 1, name);
  }
});

test("suggestion 1: \"the merge by session X\" and \"merge of session X's fix\" are waits on that session", async () => {
  repo = 'mycodebox'; listed = [];
  tick('peer-known', 'working', ['busy'], 0);
  const n = enq.length;
  const lines = {
    'mw-by1': 'waiting: the merge by session other-fix-2',
    'mw-by2': 'waiting: for the merge by peer-known of its fix to main',
    'mw-by3': 'blocked: merge by the worker `build-fix-2` · tried: asked it · need: its merge',
    'mw-of1': "waiting: merge of session other-fix-2's fix to main",
    'mw-of2': 'waiting: on the merge of `peer-known`’s change',
  };
  for (const [name, line] of Object.entries(lines)) {
    const e = await stop(name, `Waiting.\nSTATUS: ${line}`, (r) => r.type === 'stall' || r.type === 'merge_handoff');
    assert.equal(e.type, 'stall', name);
    assert.notEqual(e.case, 'merge_wait', name);
  }
  await wait(300);
  assert.equal(enq.length, n, 'nothing enqueued');
  for (const name of Object.keys(lines)) assert.ok(!sent.some((x) => x.name === name), `nothing typed into ${name}`);
});

test('suggestion 1: a wait for the own merge is still handed off when it mentions another session', async () => {
  repo = 'mycodebox'; listed = [];
  const lines = {
    'mw-keep1': 'waiting: the merge by session other-fix-2 of my branch v2/keep1',
    'mw-keep2': 'waiting: merge of branch v2/keep2 by session other-fix-2',
    'mw-keep3': 'waiting: the merge by session other-fix-2 of the branch v2/keep3',
    'mw-keep4': "waiting: merge of session other-fix-2's review into our branch v2/keep4",
    'mw-keep5': 'waiting: the merge of my fix on branch v2/keep5, reviewed by session other-fix-2',
    'mw-keep6': "waiting: merge of peer-unknown's fix on branch v2/keep6",   // a bare name the manager does not watch
    'mw-keep7': 'waiting: the merge by session manager-agent of branch v2/keep7',
    'mw-keep8': 'needs-owner: merge of session other-fix-2\'s fix on branch v2/keep8 to main?',
  };
  for (const [name, line] of Object.entries(lines)) {
    const n = enq.length;
    await stop(name, `Pushed.\nSTATUS: ${line}`, (r) => r.type === 'merge_handoff');
    assert.equal(enq.length, n + 1, name);
  }
});
