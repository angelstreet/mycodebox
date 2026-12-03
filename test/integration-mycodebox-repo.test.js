// This repo (mycodebox) as a lane repository: key `mycodebox`, target main, no test before the push (ship first), a
// self-deploy, and the fast check after the deploy (owner 2026-12-03: the check after a deploy is a browser check with a
// screenshot in about a minute; the full suite only for a critical change). config/integration-repos/mycodebox.json is the
// entry that is copied into <state>/integration.json; this test reads that very file, so a change to it is tested.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../integration-lane.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = JSON.parse(readFileSync(resolve(ROOT, 'config', 'integration-repos', 'mycodebox.json'), 'utf8'));

test('the mycodebox entry is valid: no test before the push, a self-deploy, the fast check after the deploy', () => {
  const { repos, errors } = validateConfig({ repos: { mycodebox: ENTRY } });
  assert.deepEqual(errors, []);
  const r = repos.mycodebox;
  assert.equal(r.target, 'main');
  assert.equal(r.test, null, 'the merge is not gated on a test: ship first, test after');
  assert.equal(r.ci, null);
  assert.equal(r.deploy.kind, 'self');
  assert.match(r.deploy.liveCheckout, /ghosty-sessions$/, 'the live checkout is this repo');
  assert.equal(r.testAfter, 'node scripts/lane_fast_check.js', 'the check after the deploy is the fast one');
  assert.equal(r.baseTest, 'npm test --', 'the base command: a red main is told as a red main, not as the branch\'s fault');
  assert.deepEqual(r.unionFiles, ['docs/RELEASE-NOTES.md']);
});

test('the fast check and its browser check are in the repo, so the merged tree can run them', () => {
  assert.ok(existsSync(resolve(ROOT, 'scripts', 'lane_fast_check.js')), 'the dispatcher');
  assert.ok(existsSync(resolve(ROOT, 'scripts', 'lane_browser_check.py')), 'the browser check');
  assert.ok(existsSync(resolve(ROOT, 'test', 'lane-fast-check.test.js')), 'its test');
});
