// manager-wait.sh cursor: events appended while the manager is "busy" (no wait running) are all delivered by the next call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';
import { tmp } from './helpers-tmp.js';

const SH = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'manager-wait.sh');
const ev = (i, extra = {}) => JSON.stringify({ at: new Date(1e12 + i * 1000).toISOString(), key: `s${i}:asks`, kind: 'asks', session: `s${i}`, title: `t${i}`, body: `question ${i}`, ...extra }) + '\n';
const noise = (i) => JSON.stringify({ at: new Date(1e12 + i * 1000).toISOString(), kind: 'deploy', state: 'start', session: undefined, body: `noise ${i}`, blockedBy: [] }) + '\n';
const setup = () => {
  const dir = tmp('ghosty-mwait-');
  mkdirSync(join(dir, 'manager-reports'));
  return { dir, events: join(dir, 'manager-events.jsonl'), cursor: join(dir, 'manager-reports', '.cursor'), env: { ...process.env, GHOSTY_STATE_DIR: dir, MANAGER_WAIT_POLL: '0.1', MANAGER_WAIT_GRACE: '0.5', MANAGER_WAIT_WINDOW: '3' } };
};
const run = (s) => spawnSync('bash', [SH], { env: s.env, encoding: 'utf8', timeout: 20000 });
const ids = (out) => out.split('\n').filter(Boolean).map((l) => JSON.parse(l).l.session);

