// The after-deploy check of the mycodebox lane (scripts/lane_fast_check.js): a normal change takes the browser check, a
// critical one the full suite. The classification is the repo's own policy, so these tests pin that the fast path can
// never let through a change the merge floor already treats as sensitive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { classify, viewsFor, changedFiles, outDir, holds, waitForLive } from '../scripts/lane_fast_check.js';
import { tmp } from './helpers-tmp.js';

test('a normal change is not critical and keeps the browser check', () => {
  const files = ['public/app.js', 'public/usage-view.js', 'public/quota-sheet.js', 'docs/RELEASE-NOTES.md', 'usage/ingest.js'];
  const r = classify(files);
  assert.equal(r.critical, false, 'a UI change is not critical');
  assert.deepEqual(r.why, []);
  assert.deepEqual(viewsFor(files).sort(), ['home', 'usage']);
});

test('the sensitive paths of the merge floor are critical', () => {
  const cases = [
    ['db/migrations/2026-12-03_x.sql', 'migration'],
    ['scripts/deploy.sh', 'deploy'],
    ['systemd/ghosty-sessions.service', 'systemd'],
    ['.env', 'secret'],
    ['scripts/integrate', 'lane-control'],
    ['merge-policy.js', 'lane-control'],
    ['scripts/session-guard-hook.js', 'guard-auth'],
  ];
  for (const [file, why] of cases) {
    const r = classify([file]);
    assert.equal(r.critical, true, `${file} must be critical`);
    assert.equal(r.why[0].why, why, `${file} is critical because of ${why}`);
  }
});

test('the service core and the dependencies are critical', () => {
  for (const file of ['server.js', 'package.json', 'package-lock.json']) {
    const r = classify([file]);
    assert.equal(r.critical, true, `${file} must be critical`);
    assert.equal(r.why[0].why, 'core');
  }
});

test('the fast path is a view of the page map, and it is bounded', () => {
  assert.deepEqual(viewsFor(['public/app.js']), ['home']);
  assert.deepEqual(viewsFor(['public/decided-view.js']).sort(), ['decided', 'home'], 'the decided view owns decided-view.js');
  assert.deepEqual(viewsFor(['public/tasks-view.js']).sort(), ['decisions', 'home'], 'the decisions sheet owns tasks-view.js');
  assert.deepEqual(viewsFor(['public/leases-view.js']).sort(), ['home', 'leases']);
  assert.deepEqual(viewsFor(['public/usage-view.js']).sort(), ['home', 'usage']);
  assert.deepEqual(viewsFor(['public/rules.js']).sort(), ['home', 'rules'], 'the rules page owns rules.js');
  const many = ['public/usage-view.js', 'public/decided-view.js', 'public/leases-view.js', 'public/cloud-view.js', 'public/platforms-view.js', 'public/deploys-view.js'];
  assert.ok(viewsFor(many).length <= 4, 'a wide change does not open every view');
  assert.ok(viewsFor(many).includes('home'), 'the dashboard itself is always checked');
});

test('changedFiles reads the diff of the covered merges', () => {
  const d = tmp('lfc-git-');
  const git = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(join(d, 'a.txt'), 'one');
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  const base = git('rev-parse', 'HEAD').trim();
  fs.writeFileSync(join(d, 'public-ui.js'), 'x');
  git('add', '-A'); git('commit', '-q', '-m', 'two');
  assert.deepEqual(changedFiles(d, base), ['public-ui.js']);
  assert.throws(() => changedFiles(d, ''), /no base commit/, 'no base: the caller falls back to the full suite');
});

test('the screenshots land in the lane directory, named after the request', () => {
  const d = tmp('lfc-out-');
  const dir = outDir(join(d, 'integration', 'wt', 'int-1a23ca1a878f89a8d-a'));
  assert.equal(dir, join(d, 'integration', 'screenshots', 'int-1a23ca1a878f89a8d'));
  assert.ok(fs.existsSync(dir), 'the directory is created for the screenshots');
});

test('the live commit must hold the merged one, or the check would look at the old code', () => {
  const d = tmp('lfc-live-');
  const git = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(join(d, 'a.txt'), 'one');
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  const first = git('rev-parse', 'HEAD').trim();
  fs.writeFileSync(join(d, 'b.txt'), 'two');
  git('add', '-A'); git('commit', '-q', '-m', 'two');
  const second = git('rev-parse', 'HEAD').trim();
  assert.equal(holds(d, first, second), 'yes', 'the newer commit holds the older one');
  assert.equal(holds(d, second, first), 'no', 'the older commit does not hold the newer one');
  assert.equal(holds(d, first, first), 'yes', 'the same commit holds itself');
  assert.equal(holds(d, first, 'f'.repeat(40)), 'unknown', 'a commit this clone does not know');
});

test('the check waits for the live service to run the merged commit', async () => {
  const d = tmp('lfc-wait-');
  const git = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(join(d, 'a.txt'), 'one');
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  const sha = git('rev-parse', 'HEAD').trim();
  // a service that answers with the merged commit
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, runningCommit: sha })); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const live = await waitForLive(url, sha, { timeoutMs: 5000, cwd: d, sleep: () => Promise.resolve() });
    assert.equal(live.ok, true);
    assert.equal(live.running, sha);
  } finally { server.close(); }
});

test('the check gives up when the live service runs another branch', async () => {
  const d = tmp('lfc-wait2-');
  const git = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(join(d, 'a.txt'), 'one');
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  const sha = git('rev-parse', 'HEAD').trim();
  // a commit on another branch: it does not hold the merged one
  git('checkout', '-q', '--orphan', 'other');
  git('rm', '-q', '-rf', '.');
  fs.writeFileSync(join(d, 'c.txt'), 'other');
  git('add', '-A'); git('commit', '-q', '-m', 'other');
  const other = git('rev-parse', 'HEAD').trim();
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, runningCommit: other })); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const live = await waitForLive(url, sha, { timeoutMs: 1500, cwd: d, sleep: () => Promise.resolve() });
    assert.equal(live.ok, false, 'a service on another commit is not the merged one');
    assert.equal(live.running, other);
  } finally { server.close(); }
});
