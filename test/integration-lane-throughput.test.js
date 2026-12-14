// Lane throughput (owner 2026-11-01): the lane is free for the next request once a merge is pushed; the registry deploy
// (and CI) wait outside the lane. Each merge asks for its own deploy at once (the registry coalesces queued ones); it rides another
// request's deploy only when that one is already asked and contains the merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createIntegrationLane, scopeCovers, scopeUnion } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await tick(2); }
  throw new Error('condition not met in time');
}
const mk = (w, deploys, cfg = {}) => {
  const lane = createIntegrationLane({ stateDir: tmp('lane-tp-'), config: { repos: { 'env-a': w.cfg({ deploy: { env: 'env-a', defaultScope: 'server' }, ...cfg }) } },
    deploys, pollMs: 5, sleep: () => tick(1) });
  lane.start();
  return lane;
};

test('the next request is merged while the previous one still waits for its deploy', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' });
  let release; const gate = new Promise((r) => { release = r; });
  const asked = [];
  const deploys = { request: async (o) => { asked.push(o.sha); return { id: `d${asked.length}` }; }, wait: async () => { await gate; return { ok: true, version: 'v' }; } };
  const lane = mk(w, deploys);
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'server' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'server' });
  await until(() => lane.get(b.id).sha);                         // b is pushed although a's deploy has not returned
  assert.equal(lane.get(a.id).state, 'running');
  assert.equal(lane.get(a.id).step, 'deploy');
  release();
  await until(() => lane.get(a.id).state === 'deployed' && lane.get(b.id).state === 'deployed');
  assert.equal(asked.length, 2, 'one request each');
  assert.ok(asked[0] !== asked[1]);
  await lane.idle(); lane.stop();
});

test('a merged request asks for its deploy at once while a later one is still merging', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' });
  const open = path.join(tmp('lane-gate-'), 'open');
  const asked = [];
  const deploys = { request: async (o) => { asked.push(o.sha); return { id: `d${asked.length}` }; }, wait: async () => ({ ok: true, version: 'v' }) };
  const lane = mk(w, deploys, { test: `sh -c 'if test -f b.js; then while test ! -f ${open}; do sleep 0.05; done; fi'` });   // b stays in its tests
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'server' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'server' });
  try {
    await until(() => lane.get(a.id).state === 'deployed', 20000);
    assert.ok(!lane.get(b.id).sha, 'b is not pushed yet');
    assert.deepEqual(asked, [lane.get(a.id).sha]);
    assert.equal(lane.get(a.id).coveredBy, undefined);
  } finally { writeFileSync(open, ''); }
  await until(() => lane.get(b.id).state === 'deployed', 20000);
  await lane.idle(); lane.stop();
});

// The registry covers a queued deploy with the newest request of its scope: the lane believes it only for a commit with its merge.
const registryCovers = async (coveredRefOf) => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' });
  const asked = [];
  let lane, id;
  const deploys = { request: async (o) => { asked.push(o.sha); return { id: `d${asked.length}` }; },
    wait: async (d) => { const ref = coveredRefOf(d, lane.get(id), w); return ref === undefined ? { ok: true, version: 'own' }
      : { ok: true, version: 'cover', coalescedInto: 'dx', coveredRef: ref, coveredAgent: 'integration:int-other1' }; } };
  lane = mk(w, deploys);
  id = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'server' }).id;
  await until(() => ['deployed', 'deploy_failed'].includes(lane.get(id).state), 20000);
  await lane.idle(); lane.stop();
  return { r: lane.get(id), asked };
};

test('covered by the registry with a commit that contains the merge: deployed, no second deploy', async () => {
  const { r, asked } = await registryCovers((d, x) => x.sha);
  assert.equal(r.state, 'deployed');
  assert.equal(asked.length, 1);
  assert.equal(r.coveredBy, 'int-other1');
  assert.equal(r.deployed.version, 'cover');
  assert.equal(r.deployed.sha, r.sha);
});

test('covered by an older commit: not reported deployed, the deploy is asked again', async () => {
  const { r, asked } = await registryCovers((d, x) => (d === 'd1' ? x.targetBase : undefined));
  assert.equal(r.state, 'deployed');
  assert.deepEqual(asked, [r.sha, r.sha]);
  assert.equal(r.deployed.id, 'd2');
  assert.equal(r.deployed.version, 'own');
  assert.equal(r.coveredBy, undefined);
});

