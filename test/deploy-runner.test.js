import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmp as mkTmp } from './helpers-tmp.js';
import { deploysIndependent, DEFAULT_SERVER_BOXES } from '../lease-service.js';
import { newerDeployedRef, ledgerDeploys, deployRepoDir } from '../catchup-supersede.js';
import { deployKeys, keysOverlap, CATCHUP_CAP, backoffMs, createDeployRunner, flagsFor, covers, parseSkipped, extraFlagsFor, mergeable, remoteLeaseCmd, RUNNER_AGENT, DEFAULT_ORPHAN_IDLE_MS, isCatchUp, coveringCatchUps, catchUpPlan, leaseCheckHosts } from '../deploy-runner.js';

// In-memory registry that mimics `vpt-lease deploy ...` (start = atomic check against leases + one running per env).
// `armCatchUp` models the central registry: it arms the re-arm itself when a deploy finishes with skipped hosts
// (strict when the finished deploy was a catch-up: that one waits for the lease to be released).
function fakeRegistry({ leases = [], deploys = [], armCatchUp = false, perTarget = true } = {}) {
  const st = { leases, deploys, calls: [] };
  const touches = (scope, r) => r === '*' || scope === 'server' || scope === 'full' || (scope === 'frontend' ? r === 'frontend' : r !== 'frontend');
  st.fn = async (args, { stdin } = {}) => {
    st.calls.push(args.join(' '));
    const [, sub, id] = args;
    const d = st.deploys.find((x) => x.id === id);
    if (sub === 'list') return { code: 0, stdout: JSON.stringify({ deploys: st.deploys, leases: st.leases }), stderr: '' };
    if (sub === 'request') {
      const g = (f) => args[args.indexOf(f) + 1];
      const n = { id: `c${st.deploys.length + 1}`, env: args[2], scope: g('--scope'), ref: g('--ref'), agent: g('--agent'), purpose: g('--purpose'), state: 'queued', created: 99, hosts: args.includes('--hosts') ? g('--hosts').split(',') : undefined };
      st.deploys.push(n); return { code: 0, stdout: n.id, stderr: '' };
    }
    if (sub === 'start') {
      if (!d || d.state !== 'queued') return { code: 1, stdout: '', stderr: 'not queued' };
      if (st.deploys.some((x) => x.env === d.env && x.state === 'running' && !deploysIndependent(x, d, perTarget, DEFAULT_SERVER_BOXES[d.env] || []))) return { code: 3, stdout: '', stderr: 'running' };
      if (st.leases.some((l) => l.env === d.env && l.agent !== 'manager:deploy' && !l.heartbeat_s && (touches(d.scope, l.resource) || (d.strict && d.hosts?.includes(l.resource))))) return { code: 3, stdout: '', stderr: 'leases' };
      d.state = 'running'; if (st.grantLease) st.leases.push({ id: `L${d.id}`, env: d.env, resource: 'server', agent: 'manager:deploy', deploy_id: d.id }); return { code: 0, stdout: 'running', stderr: '' };
    }
    if (sub === 'finish') {
      d.state = args[args.indexOf('--status') + 1]; d.finished = Date.now(); d.tail = stdin;
      if (args.includes('--coalesced-into')) d.coalescedInto = args[args.indexOf('--coalesced-into') + 1];
      if (args.includes('--skipped-hosts')) d.skippedHosts = args[args.indexOf('--skipped-hosts') + 1].split(',');
      if (args.includes('--version')) d.version = args[args.indexOf('--version') + 1];
      // the registry arms the re-arm for the skipped hosts (strict when the finished deploy was a catch-up)
      if (armCatchUp && d.skippedHosts?.length && !st.deploys.some((x) => x.state === 'queued' && isCatchUp(x) && d.skippedHosts.every((h) => x.hosts?.includes(h)))) {
        st.deploys.push({ id: `c${st.deploys.length + 1}`, env: d.env, scope: 'host', ref: d.ref, agent: RUNNER_AGENT, purpose: `catch-up for ${d.id}: skipped ${d.skippedHosts.join(',')}`, state: 'queued', created: Date.now(), hosts: d.skippedHosts, ...(isCatchUp(d) ? { strict: true } : {}) });
      }
      return { code: 0, stdout: d.state, stderr: '' };
    }
    if (sub === 'last') return st.deployed ? { code: 0, stdout: JSON.stringify({ now: 1, envs: st.deployed }), stderr: '' } : { code: 2, stdout: '', stderr: 'invalid choice' };
    if (sub === 'approve') { d.state = 'queued'; return { code: 0, stdout: 'approved', stderr: '' }; }
    if (sub === 'cancel') {
      if (!d) return { code: 1, stdout: '', stderr: 'not found' };
      if (d.state !== 'queued' && d.state !== 'awaiting-approval') return { code: 1, stdout: '', stderr: `cannot cancel a ${d.state} deploy` };
      d.state = 'canceled'; return { code: 0, stdout: d.id, stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unknown' };
  };
  return st;
}
const dep = (id, o = {}) => ({ id, env: 'node1-vpt', scope: 'frontend', ref: 'main', agent: 'a:1', state: 'queued', created: Number(id.replace(/\D/g, '')) || 1, ...o });
// a catch-up as the queue holds it: the runner's own request for hosts a leased deploy skipped
const catchUp = (id, o = {}) => dep(id, { scope: 'host', ref: 'main', agent: RUNNER_AGENT, hosts: ['host-a'], purpose: `catch-up: hosts skipped by 9 (leased): host-a`, ...o });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return; await sleep(10); } throw new Error('timeout'); }

function make(reg, { enabled = true, perTargetQueues, run, envs, managerItem, approveClients, backoffBaseMs, isAncestor } = {}) {
  const stateDir = mkTmp('ghosty-dep-');
  const alerts = [], ran = [];
  const runner = createDeployRunner({
    stateDir, registry: reg.fn, isEnabled: () => enabled, ...(perTargetQueues === undefined ? {} : { perTargetQueues }), managerItem, ...(approveClients ? { approveClients } : {}), ...(backoffBaseMs ? { backoffBaseMs } : {}), ...(isAncestor ? { isAncestor } : {}), alert: (k, p) => alerts.push([k, p.title]), log: { error() {} },
    run: run || (async (env, o) => { ran.push(o); o.onLine('deploying'); o.onLine('VERSION 1.2.3'); return { code: 0 }; }),
  });
  return { runner, alerts, ran, stateDir };
}

test('flags per scope and coverage', () => {
  assert.deepEqual(flagsFor('frontend'), ['--frontend']);
  assert.deepEqual(flagsFor('host'), ['--host']);
  assert.deepEqual(flagsFor('server'), ['--server']);
  assert.deepEqual(flagsFor('full'), []);
  assert.equal(flagsFor('bogus'), null);
  assert.ok(covers('full', 'host') && covers('server', 'server') && !covers('server', 'frontend'));
  // one run for both targets, never the hosts
  assert.deepEqual(flagsFor('server+frontend'), ['--server', '--frontend']);
  assert.ok(covers('server+frontend', 'server') && covers('server+frontend', 'frontend') && !covers('server+frontend', 'host'));
  assert.deepEqual(deployKeys({ env: 'e', scope: 'server+frontend' }, true, ['box']), ['e#server', 'e#frontend', 'e#host:box']);
});

test('runs the oldest approved request: command, flags, runner agent, version, log, alerts', async () => {
  const reg = fakeRegistry({ deploys: [dep('3', { scope: 'host', ref: 'feat/x' }), dep('2', { scope: 'server', ref: 'feat/y' })] });
  const { runner, alerts, ran, stateDir } = make(reg);
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '2').state === 'done');
  assert.equal(ran[0].remoteCmd, 'VPT_LEASE_AGENT=manager:deploy VPT_DEPLOY_ID=2 bash update_core.sh feat/y --server --skip-leased');
  assert.deepEqual(ran[0].flags, ['--server']);
  const d = reg.deploys.find((x) => x.id === '2');
  assert.equal(d.version, '1.2.3');
  assert.match(d.tail, /deploying/);
  assert.match(readFileSync(join(stateDir, 'deploys', '2.log'), 'utf8'), /# update_core exit 0/);
  assert.match(await runner.logTail('2', 5), /VERSION 1.2.3/);
  assert.ok(alerts.some(([k]) => k === 'deploy:2:start') && alerts.some(([k]) => k === 'deploy:2:done'));
  assert.equal(existsSync(join(stateDir, 'deploy-envs.json')), true);
});

test('full scope uses no flag; other env uses its own host', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'main' })] });
  const { runner, ran } = make(reg);
  await runner.tick(); await until(() => ran.length === 1);
  assert.equal(ran[0].remoteCmd, 'VPT_LEASE_AGENT=manager:deploy VPT_DEPLOY_ID=1 bash update_core.sh main --skip-leased');
  assert.ok(reg.calls.includes('deploy start 1 --skip-leased'));
});

test('skips a busy request and starts a free one behind it', async () => {
  const reg = fakeRegistry({
    leases: [{ id: 'l1', env: 'node1-vpt', resource: 'vpt-pi1/stb4', agent: 'codebox:run' }],
    deploys: [dep('1', { scope: 'server' }), dep('2', { scope: 'frontend' })],
  });
  const { runner, ran } = make(reg);
  await runner.tick(); await until(() => reg.deploys[1].state === 'done');
  assert.equal(reg.deploys[0].state, 'queued');
  assert.equal(ran.length, 1);
  assert.deepEqual(runner.snapshot().deploys.map((d) => d.id), ['1', '2']);
});

test('runner on = standing approval: an unapproved request is approved and runs (no approval alert)', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { state: 'awaiting-approval' })] });
  const { runner, ran, alerts } = make(reg);
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done');
  assert.equal(ran.length, 1);
  assert.ok(reg.calls.includes('deploy approve 1'));
  assert.equal(alerts.filter(([k]) => k.endsWith(':approve')).length, 0);
});

test('runner off: unapproved requests wait and alert once for approval', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { state: 'awaiting-approval' })] });
  const { runner, ran, alerts } = make(reg, { enabled: false });
  await runner.tick();                                        // first poll: existing ones are not re-alerted
  reg.deploys.push(dep('2', { state: 'awaiting-approval' }));
  await runner.tick(); await runner.tick(); await sleep(50);
  assert.equal(ran.length, 0);
  assert.deepEqual(alerts.filter(([k]) => k.endsWith(':approve')).map(([k]) => k), ['deploy:2:approve']);
  assert.equal(reg.deploys[0].state, 'awaiting-approval');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy approve')));
});

test('runner off with a managerItem hook: the approval ask is a manager item, no owner alert', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { state: 'awaiting-approval' })] });
  const items = [];
  const { runner, alerts } = make(reg, { enabled: false, managerItem: (e) => items.push(e) });
  await runner.tick();
  reg.deploys.push(dep('2', { state: 'awaiting-approval' }));
  await runner.tick(); await runner.tick();
  assert.deepEqual(items.map((i) => i.key), ['deploy:2:manager-item']);
  assert.equal(alerts.filter(([k]) => k.endsWith(':approve')).length, 0);
});

