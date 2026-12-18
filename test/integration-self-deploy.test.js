// The lane's self deploy (deploy.kind 'self'): the repo of the service that runs the lane. A fake live checkout (a clone of
// the throwaway remote), a fake restart launcher and a fake health check; the real restart command runs a fake safe-restart.sh.
import { readRequests } from '../integration-log.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, symlinkSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createIntegrationLane, createDefaultRun, validateConfig, restartCommand, refreshCopy } from '../integration-lane.js';
import { integrationText, timeline } from '../integration-notify.js';
import { makeWorld } from './helpers-lane.js';
import { git, commit } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

// package.json type=module like the real repo: node 23.6's --check exits 0 on a broken ES module without it (module-syntax detection)
const BASE = { 'server.js': 'export const up = 1;\n', 'VERSION.txt': '1\n', 'package.json': '{"type":"module"}\n' };
function world() {
  const w = makeWorld({ name: 'self-repo', base: BASE });
  w.live = join(w.root, 'live');
  git(w.root, 'clone', '-q', w.remote, w.live);
  w.liveHead = () => git(w.live, 'rev-parse', 'HEAD').trim();
  return w;
}
const tick = () => new Promise((r) => setTimeout(r, 1));
function mk(w, { stateDir = tmp('lane-self-'), restart, health = async () => true, run, cfg = {}, lane = {} } = {}) {
  const events = [], launches = [];
  const l = createIntegrationLane({ stateDir, config: { repos: { me: w.cfg({ deploy: { kind: 'self', liveCheckout: w.live, restartWaitMin: 0 }, ...cfg }) } },
    notify: (r, e) => events.push({ r, e }), pollMs: 1, sleep: tick, health, ...(run ? { run } : {}),
    restart: async (o) => { launches.push(o); return restart ? restart(o) : { ok: true }; }, ...lane });
  l.start();
  return { lane: l, stateDir, events, launches };
}
const until = async (fn, ms = 120000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out waiting'); };
const lastRecord = (stateDir, id) => readRequests(readFileSync(join(stateDir, 'integration', 'requests.jsonl'), 'utf8').split('\n')).get(id);

test('merge, pull, check: the request is done, persisted and told BEFORE the restart launcher runs', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  writeFileSync(join(w.live, 'untracked.log'), 'fine\n');   // untracked files never block a deploy
  const prev = w.liveHead();
  let onDisk = null, told = null;
  const a = mk(w, { restart: () => { onDisk = lastRecord(a.stateDir, id); told = a.events.map((x) => x.e.kind + ':' + x.e.state); return { ok: true }; } });
  const id = a.lane.enqueue({ repo: 'me', branch: 'feat', session: 's1' }).id;
  const r = await a.lane.wait(id, 120000);
  await until(() => a.launches.length);
  assert.equal(onDisk.state, 'deployed'); assert.equal(onDisk.selfDeploy.outcome, 'deployed'); assert.equal(onDisk.selfDeploy.phase, 'done');
  assert.equal(onDisk.selfDeploy.newSha, w.main()); assert.equal(onDisk.selfDeploy.prevSha, prev); assert.match(onDisk.selfDeploy.note, /restart scheduled via safe-restart/);
  assert.ok(told.includes('final:deployed'), `event emitted before launch: ${told}`);
  assert.equal(a.launches.length, 1); assert.equal(a.launches[0].cwd, w.live); assert.equal(a.launches[0].waitMin, 0);
  assert.equal(w.liveHead(), w.main(), 'the live checkout was pulled');
  assert.equal(r.state, 'deployed', JSON.stringify(r)); assert.equal(r.restartError, undefined);
  assert.deepEqual(r.steps.map((s) => s.name).filter((n) => /^(precheck|push|deploy-)/.test(n)), ['precheck', 'push', 'deploy-check', 'deploy-pull', 'deploy-syntax']);
  const text = integrationText(r);
  assert.match(text, new RegExp(`deployed live ghosty at ${w.main().slice(0, 12)} \\(was ${prev.slice(0, 12)}\\), restart scheduled via safe-restart\\.`));
  assert.match(text, new RegExp(`Rollback: git -C ${w.live} checkout --detach ${prev.slice(0, 12)} && cd ${w.live} && scripts/safe-restart.sh; then revert on main through the lane: git revert -m 1 [0-9a-f]{12}`));
  assert.doesNotMatch(text, /reset --hard/);
  // the restart comes later: the line says where to read when it went live, then the live time once the restart check saw it
  assert.match(text, new RegExp(`Not live until the restart: integrate status ${id} shows "live" with its time\\.`));
  const up = Date.parse('2026-11-29T15:19:16Z');
  assert.equal(a.lane.markLive(id, up), true); assert.equal(a.lane.markLive(id, up + 5000), false, 'set once');
  assert.equal(a.lane.get(id).times.liveAt, '2026-11-29T15:19:16.000Z');
  assert.equal(lastRecord(a.stateDir, id).times.liveAt, '2026-11-29T15:19:16.000Z', 'persisted');
  const first = (x) => integrationText(x).split('\n')[0];
  assert.match(first(a.lane.get(id)), /\), live since 15:19:16 UTC \(ghosty-sessions restarted\)\./);
  assert.doesNotMatch(first(a.lane.get(id)), /restart (scheduled|pending)|Not live/);
  // as `integrate status` reads it, with the running dashboard's statement added
  const withDash = first({ ...a.lane.get(id), dashboard: { text: 'Running dashboard: has loaded the merged code.' } });
  assert.match(withDash, /live since 15:19:16 UTC.*Running dashboard: has loaded/);
  assert.doesNotMatch(withDash, /restart (scheduled|pending)/);
  assert.match(timeline(a.lane.get(id)).text, /live 15:19:16/);
  assert.equal(a.lane.markLive('int-nope', up), false);
});