test('first run starts at EOF: old events are not replayed, a new one is delivered', async () => {
  const s = setup();
  writeFileSync(s.events, ev(1) + ev(2));
  const p = spawn('bash', [SH], { env: s.env });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => setTimeout(r, 800));
  appendFileSync(s.events, ev(3));
  await new Promise((r) => p.on('close', r));
  assert.deepEqual(ids(out), ['s3']);
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

test('events appended while busy are all delivered by the next call, then the cursor is at EOF', () => {
  const s = setup();
  writeFileSync(s.events, ev(1));
  writeFileSync(s.cursor, String(readFileSync(s.events).length) + '\n');
  appendFileSync(s.events, ev(2) + ev(3) + ev(4));                       // landed while no wait was running
  const r = run(s);
  assert.equal(r.status, 0);
  assert.deepEqual(ids(r.stdout), ['s2', 's3', 's4']);
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

test('routine deploy noise is filtered but the cursor still moves past it on delivery', () => {
  const s = setup();
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, ev(1, { kind: 'deploy', state: 'start', session: undefined }) + ev(2) + ev(3, { kind: 'deploy', state: 'failed', session: undefined }));
  const r = run(s);
  assert.deepEqual(r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l).l.key), ['s2:asks', 's3:asks']);
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

test('cursor advances past pure noise (no delivery) once the filter has had time to answer', async () => {
  const s = setup();
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, noise(1) + noise(2) + noise(3));              // every line is filtered out
  const p = spawn('bash', [SH], { env: s.env, detached: true });        // own group so the kill is clean
  await new Promise((r) => setTimeout(r, 1500));
  try { process.kill(-p.pid, 'SIGTERM'); } catch {}                     // kill the whole process group (filter too)
  await new Promise((r) => p.on('close', r));
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

test('noise then a real event is delivered and the cursor sits at EOF', () => {
  const s = setup();
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, noise(1) + noise(2) + ev(3));
  const r = run(s);
  assert.deepEqual(ids(r.stdout), ['s3']);
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

test('a partial last line is not consumed by the cursor (still incomplete)', () => {
  const s = setup();
  writeFileSync(s.cursor, '0\n');
  const full = ev(5);
  writeFileSync(s.events, ev(1) + full.slice(0, 20));                    // trailing 20 bytes have no newline
  const r = run(s);
  assert.deepEqual(ids(r.stdout), ['s1']);
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), ev(1).length);
});

test('custom filter-command argument keeps the legacy behaviour (no cursor)', () => {
  const s = setup();
  const r = spawnSync('bash', [SH, 'echo one; sleep 0.2; echo two; sleep 5'], { env: s.env, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'one\ntwo\n');
  assert.equal(existsSync(s.cursor), false);
});

test('a second wait while one is running exits 3 and names the pid holding the lock', async () => {
  const s = setup();                                                       // no events: the first wait just blocks, holding the lock
  const first = spawn('bash', [SH], { env: s.env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = new Promise((r) => first.on('close', r));
  await new Promise((r) => setTimeout(r, 700));                             // let it take the lock
  try {
    assert.equal(Number(readFileSync(join(s.dir, 'manager-wait.lock'), 'utf8').trim()), first.pid);
    const second = spawnSync('bash', [SH], { env: s.env, encoding: 'utf8', timeout: 20000 });
    assert.equal(second.status, 3);
    assert.match(second.stderr, new RegExp(`another manager-wait is running \\(pid ${first.pid}\\)`));
    assert.equal(second.stdout, '');                                        // never any events: the loser waits for nothing
  } finally {
    try { process.kill(-first.pid, 'SIGTERM'); } catch {}
    await closed;
  }
  const free = async () => {                                                // the filter child holds the lock until it drains, give it a moment
    for (let i = 0; i < 20; i++) {
      if (spawnSync('bash', [SH, 'sleep 0.1'], { env: s.env, timeout: 20000 }).status === 0) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  assert.equal(await free(), true);                                          // lock is free again once the first one is gone
});

test('the cursor is written through a pid-suffixed temp file, never a shared .cursor.tmp', () => {
  const s = setup();
  writeFileSync(s.events, ev(1) + ev(2));
  writeFileSync(s.cursor, '0\n');
  assert.equal(run(s).status, 0);
  assert.deepEqual(readdirSync(join(s.dir, 'manager-reports')).filter((f) => f.startsWith('.cursor.tmp')), []);
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

// Batch window (owner, 2026-11-02): a non-urgent first event keeps the wait open for MANAGER_WAIT_WINDOW so later events ride the same wake;
// an urgent event (asks, hold, ... per scripts/manager-event-policy.json) closes it after the grace.
// a routine kind that is neither urgent nor held for the digest (`leftovers` is held since 2026-11-12)
const quiet = (i) => JSON.stringify({ at: new Date(1e12 + i * 1000).toISOString(), key: `q${i}:review`, kind: 'review', session: `q${i}`, title: `l${i}`, body: `left ${i}`, items: ['x'] }) + '\n';

test('batch window: three routine events spread over the window come out of ONE wait, which lasts the whole window', async () => {
  const s = setup();
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, quiet(1));
  const t0 = Date.now();
  const p = spawn('bash', [SH], { env: s.env });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => setTimeout(r, 900)); appendFileSync(s.events, quiet(2));
  await new Promise((r) => setTimeout(r, 900)); appendFileSync(s.events, quiet(3));
  await new Promise((r) => p.on('close', r));
  assert.deepEqual(ids(out), ['q1', 'q2', 'q3']);
  assert.ok(Date.now() - t0 >= 2900, `waited the window (${Date.now() - t0} ms)`);
  assert.equal(out.split('\n').filter(Boolean).every((l) => JSON.parse(l).u === false), true, 'routine lines are not urgent');
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

test('an urgent event closes the window after the grace, even behind a routine one', async () => {
  const s = setup();
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, quiet(1) + ev(2));                                // ev = asks: urgent by the default policy
  const t0 = Date.now();
  const r = run(s);
  assert.deepEqual(ids(r.stdout), ['q1', 's2']);
  assert.ok(Date.now() - t0 < 2500, `closed well before the 3 s window (${Date.now() - t0} ms)`);
  assert.deepEqual(r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l).u), [false, true]);
});

test('the owner policy file can make a kind urgent or ignored for the wait', () => {
  const s = setup();
  writeFileSync(join(s.dir, 'manager-event-policy.json'), JSON.stringify({ review: 'urgent', asks: 'ignore' }));
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, ev(1) + quiet(2));
  const t0 = Date.now();
  const r = run(s);
  assert.deepEqual(ids(r.stdout), ['q2'], 'asks ignored, the routine kind delivered');
  assert.ok(Date.now() - t0 < 2500, `the routine kind is urgent now (${Date.now() - t0} ms)`);
});

// ---- deferred lines (owner 2026-11-12, TASK-239 G6): a non-blocking bug filing never wakes the manager by itself ----
const bug = (i) => JSON.stringify({ at: new Date(1e12 + i * 1000).toISOString(), key: `b${i}:bug`, kind: 'bug', session: `b${i}`, title: `b${i}: bug found: x`, body: `bug ${i}`, priority: 'default', bug: { blocking: false } }) + '\n';

test('a deferred line does not end the wait; it comes out with the next real event and the cursor moves past both', async () => {
  const s = setup();
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, bug(1));
  const p = spawn('bash', [SH], { env: s.env });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => setTimeout(r, 4500));                       // longer than the 3 s window: a routine line would have ended the wait
  assert.equal(out, '', 'still waiting on the deferred line alone');
  appendFileSync(s.events, ev(2));
  await new Promise((r) => p.on('close', r));
  assert.deepEqual(ids(out), ['b1', 's2']);
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

test('a deferred line alone is delivered after MANAGER_WAIT_DEFER', async () => {
  const s = setup(); s.env.MANAGER_WAIT_DEFER = '2';
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, bug(1));
  const t0 = Date.now();
  const r = run(s);
  assert.deepEqual(ids(r.stdout), ['b1']);
  assert.ok(Date.now() - t0 >= 1900 && Date.now() - t0 < 8000, `delivered after the defer time (${Date.now() - t0} ms)`);
});

// bug-04d3f3c9: a held deferred line survives a killed waiter, even when the cursor is already past its event
test('a waiter killed while holding a deferred line hands it to the next one (.deferred-held)', async () => {
  const s = setup();
  const held = join(dirname(s.cursor), '.deferred-held');
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, bug(1));
  const p = spawn('bash', [SH], { env: s.env, detached: true, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 3000));
  assert.match(readFileSync(held, 'utf8'), /b1: bug found/, 'written as soon as it is held');
  try { process.kill(-p.pid, 'SIGKILL'); } catch { p.kill('SIGKILL'); }
  await new Promise((r) => p.on('exit', r));
  writeFileSync(s.cursor, String(readFileSync(s.events).length) + '\n');   // the worst case: the cursor is past the held event
  appendFileSync(s.events, ev(2));
  const r = run(s);
  assert.deepEqual(ids(r.stdout), ['b1', 's2']);
  assert.equal(existsSync(held), false, 'the file goes once its lines are printed');
});

// ---- minimum spacing (token audit 2026-11-28 point d, extended 2026-12-03): no batch goes out sooner than MANAGER_WAIT_MIN_S after the last
// ---- delivery, an urgent batch included (MANAGER_WAIT_URGENT_MIN_S overrides it; 0 restores an immediate urgent) ----
test('min spacing: a routine event right after a delivery waits until MANAGER_WAIT_MIN_S has passed, then rides with what came meanwhile', async () => {
  const s = setup(); s.env.MANAGER_WAIT_WINDOW = '0.5'; s.env.MANAGER_WAIT_MIN_S = '3';
  const last = join(dirname(s.cursor), '.last-delivery');
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, quiet(1));
  const t0 = Date.now();
  let r = run(s);
  assert.deepEqual(ids(r.stdout), ['q1']);
  assert.ok(Date.now() - t0 < 2500, `no previous delivery: the plain window (${Date.now() - t0} ms)`);
  assert.ok(Math.abs(Number(readFileSync(last, 'utf8')) * 1000 - Date.now()) < 2000, '.last-delivery written');
  appendFileSync(s.events, quiet(2));
  const p = spawn('bash', [SH], { env: s.env });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  const t1 = Date.now();
  await new Promise((res) => setTimeout(res, 1200)); appendFileSync(s.events, quiet(3));
  await new Promise((res) => p.on('close', res));
  assert.deepEqual(ids(out), ['q2', 'q3'], 'one wake for both');
  assert.ok(Date.now() - t1 >= 1500, `held until the spacing passed (${Date.now() - t1} ms)`);
  assert.equal(Number(readFileSync(s.cursor, 'utf8')), readFileSync(s.events).length);
});

test('min spacing holds an urgent event too: it rides with what came meanwhile (one wake, not one per ask)', async () => {
  const s = setup(); s.env.MANAGER_WAIT_WINDOW = '0.5'; s.env.MANAGER_WAIT_MIN_S = '3';
  const last = join(dirname(s.cursor), '.last-delivery');
  writeFileSync(last, String(Date.now() / 1000) + '\n');                  // delivered just now: the floor has not passed
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, quiet(1) + ev(2));                             // ev = asks: urgent
  const p = spawn('bash', [SH], { env: s.env });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 900)); appendFileSync(s.events, quiet(3));
  await new Promise((r) => p.on('close', r));
  assert.deepEqual(ids(out), ['q1', 's2', 'q3'], 'one batch, everything that arrived while the floor held');
  assert.ok(Date.now() - t0 >= 2500, `held until the spacing passed (${Date.now() - t0} ms)`);
});