test('deployRunner off: queue is read but nothing starts', async () => {
  const reg = fakeRegistry({ deploys: [dep('1')] });
  const { runner, ran } = make(reg, { enabled: false });
  await runner.tick(); await sleep(50);
  assert.equal(ran.length, 0);
  assert.equal(reg.deploys[0].state, 'queued');
  assert.equal(runner.snapshot().enabled, false);
  assert.equal(runner.snapshot().deploys.length, 1);
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy start')));
});

test('coalesces same env + ref covered by the running scope, not other refs or uncovered scopes', async () => {
  const reg = fakeRegistry({ deploys: [
    dep('1', { scope: 'full' }), dep('2', { scope: 'frontend' }), dep('3', { scope: 'host' }),
    dep('4', { scope: 'frontend', ref: 'other' }), dep('5', { scope: 'frontend', env: 'node3-qualiai' }),
  ] });
  const { runner } = make(reg);
  await runner.tick(); await until(() => reg.deploys[0].state === 'done');
  await until(() => reg.deploys[1].state === 'done' && reg.deploys[2].state === 'done');
  assert.equal(reg.deploys[1].coalescedInto, '1');
  assert.equal(reg.deploys[2].coalescedInto, '1');
  assert.equal(reg.deploys[1].version, '1.2.3');
  assert.equal(reg.deploys[3].state === 'queued' || reg.deploys[3].state === 'running' || reg.deploys[3].state === 'done', true);
  assert.equal(reg.deploys[3].coalescedInto, undefined);
});

test('uncovered scope is not merged: server deploy leaves a frontend request for its own run', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'server' }), dep('2', { scope: 'frontend' })] });
  const { runner, ran } = make(reg);
  await runner.tick(); await until(() => reg.deploys[0].state === 'done');
  await until(() => reg.deploys[1].state === 'done');
  assert.equal(ran.length, 2);
  assert.equal(reg.deploys[1].coalescedInto, undefined);
});

test('one running per env: a second request waits while the first runs, other env goes in parallel', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'frontend', ref: 'a' }), dep('2', { scope: 'frontend', ref: 'b' }), dep('3', { env: 'm175q-qualiai', ref: 'c' })] });
  let release; const gate = new Promise((r) => { release = r; });
  const started = [];
  const { runner } = make(reg, { run: async (env, o) => { started.push(o.ref); o.onLine('x'); await gate; return { code: 0 }; } });
  await runner.tick(); await until(() => started.length === 2);
  assert.deepEqual(started.sort(), ['a', 'c']);
  await runner.tick(); await sleep(30);
  assert.equal(reg.deploys[1].state, 'queued');
  release();
  await until(() => reg.deploys[1].state === 'done');
  assert.deepEqual(started.sort(), ['a', 'b', 'c']);
});

test('frontend and host deploys of one env run in parallel (separate lanes); a second frontend still waits', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'host', ref: 'h' }), dep('2', { scope: 'frontend', ref: 'f1' }), dep('3', { scope: 'frontend', ref: 'f2' })] });
  let release; const gate = new Promise((r) => { release = r; });
  const started = [];
  const { runner } = make(reg, { run: async (env, o) => { started.push(o.ref); o.onLine('x'); await gate; return { code: 0 }; } });
  await runner.tick(); await until(() => started.length === 2);
  assert.deepEqual(started.sort(), ['f1', 'h']);
  assert.equal(reg.deploys[2].state, 'queued');
  release();
  await until(() => reg.deploys[2].state === 'done');
});

test('failure path: non-zero exit -> failed with tail and alert; timeout -> failed', async () => {
  const reg = fakeRegistry({ deploys: [dep('1'), dep('2', { env: 'm175q-qualiai' })] });
  const { runner, alerts } = make(reg, { run: async (env, o) => { o.onLine('boom'); return o.ref === 'main' && o.remoteCmd.includes('update_core') && o.scope === 'frontend' && !o.timeoutHit ? { code: 1 } : { code: 0 }; } });
  await runner.tick(); await until(() => reg.deploys.every((d) => d.state !== 'queued' && d.state !== 'running'));
  assert.equal(reg.deploys[0].state, 'failed');
  assert.match(reg.deploys[0].tail, /boom/);
  assert.ok(alerts.some(([k]) => k === 'deploy:1:failed'));
  const reg2 = fakeRegistry({ deploys: [dep('1')] });
  const m2 = make(reg2, { run: async (env, o) => ({ code: 143, timedOut: true }) });
  await m2.runner.tick(); await until(() => reg2.deploys[0].state === 'failed');
  assert.match(reg2.deploys[0].tail, /TIMEOUT/);
});

test('health check failure marks the deploy failed; none configured is noted', async () => {
  const reg = fakeRegistry({ deploys: [dep('1')] });
  const { runner, stateDir, ran } = make(reg, { run: async (env, o) => ({ code: o.kind === 'health' ? 7 : 0 }) });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(stateDir, 'deploy-envs.json'), JSON.stringify({ 'node1-vpt': { ssh: 'h', cmd: 'bash update_core.sh', health: 'curl -sf localhost/health' } }));
  await runner.tick(); await until(() => reg.deploys[0].state === 'failed');
  assert.match(reg.deploys[0].tail, /health check exit 7/);
});

test('registry unreachable is reported, not thrown', async () => {
  const { runner } = make({ fn: async () => ({ code: 255, stdout: '', stderr: 'ssh: no route' }) });
  await runner.tick();
  assert.equal(runner.snapshot().ok, false);
  assert.match(runner.snapshot().error, /no route/);
});

test('lastRef per env comes from the latest done deploy', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { state: 'done', ref: 'old', finished: 1 }), dep('2', { state: 'done', ref: 'new', finished: 2 }), dep('3', { state: 'failed', ref: 'bad', finished: 3 })] });
  const { runner } = make(reg, { enabled: false });
  await runner.tick();
  assert.equal(runner.snapshot().lastRef['node1-vpt'].ref, 'new');
});

test('unsafe ref is shell-quoted in the remote command', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { ref: "x'; rm -rf ~; '" })] });
  const { runner, ran } = make(reg);
  await runner.tick(); await until(() => ran.length === 1);
  assert.ok(ran[0].remoteCmd.includes(`'x'\\''; rm -rf ~; '\\'''`));
});

test('snapshot carries the deployed-now ledger; an old registry without it keeps the last value', async () => {
  const reg = fakeRegistry();
  reg.deployed = { 'node1-vpt': { server: { version: 'main-9', ref: 'main', commit: 'abc', at: 5, agent: 'a:1' } } };
  const { runner } = make(reg, { enabled: false });
  await runner.tick();
  assert.equal(runner.snapshot().deployed['node1-vpt'].server.version, 'main-9');
  assert.ok(reg.calls.includes('deploy last --json'));
  delete reg.deployed;                                      // registry without `deploy last`: poll still ok
  await runner.tick();
  assert.equal(runner.snapshot().ok, true);
  assert.equal(runner.snapshot().deployed['node1-vpt'].server.version, 'main-9');
});

test('onChange fires when only the deployed map changes', async () => {
  const reg = fakeRegistry();
  const changes = [];
  const runner = createDeployRunner({ stateDir: mkTmp('ghosty-dep-'), registry: reg.fn, isEnabled: () => false, alert() {}, log: { error() {} }, onChange: (s) => changes.push(s), run: async () => ({ code: 0 }) });
  await runner.tick();
  const n = changes.length;
  await runner.tick(); assert.equal(changes.length, n);      // nothing changed
  reg.deployed = { e: { frontend: { version: 'v1', at: 1 } } };
  await runner.tick(); assert.equal(changes.length, n + 1);
  assert.equal(changes.at(-1).deployed.e.frontend.version, 'v1');
});

test('full and host deploys always pass --skip-leased; frontend and server do not', async () => {
  assert.deepEqual(extraFlagsFor({ scope: 'full' }), ['--skip-leased']);
  assert.deepEqual(extraFlagsFor({ scope: 'host' }), ['--skip-leased']);
  assert.deepEqual(extraFlagsFor({ scope: 'host', hosts: ['a', 'b'] }), ['--skip-leased', '--hosts', 'a,b']);
  assert.deepEqual(extraFlagsFor({ scope: 'frontend' }), []);
  // a VirtualPyTest host deploy reaches the Windows host too (a named catch-up as well); other envs and scopes are unchanged
  assert.deepEqual(extraFlagsFor({ env: 'node1-vpt', scope: 'host' }), ['--host-windows', '--skip-leased']);
  assert.deepEqual(extraFlagsFor({ env: 'node1-vpt', scope: 'host', hosts: ['a'] }), ['--host-windows', '--skip-leased', '--hosts', 'a']);
  assert.deepEqual(extraFlagsFor({ env: 'node3-qualiai', scope: 'host' }), ['--skip-leased']);
  assert.deepEqual(extraFlagsFor({ env: 'node1-vpt', scope: 'full' }), ['--skip-leased']);
  assert.deepEqual(extraFlagsFor({ scope: 'server' }), ['--skip-leased']);
});

test('parseSkipped reads the last SKIPPED_HOSTS line and ignores junk names', () => {
  assert.deepEqual(parseSkipped(['x', 'SKIPPED_HOSTS=a,b']), ['a', 'b']);
  assert.deepEqual(parseSkipped(['SKIPPED_HOSTS=a', 'SKIPPED_HOSTS=c']), ['c']);
  assert.deepEqual(parseSkipped(['SKIPPED (leased by x): a']), []);
  assert.deepEqual(parseSkipped(['SKIPPED_HOSTS=a;rm,b']), ['b']);
});

test('SKIPPED_HOSTS: recorded on the deploy and a catch-up host request is queued', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'main' })] });
  const { runner, ran, alerts } = make(reg, { run: async (env, o) => { o.onLine('deploying'); if (o.id === '1') { o.onLine('SKIPPED (leased by mac:m): labox-dongle'); o.onLine('SKIPPED_HOSTS=labox-dongle'); } return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '1').state === 'done');
  await until(() => alerts.some(([k]) => k === 'deploy:1:done'));   // the alert follows the catch-up step (a registry read first)
  assert.deepEqual(reg.deploys.find((d) => d.id === '1').skippedHosts, ['labox-dongle']);
  const cu = reg.deploys.find((d) => d.agent === 'manager:deploy');
  assert.ok(cu);
  assert.deepEqual([cu.scope, cu.ref, cu.hosts], ['host', 'main', ['labox-dongle']]);
  assert.match(cu.purpose, /^catch-up: hosts skipped by 1 \(leased\): labox-dongle$/);
  assert.ok(reg.calls.some((c) => /deploy request node1-vpt --scope host --ref main --agent manager:deploy --approved --hosts labox-dongle/.test(c)));
  assert.ok(alerts.some(([k, t]) => k === 'deploy:1:done' && /1 host\(s\) skipped/.test(t)));
});