test('a restart after done never re-runs the request: a new boot leaves a deployed request alone', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  const a = mk(w);
  const id = a.lane.enqueue({ repo: 'me', branch: 'feat' }).id;
  await a.lane.wait(id, 120000); await until(() => a.launches.length);
  a.lane.stop(); await a.lane.idle();   // the restart's SIGTERM
  const b = mk(w, { stateDir: a.stateDir });
  await tick(); await b.lane.idle();
  assert.equal(b.launches.length, 0); assert.equal(b.lane.get(id).state, 'deployed'); assert.equal(b.lane.get(id).resumed, undefined);
  assert.equal(b.events.length, 0);
});

test('launching safe-restart fails: restartError recorded, manager item raised, outcome stays deployed', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  const items = [];
  const m = mk(w, { restart: () => ({ ok: false, error: 'no server running on the tmux socket' }), lane: { managerItem: (e) => items.push(e) } });
  const r = await m.lane.wait(m.lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  await until(() => items.length);
  assert.equal(r.state, 'deployed');
  const rec = lastRecord(m.stateDir, r.id);
  assert.equal(rec.state, 'deployed'); assert.match(rec.restartError, /no server running/); assert.equal(rec.selfDeploy.outcome, 'deployed');
  assert.match(items[0].title, /restart NOT launched/); assert.equal(items[0].priority, 'high'); assert.match(items[0].body, /safe-restart\.sh/);
});

test('tracked edits in the live checkout: deploy refused with the file list, nothing pulled or restarted, the merge stays', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  writeFileSync(join(w.live, 'server.js'), 'export const up = 2; // hand edit\n');
  writeFileSync(join(w.live, 'untracked.txt'), 'x\n');
  const prev = w.liveHead();
  const { lane, launches, events } = mk(w);
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deploy_failed'); assert.equal(r.selfDeploy.outcome, 'deploy_refused');
  assert.equal(events.at(-1).e.kind, 'final'); assert.equal(events.at(-1).e.state, 'deploy_failed');   // notify turns this into the high-priority manager event
  assert.match(r.reason, /uncommitted changes to tracked files: server\.js$/); assert.doesNotMatch(r.reason, /untracked/);
  assert.equal(w.liveHead(), prev); assert.equal(launches.length, 0); assert.equal(r.rollback, null);
  assert.equal(w.show('main', 'new.js'), 'x\n');
  assert.match(integrationText(r), /merged feat into main .* but the live ghosty deploy failed \(deploy refused/);
});

test('live checkout diverged: pull --ff-only fails, deploy refused, not restarted', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  commit(w.live, { 'local.js': 'local\n' }, 'a local commit on the live checkout');
  const { lane, launches } = mk(w);
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deploy_failed'); assert.equal(r.selfDeploy.outcome, 'deploy_refused');
  assert.match(r.reason, /could not fast-forward/); assert.equal(launches.length, 0);
});

