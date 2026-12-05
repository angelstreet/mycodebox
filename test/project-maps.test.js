// project-maps.js: the map of a project. A workspace is a repo, so there is one map per project, and the
// build runs in a worker thread: the dashboard never waits for a tree to be read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProjectMaps, workerBuild, MAP_TTL_MS } from '../project-maps.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('the first opening has no map yet and says so; the one that is ready is answered at once', async () => {
  let builds = 0;
  const maps = createProjectMaps({ build: async ({ root }) => { builds++; return { root, nodes: [1, 2, 3] }; } });
  const first = maps.get('mycodebox', '/tmp/x');
  assert.equal(first.data, null, 'nothing is ready yet');
  assert.equal(first.building, true, 'the build is on the way');
  await new Promise((r) => setTimeout(r, 50));
  const second = maps.get('mycodebox', '/tmp/x');
  assert.deepEqual(second.data.nodes, [1, 2, 3]);
  assert.equal(builds, 1, 'the build ran once');
  assert.equal(second.building, false);
});

test('a map that is older than the window is drawn again, and the old one is still answered meanwhile', async () => {
  let now = 1_000_000;
  let builds = 0;
  const maps = createProjectMaps({ build: async () => { builds++; return { n: builds }; }, now: () => now });
  maps.get('p', '/tmp/x');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(builds, 1);
  now += MAP_TTL_MS + 1;          // the picture is a minute old
  const stale = maps.get('p', '/tmp/x');
  assert.equal(stale.data.n, 1, 'the old picture is still answered');
  assert.equal(stale.refreshing, true, 'and a fresh one is on the way');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(maps.get('p', '/tmp/x').data.n, 2);
});

test('each project has its own map', async () => {
  const maps = createProjectMaps({ build: async ({ root }) => ({ root }) });
  maps.get('one', '/tmp/one');
  maps.get('two', '/tmp/two');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(maps.get('one', '/tmp/one').data.root, '/tmp/one');
  assert.equal(maps.get('two', '/tmp/two').data.root, '/tmp/two');
});

test('a build that fails does not take the map down with it', async () => {
  const errors = [];
  const maps = createProjectMaps({ build: async () => { throw new Error('no tree here'); }, onError: (p, e) => errors.push(`${p}: ${e}`) });
  const r = maps.get('p', '/tmp/x');
  assert.equal(r.data, null);
  await new Promise((res) => setTimeout(res, 50));
  const after = maps.get('p', '/tmp/x');
  assert.equal(after.error, 'no tree here');
  assert.deepEqual(errors, ['p: no tree here']);
});

test('the worker really draws a map off the main thread', async () => {
  const data = await workerBuild({ root: ROOT, skills: false });
  assert.ok(Array.isArray(data.nodes) && data.nodes.length > 50, 'the map has nodes');
  assert.ok(data.nodes.some((n) => n.id === 'server.js'), 'the server is in it');
});

test('warm: the map is drawn before anyone asks for it (owner 2026-12-05)', async () => {
  let builds = 0;
  const maps = createProjectMaps({ build: async ({ root }) => { builds++; return { root, nodes: [1] }; } });
  await maps.warm('mycodebox', '/tmp/x');
  assert.equal(builds, 1, 'the build ran at the warm-up, not on the first request');
  const entry = maps.get('mycodebox', '/tmp/x');
  assert.deepEqual(entry.data.nodes, [1], 'the answer is there at once');
  assert.equal(entry.building, false, 'and nothing is being waited for');
});

test('warm: a map that is already fresh is not drawn again', async () => {
  let builds = 0;
  const maps = createProjectMaps({ build: async () => { builds++; return { nodes: [] }; } });
  await maps.warm('p', '/tmp/x');
  await maps.warm('p', '/tmp/x');
  assert.equal(builds, 1, 'the second warm-up found the picture fresh');
});

test('warm: a build that fails is told, and it is drawn again once the retry window is over', async () => {
  const errors = [];
  let builds = 0;
  let now = 1_000_000;
  const maps = createProjectMaps({
    build: async () => { builds++; if (builds === 1) throw new Error('no tree here'); return { nodes: ['ok'] }; },
    now: () => now,
    onError: (p, e) => errors.push(`${p}: ${e}`),
  });
  await maps.warm('p', '/tmp/x');
  assert.deepEqual(errors, ['p: no tree here'], 'the failure is told, not swallowed');
  assert.equal(maps.get('p', '/tmp/x').data, null, 'and there is no map to serve');
  now += 31_000;                       // the retry window is over
  maps.get('p', '/tmp/x');             // the next request draws it again
  await new Promise((r) => setTimeout(r, 50));
  const entry = maps.get('p', '/tmp/x');
  assert.deepEqual(entry.data.nodes, ['ok'], 'the next request finds the map');
});
