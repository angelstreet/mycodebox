// 2026-11-29: about 21 test files start server.js on a temp GHOSTY_STATE_DIR without DEPLOY_REGISTRY. Those servers ssh'd to the
// real proxmox registry as manager:deploy and finished live VPT deploys as "orphaned". A non-live state dir never reaches it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_STATE_DIR, registryRefused, sshRun } from '../leases.js';
import { defaultRegistry } from '../deploy-runner.js';
import { tmp } from './helpers-tmp.js';

test('registryRefused: only the live state dir, DEPLOY_REGISTRY or GHOSTY_REAL_REGISTRY=1 reach the real registry', () => {
  assert.match(registryRefused({ GHOSTY_STATE_DIR: '/tmp/gtr-x/state' }), /no deploy registry for state dir/);
  assert.equal(registryRefused({}), null);
  assert.equal(registryRefused({ HOME: join(LIVE_STATE_DIR, '..', '..', '..') }), null, 'the account home is live');
  assert.match(registryRefused({ HOME: '/tmp/fake-home' }), /no deploy registry/, 'a temp HOME, no GHOSTY_STATE_DIR: ssh would still use the real ~/.ssh');
  assert.equal(registryRefused({ GHOSTY_STATE_DIR: LIVE_STATE_DIR }), null);
  assert.equal(registryRefused({ GHOSTY_STATE_DIR: `${LIVE_STATE_DIR}/` }), null);
  assert.equal(registryRefused({ GHOSTY_STATE_DIR: '/tmp/x', DEPLOY_REGISTRY: '["node","fake.js"]' }), null);
  assert.equal(registryRefused({ GHOSTY_STATE_DIR: '/tmp/x', GHOSTY_REAL_REGISTRY: '1' }), null);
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
    process.env.PATH = `${ssh.bin}:${process.env.PATH}`; process.env.GHOSTY_STATE_DIR = tmp('state-'); delete process.env.DEPLOY_REGISTRY; delete process.env.GHOSTY_REAL_REGISTRY;
    const d = await defaultRegistry()(['deploy', 'finish', 'x', '--status', 'failed']);
    assert.equal(d.code, 1); assert.match(d.stderr, /no deploy registry/);
    const l = await sshRun(['release', 'l1']);
    assert.equal(l.code, 1);
    assert.deepEqual(ssh.calls(), [], 'no ssh at all');
    process.env.GHOSTY_REAL_REGISTRY = '1';   // the explicit way still reaches it (here: the fake)
    assert.equal((await defaultRegistry()(['deploy', 'list', '--json'])).code, 0);
    assert.equal(ssh.calls().length, 1);
  } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
});

test('a real server.js on a temp state dir never runs ssh to the registry', async () => {
  const ssh = fakeSsh(), state = tmp('srv-state-');
  mkdirSync(state, { recursive: true });
  const env = { ...process.env, PATH: `${ssh.bin}:${process.env.PATH}`, GHOSTY_STATE_DIR: state, PORT: '0', TLS_PORT: '0', DEPLOY_POLL_MS: '200' };
  delete env.DEPLOY_REGISTRY; delete env.GHOSTY_REAL_REGISTRY;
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