test('a merge whose server.js does not parse is returned before the push', async () => {
  const w = world(); w.branch('feat', { 'server.js': 'export const = ;\n' });
  const before = w.main();
  const { lane, launches } = mk(w);
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'returned'); assert.match(r.reason, /node --check server\.js failed on the merge/);
  assert.equal(w.main(), before); assert.equal(launches.length, 0);
});

test('node --check fails after the pull: reported loudly, never restarted, rollback line given', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  const real = createDefaultRun();
  const run = (cmd, o) => (o.cwd === w.live && /--check server\.js/.test(cmd) ? Promise.resolve({ code: 1, out: 'SyntaxError: fake' }) : real(cmd, o));
  const prev = w.liveHead();
  const { lane, launches } = mk(w, { run });
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deploy_failed'); assert.equal(r.selfDeploy.outcome, 'check_failed');
  assert.match(r.reason, /node --check server\.js FAILED .*NOT restarted, the service still runs/); assert.match(r.tail, /SyntaxError: fake/);
  assert.equal(launches.length, 0); assert.equal(w.liveHead(), w.main());
  assert.match(r.rollback, new RegExp(`checkout --detach ${prev.slice(0, 12)}.*git revert -m 1 [0-9a-f]{12}`));
});

test('lockfile changed: npm ci runs in the live checkout before the check', async () => {
  const w = world(); w.branch('feat', { 'package-lock.json': '{}\n' });
  const real = createDefaultRun(), cmds = [];
  const run = (cmd, o) => { cmds.push([cmd, o.cwd]); return cmd.startsWith('npm ci') ? Promise.resolve({ code: 0, out: '' }) : real(cmd, o); };
  const { lane } = mk(w, { run });
  await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.ok(cmds.some(([c, cwd]) => c === 'npm ci --no-audit --no-fund' && cwd === w.live), JSON.stringify(cmds));
});

test('config: kind self needs an absolute or ~/ live checkout; a --deploy scope is ignored (every merge deploys)', async () => {
  const ok = validateConfig({ repos: { me: { clone: '/x', deploy: { kind: 'self', liveCheckout: '~/live-checkout' } } } });
  assert.deepEqual(ok.errors, []); assert.equal(ok.repos.me.deploy.kind, 'self'); assert.match(ok.repos.me.deploy.liveCheckout, /^\/.*\/live-checkout$/);
  assert.equal(ok.repos.me.deploy.restartWaitMin, 10);
  for (const bad of [{ kind: 'self' }, { kind: 'self', liveCheckout: 'rel/path' }, { kind: 'self', liveCheckout: '/a#b' }, { kind: 'self', liveCheckout: '/x', restartWaitMin: 99 }]) {
    assert.equal(validateConfig({ repos: { me: { clone: '/x', deploy: bad } } }).errors.length, 1, JSON.stringify(bad));
  }
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  const { lane } = mk(w);
  const q = lane.enqueue({ repo: 'me', branch: 'feat', deploy: 'full' });
  assert.equal(lane.get(q.id).deployScope, null);
  await lane.wait(q.id, 120000);
});

test('the real restart command runs safe-restart.sh in the live checkout and records its output and exit code', () => {
  const root = tmp('lane-restart-');
  const live = join(root, "live dir"), out = join(root, 'out');
  mkdirSync(join(live, 'scripts'), { recursive: true }); mkdirSync(out);
  writeFileSync(join(live, 'scripts', 'safe-restart.sh'), '#!/bin/sh\necho "args: $*"; echo "cwd: $(pwd)"; echo "NOT restarting: fake guard" >&2; exit 2\n');
  chmodSync(join(live, 'scripts', 'safe-restart.sh'), 0o755);
  const log = join(out, 'r.log'), exit = join(out, 'r.exit');
  execFileSync('sh', ['-c', restartCommand({ cwd: live, waitMin: 7, log, exit })]);
  assert.equal(readFileSync(exit, 'utf8').trim(), '2'); assert.ok(!existsSync(`${exit}.tmp`));
  const text = readFileSync(log, 'utf8');
  assert.match(text, /args: --wait 7/); assert.match(text, /cwd: .*live dir/); assert.match(text, /NOT restarting: fake guard/);
});

