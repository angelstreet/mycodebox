// 2026-11-29: about 21 test files start server.js on a temp GHOSTY_STATE_DIR without DEPLOY_REGISTRY. Those servers ssh'd to the
// real proxmox registry as manager:deploy and finished live VPT deploys as "orphaned". A non-live state dir never reaches it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { LIVE_STATE_DIR, isLiveDashboard, markCopy, registryRefused, serviceMainPid, sshRun } from '../leases.js';
import { loadLeaseStats } from '../lease-stats.js';
import { execFileSync } from 'node:child_process';
import { defaultRegistry } from '../deploy-runner.js';
import { tmp } from './helpers-tmp.js';

test('registryRefused: only the live state dir reaches the real registry (DEPLOY_REGISTRY names another command)', () => {
  assert.match(registryRefused({ GHOSTY_STATE_DIR: '/tmp/gtr-x/state' }), /no deploy registry for state dir/);
  assert.equal(registryRefused({}), null);
  assert.equal(registryRefused({ HOME: join(LIVE_STATE_DIR, '..', '..', '..') }), null, 'the account home is live');
  assert.match(registryRefused({ HOME: '/tmp/fake-home' }), /no deploy registry/, 'a temp HOME, no GHOSTY_STATE_DIR: ssh would still use the real ~/.ssh');
  assert.equal(registryRefused({ GHOSTY_STATE_DIR: LIVE_STATE_DIR }), null);
  assert.equal(registryRefused({ GHOSTY_STATE_DIR: `${LIVE_STATE_DIR}/` }), null);
  assert.equal(registryRefused({ GHOSTY_STATE_DIR: '/tmp/x', DEPLOY_REGISTRY: '["node","fake.js"]' }), null);
  assert.match(registryRefused({ GHOSTY_STATE_DIR: '/tmp/x', GHOSTY_REAL_REGISTRY: '1' }), /no deploy registry/, 'the old switch no longer lifts the refusal');
  assert.match(registryRefused({ GHOSTY_STATE_DIR: LIVE_STATE_DIR, GHOSTY_NOT_LIVE: '1' }), /this server is a copy/);
});

// 2026-11-30 (tester-f405823324, tester-267f498889): a copy run by hand with no GHOSTY_STATE_DIR counted as live.
test('markCopy and isLiveDashboard: only the process systemd runs as the service is the live dashboard', () => {
  const live = { GHOSTY_STATE_DIR: LIVE_STATE_DIR };
  const copy = { ...live }; markCopy({ env: copy, pid: 200, mainPid: 100 });
  assert.match(registryRefused(copy), /this server is a copy/);
  const service = { ...live, GHOSTY_NOT_LIVE: '1' }; markCopy({ env: service, pid: 100, mainPid: 100 });
  assert.equal(registryRefused(service), null, 'the service clears an inherited mark');
  const unknown = { ...live }; markCopy({ env: unknown, pid: 200, mainPid: null });
  assert.equal(registryRefused(unknown), null, 'systemd cannot say: reads keep the state dir rule, the live dashboard is never cut off');
  assert.equal(isLiveDashboard({ env: live, pid: 100, mainPid: 100 }), true);
  for (const [why, o] of [['another pid', { env: live, pid: 200, mainPid: 100 }], ['systemd cannot say', { env: live, pid: 200, mainPid: null }],
    ['temp state dir', { env: { GHOSTY_STATE_DIR: '/tmp/x' }, pid: 100, mainPid: 100 }], ['fake registry', { env: { ...live, DEPLOY_REGISTRY: '["fake"]' }, pid: 100, mainPid: 100 }]]) assert.equal(isLiveDashboard(o), false, why);
  assert.equal(serviceMainPid(() => '4242\n'), 4242);
  assert.equal(serviceMainPid(() => '0\n'), null);
  assert.equal(serviceMainPid(() => { throw new Error('no systemd'); }), null);
});

