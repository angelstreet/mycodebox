// central-through-ssh: scripts/vpt-lease forwards every call over ssh to the registry host's central client. Here ssh is a
// fake executable on PATH that records its argv and runs the forwarded remote command locally against a fake central client.
// No network, no live registry. Scratch dirs live under the home directory, never /tmp.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeTmp } from '../scripts/tmp-mark.js';

const CLIENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'vpt-lease');
const tmp = makeTmp('vpt-lease-ssh-test-', os.homedir());
const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
const sshLog = path.join(tmp, 'ssh.log'), remoteLog = path.join(tmp, 'remote.log'), order = path.join(tmp, 'order.log');

// fake ssh: logs argv as JSON, FAKE_SSH_EXIT=255 simulates a connect failure, otherwise runs the remote command string with sh
fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")' "${sshLog}" "$@"
[ -n "$FAKE_SSH_EXIT" ] && { echo "ssh: connect failed" >&2; exit "$FAKE_SSH_EXIT"; }
# FAKE_SSH_FAIL_N=n: the first n calls drop (255), later ones work; FAKE_SSH_FAIL_AFTER=n: every call after the n-th drops
c="${sshLog}.n"; n=$(cat "$c" 2>/dev/null || echo 0); echo $((n+1)) > "$c"
for last; do :; done
case "$last" in *" claim "*) cc="${sshLog}.c"; m=$(cat "$cc" 2>/dev/null || echo 0); echo $((m+1)) > "$cc";; *) m=99;; esac
[ -n "$FAKE_SSH_FAIL_N" ] && [ "$m" -lt "$FAKE_SSH_FAIL_N" ] && { echo "ssh: dropped" >&2; exit 255; }
[ -n "$FAKE_SSH_FAIL_AFTER" ] && [ "$n" -ge "$FAKE_SSH_FAIL_AFTER" ] && { echo "ssh: dropped" >&2; exit 255; }
for last; do :; done
# FAKE_SSH_TERM255=1: like real ssh, SIGTERM ends the client with 255 (and the remote command is orphaned unless its stdin closes)
if [ -n "$FAKE_SSH_TERM255" ]; then
  sh -c "$last" & kid=$!
  trap 'kill $kid 2>/dev/null; exit 255' TERM
  wait $kid; exit $?
fi
exec sh -c "$last"
`, { mode: 0o755 });
// fake central client (the remote vpt-lease): logs its args and env marks, canned output per subcommand
const fakeRemote = path.join(tmp, 'fake-remote');
fs.writeFileSync(fakeRemote, `#!/bin/sh
node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify({args: process.argv.slice(3), mode: process.env.VPT_LEASE_MODE, fwd: process.env.VPT_LEASE_FORWARDED}) + "\\n")' "${remoteLog}" -- "$@"
echo "$1" >> "${order}"
case "$1" in
  claim) if [ -n "$FAKE_CLAIM_HANG" ]; then echo "$$" > "${tmp}/claim.pid"; exec sleep 30; fi
         echo "L-42"; exit \${FAKE_CLAIM_CODE:-0};;
  heartbeat) echo ok; exit \${FAKE_HB_CODE:-0};;
  release) echo "released 1"; exit 0;;
  list) if [ -n "$FAKE_LIST_JSON_FIRST" ] && [ ! -e "${tmp}/list.n" ]; then touch "${tmp}/list.n"; echo "$FAKE_LIST_JSON_FIRST"; exit 0
        elif [ -n "$FAKE_LIST_JSON" ]; then echo "$FAKE_LIST_JSON"; else echo "out:$*"; fi; exit 0;;
  deploy) cat; exit 0;;
  *) echo "out:$*"; exit \${FAKE_CODE:-0};;
esac
`, { mode: 0o755 });
const sleeper = path.join(tmp, 'sleeper');
fs.writeFileSync(sleeper, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });   // one process, so a kill ends it and closes the pipes
const localCmd = path.join(tmp, 'local-cmd');
fs.writeFileSync(localCmd, `#!/bin/sh\necho local-cmd >> "${order}"\nsleep \${LOCAL_SLEEP:-0}\nexit \${LOCAL_EXIT:-0}\n`, { mode: 0o755 });

after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : []);
const reset = () => { for (const f of [sshLog, sshLog + '.n', sshLog + '.c', remoteLog, order, path.join(tmp, 'list.n'), path.join(tmp, 'claim.pid')]) fs.rmSync(f, { force: true }); };