test('covered twice by a commit not known to contain the merge: deploy_failed', async () => {
  const { r, asked } = await registryCovers(() => null);
  assert.equal(r.state, 'deploy_failed');
  assert.equal(asked.length, 2);
  assert.match(r.reason, /not known to contain this merge/);
});

// A later request's deploy already asked (here: its CI ended first) is ahead in the queue: riding it costs nothing, and asking
// the older commit after it could put that commit back.
test('a later request whose deploy is already asked carries the earlier one: one deploy', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' });
  let green; const slow = new Promise((r) => { green = r; });
  let release; const gate = new Promise((r) => { release = r; });
  let first = null;
  const ci = { status: async (sha) => { first ||= sha; if (sha === first) await slow; return 'success'; } };
  const asked = [];
  const deploys = { request: async (o) => { asked.push(o); return { id: `d${asked.length}` }; }, wait: async () => { await gate; return { ok: true, version: 'v1' }; } };
  const lane = createIntegrationLane({ stateDir: tmp('lane-tp-'), config: { repos: { 'env-a': w.cfg({ ci: 'github', deploy: { env: 'env-a', defaultScope: 'server' } }) } },
    deploys, ci, pollMs: 5, sleep: () => tick(1) });
  lane.start();
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'server' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'server' });
  await until(() => asked.length === 1, 20000);
  assert.equal(asked[0].sha, lane.get(b.id).sha);
  green(); await until(() => lane.get(a.id).ci === 'success', 20000); await tick(200);
  release();
  await until(() => lane.get(a.id).state === 'deployed' && lane.get(b.id).state === 'deployed', 20000);
  assert.equal(asked.length, 1, 'one deploy');
  assert.equal(lane.get(a.id).coveredBy, b.id);
  assert.equal(lane.get(a.id).deployed.version, 'v1');
  assert.equal(lane.get(a.id).deployed.sha, lane.get(b.id).sha);
  await lane.idle(); lane.stop();
});

test('a narrower later scope does not cover a wider earlier one', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' });
  const asked = [];
  const deploys = { request: async (o) => { asked.push(o.scope); return { id: `d${asked.length}` }; }, wait: async () => ({ ok: true, version: 'v' }) };
  const lane = mk(w, deploys);
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'full' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'frontend' });
  await until(() => lane.get(a.id).state === 'deployed' && lane.get(b.id).state === 'deployed');
  assert.deepEqual(asked.sort(), ['frontend', 'full']);
  await lane.idle(); lane.stop();
});

test('if the covering request is returned, the earlier one deploys itself', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' });
  const asked = [];
  const deploys = { request: async (o) => { asked.push(o.sha); return { id: 'd1' }; }, wait: async () => ({ ok: true, version: 'v' }) };
  const lane = mk(w, deploys, { test: 'sh -c "test ! -f b.js"' });   // b's tests fail
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'server' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'server' });
  await until(() => lane.get(a.id).state === 'deployed' && lane.get(b.id).state === 'returned');
  assert.equal(asked.length, 1);
  assert.equal(asked[0], lane.get(a.id).sha);
  assert.equal(lane.get(a.id).coveredBy, undefined);
  await lane.idle(); lane.stop();
});

// bug-51061123: a host deploy does not deploy the frontend or the server target; only full covers all three.
test('scope containment: only full covers other scopes', () => {
  for (const s of ['frontend', 'server', 'host', 'full']) assert.ok(scopeCovers(s, s));
  for (const a of ['frontend', 'server', 'host']) for (const b of ['frontend', 'server', 'host']) if (a !== b) assert.equal(scopeCovers(a, b), false, `${a} must not carry ${b}`);
  for (const b of ['frontend', 'server', 'host']) { assert.ok(scopeCovers('full', b)); assert.equal(scopeCovers(b, 'full'), false); }
  assert.equal(scopeUnion('frontend', 'host'), 'full');
  assert.equal(scopeUnion('server', 'frontend'), 'server+frontend');
  assert.equal(scopeUnion('server+frontend', 'server'), 'server+frontend');
  assert.equal(scopeUnion('server+frontend', 'host'), 'full');
  assert.ok(scopeCovers('server+frontend', 'frontend') && !scopeCovers('server+frontend', 'host'));
  assert.equal(scopeUnion('host', 'full'), 'full');
  assert.equal(scopeUnion('server', 'server'), 'server');
});

