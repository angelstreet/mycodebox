// Cloud branches (owner 2026-11-28, security review; approval gate removed 2026-12-05): a request queued with `--mac cloud-<label>`
// carries code written on an Anthropic cloud VM. It is not held for being cloud. Its install and tests still run sandboxed, and
// they do not run at all when the sandbox does not start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createIntegrationLane, isCloudRequest, pythonUserSite, sandboxCmd, sandboxWorks } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const mk = (w, cfg = {}, extra = {}) => {
  const items = [];
  const lane = createIntegrationLane({ ...extra, stateDir: tmp('lane-cloud-'), config: { repos: { 'env-a': w.cfg(cfg) } }, notify: () => {},
    managerItem: (it) => items.push(it), journal: () => {}, managerSessions: () => ['manager'],
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  return { lane, items };
};
const go = (lane, input) => lane.wait(lane.enqueue({ repo: 'env-a', ...input }).id, 30000);

test('isCloudRequest: only an external request with a cloud-* label', () => {
  assert.equal(isCloudRequest({ origin: 'external', externalLabel: 'cloud-fix-foo' }), true);
  assert.equal(isCloudRequest({ origin: 'external', externalLabel: 'mac' }), false);
  assert.equal(isCloudRequest({ externalLabel: 'cloud-x' }), false);
  assert.equal(isCloudRequest(null), false);
});

const BOX = sandboxWorks();   // GitHub runners may forbid user namespaces: the sandbox's own checks skip there

test('a plain cloud branch merges with no approval hold, and its tests run in the sandbox', { skip: !BOX && 'no sandbox on this host' }, async () => {
  const w = makeWorld();
  const outside = tmp('lane-cloud-marker-');
  const marker = path.join(outside, 'ran');
  fs.writeFileSync(path.join(outside, 'secret'), 'x');
  w.branch('claude/fix-foo', { 'new.js': 'x\n' });
  // the branch's test: writes outside its worktree, reads a file outside it, tries the network, prints HOME
  const probe = `touch ${marker} 2>/dev/null; test -e ${path.join(outside, 'secret')} && echo SAW-SECRET || echo SECRET-HIDDEN; `
    + `node -e "require('node:net').connect(80,'1.1.1.1').on('error',()=>console.log('NET-OFF')).on('connect',()=>{console.log('NET-ON');process.exit()})"; echo HOME=$HOME`;
  const { lane, items } = mk(w, { test: probe });
  const before = w.main();
  const r = await go(lane, { branch: 'claude/fix-foo', session: 'starter', external: 'cloud-fix-foo' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.outcome, undefined, 'a cloud branch that touches no sensitive path is not held');
  assert.equal(items.filter((i) => i.kind === 'merge').length, 0, 'no manager approval item');
  assert.notEqual(w.main(), before, 'the branch landed');
  const t = r.steps.find((s) => s.name === 'test');
  assert.ok(t, 'the test step ran');
  assert.match(t.tail, /SECRET-HIDDEN/); assert.match(t.tail, /NET-OFF/); assert.doesNotMatch(t.tail, /HOME=\/home\//);
  assert.equal(fs.existsSync(marker), false, 'the sandbox kept its write outside the worktree');
  lane.stop();
});

test('a cloud branch is never run when the sandbox does not start (fail closed)', async () => {
  const w = makeWorld();
  const marker = path.join(tmp('lane-cloud-nobox-'), 'ran');
  w.branch('claude/fix-bar', { 'new.js': 'x\n' });
  const { lane } = mk(w, { test: `touch ${marker}` }, { sandboxBin: '/nonexistent/bwrap' });
  const before = w.main();
  const r = await go(lane, { branch: 'claude/fix-bar', session: 'starter', external: 'cloud-fix-bar' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.match(r.reason || r.error || JSON.stringify(r), /sandbox .* does not start/);
  assert.equal(fs.existsSync(marker), false); assert.equal(w.main(), before);
  lane.stop();
});

test('sandboxCmd: home and /tmp hidden, net off unless asked, worktree writable, node read-only', () => {
  const c = sandboxCmd('npm test', { cwd: '/w', rw: ['/w', '/s'], ro: ['/g'], home: '/s/h', nodeDir: '/n' });
  for (const x of ["'--unshare-net'", "'--tmpfs' '/home'", "'--tmpfs' '/tmp'", "'--bind' '/w' '/w'", "'--ro-bind' '/n' '/n'", "'--ro-bind' '/g' '/g'", "'HOME' '/s/h'", "'--chdir' '/w'"]) assert.ok(c.includes(x), x);
  assert.ok(!sandboxCmd('x', { cwd: '/w', home: '/h', net: true }).includes('--unshare-net'));
  assert.ok(!c.includes('--unshare-pid'), 'host pids: test-run.js tickets stay valid');
});

test('sandboxCmd: the python user site is bound read-only and on PYTHONPATH (pytest 9 / pluggy 1.6 for tests/conftest.py)', () => {
  const c = sandboxCmd('python3 -m pytest', { cwd: '/w', home: '/s/h', pySite: '/u/site' });
  for (const x of ["'--ro-bind' '/u/site' '/u/site'", "'PYTHONPATH' '/u/site'"]) assert.ok(c.includes(x), x);
  assert.ok(!sandboxCmd('x', { cwd: '/w', home: '/h' }).includes('PYTHONPATH'));
});

test('sandboxed python3 imports the user-site pytest, not the system one (hookimpl wrapper=True needs pluggy >= 1.2)', { skip: !sandboxWorks() || !pythonUserSite() }, () => {
  const out = spawnSync('sh', ['-c', sandboxCmd(`python3 -c "import pluggy;print(pluggy.__version__)"`, { cwd: '/', home: '/tmp/h', pySite: pythonUserSite() })], { encoding: 'utf8' });
  const [maj, min] = out.stdout.trim().split('.').map(Number);
  assert.ok(maj > 1 || min >= 2, out.stdout + out.stderr);
});

test('a Mac branch is not gated', async () => {
  const w = makeWorld(); w.branch('feat-mac', { 'new.js': 'x\n' });
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'feat-mac', session: 'starter', external: 'mac' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  lane.stop();
});