// A fake `ssh` first on PATH records every call: the guard must answer before any ssh is spawned.
const fakeSsh = () => {
  const bin = tmp('fake-ssh-'), log = join(bin, 'calls');
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\necho '{"leases":[],"deploys":[]}'\n`); chmodSync(join(bin, 'ssh'), 0o755);
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []) };
};

test('defaultRegistry and sshRun on a temp state dir refuse without spawning ssh', async () => {
  const ssh = fakeSsh();
  const saved = { ...process.env };
  try {
    process.env.PATH = `${ssh.bin}:${process.env.PATH}`; process.env.GHOSTY_STATE_DIR = tmp('state-'); delete process.env.DEPLOY_REGISTRY;
    const d = await defaultRegistry()(['deploy', 'finish', 'x', '--status', 'failed']);
    assert.equal(d.code, 1); assert.match(d.stderr, /no deploy registry/);
    const l = await sshRun(['release', 'l1']);
    assert.equal(l.code, 1);
    assert.deepEqual(ssh.calls(), [], 'no ssh at all');
    process.env.GHOSTY_STATE_DIR = LIVE_STATE_DIR;   // the live state dir reaches it (here: the fake ssh first on PATH; reads only)
    assert.equal((await defaultRegistry()(['deploy', 'list', '--json'])).code, 0);
    assert.equal(ssh.calls().length, 1);
  } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
});

test('a real server.js on a temp state dir never runs ssh to the registry', async () => {
  const ssh = fakeSsh(), state = tmp('srv-state-');
  mkdirSync(state, { recursive: true });
  const env = { ...process.env, PATH: `${ssh.bin}:${process.env.PATH}`, GHOSTY_STATE_DIR: state, PORT: '0', TLS_PORT: '0', DEPLOY_POLL_MS: '200' };
  delete env.DEPLOY_REGISTRY;
  const srv = spawn(process.execPath, ['server.js'], { cwd: join(import.meta.dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; srv.stdout.on('data', (b) => { out += b; }); srv.stderr.on('data', (b) => { out += b; });
  try {
    const end = Date.now() + 30000;
    while (!/listening on/.test(out)) { assert.ok(Date.now() < end && srv.exitCode == null, `server did not start:\n${out.slice(-800)}`); await new Promise((r) => setTimeout(r, 100)); }
    await new Promise((r) => setTimeout(r, 5000));   // many deploy-runner polls (200 ms) and the lease reads
    const toRegistry = ssh.calls().filter((c) => /vpt-lease|proxmox/.test(c));
    assert.deepEqual(toRegistry, [], `ssh to the registry from a test server:\n${toRegistry.join('\n')}`);
  } finally { srv.kill('SIGTERM'); }
});

// 2026-11-30: DEPLOY_REGISTRY lifted the refusal, but sshRun ignored it, so a test server with a fake registry ran ssh to the real one.
const fakeRegistry = () => {
  const dir = tmp('fake-reg-'), log = join(dir, 'calls'), cmd = join(dir, 'registry');
  writeFileSync(cmd, `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\necho '{"leases":[],"deploys":[]}'\n`); chmodSync(cmd, 0o755);
  return { env: JSON.stringify([cmd, 'pre']), calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []) };
};
const withEnv = async (set, fn) => {
  const saved = { ...process.env };
  try { Object.assign(process.env, set); await fn(); } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
};

test('a fake DEPLOY_REGISTRY is the only registry sshRun reaches; a broken value refuses instead of falling back to ssh', async () => {
  const ssh = fakeSsh(), reg = fakeRegistry();
  await withEnv({ PATH: `${ssh.bin}:${process.env.PATH}`, GHOSTY_STATE_DIR: tmp('state-'), DEPLOY_REGISTRY: reg.env }, async () => {
    assert.equal((await sshRun(['release', 'l1', '--reason', 'two words'])).code, 0);
    assert.deepEqual(reg.calls(), ['pre release l1 --reason two words']);
    for (const bad of ['not json', '[]', '"ssh"', '[1]']) {
      process.env.DEPLOY_REGISTRY = bad;
      const r = await sshRun(['list', '--json']);
      assert.equal(r.code, 1, bad); assert.match(r.stderr, /DEPLOY_REGISTRY is not a JSON command array/);
    }
    assert.deepEqual(ssh.calls(), [], 'no ssh at all');
  });
});

test('the deploy runner and merge-eval never take "null" or "0" for no registry setting, and refuse on a temp state dir without one', async () => {
  const ssh = fakeSsh(), root = join(import.meta.dirname, '..'), base = { ...process.env, PATH: `${ssh.bin}:${process.env.PATH}`, GHOSTY_STATE_DIR: tmp('state-') };
  delete base.DEPLOY_REGISTRY; delete base.GHOSTY_URL;
  writeFileSync(join(base.GHOSTY_STATE_DIR, 'manager.json'), JSON.stringify({ deployRunner: true }));   // else the runner switch answers first
  for (const bad of ['null', '0', 'false', '""', '{}', '[]', 'not json']) {
    await withEnv({ PATH: base.PATH, GHOSTY_STATE_DIR: base.GHOSTY_STATE_DIR, DEPLOY_REGISTRY: bad }, async () => {
      const r = await defaultRegistry()(['deploy', 'list', '--json']);
      assert.equal(r.code, 1, bad); assert.match(r.stderr, /DEPLOY_REGISTRY is not a JSON command array/, bad);
    });
  }
  for (const set of [{}, { DEPLOY_REGISTRY: 'null' }, { DEPLOY_REGISTRY: '0' }]) {
    // source auto with no server named: the fallback must not be the live dashboard either, so no deploy state is known
    for (const source of ['registry', 'auto']) {
      const out = execFileSync(process.execPath, ['scripts/merge-eval.js', '--repo', root, '--kind', 'deploy', '--env', 'node1-vpt', '--source', source, '--ref', 'HEAD', '--text', 'tests green'], { cwd: root, env: { ...base, ...set }, encoding: 'utf8' });
      assert.ok(JSON.parse(out).reasons.includes('deploy queue state unavailable'), `${source} ${JSON.stringify(set)}: ${out.slice(0, 600)}`);
    }
  }
  assert.deepEqual(ssh.calls(), [], 'no ssh at all');
});

test('the lease statistics read no registry audit over ssh next to a fake registry or on a temp state dir', async () => {
  const ssh = fakeSsh(), stateDir = tmp('state-');
  await withEnv({ PATH: `${ssh.bin}:${process.env.PATH}` }, async () => {
    assert.throws(() => loadLeaseStats({ stateDir, env: { GHOSTY_STATE_DIR: stateDir } }), /registry audit not read: no deploy registry/);
    assert.throws(() => loadLeaseStats({ stateDir, env: { GHOSTY_STATE_DIR: stateDir, DEPLOY_REGISTRY: '["fake"]' } }), /registry audit not read: DEPLOY_REGISTRY is set/);
    assert.deepEqual(ssh.calls(), [], 'no ssh at all');
  });
});

test('a real server.js with a fake registry reads only the fake, bug intake and the bug drain of a blocking bug included; without one, or with "null", they read nothing', async () => {
  const root = join(import.meta.dirname, '..');
  const rev = (r) => execFileSync('git', ['rev-parse', '--verify', '-q', r], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let sha; try { sha = rev('origin/main'); } catch { sha = rev('HEAD'); }   // the proof gate takes a commit of origin/main
  for (const kind of ['fake', 'unset', 'null']) {
    const withFake = kind === 'fake';
    const ssh = fakeSsh(), reg = fakeRegistry(), state = tmp('srv-state-'), client = join(ssh.bin, 'client-calls');
    // the installed client, as bug intake would find it on PATH: it talks to the real registry
    writeFileSync(join(ssh.bin, 'vpt-lease'), `#!/bin/sh\necho "$@" >> ${JSON.stringify(client)}\n`); chmodSync(join(ssh.bin, 'vpt-lease'), 0o755);
    // a blocking bug starts the drain (2026-11-30: it ran the installed client itself). Fake worker starter too; a temp state dir drains dry.
    const worker = join(ssh.bin, 'worker-calls');
    writeFileSync(join(ssh.bin, 'cbsession'), `#!/bin/sh\necho "$@" >> ${JSON.stringify(worker)}\n`); chmodSync(join(ssh.bin, 'cbsession'), 0o755);
    const sock = tmp('tmux-');
    const port = await new Promise((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
    const env = { ...process.env, PATH: `${ssh.bin}:${process.env.PATH}`, GHOSTY_STATE_DIR: state, TMUX_TMPDIR: sock, PORT: String(port), TLS_PORT: '0', DEPLOY_POLL_MS: '200', BUG_REPO_VIRTUALPYTEST_DIR: join(state, 'none'), HOME: tmp('home-'), BUG_DRAIN_DIR: tmp('drain-dir-') };
    for (const k of Object.keys(env)) if (/NTFY|^BUG_DRAIN_(LEASE|CBSESSION|MODE)$|^GHOSTY_BUG_DRAIN/.test(k)) delete env[k];
    delete env.TMUX; delete env.DEPLOY_REGISTRY; if (withFake) env.DEPLOY_REGISTRY = reg.env; else if (kind === 'null') env.DEPLOY_REGISTRY = 'null';
    const srv = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; srv.stdout.on('data', (b) => { out += b; }); srv.stderr.on('data', (b) => { out += b; });
    try {
      const end = Date.now() + 30000;
      while (!/listening on/.test(out)) { assert.ok(Date.now() < end && srv.exitCode == null, `server did not start:\n${out.slice(-800)}`); await new Promise((r) => setTimeout(r, 100)); }
      const r = await fetch(`http://127.0.0.1:${port}/api/bugs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: 'zz-filer', blocking: true, title: 'fake device stuck', why: 'host-or-device', reason: 'the fake device is offline',
        checkedMain: sha, error: 'fake error text', tried: 'ran the fake repro twice', repro: 'run the fake', endpoint: '/fake' }) });
      assert.equal(r.status, 200, await r.text());
      const drained = () => { try { return readdirSync(join(state, 'bug-drain')).some((n) => n !== 'mode'); } catch { return false; } };
      const until = Date.now() + 40000;
      while (!drained()) { assert.ok(Date.now() < until, `the drain of the blocking bug never ran:\n${out.slice(-800)}`); await new Promise((res) => setTimeout(res, 200)); }
      await new Promise((res) => setTimeout(res, 1000));
      assert.ok(!existsSync(worker), 'a worker was started');
      assert.deepEqual(ssh.calls().filter((c) => /vpt-lease|proxmox/.test(c)), [], 'ssh to the registry');
      assert.ok(!existsSync(client), `the installed lease client ran: ${existsSync(client) ? readFileSync(client, 'utf8') : ''}`);
      // one inventory read by the intake, one by the drain
      if (withFake) assert.ok(reg.calls().filter((c) => c.startsWith('pre inventory ')).length >= 2, `intake and drain did not both ask the fake:\n${reg.calls().join('\n')}`);
      else assert.deepEqual(reg.calls(), []);
    } finally { srv.kill('SIGTERM'); try { execFileSync('tmux', ['-S', join(sock, `tmux-${process.getuid()}`, 'default'), 'kill-server'], { env, stdio: 'ignore' }); } catch {} }
  }
});