test('a later host request does not carry an earlier frontend request (bug-51061123)', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' });
  const asked = [];
  const deploys = { request: async (o) => { asked.push(o.scope); return { id: `d${asked.length}` }; }, wait: async () => ({ ok: true, version: 'v' }) };
  const lane = mk(w, deploys);
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'frontend' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'host' });
  await until(() => lane.get(a.id).state === 'deployed' && lane.get(b.id).state === 'deployed');
  assert.deepEqual(asked.sort(), ['frontend', 'host'], 'each target gets its own deploy');
  assert.equal(lane.get(a.id).coveredBy, undefined);
  await lane.idle(); lane.stop();
});

test('an earlier frontend request does not wait for a later full one that is still merging', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' });
  const asked = [];
  const deploys = { request: async (o) => { asked.push(o.scope); return { id: `d${asked.length}` }; }, wait: async () => ({ ok: true, version: 'v' }) };
  const lane = mk(w, deploys);
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'frontend' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'full' });
  await until(() => lane.get(a.id).state === 'deployed' && lane.get(b.id).state === 'deployed');
  assert.deepEqual(asked, ['frontend', 'full']);
  await lane.idle(); lane.stop();
});

test('host after server, host only, full after host: each scope deploys what it names (bug-51061123)', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' }); w.branch('c', { 'c.js': '3\n' });
  const asked = [];
  const deploys = { request: async (o) => { asked.push(o.scope); return { id: `d${asked.length}` }; }, wait: async () => ({ ok: true, version: 'v' }) };
  const lane = mk(w, deploys);
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'server' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'host' });
  await until(() => lane.get(a.id).state === 'deployed' && lane.get(b.id).state === 'deployed');
  assert.deepEqual(asked.slice().sort(), ['host', 'server'], 'host after server: server still deploys');
  assert.equal(lane.get(a.id).coveredBy, undefined);
  assert.equal(lane.get(b.id).deployed.scope, 'host', 'host only: scope host');
  const c = lane.enqueue({ repo: 'env-a', branch: 'c', deploy: 'full' });
  await until(() => lane.get(c.id).state === 'deployed');
  assert.equal(lane.get(c.id).deployed.scope, 'full');
  await lane.idle(); lane.stop();
});

// bug-07b4057a: a later request that skipped the settle window merged and deployed BEFORE an earlier request's merge landed;
// the earlier request rode that deploy and was reported deployed although the deployed commit did not contain it.
test('a later request whose deploy built an older main does not carry an earlier request merged after it', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': '1\n' }); w.branch('b', { 'b.js': '2\n' });
  let release; const gate = new Promise((r) => { release = r; });
  const asked = [];
  const deploys = {
    request: async (o) => { asked.push(o); return { id: `d${asked.length}` }; },
    wait: async (id) => { if (id === 'd1') await gate; return { ok: true, version: `v-${id}` }; },
  };
  const lane = createIntegrationLane({ stateDir: tmp('lane-tp-'), config: { repos: { 'env-a': w.cfg({ deploy: { env: 'env-a', defaultScope: 'frontend' }, settleMs: 1500 }) } },
    deploys, pollMs: 5, sleep: () => tick(1) });
  lane.start();
  const a0 = lane.enqueue({ repo: 'env-a', branch: 'a' });                    // branch a has a recent request: the next one settles
  await until(() => lane.get(a0.id).state === 'merged', 20000);
  w.branch('a', { 'a.js': '1\n', 'a2.js': '3\n' });
  const a = lane.enqueue({ repo: 'env-a', branch: 'a', deploy: 'frontend' });
  assert.ok(lane.get(a.id).settleUntil, 'a waits out its settle window');
  await tick(50);                                                              // as in production: b arrives a moment later
  const b = lane.enqueue({ repo: 'env-a', branch: 'b', deploy: 'frontend' });   // quiet branch: picked at once, merges first
  await until(() => lane.get(b.id).step === 'deploy' && asked.length === 1, 20000);
  await until(() => lane.get(a.id).sha, 20000);                                // a merges after b, while b's deploy runs
  await tick(300);
  release();
  await until(() => lane.get(a.id).state === 'deployed' && lane.get(b.id).state === 'deployed', 20000);
  assert.equal(asked[0].sha, lane.get(b.id).sha, "b's deploy built b's merge, which does not contain a");
  assert.equal(lane.get(a.id).coveredBy, undefined, "a does not ride b's deploy");
  assert.ok(asked.some((o) => o.sha === lane.get(a.id).sha), 'a deploys its own merge');
  assert.equal(lane.get(b.id).deployed.sha, lane.get(b.id).sha, 'the deployed record names the commit it built');
  await lane.idle(); lane.stop();
});