test('one catch-up per (env, host set): an equal-ref one is kept, an older queued one is replaced, an older running one does not block', () => {
  const c = (id, o = {}) => ({ id, env: 'e', state: 'queued', ref: 'main', hosts: ['host-a'], purpose: `catch-up: ${id}`, ...o });
  const running = c('r', { state: 'running', ref: 'old' }), same = c('s'), older = c('o', { ref: 'old', hosts: ['host-a', 'host-b'] });
  const d = { env: 'e', ref: 'main' };
  assert.equal(isCatchUp({ purpose: 'catch-up: hosts skipped by 1 (leased): host-a' }), true);
  assert.equal(isCatchUp({ purpose: 'catch-up for 1: skipped host-a' }), true);            // the central service's spelling
  assert.equal(isCatchUp({ purpose: 're-run after a catch-up' }), false);
  assert.equal(isCatchUp({}), false);
  assert.deepEqual(coveringCatchUps([running, same, older, c('done', { state: 'done' }), c('other-hosts', { hosts: ['host-c'] }), c('other-env', { env: 'e2' }), c('manual', { purpose: 'manual hotfix' })], 'e', ['host-a']).map((x) => x.id), ['r', 's', 'o']);
  assert.deepEqual(coveringCatchUps([c('b', { hosts: ['host-b'] })], 'e', ['host-a']), [], 'a catch-up for {B} does not cover {A}');
  assert.deepEqual(coveringCatchUps([c('a', { hosts: ['host-a'] })], 'e', ['host-b']), [], 'a catch-up for {A} does not cover {B}');
  assert.deepEqual(coveringCatchUps([c('b', { hosts: ['host-b'] })], 'e', ['host-b']).map((x) => x.id), ['b']);
  assert.deepEqual(coveringCatchUps([c('ab', { hosts: ['host-a', 'host-b'] })], 'e', ['host-b']).map((x) => x.id), ['ab'], 'a catch-up that holds the host covers it');
  const yes = (n) => n === 'main';   // `main` contains `old`, not the reverse (git ancestry; the default, no git, never cancels)
  const P = (ex, ...a) => { const p = catchUpPlan(ex, d, ...a); return { queue: p.queue, held: p.held, cancel: p.cancel }; };
  assert.deepEqual(P([same], yes), { queue: false, held: [same], cancel: [] });
  assert.deepEqual(P([running], yes), { queue: true, held: [], cancel: [] });   // running at an older ref: the newer ref still goes
  assert.deepEqual(P([older], yes), { queue: true, held: [], cancel: [older] });
  assert.deepEqual(P([older], () => false), { queue: true, held: [], cancel: [] }, 'an older/diverged ref that main does not contain is not cancelled');
  assert.deepEqual(P([running, older], yes), { queue: true, held: [], cancel: [older] });
  assert.deepEqual(catchUpPlan([older], d, yes, ['host-a']).hosts.sort(), ['host-a', 'host-b'], 'the cancelled one\'s hosts are carried');
  assert.deepEqual(catchUpPlan([c('rs', { state: 'running' })], d).queue, false);   // running at the same ref covers it
  assert.equal(catchUpPlan([], d).queue, true);
});

test('an equal catch-up already queued for the hosts: no second request, no cancel', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'main' }), catchUp('20')] });
  const { runner, stateDir } = make(reg, { run: async (env, o) => { if (o.id === '1') o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '1').state === 'done'); await sleep(60);
  assert.equal(reg.calls.filter((c) => c.startsWith('deploy request')).length, 0);
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy cancel')));
  assert.match(readFileSync(join(stateDir, 'deploys', '1.log'), 'utf8'), /already covered by 20 \(queued, main\): no new request/);
});

test('a catch-up already running for the hosts when the deploy finishes: no new request, the running one is left alone', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'main' }), catchUp('20')] });
  const { runner, stateDir } = make(reg, { run: async (env, o) => {
    if (o.id === '1') { o.onLine('SKIPPED_HOSTS=host-a'); reg.deploys.find((d) => d.id === '20').state = 'running'; }   // it started meanwhile
    return { code: 0 };
  } });
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '1').state === 'done'); await sleep(60);
  assert.equal(reg.calls.filter((c) => c.startsWith('deploy request')).length, 0);
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy cancel')));
  assert.equal(reg.deploys.find((d) => d.id === '20').state, 'running');
  assert.match(readFileSync(join(stateDir, 'deploys', '1.log'), 'utf8'), /already covered by 20 \(running, main\): no new request/);
});

test('a queued catch-up at another ref is cancelled and replaced by the newer deploy\'s catch-up', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'main' }), catchUp('20', { ref: 'old-ref' })] });
  const { runner, stateDir } = make(reg, { isAncestor: (n) => n === 'main', run: async (env, o) => { if (o.id === '1') o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '1').state === 'done'); await sleep(60);
  assert.ok(reg.calls.includes('deploy cancel 20'));
  assert.equal(reg.deploys.find((d) => d.id === '20').state, 'canceled');
  const live = reg.deploys.filter((d) => isCatchUp(d) && d.state !== 'canceled');       // exactly one catch-up left for these hosts
  assert.equal(live.length, 1);
  assert.deepEqual([live[0].ref, live[0].hosts], ['main', ['host-a']]);
  assert.match(live[0].purpose, /^catch-up: hosts skipped by 1 \(leased\): host-a$/);
  assert.match(readFileSync(join(stateDir, 'deploys', '1.log'), 'utf8'), /# catch-up 20 \(ref old-ref, hosts host-a\) cancelled: superseded by 1 at main/);
});

test('a catch-up whose hosts are leased again tells the registry, so it arms the re-arm (no chain of its own)', async () => {
  const reg = fakeRegistry({ deploys: [catchUp('5')] });
  const { runner, stateDir } = make(reg, { run: async (env, o) => { o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done'); await sleep(60);
  assert.ok(reg.calls.some((c) => /deploy finish 5 .*--skipped-hosts host-a/.test(c)), 'the registry learns the skip: it arms the strict re-arm');
  const rearm = reg.deploys.filter((d) => isCatchUp(d) && d.id !== '5');
  assert.equal(rearm.length, 1, 'one re-arm for the skipped host, never a chain of them');
  assert.deepEqual(rearm[0].hosts, ['host-a']);
  const log = readFileSync(join(stateDir, 'deploys', '5.log'), 'utf8');
  assert.match(log, /# catch-up request .* for host-a/);
});

test('a queued request that is not a catch-up for the same hosts is left alone, and the catch-up is still queued', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'main' }), dep('20', { scope: 'host', hosts: ['host-a'], purpose: 'manual hotfix', agent: 'codebox:run' })] });
  const { runner } = make(reg, { run: async (env, o) => { if (o.id === '1') o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '1').state === 'done'); await sleep(60);
  const manual = reg.deploys.find((d) => d.id === '20');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy cancel')), 'a normal request is never cancelled by the catch-up dedupe');
  assert.notEqual(manual.state, 'canceled');
  assert.equal(manual.coalescedInto, undefined);                                      // skipped hosts keep their request open
  assert.ok(reg.deploys.some((d) => isCatchUp(d) && d.ref === 'main' && d.hosts?.includes('host-a')));
});

test('the catch-up runs with --hosts, only when its hosts are free', async () => {
  const reg = fakeRegistry({ deploys: [dep('5', { scope: 'host', ref: 'main', agent: 'manager:deploy', hosts: ['labox-dongle'] })] });
  const { runner, ran } = make(reg);
  await runner.tick(); await until(() => ran.length === 1);
  assert.equal(ran[0].remoteCmd, 'VPT_LEASE_AGENT=manager:deploy VPT_DEPLOY_ID=5 bash update_core.sh main --host --host-windows --skip-leased --hosts labox-dongle');
  assert.ok(reg.calls.includes('deploy start 5 --skip-leased'));
});

test('no SKIPPED_HOSTS line: no catch-up request, no skippedHosts', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'host' })] });
  const { runner } = make(reg);
  await runner.tick(); await until(() => reg.deploys[0].state === 'done');
  assert.equal(reg.deploys.length, 1);
  assert.equal(reg.deploys[0].skippedHosts, undefined);
});

test('a run that skipped hosts does not close a queued host request for them; one for other hosts is merged', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full' }), dep('2', { scope: 'host', hosts: ['labox-dongle'] }), dep('3', { scope: 'host', hosts: ['vpt-pi1'] }), dep('4', { scope: 'host' })] });
  const { runner } = make(reg, { run: async (env, o) => { if (o.id === '1') o.onLine('SKIPPED_HOSTS=labox-dongle'); return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '1').state === 'done');
  const st = (i) => reg.deploys.find((d) => d.id === i).state;
  assert.equal(st('3'), 'done');                 // coalesced into the full run
  assert.equal(st('2') === 'queued' || st('2') === 'running' || st('2') === 'done', true);
  assert.notEqual(reg.deploys.find((d) => d.id === '2').coalescedInto, '1');
  assert.notEqual(reg.deploys.find((d) => d.id === '4').coalescedInto, '1');
});

test('a hosts-limited run only merges requests for hosts it deploys', () => {
  const d = { id: '1', env: 'e', scope: 'host', ref: 'm', hosts: ['a', 'b'], state: 'running' };
  const x = (o) => ({ id: '2', env: 'e', scope: 'host', ref: 'm', state: 'queued', ...o });
  assert.equal(mergeable(d, x({ hosts: ['a'] })), true);
  assert.equal(mergeable(d, x({ hosts: ['a', 'c'] })), false);
  assert.equal(mergeable(d, x({})), false);
  assert.equal(mergeable({ ...d, hosts: undefined }, x({})), true);
});