// ---- one restart waiter ----
const waiterRestart = (alive) => (o) => { mkdirSync(join(o.pid, '..'), { recursive: true }); writeFileSync(o.pid, '4242\n'); return { ok: true }; };
async function deployTwo(a, w) {
  const id1 = a.lane.enqueue({ repo: 'me', branch: 'feat' }).id; await a.lane.wait(id1, 120000);
  w.branch('feat2', { 'two.js': 'y\n' });
  const id2 = a.lane.enqueue({ repo: 'me', branch: 'feat2' }).id; const r2 = await a.lane.wait(id2, 120000); await until(() => a.launches.length);
  return { id1, id2, r2 };
}
test('a pending safe-restart waiter is not joined by a second one: the new deploy is coalesced with it', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  const a = mk(w, { restart: waiterRestart(), lane: { pidAlive: () => true } });
  const { id1, id2, r2 } = await deployTwo(a, w);
  assert.equal(a.launches.length, 1, 'only the first request launched a waiter'); assert.match(a.launches[0].pid, new RegExp(`${id1}\\.pid$`));
  assert.equal(r2.state, 'deployed'); assert.equal(r2.selfDeploy.restart, 'coalesced'); assert.equal(r2.selfDeploy.restartWaiter, id1);
  assert.equal(r2.selfDeploy.expectedSha, w.main()); assert.equal(w.liveHead(), w.main(), 'the latest sha is what the pending waiter restarts into');
  assert.match(integrationText(r2), new RegExp(`restart pending \\(coalesced with ${id1}\\)`));
  const live = integrationText({ ...r2, times: { ...r2.times, liveAt: '2026-11-29T15:19:16.000Z' } }).split('\n')[0];
  assert.match(live, /live since 15:19:16 UTC/); assert.doesNotMatch(live, /restart pending/);
  assert.equal(lastRecord(a.stateDir, id2).selfDeploy.restartWaiter, id1);
});
test('a waiter that exited or whose process is gone does not block a new launch', async () => {
  for (const mode of ['dead', 'exited']) {
    const w = world(); w.branch('feat', { 'new.js': 'x\n' });
    let alive = true;
    const a = mk(w, { restart: waiterRestart(), lane: { pidAlive: () => alive } });
    const id1 = a.lane.enqueue({ repo: 'me', branch: 'feat' }).id; await a.lane.wait(id1, 120000); await until(() => a.launches.length);
    if (mode === 'dead') alive = false; else writeFileSync(a.launches[0].exit, '0\n');
    w.branch('feat2', { 'two.js': 'y\n' });
    const id2 = a.lane.enqueue({ repo: 'me', branch: 'feat2' }).id; const r2 = await a.lane.wait(id2, 120000); await until(() => a.launches.length > 1);
    assert.equal(a.launches.length, 2, mode); assert.equal(r2.selfDeploy.restart, 'scheduled', mode); assert.equal(r2.selfDeploy.restartWaiter, undefined);
  }
});
test('the pending waiter survives a lane restart (read from the persisted requests)', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  const a = mk(w, { restart: waiterRestart(), lane: { pidAlive: () => true } });
  const id1 = a.lane.enqueue({ repo: 'me', branch: 'feat' }).id; await a.lane.wait(id1, 120000);
  a.lane.stop(); await a.lane.idle();
  const b = mk(w, { stateDir: a.stateDir, restart: waiterRestart(), lane: { pidAlive: () => true } });
  w.branch('feat2', { 'two.js': 'y\n' });
  const id2 = b.lane.enqueue({ repo: 'me', branch: 'feat2' }).id; const r2 = await b.lane.wait(id2, 120000); await tick();
  assert.equal(b.launches.length, 0); assert.equal(r2.selfDeploy.restartWaiter, id1);
});
test('retryRestart: a waiter that gave up is launched again with new files, a joined request follows it, and the chain is capped', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  let alive = true;
  const a = mk(w, { restart: waiterRestart(), lane: { pidAlive: () => alive } });
  const { id1, id2 } = await deployTwo(a, w);
  alive = false; writeFileSync(a.launches[0].exit, '1\n');
  assert.deepEqual(await a.lane.retryRestart(id1), { retried: true, attempt: 1 });
  assert.equal(a.launches.length, 2); assert.match(a.launches[1].exit, new RegExp(`${id1}\\.retry1\\.exit$`));
  assert.equal(a.launches[1].cwd, w.live);
  assert.equal(a.lane.get(id2).selfDeploy.restartWaiter, id1, 'the joined request follows the new waiter');
  // asked in either order, with or without the other one in between: one count for the chain
  for (const [n, id] of [[2, id2], [3, id1]]) {
    alive = false; writeFileSync(a.launches.at(-1).exit, '1\n');
    assert.deepEqual(await a.lane.retryRestart(id), { retried: true, attempt: n }, 'the count follows the chain');
    alive = true;
    const other = id === id1 ? id2 : id1;
    assert.equal(a.lane.get(other).selfDeploy.restartWaiter, id);
    assert.deepEqual(await a.lane.retryRestart(other), { retried: true, coalesced: id }, 'one waiter at a time');
  }
  alive = false; writeFileSync(a.launches.at(-1).exit, '1\n');
  for (const id of [id2, id1]) assert.deepEqual(await a.lane.retryRestart(id), { retried: false, reason: 'gave up after 3 retries' });
  assert.equal(a.launches.length, 4);
  assert.equal(lastRecord(a.stateDir, id1).selfDeploy.restartRetries, 3);
});
test('retryRestart: never restarts into a live checkout that failed its syntax check', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  let broken = false;
  const a = mk(w, { restart: waiterRestart(), lane: { pidAlive: () => false }, run: async (cmd, o) => ({ code: broken && o?.cwd === w.live && cmd.includes('--check server.js') ? 1 : 0, out: '', timedOut: false }) });
  const id1 = a.lane.enqueue({ repo: 'me', branch: 'feat' }).id; await a.lane.wait(id1, 120000); await until(() => a.launches.length);
  broken = true;
  w.branch('feat2', { 'two.js': 'y\n' });
  const id2 = a.lane.enqueue({ repo: 'me', branch: 'feat2' }).id; const r2 = await a.lane.wait(id2, 120000);
  writeFileSync(a.launches[0].exit, '1\n');
  const out = await a.lane.retryRestart(id1);
  assert.equal(r2.selfDeploy.outcome, 'check_failed');
  assert.equal(out.retried, false); assert.match(out.reason, /failed its install or syntax check/); assert.equal(a.launches.length, 1);
});
test('the restart command records the waiter pid', () => {
  const root = tmp('lane-restart-'); const live = join(root, 'live'); mkdirSync(join(live, 'scripts'), { recursive: true });
  writeFileSync(join(live, 'scripts', 'safe-restart.sh'), '#!/bin/sh\nexit 0\n'); chmodSync(join(live, 'scripts', 'safe-restart.sh'), 0o755);
  const pid = join(root, 'w.pid'), exit = join(root, 'w.exit');
  execFileSync('sh', ['-c', restartCommand({ cwd: live, waitMin: 1, log: join(root, 'w.log'), exit, pid })]);
  assert.match(readFileSync(pid, 'utf8'), /^\d+\n$/); assert.equal(readFileSync(exit, 'utf8'), '0\n');
});

