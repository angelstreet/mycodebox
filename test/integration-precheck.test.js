// Early conflict return and the lane's UTF-8 safe git output, against real throwaway git repos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane, createDefaultGit, createDefaultRun } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { git, commit } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const until = async (f, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };
const mk = (w, { cfg, lane: o = {} } = {}) => {
  const events = [];
  // an hour of settle window and no quiet-branch shortcut: the worker picks nothing, so only the early check can end a request
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { 'env-a': w.cfg({ settleMs: 3_600_000, ...cfg }) } },
    notify: (r, e) => events.push({ id: r.id, state: r.state, ...e }), settleQuietMs: 0, pollMs: 1, ...o });
  lane.start();
  return { lane, events };
};
const checked = async (lane) => { await lane.idle(); };
const add = (lane, branch, extra = {}) => lane.enqueue({ repo: 'env-a', branch, session: 's1', ...extra }).id;

test('a queued request that conflicts outside the convention files is returned at once; no ref moves, the target stays', async () => {
  const w = makeWorld(); w.branch('feat', { 'src.js': 'export const a = 1;\n' }); w.moveMain({ 'src.js': 'export const a = 2;\n' });
  const clone = w.cfg().clone; const refs = git(clone, 'for-each-ref'); const before = w.main();
  const { lane, events } = mk(w);
  const id = add(lane, 'feat'); await checked(lane);
  const r = lane.get(id);
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.reason, 'merge conflict outside convention files: src.js');
  assert.deepEqual(r.conflicts, ['src.js']); assert.equal(r.startedAt, null); assert.equal(r.early.targetSha, before);
  assert.match(r.tail, /found while queued/);
  assert.equal(events.at(-1).final, true);
  assert.equal(git(clone, 'for-each-ref'), refs, 'objects only: the lane clone\'s refs are the worker\'s');
  assert.equal(w.main(), before);
});

test('the early return names only the files the session has to resolve, not the ones the lane resolves itself', async () => {
  const w = makeWorld();
  w.moveMain({ 'VERSION.txt': '1\n', 'NOTES.md': 'a\n' });
  w.branch('mixed', { 'src.js': 'export const a = 1;\n', 'VERSION.txt': '5\n', 'NOTES.md': 'a\nmine\n' });
  w.moveMain({ 'src.js': 'export const a = 2;\n', 'VERSION.txt': '2\n', 'NOTES.md': 'a\nmain\n' });
  const { lane } = mk(w, { cfg: { unionFiles: ['NOTES.md'] } });
  const id = add(lane, 'mixed'); await checked(lane);
  const r = lane.get(id);
  assert.equal(r.reason, 'merge conflict outside convention files: src.js');
  assert.deepEqual(r.conflicts, ['src.js']); assert.doesNotMatch(r.tail, /VERSION\.txt|NOTES\.md/);
});

test('clean, convention-only and union-only branches stay queued', async () => {
  const w = makeWorld();
  w.moveMain({ 'VERSION.txt': '1\n', 'NOTES.md': 'a\n' });
  w.branch('clean', { 'new.js': 'x\n' });
  w.branch('stamps', { 'VERSION.txt': '5\n', 'NOTES.md': 'a\nmine\n' });
  w.moveMain({ 'VERSION.txt': '2\n', 'NOTES.md': 'a\nmain\n' });
  const { lane } = mk(w, { cfg: { unionFiles: ['NOTES.md'] } });
  const ids = ['clean', 'stamps'].map((b) => add(lane, b)); await checked(lane);
  for (const id of ids) assert.equal(lane.get(id).state, 'queued', JSON.stringify(lane.get(id)));
});

test('any error or doubt leaves a conflicting request queued', async () => {
  const w = makeWorld(); w.branch('feat', { 'src.js': 'export const a = 1;\n' }); w.moveMain({ 'src.js': 'export const a = 2;\n' });
  const real = createDefaultGit();
  const broken = {
    'merge-tree fails': (a) => (a.includes('merge-tree') ? { code: 128, out: '', err: 'fatal' } : null),
    'merge-tree times out': (a) => (a.includes('merge-tree') ? { code: -1, out: '', err: 'git timed out', timedOut: true } : null),
    'remote unreachable': (a) => (a.includes('ls-remote') ? { code: 128, out: '', err: 'fatal' } : null),
    'git throws': (a) => { if (a.includes('merge-base')) throw new Error('boom'); return null; },
  };
  for (const [what, f] of Object.entries(broken)) {
    const { lane } = mk(w, { lane: { git: async (a, o) => f(a) || real(a, o) } });
    const id = add(lane, 'feat'); await checked(lane);
    assert.equal(lane.get(id).state, 'queued', what);
  }
  const { lane } = mk(w);   // a branch that is not on the remote is the real flow's to answer
  const id = add(lane, 'nope'); await checked(lane);
  assert.equal(lane.get(id).state, 'queued');
});

test('a merge attribute leaves it queued; so does an unapproved cloud branch (the approval ask comes first)', async () => {
  const w = makeWorld(); w.branch('feat', { 'src.js': 'export const a = 1;\n' }); w.moveMain({ 'src.js': 'export const a = 2;\n' });
  const { lane } = mk(w);
  const id = add(lane, 'feat', { external: 'cloud-x' }); await checked(lane);
  assert.equal(lane.get(id).state, 'queued');
  w.moveMain({ '.gitattributes': '*.js merge=union\n' });
  const b = mk(w); const id2 = add(b.lane, 'feat'); await checked(b.lane);
  assert.equal(b.lane.get(id2).state, 'queued');
});

test('after each push the queued requests are checked again; the running one is never touched', async () => {
  const w = makeWorld();
  w.branch('first', { 'src.js': 'export const a = 1;\n' });
  w.branch('second', { 'src.js': 'export const a = 2;\n' });
  let release; const gate = new Promise((r) => { release = r; });
  const run = createDefaultRun();
  const { lane } = mk(w, { cfg: { test: 'true', settleMs: 8000 }, lane: { run: async (c, o) => { await gate; return run(c, o); } } });
  const a = add(lane, 'first');
  assert.ok(await until(() => lane.get(a).step === 'test'));
  const b = add(lane, 'second');
  assert.ok(await until(() => lane.get(b).state === 'queued'));
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(lane.get(b).state, 'queued', 'no conflict with main yet');
  assert.equal(lane.get(a).state, 'running');
  release(); await lane.idle();
  assert.equal(lane.get(a).state, 'merged', JSON.stringify(lane.get(a)));
  const r = lane.get(b);
  assert.equal(r.state, 'returned'); assert.deepEqual(r.conflicts, ['src.js']);
});

test('git and run output keep multi-byte characters split over pipe chunks (the release-note "conflicts" of 2026-11-28)', async () => {
  const w = makeWorld();
  const big = `${'— é ✓ line of a long release note\n'.repeat(40000)}`;
  w.moveMain({ 'big.md': big });
  const clone = w.cfg().clone; git(clone, 'fetch', '-q', 'origin');
  const g = createDefaultGit();
  for (let i = 0; i < 5; i++) assert.ok((await g(['show', 'origin/main:big.md'], { cwd: clone })).out === big, `read ${i} corrupted`);
  const x = await createDefaultRun()('git show origin/main:big.md', { cwd: clone });
  assert.ok(!x.out.includes('�'));
});