test('orphan: finished once after idle > limit; not finished on a second tick', async () => {
  const orphan = {
    id: 'orphan1', env: 'node1-vpt', scope: 'frontend', ref: 'main', agent: 'mgr:1',
    state: 'running', runner: RUNNER_AGENT,
    started: Math.floor((Date.now() - (DEFAULT_ORPHAN_IDLE_MS + 60 * 1000)) / 1000), created: 1,
  };
  const reg = fakeRegistry({ deploys: [orphan] });
  const { runner, alerts, stateDir } = make(reg);
  // this runner ran it: its log is here, idle past the limit
  const { mkdirSync, writeFileSync, utimesSync } = await import('node:fs');
  mkdirSync(join(stateDir, 'deploys'), { recursive: true });
  const old = (Date.now() - (DEFAULT_ORPHAN_IDLE_MS + 60 * 1000)) / 1000;
  writeFileSync(join(stateDir, 'deploys', 'orphan1.log'), 'last line\n'); utimesSync(join(stateDir, 'deploys', 'orphan1.log'), old, old);
  await runner.tick();
  assert.equal(reg.deploys[0].state, 'failed');
  assert.equal(reg.calls.filter((c) => c === 'deploy finish orphan1 --status failed --tail-stdin').length, 1);
  assert.equal(reg.deploys[0].tail.split('\n')[0], '# orphaned: runner restarted mid-deploy, finished by the runner');
  assert.match(readFileSync(join(stateDir, 'deploys', 'orphan1.log'), 'utf8'), /# orphaned: runner restarted mid-deploy/);
  const orphans = alerts.filter(([k]) => k === 'deploy:orphan1:orphan');
  assert.equal(orphans.length, 1);
  assert.equal(orphans[0][1].toLowerCase().includes('orphaned'), true);
  // tick again: no extra finish, no extra alert
  const before = reg.calls.length;
  await runner.tick();
  assert.equal(reg.calls.filter((c) => c === 'deploy finish orphan1 --status failed --tail-stdin').length, 1);
  assert.equal(alerts.filter(([k]) => k === 'deploy:orphan1:orphan').length, 1);
  assert.ok(reg.calls.slice(before).every((c) => !c.startsWith('deploy finish orphan1')));
});

// 2026-11-29: test servers (temp state dir, same agent name) finished live VPT deploys at 600 s from `started` alone.
test('orphan: a running deploy with no local file of this runner is never finished, however old', async () => {
  const orphan = {
    id: 'foreign1', env: 'node1-vpt', scope: 'host', ref: 'main', agent: 'mgr:1',
    state: 'running', runner: RUNNER_AGENT,
    started: Math.floor((Date.now() - 3 * DEFAULT_ORPHAN_IDLE_MS) / 1000), created: 1,
  };
  const reg = fakeRegistry({ deploys: [orphan] });
  const { runner, alerts, stateDir } = make(reg);
  await runner.tick(); await runner.tick();
  assert.equal(reg.deploys[0].state, 'running');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy finish foreign1')));
  assert.equal(alerts.filter(([k]) => k === 'deploy:foreign1:orphan').length, 0);
  assert.equal(existsSync(join(stateDir, 'deploys', 'foreign1.log')), false, 'no log written for a deploy it never ran');
});

test('orphan: a log written recently is left alone (still running)', async () => {
  const orphan = {
    id: 'orphan1', env: 'node1-vpt', scope: 'frontend', ref: 'main', agent: 'mgr:1',
    state: 'running', runner: RUNNER_AGENT,
    started: Math.floor((Date.now() - (DEFAULT_ORPHAN_IDLE_MS + 60 * 1000)) / 1000), created: 1,
  };
  const reg = fakeRegistry({ deploys: [orphan] });
  const { runner, stateDir } = make(reg);
  // recent log overrules the old `started`
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(join(stateDir, 'deploys'), { recursive: true });
  writeFileSync(join(stateDir, 'deploys', 'orphan1.log'), 'fresh log line\n');
  await runner.tick();
  assert.equal(reg.deploys[0].state, 'running');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy finish orphan1')));
});

test('orphan: a deploy tracked in this process\'s running map is left alone', async () => {
  const orphan = {
    id: 'orphan1', env: 'node1-vpt', scope: 'frontend', ref: 'main', agent: 'mgr:1',
    state: 'running', runner: RUNNER_AGENT,
    started: Math.floor((Date.now() - (DEFAULT_ORPHAN_IDLE_MS + 60 * 1000)) / 1000), created: 1,
  };
  const reg = fakeRegistry({ deploys: [orphan] });
  const { runner } = make(reg);
  runner._running.set('node1-vpt#frontend', 'orphan1');                       // this process still owns it
  await runner.tick();
  assert.equal(reg.deploys[0].state, 'running');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy finish orphan1')));
});

test('orphan: poll failure does nothing (no finish, no alert)', async () => {
  const calls = [];
  const reg = { fn: async (args, { stdin } = {}) => {
    calls.push(args.join(' '));
    if (args[0] === 'deploy' && args[1] === 'list') return { code: 255, stdout: '', stderr: 'ssh: down' };
    if (args[0] === 'deploy' && args[1] === 'finish') return { code: 0, stdout: 'failed', stderr: '' };
    return { code: 0, stdout: '{}', stderr: '' };
  } };
  const alerts = [];
  const stateDir = mkTmp('ghosty-dep-');
  const runner = createDeployRunner({ stateDir, registry: reg.fn, isEnabled: () => false, alert: (k, p) => alerts.push([k, p.title]), log: { error() {} }, run: async () => ({ code: 0 }) });
  await runner.tick();
  assert.equal(calls.some((c) => c === 'deploy list --json'), true);
  assert.ok(!calls.some((c) => c.startsWith('deploy finish')));
  assert.equal(alerts.length, 0);
  assert.equal(runner.snapshot().ok, false);
});

// --- re-adoption of a detached deploy after a runner restart (BUG-0341) ---
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
const mkAdopt = (reg) => {
  const stateDir = mkTmp('ghosty-adopt-');
  const dir = join(stateDir, 'deploys'); mkdirSync(dir, { recursive: true });
  const alerts = [];
  const runner = createDeployRunner({ stateDir, registry: reg.fn, isEnabled: () => true, alert: (k) => alerts.push(k), log: { error() {} }, followPollMs: 30,
    run: async () => { throw new Error('must not start a new run'); } });
  return { runner, dir, alerts };
};
const runningDep = (id, o = {}) => dep(id, { state: 'running', runner: RUNNER_AGENT, ...o });
// a stand-in for the detached wrapper: sh that logs, sleeps, then writes the exit file like the real wrapper
const fakeWrapper = (dir, id, secs, rc = 0) => {
  const c = spawn('sh', ['-c', `echo "VERSION 4.5.6" >> "${dir}/${id}.run"; sleep ${secs}; echo ${rc} > "${dir}/${id}.exit"`], { detached: true, stdio: 'ignore' });
  c.unref(); writeFileSync(join(dir, `${id}.pid`), String(c.pid)); return c;
};

test('adopt: a child still alive at startup is re-adopted and finished when it exits', async () => {
  const reg = fakeRegistry({ deploys: [runningDep('5')] });
  const { runner, dir, alerts } = mkAdopt(reg);
  fakeWrapper(dir, '5', 0.4);
  await runner.tick();
  assert.equal(runner._running.get('node1-vpt#frontend'), '5');
  assert.equal(reg.deploys[0].state, 'running');
  await until(() => reg.deploys[0].state === 'done', 5000);
  assert.equal(reg.deploys[0].version, '4.5.6');
  assert.ok(alerts.includes('deploy:5:done') && !alerts.includes('deploy:5:start') && !alerts.includes('deploy:5:orphan'));
  assert.match(readFileSync(join(dir, '5.log'), 'utf8'), /re-adopted/);
});

test('adopt: a non-zero exit of the adopted child finishes failed', async () => {
  const reg = fakeRegistry({ deploys: [runningDep('6')] });
  const { runner, dir } = mkAdopt(reg);
  fakeWrapper(dir, '6', 0.2, 3);
  await runner.tick();
  await until(() => reg.deploys[0].state === 'failed', 5000);
});

test('adopt: exit file present, process gone -> finished immediately from it', async () => {
  const reg = fakeRegistry({ deploys: [runningDep('7')] });
  const { runner, dir } = mkAdopt(reg);
  writeFileSync(join(dir, '7.pid'), '999999'); writeFileSync(join(dir, '7.exit'), '0'); writeFileSync(join(dir, '7.run'), 'SKIPPED_HOSTS=h1\nVERSION 7.7.7\n');
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done', 3000);
  assert.equal(reg.deploys[0].version, '7.7.7');
  assert.deepEqual(reg.deploys[0].skippedHosts, ['h1']);
});

test('adopt: process gone and no exit file is left to the orphan sweep', async () => {
  const reg = fakeRegistry({ deploys: [runningDep('8')] });
  const { runner, dir } = mkAdopt(reg);
  writeFileSync(join(dir, '8.pid'), '999999');
  await runner.tick();
  assert.equal(runner._running.size, 0);
  assert.equal(reg.deploys[0].state, 'running');   // log missing + `started` unset: sweep does nothing yet
});

test('adopt: a running deploy of another runner is untouched', async () => {
  const reg = fakeRegistry({ deploys: [runningDep('9', { runner: 'someone:else' })] });
  const { runner, dir } = mkAdopt(reg);
  fakeWrapper(dir, '9', 0.2);
  await runner.tick();
  assert.equal(runner._running.size, 0);
  assert.equal(reg.deploys[0].state, 'running');
});

test('real detached run: output through the file, exit file and pid file written', async () => {
  const reg = fakeRegistry({ deploys: [dep('11')] });
  const stateDir = mkTmp('ghosty-real-');
  const { writeFileSync: wf } = await import('node:fs');
  wf(join(stateDir, 'deploy-envs.json'), JSON.stringify({ 'node1-vpt': { argv: ['sh', '-c', 'echo hello; echo VERSION 9.9.9; exit 0'] } }));
  const runner = createDeployRunner({ stateDir, registry: reg.fn, isEnabled: () => true, log: { error() {} }, followPollMs: 30 });
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done', 5000);
  const dir = join(stateDir, 'deploys');
  assert.equal(readFileSync(join(dir, '11.exit'), 'utf8').trim(), '0');
  assert.ok(existsSync(join(dir, '11.pid')));
  assert.match(readFileSync(join(dir, '11.log'), 'utf8'), /hello/);
  assert.equal(reg.deploys[0].version, '9.9.9');
});

test('lease freed: one alert per blocking lease once it disappears, not before, not twice', async () => {
  const reg = fakeRegistry({
    deploys: [dep('21', { scope: 'full' })],
    leases: [{ id: 'aa11', env: 'node1-vpt', resource: '*', agent: 'codebox:t1', kind: 'server' }],
  });
  const { runner, alerts } = make(reg);
  await runner.tick();
  await runner.tick();
  assert.equal(reg.deploys[0].state, 'queued');
  assert.ok(!alerts.some(([k]) => k.includes('lease-freed')));
  reg.leases.length = 0;                       // released or expired
  await runner.tick();
  const freed = alerts.filter(([k]) => k.startsWith('deploy:21:lease-freed:'));
  assert.equal(freed.length, 1);
  assert.equal(freed[0][1], 'lease freed: node1-vpt/* (codebox:t1) — deploy 21 can start');
  await runner.tick();                          // it started; no second alert
  assert.equal(alerts.filter(([k]) => k.includes('lease-freed')).length, 1);
});

test('lease freed: a host-kind lease that a full deploy skips is never tracked', async () => {
  const reg = fakeRegistry({
    deploys: [dep('22', { scope: 'full' })],
    leases: [{ id: 'bb22', env: 'node1-vpt', resource: 'vpt-pi3/device2', agent: 'a:2', kind: 'host' }],
  });
  const { runner, alerts } = make(reg);
  await runner.tick();                          // fake registry says busy (code 3), real one would skip the host
  reg.leases.length = 0;
  await runner.tick();
  assert.ok(!alerts.some(([k]) => k.includes('lease-freed')));
});

test('snapshot blocked: a lease-blocked start attempt marks the deploy blocked, and clears when it starts', async () => {
  const reg = fakeRegistry({
    deploys: [dep('31')],
    leases: [{ id: 'cc31', env: 'node1-vpt', resource: '*', agent: 'codebox:t1', kind: 'server' }],
  });
  const { runner } = make(reg);
  await runner.tick(); await sleep(30);
  const waited = runner.snapshot().deploys.find((d) => d.id === '31');
  assert.equal(reg.deploys[0].state, 'queued');
  assert.equal(waited.blocked, true, 'the runner refused its start: leases hold it, so a restart need not wait for it');
  reg.leases.length = 0;                                  // the lease is released
  await runner.tick();
  assert.equal(runner.snapshot().deploys.find((d) => d.id === '31').blocked, false, 'it started: not blocked any more');
  await until(() => reg.deploys[0].state === 'done');
  assert.equal(runner.snapshot().deploys.find((d) => d.id === '31').blocked, false);
});

test('snapshot blocked: cleared when the deploy leaves the queue, and always a strict boolean', async () => {
  const reg = fakeRegistry({
    deploys: [dep('32')],
    leases: [{ id: 'cc32', env: 'node1-vpt', resource: '*', agent: 'codebox:t1', kind: 'server' }],
  });
  const { runner } = make(reg);
  await runner.tick(); await sleep(30);
  assert.equal(runner.snapshot().deploys[0].blocked, true);
  reg.deploys[0].state = 'cancelled';                      // the owner cancels it while it waits
  await runner.tick();
  const gone = runner.snapshot().deploys.find((d) => d.id === '32');
  assert.equal(gone.state, 'cancelled');
  assert.equal(gone.blocked, false, 'a deploy that left the queue is not blocked');
  for (const d of runner.snapshot().deploys) assert.equal(typeof d.blocked, 'boolean');
  const free = fakeRegistry({ deploys: [dep('33', { state: 'done' })] });
  const m = make(free, { enabled: false });
  await m.runner.tick();
  assert.equal(m.runner.snapshot().deploys[0].blocked, false, 'never blocked is false, not undefined');
});

test('runner off: a queued deploy is never blocked (nothing attempted a start)', async () => {
  const reg = fakeRegistry({ deploys: [dep('34')], leases: [{ id: 'cc34', env: 'node1-vpt', resource: '*', agent: 'codebox:t1' }] });
  const { runner } = make(reg, { enabled: false });
  await runner.tick(); await sleep(30);
  assert.equal(runner.snapshot().deploys[0].blocked, false);
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy start')));
});

test('remoteLeaseCmd: only approve uses the owner token file', () => {
  assert.equal(remoteLeaseCmd(['deploy', 'approve', 'ab12']), 'VPT_LEASE_TOKEN_FILE=~/.config/vpt-lease/owner-token ~/bin/vpt-lease deploy approve ab12');
  for (const a of [['deploy', 'list', '--json'], ['deploy', 'start', 'ab12'], ['deploy', 'cancel', 'ab12'], ['deploy', 'finish', 'ab12']]) assert.ok(!remoteLeaseCmd(a).includes('owner-token'), a.join(' '));
});

test('a failed auto-approve is logged with its exit and stderr, and the approval alert still fires', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { state: 'awaiting-approval' })] });
  const inner = reg.fn; const errs = []; const alerts = [];
  const r = createDeployRunner({ stateDir: mkTmp('dr-'), isEnabled: () => true, catchUp: false,
    registry: async (a, o) => (a[1] === 'approve' ? { code: 1, stdout: '', stderr: 'E_AUTH: this route needs an owner client' } : inner(a, o)),
    alert: (k) => alerts.push(k), log: { info() {}, error: (m) => errs.push(m) } });
  await r.tick(); await r.tick();
  assert.ok(errs.some((m) => /auto-approve 1 failed \(exit 1\).*owner client/.test(m)), errs.join('|'));
  assert.equal(reg.deploys[0].state, 'awaiting-approval');
});