test('self deploy refreshes an outdated installed integrate copy (previous kept); a broken script is not installed and blocks nothing', async () => {
  const w = world(), bin = tmp('lane-bin-'), dest = join(bin, 'integrate');
  writeFileSync(dest, '#!/bin/sh\necho old\n'); chmodSync(dest, 0o755);
  const a = mk(w, { lane: { cliCopy: dest } });
  const go = async (branch, files) => { git(w.dev, 'fetch', '-q', 'origin'); w.branch(branch, files); return a.lane.wait(a.lane.enqueue({ repo: 'me', branch, session: 's1' }).id, 120000); };
  const r = await go('feat', { 'scripts/integrate': '#!/bin/sh\necho new\n' });
  assert.equal(r.state, 'deployed', JSON.stringify(r.reason));
  assert.equal(r.selfDeploy.cliCopy, 'updated');
  assert.equal(readFileSync(dest, 'utf8'), '#!/bin/sh\necho new\n');
  assert.equal(readFileSync(`${dest}.bak`, 'utf8'), '#!/bin/sh\necho old\n');
  assert.equal(execFileSync(dest, { encoding: 'utf8' }), 'new\n', 'executable');
  const bad = await go('bad', { 'scripts/integrate': '#!/bin/sh\nif then\n' });
  assert.equal(bad.state, 'deployed', JSON.stringify(bad.reason));
  assert.equal(bad.selfDeploy.cliCopy, 'failed');
  assert.equal(readFileSync(dest, 'utf8'), '#!/bin/sh\necho new\n');
  await a.lane.idle(); a.lane.stop();
});