test('an urgent event is immediate when the spacing has already passed', () => {
  const s = setup(); s.env.MANAGER_WAIT_MIN_S = '30';
  writeFileSync(join(dirname(s.cursor), '.last-delivery'), String(Date.now() / 1000 - 100) + '\n');   // last delivery 100 s ago
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, quiet(1) + ev(2));
  const t0 = Date.now();
  const r = run(s);
  assert.deepEqual(ids(r.stdout), ['q1', 's2']);
  assert.ok(Date.now() - t0 < 2500, `urgent closes after the grace (${Date.now() - t0} ms)`);
});

test('a burst of urgent events within the floor comes out of ONE wait', async () => {
  const s = setup(); s.env.MANAGER_WAIT_WINDOW = '0.5'; s.env.MANAGER_WAIT_GRACE = '0.5'; s.env.MANAGER_WAIT_MIN_S = '3';
  writeFileSync(join(dirname(s.cursor), '.last-delivery'), String(Date.now() / 1000) + '\n');
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, ev(1));
  const p = spawn('bash', [SH], { env: s.env });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => setTimeout(r, 900)); appendFileSync(s.events, ev(2));
  await new Promise((r) => p.on('close', r));
  assert.deepEqual(ids(out), ['s1', 's2'], 'the two asks share one wake');
});