function run(args, { env = {}, input } = {}) {
  return new Promise((resolve) => {
    const p = spawn('python3', ['-I', CLIENT, ...args], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: tmp, LANG: 'C',
      VPT_LEASE_MODE: 'central-through-ssh', VPT_LEASE_SSH_TARGET: '<registry-host>', VPT_LEASE_REMOTE_CMD: fakeRemote,
      VPT_LEASE_TEST_FAST: '1', ...env } });
    let out = '', err = '';
    p.stdout.on('data', (c) => (out += c)); p.stderr.on('data', (c) => (err += c));
    p.stdin.end(input ?? '');
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

test('argv is quoted per argument, ssh never prompts and keeps alive, the remote side is forced to central and marked forwarded', async () => {
  reset();
  const weird = "it's a $(touch " + path.join(tmp, 'pwned') + ") \"x\" ; y";
  const r = await run(['list', 'env-a', weird, '--json']);
  assert.equal(r.code, 0); assert.equal(r.out, `out:list env-a ${weird} --json\n`);
  assert.ok(!fs.existsSync(path.join(tmp, 'pwned')), 'no shell injection');
  const ssh = JSON.parse(lines(sshLog)[0]);
  assert.deepEqual(ssh.slice(0, 8), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=4']);
  assert.equal(ssh[8], '<registry-host>');
  assert.match(ssh[9], /^VPT_LEASE_MODE=central VPT_LEASE_FORWARDED=1 .*fake-remote list env-a /);
  const rem = JSON.parse(lines(remoteLog)[0]);
  assert.deepEqual(rem.args, ['list', 'env-a', weird, '--json']); assert.deepEqual([rem.mode, rem.fwd], ['central', '1']);
});

test('every command is forwarded unchanged, including central-only ones the legacy path refused', async () => {
  reset();
  const cmds = [['claim', 'env-a', 'host-1', '--agent', 'a', '--wait', '--expect', '5'], ['release', 'L1'], ['renew', 'L1', '--ttl', '30'], ['list'], ['check', 'env-a'],
    ['events', '--after', '3'], ['ticket', 'T1', '--wait'], ['heartbeat', 'L1', '--active'], ['mode', 'L1', 'pin'], ['validate', 'L1', '--agent', 'a'],
    ['deploy', 'request', 'env-a', '--scope', 'server', '--ref', 'r', '--agent', 'a'], ['narrow', 'L1', '--kind', 'host']];
  for (const c of cmds) assert.equal((await run(c)).code, 0, c.join(' '));
  assert.deepEqual(lines(remoteLog).map((l) => JSON.parse(l).args), cmds);
});

test('the remote exit code passes through exactly; ssh exit 255 is UNAVAILABLE (5), never free', async () => {
  for (const code of ['0', '1', '3', '4', '5']) {
    reset();
    const r = await run(['check', 'env-a'], { env: { FAKE_CODE: code } });
    assert.equal(r.code, Number(code), 'exit ' + code);
  }
  reset();
  const down = await run(['check', 'env-a'], { env: { FAKE_SSH_EXIT: '255' } });
  assert.equal(down.code, 5); assert.match(down.err, /UNAVAILABLE/); assert.match(down.err, /busy, not free/); assert.equal(lines(remoteLog).length, 0);
  const poll = await run(['claim', 'env-a', 'x', '--agent', 'a'], { env: { FAKE_SSH_EXIT: '255' } });   // a plain claim does not wait: unavailable
  assert.equal(poll.code, 5);
});

test('a forwarded claim --wait survives an ssh drop: backs off, cancels the stale ticket of the dropped call, claims again', async () => {
  reset();
  const stale = JSON.stringify({ tickets: [{ id: 'T-9', env: 'env-a', resources: ['env-a/host:x'], agent: 'a' }, { id: 'T-other', env: 'env-a', resources: ['env-a/host:x'], agent: 'someone-else' }] });
  const r = await run(['claim', 'env-a', 'x', '--agent', 'a', '--wait'], { env: { FAKE_SSH_FAIL_N: '1', FAKE_LIST_JSON: stale } });
  assert.equal(r.code, 0, r.err); assert.match(r.err, /retrying in/); assert.match(r.err, /cancelled stale ticket T-9/);
  const remote = lines(remoteLog).map((l) => JSON.parse(l).args);
  assert.deepEqual(remote.find((a) => a[0] === 'ticket'), ['ticket', 'T-9', '--cancel']);
  assert.ok(!remote.some((a) => a[0] === 'ticket' && a[1] === 'T-other'));
  assert.equal(remote.at(-1)[0], 'claim'); assert.equal(r.out, 'L-42\n');
});

test('stdin passes through to the remote client', async () => {
  reset();
  const r = await run(['deploy', 'finish', 'd1', '--status', 'done', '--tail-stdin'], { input: 'line one\nline two\n' });
  assert.equal(r.code, 0); assert.equal(r.out, 'line one\nline two\n');
});

test('--wait, --ticket, --expect reach the remote client (not ignored as in the legacy path)', async () => {
  reset();
  const r = await run(['claim', 'env-a', 'host-1', '--agent', 'a', '--wait', '--ticket', '--expect', '9']);
  assert.equal(r.code, 0); assert.doesNotMatch(r.err, /no queue|ignored/);
  assert.deepEqual(JSON.parse(lines(remoteLog)[0]).args, ['claim', 'env-a', 'host-1', '--agent', 'a', '--wait', '--ticket', '--expect', '9']);
});

test('run: claim --wait and release go over ssh, the command runs locally between them; its exit code passes through', async () => {
  for (const code of ['0', '7']) {
    reset();
    const r = await run(['run', 'env-a', 'host-1', '--agent', 'codebox:x', '--purpose', 'p', '--expect', '5', '--', localCmd], { env: { LOCAL_EXIT: code } });
    assert.equal(r.code, Number(code), r.err);
    assert.deepEqual(lines(order), ['claim', 'local-cmd', 'release']);
    const remote = lines(remoteLog).map((l) => JSON.parse(l).args);
    assert.deepEqual(remote[0], ['claim', 'env-a', 'host-1', '--agent', 'codebox:x', '--purpose', 'p', '--ttl', '120', '--mode', 'exclusive', '--wait', '--heartbeat-s', '300', '--expect', '5']);
    assert.deepEqual(remote.at(-1), ['release', 'L-42', '--agent', 'codebox:x', '--by', 'codebox:x', '--reason', 'run-finished']);
    assert.ok(!JSON.stringify(remote).includes('local-cmd'), 'the command is never sent to the registry host');
    assert.match(r.err, /lease L-42 held/);
  }
});

test('run: heartbeats go over ssh while the command runs and all end before the release; a refused heartbeat exits 6', async () => {
  reset();
  const r = await run(['run', 'env-a', 'host-1', '--agent', 'codebox:x', '--', localCmd], { env: { LOCAL_SLEEP: '1' } });
  assert.equal(r.code, 0);
  const subs = lines(order);
  assert.equal(subs[0], 'claim'); assert.equal(subs.at(-1), 'release');
  assert.ok(subs.filter((s) => s === 'heartbeat').length >= 1, 'heartbeat over ssh');
  assert.ok(!subs.slice(subs.indexOf('release')).includes('heartbeat'), 'no heartbeat after the release');
  reset();
  const lost = await run(['run', 'env-a', 'host-1', '--agent', 'codebox:x', '--', localCmd], { env: { LOCAL_SLEEP: '1', FAKE_HB_CODE: '1' } });
  assert.equal(lost.code, 6); assert.match(lost.err, /LEASE LOST/); assert.equal(lines(order).at(-1), 'release');
});

test('run: an ssh drop during the initial claim --wait is retried, not exit 5; the command then runs', async () => {
  reset();
  const r = await run(['run', 'env-a', 'host-1', '--agent', 'codebox:x', '--', localCmd], { env: { FAKE_SSH_FAIL_N: '2' } });
  assert.equal(r.code, 0, r.err); assert.match(r.err, /retrying in/); assert.deepEqual(lines(order).filter((x) => x !== 'list'), ['claim', 'local-cmd', 'release']);
});

test('run: the heartbeat thread renews the lease (a heartbeat alone does not extend it) with the run ttl', async () => {
  reset();
  const r = await run(['run', 'env-a', 'host-1', '--agent', 'codebox:x', '--ttl', '45', '--', localCmd], { env: { LOCAL_SLEEP: '1' } });
  assert.equal(r.code, 0, r.err);
  const renews = lines(remoteLog).map((l) => JSON.parse(l).args).filter((a) => a[0] === 'renew');
  assert.ok(renews.length >= 1); assert.deepEqual(renews[0], ['renew', 'L-42', '--ttl', '45']);
});

test('run: heartbeats unreachable past the service miss window mean the lease is lost: exit 6, or the command is killed with --on-fence kill', async () => {
  reset();
  // claim works (call 1), every later ssh call drops; 3 x 0.2 s without a success = lost
  const lost = await run(['run', 'env-a', 'host-1', '--agent', 'codebox:x', '--', localCmd], { env: { LOCAL_SLEEP: '3', FAKE_SSH_FAIL_AFTER: '1' } });
  assert.equal(lost.code, 6, lost.err); assert.match(lost.err, /LEASE LOST: no successful heartbeat/);
  reset();
  const t0 = Date.now();
  const killed = await run(['run', 'env-a', 'host-1', '--agent', 'codebox:x', '--on-fence', 'kill', '--', sleeper], { env: { FAKE_SSH_FAIL_AFTER: '1' } });
  assert.ok(Date.now() - t0 < 20000, 'the command was killed, not waited out'); assert.notEqual(killed.code, 0); assert.match(killed.err, /LEASE LOST/);
});

test('run: a busy claim exits with that code and never runs the command or releases', async () => {
  for (const [env, code] of [[{ FAKE_CLAIM_CODE: '3' }, 3]]) {
    reset();
    const r = await run(['run', 'env-a', 'host-1', '--agent', 'a', '--', localCmd], { env });
    assert.equal(r.code, code); assert.ok(!lines(order).includes('local-cmd')); assert.ok(!lines(order).includes('release'));
  }
});

test('no recursion: a forwarded call refuses to forward again, and the remote command runs with mode central', async () => {
  reset();
  const r = await run(['list'], { env: { VPT_LEASE_FORWARDED: '1' } });
  assert.equal(r.code, 1); assert.match(r.err, /already forwarded/); assert.equal(lines(sshLog).length, 0);
  const rr = await run(['run', 'env-a', 'x', '--agent', 'a', '--', localCmd], { env: { VPT_LEASE_FORWARDED: '1' } });
  assert.equal(rr.code, 1); assert.equal(lines(sshLog).length, 0);
  await run(['list']);
  const rem = JSON.parse(lines(remoteLog)[0]); assert.deepEqual([rem.mode, rem.fwd], ['central', '1']);
});

test('no VPT_LEASE_SSH_TARGET: VPT_LEASE_LEGACY (an ssh wrapper to the registry host) is the transport, same forwarding and exit codes', async () => {
  reset();
  const wrapper = path.join(tmp, 'wrapper');
  fs.writeFileSync(wrapper, `#!/bin/sh\necho "$@" >> "${path.join(tmp, 'wrapper.log')}"\n[ "$1" = ticket ] && { echo "T-1 pos=1"; exit 3; }\nexit 5\n`, { mode: 0o755 });
  const env = { VPT_LEASE_SSH_TARGET: '', VPT_LEASE_LEGACY: wrapper };
  const r = await run(['ticket', 'T1', '--wait'], { env });
  assert.equal(r.code, 3); assert.equal(r.out, 'T-1 pos=1\n');
  assert.match(fs.readFileSync(path.join(tmp, 'wrapper.log'), 'utf8'), /ticket T1 --wait/);
  assert.equal(lines(sshLog).length, 0);
  assert.equal((await run(['list'], { env })).code, 5);
});

test('SIGTERM on a waiting claim --wait exits within 2 s (143), is not read as a dropped ssh, and cancels its own ticket only', async () => {
  reset();
  const after = JSON.stringify({ tickets: [{ id: 'T-new', env: 'env-a', resources: ['env-a/host:x'], agent: 'a' }, { id: 'T-other', env: 'env-a', resources: ['env-a/host:x'], agent: 'someone-else' }] });
  const p = spawn('python3', ['-I', CLIENT, 'claim', 'env-a', 'x', '--agent', 'a', '--wait'], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: tmp, LANG: 'C',
    VPT_LEASE_MODE: 'central-through-ssh', VPT_LEASE_SSH_TARGET: '<registry-host>', VPT_LEASE_REMOTE_CMD: fakeRemote, VPT_LEASE_TEST_FAST: '1',
    FAKE_SSH_TERM255: '1', FAKE_CLAIM_HANG: '1', FAKE_LIST_JSON: after } });
  let err = ''; p.stderr.on('data', (c) => (err += c));
  const done = new Promise((res) => p.on('exit', (code) => res(code)));
  for (let i = 0; i < 50 && !fs.existsSync(path.join(tmp, 'claim.pid')); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 600)); const t0 = Date.now(); p.kill('SIGTERM');
  const code = await Promise.race([done, new Promise((r) => setTimeout(() => r('timeout'), 4000))]);
  if (code === 'timeout') p.kill('SIGKILL');
  assert.notEqual(code, 'timeout', 'must exit on SIGTERM'); assert.ok(Date.now() - t0 < 2500);
  assert.equal(code, 143, err); assert.doesNotMatch(err, /retrying in|UNAVAILABLE/);
  const cancels = lines(remoteLog).map((l) => JSON.parse(l).args).filter((a) => a[0] === 'ticket');
  assert.deepEqual(cancels, [['ticket', 'T-new', '--cancel']]);   // someone else's ticket is never touched
});

test('the forwarded waiter watches its stdin: the ssh side marks it, so a killed client (stdin EOF) ends the remote claim', async () => {
  reset();
  const r = await run(['claim', 'env-a', 'x', '--agent', 'a', '--wait']);
  assert.equal(r.code, 0, r.err);
  const cmd = JSON.parse(lines(sshLog)[0]).at(-1);
  assert.match(cmd, /VPT_LEASE_STDIN_WATCH=1/);
});
