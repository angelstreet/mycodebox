// The voicebox repo (angelstreet/voicebox) as a lane repository: key `voicebox`, target main, its own tests, NO deploy
// scope (prod is pm2 + scripts/ship.sh, run by hand). config/integration-repos/voicebox.json is the entry that is copied
// into <state>/integration.json; this test reads that very file, so a change to it is tested.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
import { git, commit } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const ENTRY = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'integration-repos', 'voicebox.json'), 'utf8'));
const VOICEBOX_ORIGIN = 'git@github.com:angelstreet/voicebox.git';

test('the voicebox entry is valid: target main, its tests, no deploy, no CI wait', () => {
  const { repos, errors } = validateConfig({ repos: { voicebox: ENTRY } });
  assert.deepEqual(errors, []);
  const r = repos.voicebox;
  assert.equal(r.target, 'main');
  assert.equal(r.deploy, null);                     // a deploy scope would ship voicebox from the lane; ship.sh is by hand
  assert.equal(r.ci, null);
  assert.match(r.test, /npm test/);                 // frontend/test/*.test.mjs
  assert.match(r.test, /pytest -q tests/);          // backend/tests
  assert.deepEqual(r.conventions, []);              // voicebox has no VERSION.txt
  assert.ok(r.testTimeoutMin >= 5, 'both suites take ~25 s in the lane clone');
});

// a voicebox-shaped world: bare remote whose branch is main, a dev clone and the lane clone
function world() {
  const root = tmp('lane-vb-'), remote = join(root, 'voicebox.git'), dev = join(root, 'dev'), laneDir = join(root, 'lane');
  mkdirSync(remote);
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  git(root, 'clone', '-q', remote, dev);
  git(dev, 'checkout', '-q', '-b', 'main');
  commit(dev, { 'frontend/README.md': 'ui\n', 'backend/tests/test_ok.py': 'def test_ok():\n    pass\n' }, 'base');
  git(dev, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', remote, laneDir);
  const branch = (b, files) => { git(dev, 'checkout', '-q', '-B', b, 'origin/main'); commit(dev, files, `work on ${b}`); git(dev, 'push', '-q', '-f', 'origin', b); git(dev, 'checkout', '-q', 'main'); };
  return { root, remote, dev, laneDir, branch, main: () => git(remote, 'rev-parse', 'main').trim() };
}
const mkLane = (w, test) => {
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { voicebox: { ...ENTRY, clone: w.laneDir, test, settleMs: 0 } } },
    notify: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  return lane;
};

test('a voicebox branch is merged and pushed to main by the lane, with no deploy', async () => {
  const w = world(); w.branch('feat/call', { 'frontend/call.ts': 'x\n' });
  const lane = mkLane(w, 'test -f frontend/call.ts && test -f backend/tests/test_ok.py');   // the test runs on the merged tree
  const q = lane.enqueue({ repo: 'voicebox', branch: 'feat/call', session: 's1' });
  const r = await lane.wait(q.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.main(), r.sha);
  assert.equal(git(w.remote, 'show', 'main:frontend/call.ts'), 'x\n');
  assert.ok(!r.deploy && !r.deployRequestId, 'no deploy requested');
});

test('a red voicebox test returns the request and main does not move', async () => {
  const w = world(); w.branch('feat/bad', { 'frontend/bad.ts': 'y\n' });
  const before = w.main();
  const lane = mkLane(w, 'echo backend test failed >&2; exit 1');
  const q = lane.enqueue({ repo: 'voicebox', branch: 'feat/bad', session: 's1' });
  const r = await lane.wait(q.id, 30000);
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(w.main(), before);
});

test('a session in a voicebox worktree resolves to the voicebox key from its origin URL', async () => {
  const w = world();
  git(w.laneDir, 'remote', 'set-url', 'origin', VOICEBOX_ORIGIN);
  const lane = mkLane(w, null);
  assert.equal(await lane.repoForUrl(VOICEBOX_ORIGIN), 'voicebox');
  assert.equal(await lane.repoForUrl('https://github.com/angelstreet/voicebox'), 'voicebox');
  assert.equal(await lane.repoForUrl('git@github.com:angelstreet/ghosty-sessions.git'), null);
});