test('MANAGER_WAIT_URGENT_MIN_S=0 never delays an urgent event', () => {
  const s = setup(); s.env.MANAGER_WAIT_MIN_S = '30'; s.env.MANAGER_WAIT_URGENT_MIN_S = '0';
  writeFileSync(join(dirname(s.cursor), '.last-delivery'), String(Date.now() / 1000) + '\n');   // delivered just now
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, quiet(1) + ev(2));
  const t0 = Date.now();
  const r = run(s);
  assert.deepEqual(ids(r.stdout), ['q1', 's2']);
  assert.ok(Date.now() - t0 < 2500, `urgent closes after the grace (${Date.now() - t0} ms)`);
});

test('MANAGER_WAIT_MIN_S=0 turns the spacing off', () => {
  const s = setup(); s.env.MANAGER_WAIT_WINDOW = '0.5'; s.env.MANAGER_WAIT_MIN_S = '0';
  writeFileSync(join(dirname(s.cursor), '.last-delivery'), String(Date.now() / 1000) + '\n');
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, quiet(1));
  const t0 = Date.now();
  assert.deepEqual(ids(run(s).stdout), ['q1']);
  assert.ok(Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
});

test('an empty batch does not exit: a filter that dies with nothing to say is waited on again, silently', async () => {
  const s = setup(); s.env.MANAGER_WAIT_DEFAULT_FILTER = 'exit 0';          // the filter ends at once and delivers no line
  writeFileSync(s.cursor, '0\n');
  writeFileSync(s.events, ev(1));
  const p = spawn('bash', [SH], { env: s.env, detached: true });
  let out = '', closed = false; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => { closed = true; });
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(closed, false, 'still waiting, did not exit with an empty batch');
  assert.equal(out, '');
  try { process.kill(-p.pid, 'SIGTERM'); } catch {}
  await new Promise((r) => p.on('close', r));
});