// ---- hold clock: the timeout measures the lease HOLD, not the wait in the registry queue ----------------------------------
import { followDetached } from '../deploy-runner.js';
import { makeTmp } from '../scripts/tmp-mark.js';
import { writeFileSync as wf, appendFileSync as af } from 'node:fs';
import { tmpdir as tmp } from 'node:os';
import { join as pj } from 'node:path';

const follow = (dir, opts) => { const lines = []; const p = followDetached(dir, 'd1', { onLine: (l) => lines.push(l), pollMs: 10, pid: process.pid, ...opts }); return { p, lines }; };

test('queued deploy is not killed by the hold timeout; killed maxMs after start when never granted', async () => {
  const dir = makeTmp('dr-', tmp());
  wf(pj(dir, 'd1.run'), 'busy: queueing for the lease (vpt-lease claim --wait)\n');
  // pid = this test process: followDetached would SIGTERM -pid on a timeout; use a pid whose group kill fails harmlessly
  const { p } = follow(dir, { timeoutMs: 50, maxMs: 400, pid: 2 ** 22 + 1 });
  const r = await Promise.race([p, sleep(200).then(() => 'still-waiting')]);
  assert.equal(r, 'still-waiting', 'a 50 ms hold timeout must not fire while queued');
});

test('hold clock starts at the "holding lease" line', async () => {
  const dir = makeTmp('dr-', tmp());
  wf(pj(dir, 'd1.run'), 'busy: queueing\n');
  const killed = [];
  const orig = process.kill;
  process.kill = (pid, sig) => { if (pid < 0) { killed.push(sig); wf(pj(dir, 'd1.exit'), '143'); return true; } return orig(pid, sig); };
  try {
    const { p } = follow(dir, { timeoutMs: 150, maxMs: 60000, pid: process.pid });
    await sleep(300);                                   // queued for 2x the hold timeout: still alive
    assert.deepEqual(killed, []);
    af(pj(dir, 'd1.run'), 'holding lease abc on node1-vpt (server) for the deploy\n');
    const r = await p;
    assert.equal(r.timedOut, 'hold'); assert.ok(killed.includes('SIGTERM'));
  } finally { process.kill = orig; }
});

test('overall cap ends a deploy that stays queued', async () => {
  const dir = makeTmp('dr-', tmp());
  wf(pj(dir, 'd1.run'), 'busy: queueing\n');
  const orig = process.kill;
  process.kill = (pid, sig) => { if (pid < 0) { wf(pj(dir, 'd1.exit'), '143'); return true; } return orig(pid, sig); };
  try {
    const r = await follow(dir, { timeoutMs: 20, maxMs: 120, pid: process.pid }).p;
    assert.equal(r.timedOut, 'cap');
  } finally { process.kill = orig; }
});

test('the lease granted at deploy start is read back from the list and handed to the child as VPT_LEASE_ID', async () => {
  const reg = fakeRegistry({ deploys: [dep('7', { scope: 'server', ref: 'main' })] });
  reg.grantLease = true;
  const { runner, ran } = make(reg);
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '7').state === 'done');
  assert.equal(ran[0].remoteCmd, 'VPT_LEASE_AGENT=manager:deploy VPT_DEPLOY_ID=7 DEPLOY_LEASE_TTL_MIN=20 VPT_LEASE_ID=L7 bash update_core.sh main --server --skip-leased');
});

test('runner on: only the in-process requester (the lane) or a named manager client is auto-approved; any other token goes to the manager', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { state: 'awaiting-approval', client: 'internal:process' }), dep('2', { state: 'awaiting-approval', client: 'some-session', env: 'other' })] });
  const items = [];
  const { runner, ran } = make(reg, { managerItem: (e) => items.push(e.key), envs: { 'node1-vpt': {}, other: {} } });
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done');
  assert.ok(reg.calls.includes('deploy approve 1'));
  assert.ok(!reg.calls.includes('deploy approve 2'), 'a bearer-token requester is not covered by the standing approval');
  assert.equal(reg.deploys[1].state, 'awaiting-approval');
  assert.equal(ran.length, 1);
  const named = fakeRegistry({ deploys: [dep('3', { state: 'awaiting-approval', client: 'boss' })] });
  const m = make(named, { approveClients: ['boss'] });
  await m.runner.tick(); await until(() => named.deploys[0].state === 'done');
  assert.ok(named.calls.includes('deploy approve 3'));
});

test('runner on: by default a request through the central registry client is auto-approved; an unknown bearer client is not', async () => {
  const reg = fakeRegistry({ deploys: [dep('4', { state: 'awaiting-approval', client: 'registry' }), dep('5', { state: 'awaiting-approval', client: 'some-session', env: 'other' })] });
  const items = [];
  const { runner } = make(reg, { managerItem: (e) => items.push(e.key), envs: { 'node1-vpt': {}, other: {} } });
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done');
  assert.ok(reg.calls.includes('deploy approve 4'));
  assert.ok(!reg.calls.includes('deploy approve 5'));
  assert.equal(reg.deploys[1].state, 'awaiting-approval');
});

// 2026-10-22 loop: catch-ups for a host held by a running execution (no lease) re-dispatched every ~11 s, each finish
// with --skipped-hosts made the registry queue the next one. The self-lease case: only the deploy's own lease exists.
// 2026-10-23: the finish tells the registry about the skip again, so the registry arms the strict re-arm (the one that
// waits for the lease). The runner adds nothing: the re-arm is the registry's, and it is bounded by CATCHUP_CAP.
test('self-lease case: a catch-up that skips its host tells the registry, which arms the strict re-arm', async () => {
  const reg = fakeRegistry({ deploys: [catchUp('5')], leases: [{ id: 'L5', env: 'node1-vpt', resource: 'host-a', agent: 'manager:deploy', deploy_id: '5' }] });
  const { runner } = make(reg, { run: async (env, o) => { o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done'); await sleep(60);
  assert.ok(reg.calls.some((c) => /deploy finish 5 .*--skipped-hosts host-a/.test(c)), 'the registry is told: it arms the strict re-arm');
  assert.deepEqual(reg.deploys[0].skippedHosts, ['host-a']);
  assert.equal(reg.deploys.filter((d) => isCatchUp(d)).length, 2, 'the catch-up and one re-arm, never a chain of them');
});

test('back-off: a catch-up that skipped its host is not started again at once', async () => {
  const reg = fakeRegistry({ deploys: [catchUp('5')] });
  const { runner, ran } = make(reg, { run: async (env, o) => { o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done'); await sleep(60);
  reg.deploys.push(catchUp('6'));                       // the registry queues another one
  await runner.tick(); await sleep(60);
  assert.equal(reg.deploys.find((d) => d.id === '6').state, 'queued');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy start 6')));
  assert.ok(backoffMs(1) < backoffMs(2) && backoffMs(99) <= 30 * 60000);
});

// A catch-up that skipped a leased host leaves the strict re-arm queued (it waits for the lease) and starts once the
// lease is released: the host is never abandoned. The chain stays bounded: one re-arm, not a queue of them.
test('a catch-up that skips a leased host leaves the strict re-arm queued; it starts when the lease is released', async () => {
  const reg = fakeRegistry({ deploys: [catchUp('5')], armCatchUp: true });
  const ranIds = [];
  const { runner } = make(reg, { backoffBaseMs: 20, run: async (env, o) => { ranIds.push(o.id); if (o.id === '5') { o.onLine('SKIPPED_HOSTS=host-a'); reg.leases.push({ id: 'L1', env: 'node1-vpt', resource: 'host-a', agent: 'codebox:run' }); } return { code: 0 }; } });   // the lease is there before the re-arm exists: no race with the runner's next poll
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '5').state === 'done');
  const rearm = reg.deploys.find((d) => d.id !== '5');
  assert.ok(rearm, 'the registry armed a re-arm for the skipped host');
  assert.equal(rearm.strict, true, 'strict: the re-arm waits for the host to be free');
  assert.deepEqual(rearm.hosts, ['host-a']);
  assert.equal(reg.deploys.filter((d) => isCatchUp(d)).length, 2, 'one re-arm, no chain');
  await sleep(40);                                       // the back-off between two tries
  await runner.tick(); await sleep(40);
  assert.equal(reg.deploys.find((d) => d.id === rearm.id).state, 'queued', 'the re-arm waits while the host is leased');
  assert.ok(!ranIds.includes(rearm.id), 'nothing is deployed while the host is leased');
  reg.leases.length = 0;                                 // the lease is released
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === rearm.id).state === 'done');
  assert.ok(ranIds.includes(rearm.id), 'the re-arm starts now that the host is free');
  assert.equal(reg.deploys.filter((d) => isCatchUp(d)).length, 2, 'the host is deployed, nothing more is queued');
});

// The host SET decides, not an overlap: a pending catch-up for {A} does not swallow a wanted {B} (and the other way round).
test('a pending catch-up for {A} does not swallow a wanted {B}', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'main' }), catchUp('20', { hosts: ['host-b'] })] });
  const { runner } = make(reg, { run: async (env, o) => { if (o.id === '1') o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '1').state === 'done'); await sleep(60);
  assert.ok(reg.calls.some((c) => /deploy request node1-vpt --scope host --ref main .*--hosts host-a/.test(c)), '{A} gets its own catch-up');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy cancel 20')), 'the pending {B} catch-up is not cancelled');
  assert.notEqual(reg.deploys.find((d) => d.id === '20').state, 'canceled');
  const reg2 = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'main' }), catchUp('20', { hosts: ['host-a'] })] });
  const m = make(reg2, { run: async (env, o) => { if (o.id === '1') o.onLine('SKIPPED_HOSTS=host-b'); return { code: 0 }; } });
  await m.runner.tick();
  await until(() => reg2.deploys.find((d) => d.id === '1').state === 'done'); await sleep(60);
  assert.ok(reg2.calls.some((c) => /deploy request node1-vpt --scope host --ref main .*--hosts host-b/.test(c)), '{B} gets its own catch-up');
  assert.ok(!reg2.calls.some((c) => c.startsWith('deploy cancel 20')), 'the pending {A} catch-up is not cancelled');
  assert.notEqual(reg2.deploys.find((d) => d.id === '20').state, 'canceled');
});