test('refreshCopy: a missing copy is not installed, a link and a current copy are left alone', () => {
  const d = tmp('lane-copy-'), src = join(d, 'src'), other = join(d, 'other'), link = join(d, 'link'), same = join(d, 'same');
  writeFileSync(src, 'echo new\n'); writeFileSync(other, 'echo other\n'); writeFileSync(same, 'echo new\n'); symlinkSync(other, link);
  assert.equal(refreshCopy(src, join(d, 'missing')), null); assert.equal(existsSync(join(d, 'missing')), false);
  assert.equal(refreshCopy(src, link), null); assert.ok(lstatSync(link).isSymbolicLink()); assert.equal(readFileSync(other, 'utf8'), 'echo other\n');
  assert.equal(refreshCopy(src, same), null); assert.equal(existsSync(`${same}.bak`), false);
});

test('detached live checkout at an ancestor of main, clean tracked files: the lane reattaches it, journals once, and deploys', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  git(w.live, 'checkout', '-q', '--detach', 'HEAD');   // what `git checkout origin/main` left behind
  writeFileSync(join(w.live, 'untracked.log'), 'fine\n');
  const items = [], journal = [];
  const { lane, launches } = mk(w, { lane: { managerItem: (i) => items.push(i), journal: (j) => journal.push(j) } });
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deployed', JSON.stringify(r)); assert.equal(r.selfDeploy.reattached.to, w.main().slice(0, 12));
  assert.equal(git(w.live, 'symbolic-ref', '--short', 'HEAD').trim(), 'main'); assert.equal(w.liveHead(), w.main());
  assert.equal(items.filter((i) => /live:live-reattach|lane:live-reattach/.test(i.key)).length, 1);
  assert.ok(journal.some((j) => j.decision_id === `lane-live-reattach-${r.id}` && j.reversible === true));
  await until(() => launches.length); assert.equal(launches.length, 1);
});

test('live checkout on another branch whose tip is an ancestor of main (a codex session switched it): reattached to main and deployed', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  git(w.live, 'checkout', '-q', '-b', 'feat/other');   // same tip as main: an ancestor
  const { lane, launches } = mk(w);
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deployed', JSON.stringify(r)); assert.equal(r.selfDeploy.reattached.to, w.main().slice(0, 12));
  assert.equal(git(w.live, 'symbolic-ref', '--short', 'HEAD').trim(), 'main');
  await until(() => launches.length); assert.equal(launches.length, 1);
});

test('live checkout on a branch with a commit main lacks: still refused, nothing moved', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  git(w.live, 'checkout', '-q', '-b', 'feat/other'); commit(w.live, { 'local.js': 'local\n' }, 'a local commit');
  const head = w.liveHead();
  const { lane, launches } = mk(w);
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deploy_failed'); assert.equal(r.selfDeploy.outcome, 'deploy_refused');
  assert.match(r.reason, /is on feat\/other, not main/); assert.equal(w.liveHead(), head); assert.equal(launches.length, 0);
});

test('detached HEAD that is NOT an ancestor of main: still refused, with the restore commands, nothing moved', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  commit(w.live, { 'local.js': 'local\n' }, 'a local commit'); git(w.live, 'checkout', '-q', '--detach', 'HEAD');
  const head = w.liveHead();
  const { lane, launches } = mk(w);
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deploy_failed'); assert.equal(r.selfDeploy.outcome, 'deploy_refused');
  assert.match(r.reason, /detached HEAD, not main\. Restore it: git -C .* checkout main/); assert.equal(w.liveHead(), head); assert.equal(launches.length, 0);
});

test('detached HEAD with a tracked edit: still refused (never reattached)', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  git(w.live, 'checkout', '-q', '--detach', 'HEAD'); writeFileSync(join(w.live, 'server.js'), 'export const up = 3;\n');
  const { lane, launches } = mk(w);
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deploy_failed'); assert.match(r.reason, /uncommitted changes to tracked files: server\.js/);
  assert.equal(git(w.live, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'HEAD'); assert.equal(launches.length, 0);
});

