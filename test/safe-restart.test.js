import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const NOW = 1791201600000;
const tempDir = (t) => { const d = mkdtempSync(join(tmpdir(), 'mycodebox-restart-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const snapshot = (patch = {}) => ({
  ok: true, error: '', at: NOW, deploys: [], enabled: false, running: {}, envs: ['test'], ...patch,
});
const deploy = (state, o = {}) => ({ id: 'test-deploy', env: 'test', state, ...o });

// The fake commands are /bin/sh: a run starts ~1600 of them, and as Node scripts their startup alone was about 39 of this file's 87 CPU s
// (2026-11-30, 19% of all test CPU). sh cannot read JSON, so everything a fake answers with is written out as plain files first.
// They call only builtins and cat / cp / wc: `date` and `sleep` on this PATH are fakes themselves.
const FAKES = {
  curl: `read_n polls; put polls $((n + 1))
[ "$n" -lt "$(cat "$d/r.count")" ] || n=$(($(cat "$d/r.count") - 1))
k=$n
if [ -f "$d/r$n.at" ]; then   # FAKE_FRESH: stamped later, by the time slept so far
  at=$(cat "$d/r$n.at"); body=$(cat "$d/r$k.body"); read_n elapsed
  printf '%s%s%s' "\${body%%__AT__*}" $((at + n)) "\${body#*__AT__}"
  n=$k
else cat "$d/r$n.body"; fi
for a; do [ "$a" != --write-out ] || printf '\\n%s' "$(cat "$d/r$n.http")"; done
exit "$(cat "$d/r$k.code")"`,
  date: `read_n elapsed; if [ "$1" = '+%s%3N' ]; then echo $((NOW + n)); else echo $(((NOW + n) / 1000)); fi`,
  sleep: `read_n elapsed; e=$((n + $1 * 1000)); put elapsed $e
# a fake review that "finishes" after N polls: stop that process (this test's own) and wait until its command line is gone
if [ -n "\${FAKE_REVIEW_PID:-}" ] && [ $e -ge $((FAKE_REVIEW_ENDS_S * 1000)) ]; then
  kill "$FAKE_REVIEW_PID" 2>/dev/null
  while [ "$(wc -c 2>/dev/null < "/proc/$FAKE_REVIEW_PID/cmdline" || echo 0)" -gt 0 ]; do :; done
fi
# the lane's hold ends after N s of waiting (the in-turn review finished, or the queued self deploy was done)
if [ -n "\${FAKE_HOLD_CLEAR_S:-}" ] && [ $e -ge $((FAKE_HOLD_CLEAR_S * 1000)) ]; then cp "$d/hold.clear" "$d/integration/restart-hold.json"; fi
# FAKE_HOLD_SEQ='[[0,["a"]],[300,["b"]]]': from each elapsed second on, the named turn reviews run (hold.seq lists the seconds in order)
if [ -n "\${FAKE_HOLD_SEQ:-}" ]; then
  at=; for s in $(cat "$d/hold.seq"); do [ $e -lt $((s * 1000)) ] || at=$s; done
  [ -z "$at" ] || cp "$d/hold.at$at" "$d/integration/restart-hold.json"
fi`,
  sudo: `read_n sudos; put sudos $((n + 1))
set -- $(cat "$d/sudo.codes"); [ "$n" -lt $# ] || n=$(($# - 1)); shift "$n"; exit "$1"`,
  systemctl: `echo 0`,
};
const fakeScript = (command) => `#!/bin/sh
d=$FAKE_DIR; NOW=${NOW}
{ printf '%s\\037' ${command} "$@"; printf '\\036'; } >> "$d/calls"
read_n() { n=0; [ ! -f "$d/$1" ] || read -r n < "$d/$1" || :; }
put() { printf '%s\\n' "$2" > "$d/$1"; }
${FAKES[command]}
`;

function writeFakeData(dir, responses, sudoCode, env) {
  const w = (file, value) => writeFileSync(join(dir, file), String(value));
  w('r.count', responses.length);
  responses.forEach((r, i) => {
    const fresh = env.FAKE_FRESH && typeof r.body?.at === 'number';
    if (fresh) w(`r${i}.at`, r.body.at);
    w(`r${i}.body`, typeof r.body === 'string' ? r.body : JSON.stringify(fresh ? { ...r.body, at: '__AT__' } : r.body).replace('"__AT__"', '__AT__'));
    w(`r${i}.http`, r.http || 200);
    w(`r${i}.code`, r.code || 0);
  });
  w('sudo.codes', [sudoCode].flat().join(' '));
  if (!env.FAKE_HOLD_CLEAR_S && !env.FAKE_HOLD_SEQ) return;
  const hold = JSON.parse(readFileSync(join(dir, 'integration', 'restart-hold.json'), 'utf8'));
  w('hold.clear', JSON.stringify({ ...hold, turnReviews: [], selfAhead: [] }));
  const seq = JSON.parse(env.FAKE_HOLD_SEQ || '[]');
  w('hold.seq', seq.map(([sec]) => sec).join(' '));
  for (const [sec, ids] of seq) w(`hold.at${sec}`, JSON.stringify({ ...hold, turnReviews: ids.map((id) => ({ id, repo: 'virtualpytest' })) }));
}

function invoke(t, responses, args = [], sudoCode = 0, { dir = tempDir(t), env = {} } = {}) {
  writeFakeData(dir, responses, sudoCode, env);
  for (const command of Object.keys(FAKES)) writeFileSync(join(dir, command), fakeScript(command), { mode: 0o755 });
  const result = spawnSync('/bin/bash', [resolve('scripts/safe-restart.sh'), ...args], {
    env: { PATH: `${dir}:/usr/bin:/bin`, LANG: 'C.UTF-8', GHOSTY_STATE_DIR: dir, UI_REVIEW_STATE_DIR: dir, FAKE_DIR: dir,
      GHOSTY_URL: 'http://localhost:7777', GHOSTY_LANE_YOUNG_S: '0', ...env }, encoding: 'utf8', timeout: 240000,   // several fake commands start per wait loop; a hold test of ~100 polls passed 60 s at load 28-32 (2026-11-30)
  });
  assert.ifError(result.error);
  let calls = [];
  try { calls = readFileSync(join(dir, 'calls'), 'utf8').split('\x1e').slice(0, -1).map((c) => c.split('\x1f').slice(0, -1)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return { ...result, calls };
}
const restarts = (r) => r.calls.filter(([c, ...a]) => c === 'sudo' && a.includes('ghosty-sessions'));
const usageRestarts = (r) => r.calls.filter(([c, ...a]) => c === 'sudo' && a.includes('ghosty-usage'));
const response = (body = snapshot()) => ({ body });

for (const [name, body] of [
  ['empty object', {}], ['null', null], ['invalid JSON', '{'], ['failed snapshot', snapshot({ ok: false })],
  ['error despite ok', snapshot({ error: 'poll failed' })], ['stale', snapshot({ at: NOW - 60001 })],
  ['future', snapshot({ at: NOW + 1001 })], ['missing timestamp', snapshot({ at: null })],
  ['boolean timestamp', snapshot({ at: true })], ['invalid running id', snapshot({ running: { test: 1 } })],
  ['invalid envs', snapshot({ envs: {} })],
  ['duplicate JSON keys', JSON.stringify(snapshot()).replace('\"ok\":true', '\"ok\":false,\"ok\":true')],
  ['missing enabled', snapshot({ enabled: null })], ['wrong running shape', snapshot({ running: [] })],
  ['wrong deploy shape', snapshot({ deploys: {} })], ['unknown state', snapshot({ deploys: [deploy('unknown')] })],
  ['null record', snapshot({ deploys: [null] })], ['missing id', snapshot({ deploys: [{ state: 'done', env: 'test' }] })],
  ['duplicate id', snapshot({ deploys: [deploy('done'), deploy('done')] })],
]) test(`refuses ${name}`, (t) => {
  const r = invoke(t, [response(body)]);
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 0);
});

for (const [name, r] of [
  ['unreachable', { code: 7, body: '' }], ['timeout', { code: 28, body: snapshot() }],
  ['HTTP redirect', { http: 302, body: snapshot() }], ['HTTP error', { http: 503, body: snapshot() }],
]) test(`refuses ${name}`, (t) => {
  const result = invoke(t, [r]);
  assert.notEqual(result.status, 0);
  assert.equal(restarts(result).length, 0);
});

for (const patch of [
  { running: { test: 'test-deploy' } }, { deploys: [deploy('running')] },
  { enabled: true, deploys: [deploy('queued')] },
]) test(`blocks work ${JSON.stringify(patch)}`, (t) => {
  const r = invoke(t, [response(snapshot(patch))]);
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 0);
});

for (const state of ['done', 'failed', 'cancelled', 'queued', 'awaiting-approval']) {
  test(`disabled runner permits ${state} after recheck`, (t) => {
    const r = invoke(t, [response(snapshot({ deploys: [deploy(state)] }))]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.calls.filter(([c]) => c === 'curl').length, 2);
    assert.deepEqual(restarts(r), [['sudo', '-n', 'systemctl', 'restart', 'ghosty-sessions']]);
  });
}

test('an awaiting-approval request does not block, even with the runner on (approval needs the restart)', (t) => {
  const r = invoke(t, [response(snapshot({ enabled: true, deploys: [deploy('awaiting-approval')] })), response(snapshot({ enabled: true, deploys: [deploy('awaiting-approval')] }))]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(restarts(r).length, 1);
});

test('second snapshot blocks a newly running deploy', (t) => {
  const r = invoke(t, [response(), response(snapshot({ deploys: [deploy('running')] }))]);
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 0);
});
test('second snapshot error fails closed', (t) => {
  const r = invoke(t, [response(), { body: '', code: 7 }]);
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 0);
});
test('wait polls until safe then rechecks', (t) => {
  const r = invoke(t, [response(snapshot({ deploys: [deploy('running')] })), response()], ['--wait', '1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.filter(([c]) => c === 'sleep').length, 1);
  assert.equal(r.calls.filter(([c]) => c === 'curl').length, 3);
  assert.equal(restarts(r).length, 1);
});
test('wait expires without restart', (t) => {
  const r = invoke(t, [response(snapshot({ deploys: [deploy('running')] }))], ['--wait', '1']);
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 0);
  assert.equal(r.calls.filter(([c]) => c === 'sleep').length, 4);
});
test('wait never retries unknown status as idle', (t) => {
  const r = invoke(t, [{ body: '', code: 28 }], ['--wait', '1']);
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 0);
  assert.equal(r.calls.filter(([c]) => c === 'sleep').length, 0);
});
// bug-cdbffcbb: the lease registry was unreachable ~15 min after a deploy; the snapshot said ok:false + the cause and the guard
// gave up at once with a generic message. It must name the cause and, under --wait, retry (never treat unknown as idle).
const UNAVAIL = 'UNAVAILABLE - the lease service cannot be reached ([Errno 111] Connection refused).';
test('registry unavailable: names the cause, does not restart, no wait means no retry', (t) => {
  const r = invoke(t, [response(snapshot({ ok: false, error: UNAVAIL }))]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /lease registry unavailable.*Connection refused/);
  assert.equal(restarts(r).length, 0);
  assert.equal(r.calls.filter(([c]) => c === 'sleep').length, 0);
});
test('registry unavailable under --wait is retried until it recovers, then rechecked', (t) => {
  const r = invoke(t, [response(snapshot({ ok: false, error: UNAVAIL })), response(snapshot({ ok: false, error: UNAVAIL })), response()], ['--wait', '1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.filter(([c]) => c === 'sleep').length, 2);
  assert.equal(restarts(r).length, 1);
});
test('registry unavailable for the whole --wait: refuses and still names the cause', (t) => {
  const r = invoke(t, [response(snapshot({ ok: false, error: UNAVAIL }))], ['--wait', '1']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Connection refused/);
  assert.match(r.stderr, /registry/);
  assert.equal(restarts(r).length, 0);
  assert.ok(r.calls.filter(([c]) => c === 'sleep').length >= 3);
});
test('a stale snapshot with a registry error is still unknown, never retried', (t) => {
  const r = invoke(t, [response(snapshot({ ok: false, error: UNAVAIL, at: NOW - 120000 }))], ['--wait', '1']);
  assert.notEqual(r.status, 0);
  assert.equal(r.calls.filter(([c]) => c === 'sleep').length, 0);
});
for (const args of [['--unknown'], ['--wait', '-1'], ['--wait', '1.5'], ['--wait', 'abc'], ['--wait', '1', 'extra'], ['--wait', '999999999999999999999']]) {
  test(`rejects arguments ${args.join(' ')}`, (t) => {
    const r = invoke(t, [response()], args);
    assert.notEqual(r.status, 0);
    assert.equal(r.calls.length, 0);
  });
}
test('bare --wait keeps the ten minute default', (t) => {
  const r = invoke(t, [response()], ['--wait']);
  assert.equal(r.status, 0, r.stderr);
});
test('restart failure does not fall back to PID operations', (t) => {
  const r = invoke(t, [response()], [], 1);
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 1);
  assert.equal(usageRestarts(r).length, 0, 'no usage tailer restart after a failed main restart');
  assert.equal(r.calls.filter(([c]) => c === 'systemctl').length, 0);
});

test('freshness cutoff is inclusive and enabled idle runner can restart', (t) => {
  const r = invoke(t, [response(snapshot({ at: NOW - 60000, enabled: true }))]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(restarts(r).length, 1);
});

// ---- Independent Phase 1 review additions (T21): refuse with a reason, never retry unknown, never kill ----
test('T21: unreachable API refuses with a visible reason and runs nothing, even when asked to wait', (t) => {
  for (const args of [[], ['--wait', '5']]) {
    const r = invoke(t, [{ code: 7, body: '' }], args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /NOT restarting: deploy API unavailable/);
    assert.equal(r.calls.filter(([c]) => c !== 'curl' && c !== 'date').length, 0, 'no sleep, sudo or systemctl');
  }
});
test('one unanswered poll after a good one does not end a --wait: it is retried, then rechecked', (t) => {
  const busy = response(snapshot({ running: { test: 'test-deploy' } }));
  const r = invoke(t, [busy, { code: 28, body: '' }, response()], ['--wait', '5']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /did not answer, trying again \(1 of 3\)/);
  assert.match(r.stderr, /waited \d+ min in all before the restart/);
  assert.equal(restarts(r).length, 1);
});

test('an API that stops answering is given up after 3 retries, never read as idle; without --wait there is no retry', (t) => {
  const busy = response(snapshot({ running: { test: 'test-deploy' } }));
  const r = invoke(t, [busy, { code: 28, body: '' }], ['--wait', '5']);
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.calls.filter(([c]) => c === 'curl').length, 5);
  assert.equal(restarts(r).length, 0);
  const once = invoke(t, [response(), { code: 28, body: '' }]);
  assert.equal(once.status, 2, once.stderr);
  assert.equal(once.calls.filter(([c]) => c === 'sleep').length, 0);
  assert.equal(restarts(once).length, 0);
});

test('the 3 retries are in a row: an answer in between starts the count again', (t) => {
  const busy = response(snapshot({ running: { test: 'test-deploy' } })), miss = { code: 28, body: '' };
  const r = invoke(t, [busy, miss, miss, miss, busy, miss, miss, miss, response()], ['--wait', '10'], 0, { env: { FAKE_FRESH: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(restarts(r).length, 1);
});

test('T21: a stale or malformed snapshot while waiting is unknown, not busy: no retry, exit 2', (t) => {
  for (const body of [snapshot({ at: NOW - 60001 }), snapshot({ at: '1791201600000' }), snapshot({ at: 1e400 }), '', snapshot({ ok: 'true' })]) {
    const r = invoke(t, [response(body)], ['--wait', '1']);
    assert.equal(r.status, 2, JSON.stringify(body));
    assert.match(r.stderr, /NOT restarting: invalid, unsuccessful, or stale deploy snapshot/);
    assert.equal(r.calls.filter(([c]) => c === 'sleep').length, 0);
    assert.equal(restarts(r).length, 0);
  }
});
test('T21: a state outside the known vocabulary is refused whether or not the runner is on', (t) => {
  for (const enabled of [false, true]) {
    for (const state of ['starting', 'RUNNING', '', null]) {
      const r = invoke(t, [response(snapshot({ enabled, deploys: [deploy(state)] }))]);
      assert.equal(r.status, 2, `${state} enabled=${enabled}`);
      assert.equal(restarts(r).length, 0);
    }
  }
});
test('T21: --wait 0 refuses busy work at once; --wait=N is not a form the script accepts', (t) => {
  const busy = invoke(t, [response(snapshot({ running: { test: 'test-deploy' } }))], ['--wait', '0']);
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, /NOT restarting: deploy work is running or can start automatically/);
  assert.equal(busy.calls.filter(([c]) => c === 'sleep').length, 0);
  assert.equal(restarts(busy).length, 0);
  const form = invoke(t, [response()], ['--wait=5']);
  assert.equal(form.status, 2);
  assert.equal(form.calls.length, 0);
});
test('T21: the script owns no kill path and restarts only through systemctl', () => {
  const script = readFileSync(resolve('scripts/safe-restart.sh'), 'utf8');
  assert.match(script, /^set -euo pipefail$/m);
  assert.doesNotMatch(script, /\b(?:kill|pkill|killall|pgrep|fuser|pidof)\b|\.pid\b/);
  assert.deepEqual(script.match(/systemctl [\w-]+ [^\n;|]*/g).map((m) => m.trim()), ['systemctl restart ghosty-sessions', 'systemctl try-restart ghosty-usage']);
  assert.match(script, /sudo -n systemctl restart ghosty-sessions/);
});
test('F5: an approved deploy is busy (exit 1, waitable) whether or not the runner is on', (t) => {
  for (const enabled of [false, true]) {
    const r = invoke(t, [response(snapshot({ enabled, deploys: [deploy('approved')] }))]);
    assert.equal(r.status, 1, `enabled=${enabled}`);
    assert.match(r.stderr, /deploy work is running or can start automatically/);
    assert.equal(restarts(r).length, 0);
  }
  const waited = invoke(t, [response(snapshot({ deploys: [deploy('approved')] })), response()], ['--wait', '1']);
  assert.equal(waited.status, 0, waited.stderr);
  assert.equal(waited.calls.filter(([c]) => c === 'sleep').length, 1);
});

// ---- Q199 (owner 2026-10-20): a deploy blocked by a lease or a ticket cannot start before the restart: not pending ----
test('Q199: a blocked queued deploy does not block the restart, with the runner on or off', (t) => {
  for (const enabled of [false, true]) {
    const body = snapshot({ enabled, deploys: [deploy('queued', { blocked: true })] });
    const r = invoke(t, [response(body), response(body)]);
    assert.equal(r.status, 0, `enabled=${enabled}: ${r.stderr}`);
    assert.equal(r.calls.filter(([c]) => c === 'curl').length, 2);
    assert.deepEqual(restarts(r), [['sudo', '-n', 'systemctl', 'restart', 'ghosty-sessions']]);
  }
});

test('Q199: an unblocked queued deploy with the runner on is still busy', (t) => {
  for (const blocked of [false, undefined]) {
    const r = invoke(t, [response(snapshot({ enabled: true, deploys: [deploy('queued', blocked === undefined ? {} : { blocked })] }))]);
    assert.equal(r.status, 1, `blocked=${blocked}`);
    assert.match(r.stderr, /deploy work is running or can start automatically/);
    assert.equal(restarts(r).length, 0);
  }
});

test('Q199: a blocked approved deploy does not block the restart; an unblocked one does', (t) => {
  for (const enabled of [false, true]) {
    const r = invoke(t, [response(snapshot({ enabled, deploys: [deploy('approved', { blocked: true })] }))]);
    assert.equal(r.status, 0, `enabled=${enabled}: ${r.stderr}`);
    assert.equal(restarts(r).length, 1);
  }
  for (const enabled of [false, true]) {
    const r = invoke(t, [response(snapshot({ enabled, deploys: [deploy('approved', { blocked: false })] }))]);
    assert.equal(r.status, 1, `enabled=${enabled}`);
    assert.equal(restarts(r).length, 0);
  }
});

test('Q199: a running deploy is busy even when it carries blocked', (t) => {
  const r = invoke(t, [response(snapshot({ enabled: true, deploys: [deploy('running', { blocked: true })] }))]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /deploy work is running or can start automatically/);
  assert.equal(restarts(r).length, 0);
});

test('Q199: a non-boolean blocked is an invalid snapshot (exit 2), never read as idle', (t) => {
  for (const blocked of ['true', 1, 0, null, [], {}, '']) {
    for (const state of ['queued', 'approved', 'done']) {
      const r = invoke(t, [response(snapshot({ enabled: true, deploys: [deploy(state, { blocked })] }))]);
      assert.equal(r.status, 2, `${JSON.stringify(blocked)} on ${state}`);
      assert.match(r.stderr, /NOT restarting: invalid, unsuccessful, or stale deploy snapshot/);
      assert.equal(restarts(r).length, 0);
    }
  }
});

test('Q199: one blocked queued deploy beside a running one is still refused', (t) => {
  const r = invoke(t, [response(snapshot({ enabled: true, deploys: [deploy('queued', { id: 'a', blocked: true }), deploy('running', { id: 'b' })] }))]);
  assert.equal(r.status, 1);
  assert.equal(restarts(r).length, 0);
});

// Token audit 2026-11-28: usage/ changes merged with --deploy server stayed dormant because the usage tailer is its own unit.
test('a successful restart also restarts the usage tailer, after the main service', (t) => {
  const r = invoke(t, [response()]);
  assert.equal(r.status, 0, r.stderr);
  const sudo = r.calls.filter(([c]) => c === 'sudo');
  assert.deepEqual(sudo, [['sudo', '-n', 'systemctl', 'restart', 'ghosty-sessions'], ['sudo', '-n', 'systemctl', 'try-restart', 'ghosty-usage']]);
});

// exit 5 = what `systemctl try-restart` returns for a unit that does not exist (checked on codebox 2026-11-28): an install without the
// optional usage unit, or any usage-restart failure, only warns; the dashboard restart already succeeded and the script exits 0.
test('a failed usage tailer restart (or no such unit) only warns: exit 0, dashboard restarted', (t) => {
  const r = invoke(t, [response()], [], [0, 5]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(restarts(r).length, 1);
  assert.equal(usageRestarts(r).length, 1);
  assert.match(r.stdout, /restarted via systemctl/);
  assert.match(r.stderr, /usage tailer restart failed \(ghosty-sessions was restarted\)/);
});

// A restart throws a running UI review away (2026-11-28: one review started over 5 times). The guard waits for it, with a limit.
// `lock`: the machine's review lock this one holds; without it the fake is a review that is only queued.
async function fakeReview(t, outDir, lock = null) {
  const code = `import fcntl, sys, time
if sys.argv[-1].endswith('gate.lock'):
    f = open(sys.argv[-1], 'a'); fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
print(1, flush=True); time.sleep(90)`;
  const p = spawn('python3', ['-c', code, '/somewhere/scripts/review/ui_review_gate.py', 'live', '--out', outDir, ...(lock ? [lock] : [])], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => p.kill('SIGKILL'));
  await new Promise((r) => p.stdout.once('data', r));
  return p;
}
const reviewLock = (dir) => join(dir, 'gate.lock');
const sleeps = (r) => r.calls.filter(([c]) => c === 'sleep').length;

test('a running UI review is waited for, then the restart goes ahead after a fresh idle check', async (t) => {
  const dir = tempDir(t);
  const p = await fakeReview(t, join(dir, 'integration', 'ui-review', 'int-x', 'live'), reviewLock(dir));
  const r = invoke(t, [response()], [], 0, { dir, env: { FAKE_REVIEW_PID: String(p.pid), FAKE_REVIEW_ENDS_S: '45' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /a UI review is running, waiting up to 10 min/);
  assert.doesNotMatch(r.stderr, /going ahead/);
  assert.equal(sleeps(r), 3);
  assert.equal(r.calls.filter(([c]) => c === 'curl').length, 5, 'idle is read again after every wait, and twice before the restart');
  assert.equal(restarts(r).length, 1);
});

test('the UI review wait has a limit: a review that never ends does not hold the restart', async (t) => {
  const dir = tempDir(t);
  await fakeReview(t, join(dir, 'integration', 'ui-review', 'int-x', 'pre-merge'), reviewLock(dir));
  const r = invoke(t, [response()], [], 0, { dir, env: { GHOSTY_REVIEW_WAIT_MIN: '2', FAKE_FRESH: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(sleeps(r), 8);
  assert.match(r.stderr, /still running after 2 min: going ahead/);
  assert.equal(restarts(r).length, 1);
});

test('the UI review wait never gets past the deploy guard, and does not use up the --wait time', async (t) => {
  const dir = tempDir(t);
  await fakeReview(t, join(dir, 'integration', 'ui-review', 'int-x', 'live'), reviewLock(dir));
  const busy = response(snapshot({ running: { test: 'test-deploy' } }));
  // idle (review wait), then a deploy runs: still refused without --wait
  const refused = invoke(t, [response(), busy], [], 0, { dir, env: { GHOSTY_REVIEW_WAIT_MIN: '1' } });
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(restarts(refused).length, 0);
  // 8 review polls (2 min) are longer than --wait 1: a deploy seen afterwards still gets its minute
  const dir2 = tempDir(t);
  await fakeReview(t, join(dir2, 'integration', 'ui-review', 'int-x', 'live'), reviewLock(dir2));
  const ok = invoke(t, [...Array(8).fill(response()), busy, response()], ['--wait', '1'], 0, { dir: dir2, env: { GHOSTY_REVIEW_WAIT_MIN: '2', FAKE_FRESH: '1' } });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(restarts(ok).length, 1);
});

test('a review of a still-queued request (<id>-q) does not delay the restart: it is redone at its turn', async (t) => {
  const dir = tempDir(t);
  await fakeReview(t, join(dir, 'integration', 'ui-review', 'int-x-q', 'pre-merge'), reviewLock(dir));
  const r = invoke(t, [response()], [], 0, { dir, env: { GHOSTY_REVIEW_WAIT_MIN: '2', FAKE_FRESH: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(sleeps(r), 0);
  assert.doesNotMatch(r.stderr, /UI review/);
  assert.equal(restarts(r).length, 1);
});

test('a review of another state dir, or GHOSTY_REVIEW_WAIT_MIN=0, does not delay the restart', async (t) => {
  const dir = tempDir(t);
  await fakeReview(t, join(tempDir(t), 'integration', 'ui-review', 'int-x', 'live'), reviewLock(dir));
  const other = invoke(t, [response()], [], 0, { dir });
  assert.equal(other.status, 0, other.stderr);
  assert.equal(sleeps(other), 0);
  const dir2 = tempDir(t);
  await fakeReview(t, join(dir2, 'integration', 'ui-review', 'int-y', 'live'), reviewLock(dir2));
  const off = invoke(t, [response()], [], 0, { dir: dir2, env: { GHOSTY_REVIEW_WAIT_MIN: '0' } });
  assert.equal(off.status, 0, off.stderr);
  assert.equal(sleeps(off), 0);
});

test('a review that is only queued for the machine does not delay the restart, whoever holds the lock', async (t) => {
  const dir = tempDir(t);
  await fakeReview(t, join(dir, 'integration', 'ui-review', 'int-x', 'live'));
  const free = invoke(t, [response()], [], 0, { dir });
  assert.equal(free.status, 0, free.stderr);
  assert.equal(sleeps(free), 0);
  // a hand-run review (another state dir) holds the machine while the lane's one waits behind it
  await fakeReview(t, join(tempDir(t), 'by-hand'), reviewLock(dir));
  const behind = invoke(t, [response()], [], 0, { dir });
  assert.equal(behind.status, 0, behind.stderr);
  assert.equal(sleeps(behind), 0);
  assert.equal(restarts(behind).length, 2, 'the call log holds both runs');
});

for (const bad of ['-1', '61', 'abc', '1.5']) {
  test(`rejects GHOSTY_REVIEW_WAIT_MIN=${bad}`, (t) => {
    const r = invoke(t, [response()], [], 0, { env: { GHOSTY_REVIEW_WAIT_MIN: bad } });
    assert.equal(r.status, 2);
    assert.equal(r.calls.length, 0);
  });
}

// A restart also throws away a lane merge or test of another repo (2026-11-29: a VirtualPyTest test started over, ~3 min lost).
async function fakeLaneWork(t, dir, tree) {
  const cwd = join(dir, 'integration', 'wt', tree); mkdirSync(cwd, { recursive: true });
  const p = spawn('python3', ['-c', 'import time; print(1, flush=True); time.sleep(90)'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => p.kill('SIGKILL'));
  await new Promise((r) => p.stdout.once('data', r));
  return p;
}

test('a running lane merge or test is waited for, then the restart goes ahead after a fresh idle check', async (t) => {
  const dir = tempDir(t);
  const p = await fakeLaneWork(t, dir, 'int-1a226c8087e4d22cb');
  const r = invoke(t, [response()], [], 0, { dir, env: { FAKE_REVIEW_PID: String(p.pid), FAKE_REVIEW_ENDS_S: '30' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /a lane merge or test is running, waiting up to 35 min/);
  assert.equal(sleeps(r), 2);
  assert.equal(restarts(r).length, 1);
});

test('lane work: a review tree (-q, -live), another state dir or GHOSTY_REVIEW_WAIT_MIN=0 does not delay the restart', async (t) => {
  const dir = tempDir(t);
  await fakeLaneWork(t, dir, 'int-abc-q'); await fakeLaneWork(t, dir, 'int-abc-live'); await fakeLaneWork(t, tempDir(t), 'int-abc');
  const free = invoke(t, [response()], [], 0, { dir });
  assert.equal(free.status, 0, free.stderr);
  assert.equal(sleeps(free), 0);
  const dir2 = tempDir(t);
  await fakeLaneWork(t, dir2, 'int-abc');
  const off = invoke(t, [response()], [], 0, { dir: dir2, env: { GHOSTY_REVIEW_WAIT_MIN: '0' } });
  assert.equal(off.status, 0, off.stderr);
  assert.equal(sleeps(off), 0);
  const capped = invoke(t, [response()], [], 0, { dir: dir2, env: { GHOSTY_LANE_WAIT_MIN: '1', FAKE_FRESH: '1' } });
  assert.match(capped.stderr, /a lane merge or test is still running after 1 min: going ahead/);
  assert.equal(restarts(capped).length, 2, 'the call log holds both runs');
});

// 2026-11-29: a VirtualPyTest test of ~20 min was cut by five self-deploy restarts at the shared 10 min cap.
test('a lane test is waited for up to the longest lane test timeout + 5, not the 10 min review cap', async (t) => {
  const dir = tempDir(t);   // the longest timeout wins; a repo without one counts as the lane default 30
  writeFileSync(join(dir, 'integration.json'), JSON.stringify({ repos: { a: { testTimeoutMin: 35 }, b: {} } }));
  const p = await fakeLaneWork(t, dir, 'int-abc');
  const r = invoke(t, [response()], [], 0, { dir, env: { FAKE_REVIEW_PID: String(p.pid), FAKE_REVIEW_ENDS_S: '30' } });
  assert.match(r.stderr, /a lane merge or test is running, waiting up to 40 min/);
  const dir2 = tempDir(t);   // bounded: short timeouts everywhere give a short wait, then the restart goes ahead
  writeFileSync(join(dir2, 'integration.json'), JSON.stringify({ repos: { a: { testTimeoutMin: 3 }, b: { testTimeoutMin: 2 } } }));
  await fakeLaneWork(t, dir2, 'int-abc');
  const capped = invoke(t, [response()], [], 0, { dir: dir2, env: { FAKE_FRESH: '1' } });
  assert.match(capped.stderr, /waiting up to 8 min/);
  assert.match(capped.stderr, /still running after 8 min: going ahead/);
  assert.equal(sleeps(capped), 32);
  assert.equal(restarts(capped).length, 1);
});

test('a review past its cap does not end the wait for a served lane test, which keeps its own limit', async (t) => {
  const dir = tempDir(t);
  await fakeReview(t, join(dir, 'integration', 'ui-review', 'int-x', 'pre-merge'), reviewLock(dir));
  await fakeLaneWork(t, dir, 'int-abc');
  const r = invoke(t, [response()], [], 0, { dir, env: { GHOSTY_REVIEW_WAIT_MIN: '1', GHOSTY_LANE_WAIT_MIN: '3', FAKE_FRESH: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /a UI review is still running after 1 min: going ahead/);
  assert.match(r.stderr, /a lane merge or test is running, waiting up to 3 min/);
  assert.match(r.stderr, /a lane merge or test is still running after 3 min: going ahead/);
  assert.equal(sleeps(r), 4 + 12);
  assert.equal(restarts(r).length, 1);
});

// 2026-11-30: one lane test after the next kept every waiter busy and merged code was not loaded for over an hour.
test('a lane test just started is not waited for (it starts over); an older one still is', async (t) => {
  const dir = tempDir(t);
  await fakeLaneWork(t, dir, 'int-abc');
  const young = invoke(t, [response()], [], 0, { dir, env: { GHOSTY_LANE_YOUNG_S: undefined } });   // the default, 60 s
  assert.deepEqual([young.status, sleeps(young), restarts(young).length], [0, 0, 1], young.stderr);
  assert.match(young.stderr, /not waiting for a lane test just started \(it starts over\): int-abc \(\d+ s\)/);
  await new Promise((r) => setTimeout(r, 1200));
  const old = invoke(t, [response()], [], 0, { dir, env: { GHOSTY_LANE_YOUNG_S: '1', GHOSTY_LANE_WAIT_MIN: '1', FAKE_FRESH: '1' } });
  assert.match(old.stderr, /a lane merge or test is running, waiting up to 1 min/);
  assert.equal(sleeps(old), 4);
});

test('an old lane test is waited for even when a newer one runs beside it; a young git command is waited for too', async (t) => {
  const dir = tempDir(t);
  await fakeLaneWork(t, dir, 'int-aaa');
  await new Promise((r) => setTimeout(r, 2200));
  await fakeLaneWork(t, dir, 'int-bbb');
  const mixed = invoke(t, [response()], [], 0, { dir, env: { GHOSTY_LANE_YOUNG_S: '2', GHOSTY_LANE_WAIT_MIN: '1', FAKE_FRESH: '1' } });
  assert.match(mixed.stderr, /a lane merge or test is running/);
  const dir2 = tempDir(t); const cwd = join(dir2, 'integration', 'wt', 'int-ccc'); mkdirSync(cwd, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd });
  const g = spawn('/usr/bin/git', ['cat-file', '--batch'], { cwd, stdio: ['pipe', 'pipe', 'ignore'] });   // stays until its stdin closes
  t.after(() => g.kill('SIGKILL'));
  await new Promise((r) => g.once('spawn', r));
  const git = invoke(t, [response()], [], 0, { dir: dir2, env: { GHOSTY_LANE_YOUNG_S: '600', GHOSTY_LANE_WAIT_MIN: '1', FAKE_FRESH: '1' } });
  assert.match(git.stderr, /a lane merge or test is running/);
});

test('a young lane test never gets the restart past the deploy guard', async (t) => {
  const dir = tempDir(t);
  await fakeLaneWork(t, dir, 'int-abc');
  const r = invoke(t, [response(snapshot({ running: { test: 'test-deploy' } }))], [], 0, { dir, env: { GHOSTY_LANE_YOUNG_S: '60' } });
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 0);
});

for (const bad of ['-1', '601', 'abc']) {
  test(`rejects GHOSTY_LANE_YOUNG_S=${bad}`, (t) => {
    const r = invoke(t, [response()], [], 0, { env: { GHOSTY_LANE_YOUNG_S: bad } });
    assert.equal(r.status, 2);
    assert.equal(r.calls.length, 0);
  });
}

for (const bad of ['-1', '121', 'abc']) {
  test(`rejects GHOSTY_LANE_WAIT_MIN=${bad}`, (t) => {
    const r = invoke(t, [response()], [], 0, { env: { GHOSTY_LANE_WAIT_MIN: bad } });
    assert.equal(r.status, 2);
    assert.equal(r.calls.length, 0);
  });
}

// ---- lane hold (manager 2026-11-29): in-turn UI reviews and self deploys queued close behind --------------------------------
// The hold file names the running server's pid; a fake "server.js" process stands in for it.
async function fakeServer(t) {
  const p = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)', 'server.js'], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => p.kill('SIGKILL'));
  await new Promise((r) => p.stdout.once('data', r));
  return p;
}
function writeHold(dir, pid, h) {
  mkdirSync(join(dir, 'integration'), { recursive: true });
  writeFileSync(join(dir, 'integration', 'restart-hold.json'), JSON.stringify({ pid, at: NOW, turnReviews: [], selfAhead: [], ...h }));
}

test('hold: an in-turn UI review (even one waiting for the machine) holds the restart until it ends', async (t) => {
  const dir = tempDir(t); const srv = await fakeServer(t);
  writeHold(dir, srv.pid, { turnReviews: [{ id: 'int-1a2292ba3566daaa1', repo: 'virtualpytest', since: 'x' }] });
  const r = invoke(t, [response()], ['--wait', '10'], 0, { dir, env: { FAKE_HOLD_CLEAR_S: '60' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /the in-turn UI review of int-1a2292ba3566daaa1 is running, waiting up to 8 min for it \(restart pending, not live yet\)/);
  assert.doesNotMatch(r.stderr, /CUT A TURN/);
  assert.equal(sleeps(r), 4);
  assert.equal(restarts(r).length, 1);
});

test('hold: the in-turn wait has a limit (8 min): then it restarts, says it cut a turn and logs it', async (t) => {
  const dir = tempDir(t); const srv = await fakeServer(t);
  writeHold(dir, srv.pid, { turnReviews: [{ id: 'int-aaa', repo: 'virtualpytest' }] });
  const r = invoke(t, [response()], [], 0, { dir, env: { FAKE_FRESH: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /CUT A TURN: the in-turn UI review of int-aaa is still running after 8 min/);
  assert.equal(sleeps(r), 32);
  assert.equal(restarts(r).length, 1);
  const cut = readFileSync(join(dir, 'integration', 'restart-cuts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual([cut.length, cut[0].kind, cut[0].ids, cut[0].waitedMin], [1, 'turn-review-cut', 'int-aaa', 8]);
});

test('hold: each new in-turn review gets its own 8 min, at most 2 turns in a row (11-29 22:15Z cut one after 2 min)', async (t) => {
  const dir = tempDir(t); const srv = await fakeServer(t);
  writeHold(dir, srv.pid, { turnReviews: [{ id: 'int-a', repo: 'virtualpytest' }] });
  // a ends at 6 min and b starts: b is waited for up to its own 8 min and ends at 12 min; no cut
  const ok = invoke(t, [response()], [], 0, { dir, env: { FAKE_FRESH: '1', FAKE_HOLD_SEQ: '[[0,["int-a"]],[360,["int-b"]],[720,[]]]' } });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stderr, /in-turn UI review of int-a is running, waiting up to 8 min[\s\S]*in-turn UI review of int-b is running, waiting up to 8 min/);
  assert.doesNotMatch(ok.stderr, /CUT A TURN/);
  assert.equal(sleeps(ok), 48);
  // a third turn in a row is not given a fresh 8 min: cut at the second turn's deadline (16 min in all at most)
  const dir2 = tempDir(t);
  writeHold(dir2, srv.pid, { turnReviews: [{ id: 'int-a', repo: 'virtualpytest' }] });
  const cut = invoke(t, [response()], [], 0, { dir: dir2, env: { FAKE_FRESH: '1', FAKE_HOLD_SEQ: '[[0,["int-a"]],[300,["int-b"]],[600,["int-c"]]]' } });
  assert.equal(cut.status, 0, cut.stderr);
  assert.match(cut.stderr, /CUT A TURN: the in-turn UI review of int-c is still running after 8 min/);
  assert.equal(sleeps(cut), 52);
  assert.equal(restarts(cut).length, 1);
});

test('hold: self deploys queued close behind share the restart, at most restartGatherMin', async (t) => {
  const dir = tempDir(t); const srv = await fakeServer(t);
  writeHold(dir, srv.pid, { selfAhead: ['int-next'] });
  const a = invoke(t, [response()], [], 0, { dir, env: { FAKE_HOLD_CLEAR_S: '30' } });
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stderr, /the self deploy of int-next \(queued close behind: one restart for both\) is running, waiting up to 10 min/);
  assert.equal(sleeps(a), 2);
  const dir2 = tempDir(t);
  writeFileSync(join(dir2, 'integration.json'), JSON.stringify({ restartGatherMin: 1, repos: {} }));
  writeHold(dir2, srv.pid, { selfAhead: ['int-stuck'] });
  const b = invoke(t, [response()], [], 0, { dir: dir2, env: { FAKE_FRESH: '1' } });
  assert.equal(b.status, 0, b.stderr);
  assert.match(b.stderr, /int-stuck .* still not deployed after 1 min: restarting without it/);
  assert.equal(sleeps(b), 4);
  assert.equal(restarts(b).length, 1);
});

test('hold: switches and staleness. GHOSTY_REVIEW_WAIT_MIN=0 (restart at once), restartTurnReviewWaitMin 0, a dead pid: no wait', async (t) => {
  const srv = await fakeServer(t);
  const hold = { turnReviews: [{ id: 'int-aaa' }], selfAhead: ['int-b'] };
  const d1 = tempDir(t); writeHold(d1, srv.pid, hold);
  const now = invoke(t, [response()], [], 0, { dir: d1, env: { GHOSTY_REVIEW_WAIT_MIN: '0' } });
  assert.deepEqual([now.status, sleeps(now), restarts(now).length], [0, 0, 1], now.stderr);
  const d2 = tempDir(t); writeHold(d2, srv.pid, hold);
  writeFileSync(join(d2, 'integration.json'), JSON.stringify({ restartTurnReviewWaitMin: 0, restartGatherMin: 0, repos: {} }));
  const off = invoke(t, [response()], [], 0, { dir: d2 });
  assert.deepEqual([off.status, sleeps(off), restarts(off).length], [0, 0, 1], off.stderr);
  const d3 = tempDir(t); writeHold(d3, 999999999, hold);
  const dead = invoke(t, [response()], [], 0, { dir: d3 });
  assert.deepEqual([dead.status, sleeps(dead), restarts(dead).length], [0, 0, 1], dead.stderr);
  const d4 = tempDir(t); writeHold(d4, process.pid, hold);   // a live pid that is not a server.js process
  const other = invoke(t, [response()], [], 0, { dir: d4 });
  assert.deepEqual([other.status, sleeps(other)], [0, 0], other.stderr);
});

test('hold: the deploy guard still decides; a busy deploy is never bypassed by the hold ending', async (t) => {
  const dir = tempDir(t); const srv = await fakeServer(t);
  writeHold(dir, srv.pid, { turnReviews: [{ id: 'int-aaa' }] });
  const r = invoke(t, [response(snapshot({ running: { test: 'test-deploy' } }))], [], 0, { dir });
  assert.notEqual(r.status, 0);
  assert.equal(restarts(r).length, 0);
});
