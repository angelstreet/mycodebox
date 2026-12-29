// Lane commit identity (2026-12-29): every commit the integration lane creates is authored and committed under one configurable
// identity (default Joachim's GitHub no-reply), so Vercel Hobby accepts the deploy; original branch commits keep their authors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane, validateConfig, parseLaneIdentity, DEFAULT_LANE_IDENTITY } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { git } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const DEFAULT = { name: "Joachim N'DOYE", email: '405908+angelstreet@users.noreply.github.com' };
const until = async (f, ms = 30000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };
const mk = (w, { laneIdentity, repo = {} } = {}) => {
  const lane = createIntegrationLane({ stateDir: tmp('lane-ident-'),
    config: { ...(laneIdentity !== undefined ? { laneIdentity } : {}), repos: { 'env-a': w.cfg(repo) } },
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  return lane;
};
const go = async (lane, branch) => lane.wait(lane.enqueue({ repo: 'env-a', branch, session: 's1' }).id, 30000);
const who = (w, ref = 'main') => {
  const [an, ae, cn, ce] = git(w.remote, 'log', '-1', '--format=%an%n%ae%n%cn%n%ce', ref).trim().split('\n');
  return { author: { name: an, email: ae }, committer: { name: cn, email: ce } };
};

test('config: default identity, string and object overrides, per-repo override, invalid rejected', () => {
  assert.deepEqual(DEFAULT_LANE_IDENTITY, DEFAULT);
  const base = validateConfig({ repos: { a: { clone: '/x' } } });
  assert.deepEqual(base.laneIdentity, DEFAULT);
  assert.equal(base.repos.a.laneIdentity, undefined, 'absent repo override keeps the top-level default');
  assert.deepEqual(base.errors, []);
  const str = validateConfig({ laneIdentity: 'Lane Bot <lane@example.invalid>', repos: { a: { clone: '/x' } } });
  assert.deepEqual(str.laneIdentity, { name: 'Lane Bot', email: 'lane@example.invalid' });
  assert.deepEqual(str.errors, []);
  const obj = validateConfig({ laneIdentity: { name: 'Obj Bot', email: 'obj@example.invalid' }, repos: { a: { clone: '/x', laneIdentity: 'Repo Bot <repo@example.invalid>' } } });
  assert.deepEqual(obj.laneIdentity, { name: 'Obj Bot', email: 'obj@example.invalid' });
  assert.deepEqual(obj.repos.a.laneIdentity, { name: 'Repo Bot', email: 'repo@example.invalid' });
  const bad = validateConfig({ laneIdentity: 'no-email', repos: { a: { clone: '/x', laneIdentity: { name: '', email: 'x@y' } } } });
  assert.equal(bad.errors.length, 2);
  assert.deepEqual(bad.laneIdentity, DEFAULT);
  assert.equal(bad.repos.a.laneIdentity, undefined);
  assert.equal(parseLaneIdentity('x@y').error !== undefined, true);
});

test('default identity: lane merge and revert commit as author and committer; merged branch commit keeps its author', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const branchSha = git(w.dev, 'rev-parse', 'feat').trim();
  const lane = mk(w);
  const r = await go(lane, 'feat');
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.deepEqual(who(w), { author: DEFAULT, committer: DEFAULT });
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /^Merge feat into main \(integration int-/);
  const [an, ae] = git(w.remote, 'log', '-1', '--format=%an%n%ae', branchSha).trim().split('\n');
  assert.deepEqual([an, ae], ['Test', 'test@example.invalid'], 'the branch commit keeps its original author');
  const rv = lane.revert(r.id);
  const rr = await lane.wait(rv.id, 30000);
  assert.equal(rr.state, 'merged', JSON.stringify(rr));
  assert.deepEqual(who(w), { author: DEFAULT, committer: DEFAULT }, 'the lane-created revert commit too');
  assert.match(git(w.remote, 'log', '-1', '--format=%B', 'main'), /This reverts commit /);
  lane.stop(); await lane.idle();
});

test('configured override replaces the default and wins over inherited GIT_AUTHOR_* / GIT_COMMITTER_* env vars', async () => {
  const override = { name: 'Override Bot', email: 'override@example.invalid' };
  const keys = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) process.env[k] = 'Inherited Evil';
  try {
    const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
    const lane = mk(w, { laneIdentity: 'Override Bot <override@example.invalid>' });
    const r = await go(lane, 'feat');
    assert.equal(r.state, 'merged', JSON.stringify(r));
    assert.deepEqual(who(w), { author: override, committer: override });
    const rv = lane.revert(r.id);
    const rr = await lane.wait(rv.id, 30000);
    assert.equal(rr.state, 'merged', JSON.stringify(rr));
    assert.deepEqual(who(w), { author: override, committer: override });
    lane.stop(); await lane.idle();
  } finally {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

test('per-repo laneIdentity overrides the top-level identity', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const lane = mk(w, { laneIdentity: 'Top Bot <top@example.invalid>', repo: { laneIdentity: { name: 'Repo Bot', email: 'repo@example.invalid' } } });
  const r = await go(lane, 'feat');
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.deepEqual(who(w), { author: { name: 'Repo Bot', email: 'repo@example.invalid' }, committer: { name: 'Repo Bot', email: 'repo@example.invalid' } });
  lane.stop(); await lane.idle();
});