test('a merged request refused on a bad checkout is deployed by the retry once the checkout is healthy', async () => {
  const w = world(); w.branch('feat', { 'new.js': 'x\n' });
  git(w.live, 'checkout', '-q', '--detach', 'HEAD'); writeFileSync(join(w.live, 'server.js'), 'export const up = 3;\n');
  const { lane, launches } = mk(w);
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deploy_failed'); assert.equal(await lane.retryRefusedDeploys(), null, 'still edited: nothing happens');
  git(w.live, 'checkout', '-q', '--', 'server.js');   // the edit is gone
  assert.equal(await lane.retryRefusedDeploys(), r.id);
  const d = lane.get(r.id); assert.equal(d.state, 'deployed', JSON.stringify(d.reason)); assert.equal(w.liveHead(), w.main());
  assert.equal(git(w.live, 'symbolic-ref', '--short', 'HEAD').trim(), 'main'); await until(() => launches.length);
  assert.equal(await lane.retryRefusedDeploys(), null, 'done once');
});

// Owner suggestion 2026-12-18: each release bumps package.json so the version the web shows changes.
test('each self-deployed release bumps package.json and package-lock.json; a docs-only merge does not', async () => {
  const pkg = JSON.stringify({ name: 'x', version: '0.1.0', type: 'module' }, null, 2) + '\n';
  const lock = JSON.stringify({ name: 'x', version: '0.1.0', lockfileVersion: 3, packages: { '': { name: 'x', version: '0.1.0' } } }, null, 2) + '\n';
  const w = makeWorld({ name: 'self-repo', base: { ...BASE, 'package.json': pkg, 'package-lock.json': lock } });
  w.live = join(w.root, 'live'); git(w.root, 'clone', '-q', w.remote, w.live);
  w.branch('feat', { 'new.js': 'x\n' });
  const a = mk(w);
  const r = await a.lane.wait(a.lane.enqueue({ repo: 'me', branch: 'feat' }).id, 120000);
  assert.equal(r.state, 'deployed', JSON.stringify(r));
  assert.deepEqual(r.release, { version: '0.1.1', sha: w.main() });
  assert.equal(JSON.parse(w.show('main', 'package.json')).version, '0.1.1');
  assert.equal(JSON.parse(w.show('main', 'package-lock.json')).version, '0.1.1');
  assert.equal(JSON.parse(w.show('main', 'package-lock.json')).packages[''].version, '0.1.1');
  assert.equal(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), 'release: web app 0.1.1');
  assert.equal(git(w.remote, 'rev-parse', 'main^').trim(), r.mergeSha, 'the release commit sits on top of the merge commit');
  assert.equal(git(w.live, 'rev-parse', 'HEAD').trim(), w.main(), 'live runs the release commit');
  assert.equal(JSON.parse(readFileSync(join(w.live, 'package.json'), 'utf8')).version, '0.1.1');
  assert.equal(r.steps.find((s) => s.name === 'release-version').tail, 'web app 0.1.1');
  // the next release moves the number again
  git(w.dev, 'fetch', '-q', 'origin');
  w.branch('feat2', { 'new2.js': 'y\n' });
  const r2 = await a.lane.wait(a.lane.enqueue({ repo: 'me', branch: 'feat2' }).id, 120000);
  assert.equal(r2.state, 'deployed', JSON.stringify(r2));
  assert.equal(JSON.parse(w.show('main', 'package.json')).version, '0.1.2');
  // docs only: the live checkout is pulled, nothing restarts and the version stays
  git(w.dev, 'fetch', '-q', 'origin');
  w.branch('docs', { 'README.md': '# notes\n' });
  const r3 = await a.lane.wait(a.lane.enqueue({ repo: 'me', branch: 'docs' }).id, 120000);
  assert.equal(r3.state, 'deployed', JSON.stringify(r3));
  assert.equal(r3.docsOnly, true);
  assert.equal(JSON.parse(w.show('main', 'package.json')).version, '0.1.2');
  assert.equal(r3.steps.find((s) => s.name === 'release-version').tail, 'not bumped: docs-only');
  assert.equal(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), `Merge docs into main (integration ${r3.id})`);
});