// The cap is the backstop: the request stays queued and the host is reported as blocked. Cancelling it would drop the host.
test('cap: after 3 catch-ups at the same ref skipped the host, the next queued one is reported as blocked, not cancelled', async () => {
  const done = (id) => catchUp(id, { state: 'done', skippedHosts: ['host-a'] });
  const reg = fakeRegistry({ deploys: [done('1'), done('2'), done('3'), catchUp('4')] });
  const { runner, ran, alerts, stateDir } = make(reg);
  await runner.tick(); await sleep(60);
  assert.equal(CATCHUP_CAP, 3);
  assert.equal(reg.deploys.find((d) => d.id === '4').state, 'queued', 'the request stays queued: a cancel would drop the host');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy cancel')), 'nothing is cancelled');
  assert.equal(ran.length, 0, 'a host at the cap is not dispatched again');
  assert.equal(runner.snapshot().deploys.find((d) => d.id === '4').blocked, true, 'the host is reported as blocked');
  assert.match(readFileSync(join(stateDir, 'deploys', '4.log'), 'utf8'), /catch-up blocked: host-a skipped 3 times at main/);
  assert.ok(alerts.some(([k]) => k === 'deploy:4:blocked'), 'the blocked host is reported');
});

test('cap: a deploy that skips a host already tried 3 times queues no catch-up', async () => {
  const done = (id) => catchUp(id, { state: 'done', skippedHosts: ['host-a'] });
  const reg = fakeRegistry({ deploys: [done('1'), done('2'), done('3'), dep('9', { scope: 'full', ref: 'main' })] });
  const { runner, alerts, stateDir } = make(reg, { run: async (env, o) => { o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
  await runner.tick();
  await until(() => alerts.some(([k]) => k === 'deploy:9:done'));
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy request')));
  assert.match(readFileSync(join(stateDir, 'deploys', '9.log'), 'utf8'), /catch-up for host-a not requested: 3 catch-ups at main already skipped it/);
});

// ---- rolling release (owner 2026-10-31): a host deploy releases each finished host instead of holding all of them to the end ----
const prog = (host, phase, state, role = 'host') => `VPT_PROGRESS ${JSON.stringify({ host, role, phase, state, ts: '2026-10-31T12:00:00Z', detail: '' })}`;
test('rollingTracker: a host is released once it is healthy AND the run moved on to the next host', async () => {
  const { rollingTracker } = await import('../deploy-runner.js');
  const t = rollingTracker();
  assert.deepEqual(t(prog('host-a', 'rsync', 'start')), []);
  assert.deepEqual(t(prog('host-a', 'health', 'ok')), [], 'health alone is too early: the secondary-server catch-up runs after it');
  assert.deepEqual(t(prog('host-a', 'install', 'ok')), []);
  assert.deepEqual(t(prog('host-b', 'rsync', 'start')), ['host-a']);
  assert.deepEqual(t(prog('host-b', 'health', 'failed')), []);
  assert.deepEqual(t(prog('host-c', 'rsync', 'start')), [], 'a failed host stays held until the end');
  assert.deepEqual(t(prog('host-c', 'health', 'skipped')), []);
  assert.deepEqual(t('==> plain log line'), []);
  assert.deepEqual(t(prog('host-a', 'rsync', 'start')), ['host-c'], 'the move to another host releases host-c');
  assert.deepEqual(t(prog('host-a', 'health', 'ok')), []);
  assert.deepEqual(t(prog('srv', 'health', 'ok', 'server')), [], 'host-a was released once already');
  assert.deepEqual(t(prog('host-d', 'rsync', 'start')), [], 'a server-role health line never counts');
});

test('a host deploy calls deploy release-hosts for each finished host; other scopes never do', async () => {
  const reg = fakeRegistry({ deploys: [dep('5', { scope: 'host', ref: 'main' })] });
  const { runner } = make(reg, { run: async (env, o) => {
    for (const l of [prog('host-a', 'rsync', 'start'), prog('host-a', 'health', 'ok'), prog('host-b', 'rsync', 'start'), prog('host-b', 'health', 'ok')]) o.onLine(l);
    await sleep(30); return { code: 0 };
  } });
  await runner.tick();
  await until(() => reg.deploys.find((d) => d.id === '5').state === 'done');
  assert.deepEqual(reg.calls.filter((c) => c.startsWith('deploy release-hosts')), ['deploy release-hosts 5 --hosts host-a']);
  const reg2 = fakeRegistry({ deploys: [dep('6', { scope: 'full', ref: 'main' })] });
  const { runner: r2 } = make(reg2, { run: async (env, o) => { o.onLine(prog('host-a', 'health', 'ok')); o.onLine(prog('host-b', 'rsync', 'start')); return { code: 0 }; } });
  await r2.tick();
  await until(() => reg2.deploys.find((d) => d.id === '6').state === 'done');
  assert.equal(reg2.calls.filter((c) => c.startsWith('deploy release-hosts')).length, 0);
});

// ---- catch-up supersede by containment (bug: an OLDER ref cancelled a newer catch-up and its hosts were dropped) ----
import { planCatchUps } from '../catchup-supersede.js';
test('catch-up supersede: only a ref that contains the other cancels it; hosts are carried; unknown never cancels', () => {
  const anc = { a: ['a'], b: ['a', 'b'], c: ['c'] };               // ref -> refs it contains (itself included)
  const contains = (n, o) => (anc[n] && anc[o] ? anc[n].includes(o) : null);
  const cu = (id, ref, hosts) => ({ id, env: 'e', state: 'queued', ref, hosts, purpose: `catch-up: ${id}` });
  const A = cu('A', 'a', ['X', 'Y']);
  // b contains a: B survives with X+Y, A cancelled
  let p = planCatchUps([A], { env: 'e', ref: 'b' }, ['Y'], contains);
  assert.equal(p.queue, true); assert.deepEqual(p.cancel.map((x) => x.id), ['A']); assert.deepEqual(p.hosts.sort(), ['X', 'Y']);
  // b is OLDER: the newer queued catch-up A' (ref b) is not cancelled by a late deploy at a; it already covers the hosts
  const B = cu('B', 'b', ['X', 'Y']);
  p = planCatchUps([B], { env: 'e', ref: 'a' }, ['Y'], contains);
  assert.equal(p.queue, false); assert.deepEqual(p.cancel, []); assert.deepEqual(p.held.map((x) => x.id), ['B']);
  // diverged ref: neither is cancelled, the new one is queued with its own hosts
  p = planCatchUps([A], { env: 'e', ref: 'c' }, ['Y'], contains);
  assert.equal(p.queue, true); assert.deepEqual(p.cancel, []); assert.deepEqual(p.kept.map((x) => x.id), ['A']); assert.deepEqual(p.hosts, ['Y']);
  // unknown containment never cancels
  p = planCatchUps([A], { env: 'e', ref: 'zzz' }, ['Y'], contains);
  assert.deepEqual(p.cancel, []);
  // a held (newer) survivor that lacks the superseded one's hosts: the older is kept, never cancelled with hosts dropped
  const Bn = cu('Bn', 'b', ['Y']);
  p = planCatchUps([Bn, cu('A2', 'a', ['X', 'Y'])], { env: 'e', ref: 'b' }, ['Y'], contains);
  assert.equal(p.queue, false); assert.deepEqual(p.cancel, []);
  // catchUpPlan default (no git): never cancels
  assert.deepEqual(catchUpPlan([A], { env: 'e', ref: 'b' }, undefined, ['Y']).cancel, []);
});

test('runner: a catch-up for an older ref does not cancel the newer queued one; a containing ref carries the hosts', async () => {
  for (const [ancestor, expectCancel] of [[(n) => n === 'r-new', true], [() => false, false]]) {
    const old = { id: 'old', env: 'node1-vpt', scope: 'host', ref: 'r-old', agent: 'manager:deploy', state: 'queued', hosts: ['host-a', 'host-b'], purpose: 'catch-up: hosts skipped by 0 (leased): host-a,host-b' };
    const reg = fakeRegistry({ deploys: [dep('1', { scope: 'full', ref: 'r-new' }), old] });
    const { runner, alerts } = make(reg, { isAncestor: ancestor, run: async (env, o) => { o.onLine('deploying'); if (o.id === '1') o.onLine('SKIPPED_HOSTS=host-a'); return { code: 0 }; } });
    await runner.tick();
    await until(() => alerts.some(([k]) => k === 'deploy:1:done'));
    assert.equal(reg.deploys.find((d) => d.id === 'old').state === 'canceled', expectCancel);
    const nw = reg.deploys.find((d) => d.agent === 'manager:deploy' && d.id !== 'old');
    assert.ok(nw, 'a catch-up for the new ref is queued');
    assert.deepEqual(nw.hosts, expectCancel ? ['host-a', 'host-b'] : ['host-a']);
  }
});

test('a host request the registry split per host runs with the narrowed host list, not the stale snapshot (owner 2026-11-11)', async () => {
  const reg = fakeRegistry({ deploys: [dep('4', { scope: 'host', ref: 'main', hosts: ['host-a', 'host-b'], strict: true, purpose: 'catch-up: x' })] });
  const inner = reg.fn;
  reg.fn = async (args, o) => {
    const r = await inner(args, o);
    if (args[1] === 'start' && r.code === 0) {            // the registry splits: host-b goes back to the queue as its own request
      const d = reg.deploys.find((x) => x.id === '4'); d.hosts = ['host-a']; d.splitTo = 'c9';
      reg.deploys.push(dep('c9', { scope: 'host', hosts: ['host-b'], strict: true, purpose: 'catch-up: split', created: 5 }));
    }
    return r;
  };
  const { runner, ran } = make(reg);
  await runner.tick();
  await until(() => ran.length > 0);
  assert.match(ran[0].remoteCmd, /host-a/);
  assert.doesNotMatch(ran[0].remoteCmd, /host-b/);
});


const runLease = (o = {}) => ({ id: 'r1', env: 'node1-vpt', resources: ['vpt-mf1/device3'], agent: 'codebox:cockpit', kind: 'host', heartbeat_s: 300, lastHeartbeatAt: new Date().toISOString(), stalled: null, ...o });

test('runsAtRisk: only heartbeating run leases on a server/full deploy; stalled or silent runs are not "progressing"', async () => {
  const { runsAtRisk } = await import('../deploy-runner.js');
  const d = { env: 'node1-vpt', scope: 'server' };
  const old = new Date(Date.now() - 20 * 60000).toISOString();
  const r = runsAtRisk([runLease(), runLease({ id: 'r2', stalled: 'task t1, server not answering' }), runLease({ id: 'r3', lastHeartbeatAt: old }),
    runLease({ id: 'p1', heartbeat_s: null }), runLease({ id: 'p2', agent: 'manager:deploy' }), runLease({ id: 'p3', resources: ['*'] }), runLease({ id: 'p4', env: 'other' })], d);
  assert.deepEqual(r.map((x) => [x.id, x.progressing]), [['r1', true], ['r2', false], ['r3', false]]);
  assert.deepEqual(runsAtRisk([runLease()], { env: 'node1-vpt', scope: 'host' }), []);
  assert.deepEqual(runsAtRisk([runLease()], { env: 'node1-vpt', scope: 'frontend' }), []);
});

test('a server deploy names the runs it would cut, waits while one progresses, then proceeds and warns again', async () => {
  const reg = fakeRegistry({ leases: [runLease()], deploys: [dep('1', { scope: 'server' })] });
  const alerts = [], ran = [];
  const runner = createDeployRunner({ stateDir: mkTmp('ghosty-dep-'), registry: reg.fn, isEnabled: () => true, restartWaitMs: 150, restartPollMs: 30, log: { error() {} },
    alert: (k, p) => alerts.push([k, p.title]),
    run: async (env, o) => { ran.push(o); o.onLine('deploying'); return { code: 0 }; } });
  await runner.tick(); await until(() => reg.deploys[0].state === 'done');
  const warns = alerts.filter(([k]) => k === 'deploy:1:warning');
  assert.equal(warns.length, 2);
  assert.match(warns[0][1], /server restart will lose 1 running task\(s\): r1 \(codebox:cockpit on vpt-mf1\/device3, progressing\)/);
  assert.equal(ran.length, 1);
});

test('a run that ends during the wait lets the restart go with no second warning; a host deploy is never delayed', async () => {
  const reg = fakeRegistry({ leases: [runLease()], deploys: [dep('1', { scope: 'server' })] });
  // the run ends because the first warning went out, not after a delay: on a loaded host a timer fired before the runner had looked
  const alerts = [];
  const runner = createDeployRunner({ stateDir: mkTmp('ghosty-dep-'), registry: reg.fn, isEnabled: () => true, restartWaitMs: 5000, restartPollMs: 30, log: { error() {} },
    alert: (k, p) => { alerts.push([k, p.title]); if (k === 'deploy:1:warning') reg.leases.length = 0; }, run: async (env, o) => { o.onLine('deploying'); return { code: 0 }; } });
  await runner.tick(); await until(() => reg.deploys[0].state === 'done');
  assert.equal(alerts.filter(([k]) => k === 'deploy:1:warning').length, 1);
  const reg2 = fakeRegistry({ leases: [runLease()], deploys: [dep('2', { scope: 'host' })] });
  const a2 = [];
  const r2 = createDeployRunner({ stateDir: mkTmp('ghosty-dep-'), registry: reg2.fn, isEnabled: () => true, restartWaitMs: 5000, log: { error() {} },
    alert: (k, p) => a2.push(k), run: async (env, o) => { o.onLine('x'); return { code: 0 }; } });
  await r2.tick(); await until(() => reg2.deploys[0].state === 'done');
  assert.equal(a2.filter((k) => k.endsWith(':warning')).length, 0);
});

test('the pre-restart wait is capped below the hold ceiling and renews the deploy lease (deploy c232ce31)', async () => {
  const reg = fakeRegistry({ leases: [runLease()], deploys: [dep('1', { scope: 'server' })] });
  const alerts = [], t0 = Date.now();
  let waited = 0;
  const runner = createDeployRunner({ stateDir: mkTmp('ghosty-dep-'), registry: reg.fn, isEnabled: () => true, holdCeilingMs: 5 * 60 * 1000 + 200, restartWaitMs: 5000, restartPollMs: 30, log: { error() {} },
    alert: (k, p) => alerts.push([k, p.title]), run: async (env, o) => { waited = Date.now() - t0; o.onLine('deploying'); return { code: 0 }; } });
  await runner.tick(); await until(() => reg.deploys[0].state === 'done');
  assert.ok(waited < 2000, `waited ${waited} ms: the wait must stop at holdCeilingMs - margin, not restartWaitMs`);
}) ;

// ---- TASK-276 G1: one queue per target ----------------------------------------------------------------------------
const gated = () => { let release; const gate = new Promise((r) => { release = r; }); return { gate, release: () => release() }; };

test('queue keys: server / frontend / one per host; unnamed hosts and full overlap as expected; off = the old keys', () => {
  assert.deepEqual(deployKeys({ env: 'e', scope: 'server' }), ['e#server']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'frontend' }), ['e#frontend']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'host', hosts: ['A', 'b'] }), ['e#host:a', 'e#host:b']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'host' }), ['e#host:*']);
  assert.ok(keysOverlap(deployKeys({ env: 'e', scope: 'host' }), deployKeys({ env: 'e', scope: 'host', hosts: ['x'] })));
  assert.ok(!keysOverlap(deployKeys({ env: 'e', scope: 'host', hosts: ['x'] }), deployKeys({ env: 'e', scope: 'host', hosts: ['y'] })));
  assert.ok(!keysOverlap(deployKeys({ env: 'e', scope: 'server' }), deployKeys({ env: 'e', scope: 'host', hosts: ['x'] })));
  for (const s of ['server', 'frontend', 'host']) assert.ok(keysOverlap(deployKeys({ env: 'e', scope: 'full' }), deployKeys({ env: 'e', scope: s, hosts: s === 'host' ? ['x'] : undefined })));
  assert.ok(!keysOverlap(deployKeys({ env: 'e', scope: 'server' }), deployKeys({ env: 'f', scope: 'server' })));
  assert.deepEqual(deployKeys({ env: 'e', scope: 'host', hosts: ['x'] }, false), ['e']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'full' }, false), ['e']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'frontend' }, false), ['e#frontend']);
});

