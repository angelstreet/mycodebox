// mycodebox merges and deploys without automatic post-deploy checks (owner 2026-12-03).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../integration-lane.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = JSON.parse(readFileSync(resolve(ROOT, 'config', 'integration-repos', 'mycodebox.json'), 'utf8'));

test('the mycodebox entry is valid: no test before the push, a self-deploy, no automatic check after the deploy', () => {
  const { repos, errors } = validateConfig({ repos: { mycodebox: ENTRY } });
  assert.deepEqual(errors, []);
  const r = repos.mycodebox;
  assert.equal(r.target, 'main');
  assert.equal(r.test, null, 'the merge is not gated on a test: ship first, test after');
  assert.equal(r.ci, null);
  assert.equal(r.deploy.kind, 'self');
  assert.match(r.deploy.liveCheckout, /ghosty-sessions$/, 'the live checkout is this repo');
  assert.equal(r.testAfter, undefined, 'no post-deploy command is scheduled');
  assert.equal(r.uiReview, undefined, 'no automatic post-deploy UI review is configured');
  assert.equal(r.baseTest, undefined, 'no post-deploy failure rerun is configured');
  assert.deepEqual(r.unionFiles, [], 'no release-note file to merge: it was removed (owner 2026-12-05)');
});