test('per target: a server deploy runs while a host deploy of the same env is running; a second server waits; full waits for all', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'host', hosts: ['h1'], ref: 'h' }), dep('2', { scope: 'server', ref: 's1' }), dep('3', { scope: 'server', ref: 's2' }), dep('4', { scope: 'full', ref: 'F' })] });
  const g = gated(); const started = [];
  const { runner } = make(reg, { run: async (env, o) => { started.push(o.ref); o.onLine('x'); if (o.ref !== 'F') await g.gate; return { code: 0 }; } });
  await runner.tick(); await until(() => started.length === 2);
  assert.deepEqual(started.sort(), ['h', 's1'], 'host and server of one env run together');
  await runner.tick(); await sleep(30);
  assert.equal(reg.deploys[2].state, 'queued', 'same target waits');
  assert.equal(reg.deploys[3].state, 'queued', 'full waits while any target runs');
  g.release();
  await until(() => reg.deploys[3].state === 'done');
  assert.ok(started.includes('F'));
});

test('per target: a queued full is not overtaken by a later deploy that overlaps it; a disjoint host deploy still starts', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'host', hosts: ['h1'], ref: 'h' }), dep('2', { scope: 'full', ref: 'F' }), dep('3', { scope: 'server', ref: 's' }), dep('4', { scope: 'host', hosts: ['h1'], ref: 'h2' })] });
  const g = gated(); const started = [];
  const { runner } = make(reg, { run: async (env, o) => { started.push(o.ref); o.onLine('x'); if (o.ref === 'h') await g.gate; return { code: 0 }; } });
  await runner.tick(); await until(() => started.length === 1); await sleep(30);
  assert.deepEqual(started, ['h'], 'the later server and host deploys do not jump the queued full');
  g.release();
  await until(() => reg.deploys.every((d) => d.state === 'done'));
  assert.equal(started[1], 'F');
});

test('per target: two host deploys on different hosts run together, on a shared host they do not; other env is independent', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'host', hosts: ['a'], ref: 'r1' }), dep('2', { scope: 'host', hosts: ['b'], ref: 'r2' }), dep('3', { scope: 'host', hosts: ['a', 'c'], ref: 'r3' })] });
  const g = gated(); const started = [];
  const { runner } = make(reg, { run: async (env, o) => { started.push(o.ref); o.onLine('x'); await g.gate; return { code: 0 }; } });
  await runner.tick(); await until(() => started.length === 2);
  assert.deepEqual(started.sort(), ['r1', 'r2']);
  await sleep(30); assert.equal(reg.deploys[2].state, 'queued');
  g.release(); await until(() => reg.deploys[2].state === 'done');
});

test('per target: same-scope deploys still coalesce (the older one ends with the newer one result)', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'server', ref: 'main' }), dep('2', { scope: 'server', ref: 'main' })] });
  const started = [];
  const { runner } = make(reg, { run: async (env, o) => { started.push(o.ref); o.onLine('VERSION 1.2.3'); return { code: 0 }; } });
  await runner.tick(); await until(() => reg.deploys.every((d) => d.state === 'done'));
  assert.equal(started.length, 1);
  assert.ok(reg.deploys.some((d) => d.coalescedInto));
});

test('perTargetQueues off: the old keys, a host deploy blocks the server deploy of its env, frontend stays on its own lane', async () => {
  const reg = fakeRegistry({ perTarget: false, deploys: [dep('1', { scope: 'host', hosts: ['h1'], ref: 'h' }), dep('2', { scope: 'server', ref: 's' }), dep('3', { scope: 'frontend', ref: 'f' })] });
  const g = gated(); const started = [];
  const { runner } = make(reg, { perTargetQueues: false, run: async (env, o) => { started.push(o.ref); o.onLine('x'); await g.gate; return { code: 0 }; } });
  await runner.tick(); await until(() => started.length === 2);
  assert.deepEqual(started.sort(), ['f', 'h']);
  await sleep(30); assert.equal(reg.deploys[1].state, 'queued', 'server waits behind the host deploy');
  assert.deepEqual(Object.keys(runner.snapshot().running).sort(), ['node1-vpt', 'node1-vpt#frontend']);
  g.release(); await until(() => reg.deploys[1].state === 'done');
});

test('perTargetQueues can be a function read on every tick', async () => {
  let on = false;
  const reg = fakeRegistry({ perTarget: true, deploys: [dep('1', { scope: 'host', hosts: ['h1'], ref: 'h' }), dep('2', { scope: 'server', ref: 's' })] });
  const g = gated(); const started = [];
  const { runner } = make(reg, { perTargetQueues: () => on, run: async (env, o) => { started.push(o.ref); o.onLine('x'); await g.gate; return { code: 0 }; } });
  await runner.tick(); await until(() => started.length === 1); await sleep(30);
  assert.deepEqual(started, ['h']);
  on = true; await runner.tick(); await until(() => started.length === 2);
  g.release(); await until(() => reg.deploys.every((d) => d.state === 'done'));
});

// ---- TASK-276 G1 follow-up: boxes that run a secondary server share the tree with the host --------------------------
test('server boxes: a server deploy also takes the host key of every box; a host deploy on a box (or on every host) also takes the server key', () => {
  const bx = ['vpt-pi1', 'vpt-pi4'];
  assert.deepEqual(deployKeys({ env: 'e', scope: 'server' }, true, bx), ['e#server', 'e#host:vpt-pi1', 'e#host:vpt-pi4']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'host', hosts: ['VPT-Pi1'] }, true, bx), ['e#host:vpt-pi1', 'e#server']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'host', hosts: ['other'] }, true, bx), ['e#host:other']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'host' }, true, bx), ['e#host:*', 'e#server']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'server' }, true, []), ['e#server']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'server' }, false, bx), ['e']);
});

test('server boxes: a server deploy waits for a running host deploy of vpt-pi1, but not of another host (runner and registry)', async () => {
  for (const [hostName, serverRuns] of [['vpt-pi1', false], ['other-host', true]]) {
    const reg = fakeRegistry({ deploys: [dep('1', { scope: 'host', hosts: [hostName], ref: 'h' }), dep('2', { scope: 'server', ref: 's' })] });
    const g = gated(); const started = [];
    const { runner } = make(reg, { run: async (env, o) => { started.push(o.ref); o.onLine('x'); await g.gate; return { code: 0 }; } });
    await runner.tick(); await until(() => started.length >= 1); await sleep(40);
    assert.equal(started.includes('s'), serverRuns, hostName);
    g.release(); await until(() => reg.deploys.every((d) => d.state === 'done'));
  }
});

test('rolling (TASK-276 G1 gap): a running host deploy drops the keys of the hosts it finished, and the server key once every box is done', () => {
  const bx = ['vpt-pi1', 'vpt-pi4'];
  const run = (o) => ({ env: 'e', scope: 'host', state: 'running', ...o });
  assert.deepEqual(deployKeys(run({ doneHosts: ['vpt-pi1', 'a'] }), true, bx), ['e#host:*!a,vpt-pi1', 'e#server']);
  assert.deepEqual(deployKeys(run({ doneHosts: ['vpt-pi4', 'VPT-Pi1'] }), true, bx), ['e#host:*!vpt-pi1,vpt-pi4']);
  assert.deepEqual(deployKeys(run({ hosts: ['vpt-pi1', 'b'], doneHosts: ['vpt-pi1'] }), true, bx), ['e#host:b']);
  assert.deepEqual(deployKeys({ env: 'e', scope: 'host', state: 'queued', doneHosts: ['vpt-pi1', 'vpt-pi4'] }, true, bx), ['e#host:*', 'e#server'], 'only a running deploy');
  const k = deployKeys(run({ doneHosts: ['vpt-pi1', 'vpt-pi4'] }), true, bx);
  assert.ok(!keysOverlap(k, deployKeys({ env: 'e', scope: 'server' }, true, bx)));
  assert.ok(keysOverlap(k, deployKeys({ env: 'e', scope: 'host', hosts: ['c'] }, true, bx)));
  assert.ok(!keysOverlap(k, deployKeys({ env: 'e', scope: 'host', hosts: ['vpt-pi4'] }, true, bx)));
  assert.ok(keysOverlap(k, deployKeys({ env: 'e', scope: 'full' }, true, bx)));
  assert.ok(keysOverlap(k, deployKeys({ env: 'e', scope: 'host' }, true, bx)));
  assert.ok(!keysOverlap(k, deployKeys({ env: 'f', scope: 'host' }, true, bx)));
});

test('rolling (TASK-276 G1 gap): a server deploy starts while a deploy of every host still runs, once vpt-pi1 and vpt-pi4 are released', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'host', ref: 'h' }), dep('2', { scope: 'server', ref: 's' })] });
  const inner = reg.fn;
  reg.fn = async (args, o) => {
    if (args[1] === 'release-hosts') { reg.calls.push(args.join(' ')); const d = reg.deploys.find((x) => x.id === args[2]); d.doneHosts = [...(d.doneHosts || []), args[args.indexOf('--hosts') + 1]]; return { code: 0, stdout: '', stderr: '' }; }
    return inner(args, o);
  };
  const g = gated(), g2 = gated(); const started = [];
  const { runner } = make(reg, { run: async (env, o) => {
    started.push(o.ref);
    if (o.ref === 's') { await g2.gate; return { code: 0 }; }
    for (const l of [prog('vpt-pi1', 'rsync', 'start'), prog('vpt-pi1', 'health', 'ok'), prog('vpt-pi4', 'rsync', 'start'), prog('vpt-pi4', 'health', 'ok'), prog('other', 'rsync', 'start')]) o.onLine(l);
    await g.gate; return { code: 0 };
  } });
  await runner.tick(); await until(() => reg.calls.filter((c) => c.startsWith('deploy release-hosts')).length === 2);
  await runner.tick(); await until(() => started.includes('s'));
  assert.equal(reg.deploys.find((d) => d.id === '1').state, 'running', 'the host deploy is still running');
  g.release(); g2.release(); await until(() => reg.deploys.every((d) => d.state === 'done'));
});

test('server boxes: the list comes from config per env (function or object); another env has none', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'host', hosts: ['box-x'], ref: 'h' }), dep('2', { scope: 'server', ref: 's' })] });
  const g = gated(); const started = [];
  const stateDir = mkTmp('ghosty-dep-');
  const runner = createDeployRunner({ stateDir, registry: reg.fn, isEnabled: () => true, serverBoxes: () => ({ 'node1-vpt': ['box-x'] }), alert() {}, log: { error() {} }, run: async (env, o) => { started.push(o.ref); o.onLine('x'); await g.gate; return { code: 0 }; } });
  await runner.tick(); await sleep(40);
  assert.deepEqual(started, ['h']);
  g.release();
});

test('bug-680c10a6: a catch-up at an older ref than a deployed one is retargeted, never run', () => {
  const order = ['r1', 'r2', 'r3'];   // r3 contains r2 contains r1
  const contains = (n, o) => order.indexOf(n) >= order.indexOf(o);
  const d = { id: 'c', env: 'e', ref: 'r1', state: 'queued', hosts: ['vpt-mf1'], purpose: 'catch-up for x: skipped vpt-mf1' };
  assert.equal(newerDeployedRef(d, [d], contains), null);
  assert.equal(newerDeployedRef(d, [d, { id: 'q', env: 'e', ref: 'r3', state: 'queued' }], contains), null, 'a queued (unstarted) ref does not count');
  assert.equal(newerDeployedRef(d, [d, { id: 'o', env: 'other', ref: 'r3', state: 'done' }], contains), null, 'another env does not count');
  assert.equal(newerDeployedRef(d, [d, { id: 'old', env: 'e', ref: 'r0', state: 'done' }], () => false), null, 'an older or diverged ref does not count');
  const got = newerDeployedRef(d, [d, { id: 'a', env: 'e', ref: 'r2', state: 'done' }, { id: 'b', env: 'e', ref: 'r3', state: 'failed' }], contains);
  assert.equal(got.id, 'b', 'the newest started ref wins, even from a deploy that failed elsewhere');
});

test('bug-680c10a6: the ledger of the catch-up hosts gives the deployed refs (last done and last attempt)', () => {
  const d = { id: 'c', env: 'e', ref: 'r1', hosts: ['vpt-mf1'] };
  const ledger = { e: { 'vpt-mf1': { ref: 'r1', status: 'done', deployId: 'old', lastAttempt: { ref: 'r3', status: 'failed', deployId: 'd8' } }, other: { ref: 'r9', status: 'done' } } };
  const got = ledgerDeploys(d, ledger);
  assert.deepEqual(got.map((x) => [x.id, x.ref, x.state]), [['old', 'r1', 'done'], ['d8', 'r3', 'failed']]);
  const contains = (n, o) => ['r1', 'r2', 'r3'].indexOf(n) >= ['r1', 'r2', 'r3'].indexOf(o);
  assert.equal(newerDeployedRef(d, got, contains).id, 'd8');
  assert.deepEqual(ledgerDeploys(d, {}), []);
});

test('bug-680c10a6: the containment repo falls back to ~/virtualpytest when DEPLOY_REPO_DIR is unset', () => {
  assert.equal(deployRepoDir({ DEPLOY_REPO_DIR: '/x' }), '/x');
  assert.equal(deployRepoDir({ HOME: '/nonexistent-home' }), '');
  assert.equal(deployRepoDir({}), '');
});

test('a start that errors but leaves the deploy running in the registry is finished as failed at once, nothing is run (2026-12-08)', async () => {
  const reg = fakeRegistry({ deploys: [dep('9', { scope: 'host' })] });
  const inner = reg.fn;
  reg.fn = async (args, o) => {
    if (args[1] === 'start') { await inner(args, o); reg.deploys[0].runner = 'manager:deploy'; return { code: 2, stdout: '', stderr: "UNAVAILABLE (internal error: Cannot read properties of null (reading 'type'))" }; }
    return inner(args, o);
  };
  const { runner, ran, alerts } = make(reg);
  await runner.tick();
  await until(() => reg.deploys[0].state === 'failed');
  assert.equal(ran.length, 0, 'update_core never ran');
  assert.match(reg.deploys[0].tail, /start failed after the registry marked it running/);
  assert.ok(alerts.some(([k]) => k === 'deploy:9:start-failed'));
});

test('a start refused while the deploy stays queued is left alone (no finish)', async () => {
  const reg = fakeRegistry({ deploys: [dep('8', { scope: 'host' })] });
  const inner = reg.fn;
  reg.fn = async (args, o) => (args[1] === 'start' ? { code: 2, stdout: '', stderr: 'UNAVAILABLE' } : inner(args, o));
  const { runner } = make(reg);
  await runner.tick();
  assert.equal(reg.deploys[0].state, 'queued');
  assert.ok(!reg.calls.some((c) => c.startsWith('deploy finish')));
});

test('leaseCheckHosts keeps only real host names: the Windows line "vpt-windows: *" plans no "*" host (2026-12-08)', () => {
  assert.deepEqual(leaseCheckHosts('=== Lease check (vpt-windows: *) ==='), []);
  assert.deepEqual(leaseCheckHosts('=== Lease check (node1-vpt: vpt-pi1 VPT-Unoq *) [skip-leased] ==='), ['vpt-pi1', 'vpt-unoq']);
});


test('adopts the registry-widened scope and hosts after a start and never re-finishes a request the registry folded', async () => {
  const reg = fakeRegistry({ deploys: [dep('1', { scope: 'frontend', ref: 'main' })] });
  const base = reg.fn;
  reg.fn = async (args, opts) => {
    const r = await base(args, opts);
    if (args[1] === 'start' && r.code === 0) reg.deploys[0].scope = 'server+frontend';   // the registry folded a server request into this run
    return r;
  };
  const { runner, ran } = make(reg);
  await runner.tick();
  await until(() => reg.deploys[0].state === 'done');
  assert.equal(ran[0].remoteCmd, 'VPT_LEASE_AGENT=manager:deploy VPT_DEPLOY_ID=1 bash update_core.sh main --server --frontend --skip-leased');
  assert.deepEqual(ran[0].flags, ['--server', '--frontend']);
  assert.equal(mergeable({ id: 'd', env: 'e', scope: 'full' }, { id: 'x', env: 'e', state: 'queued', ref: 'main', scope: 'frontend', coveredBy: 'd' }), false, 'a request folded by the registry is finished by the registry, not again by the runner');
});
