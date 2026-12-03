// "Has the running dashboard loaded the merged code?" in the result message and `integrate status` (dashboard-load.js): a real
// self-deploy lane over throwaway git repos, read once by a dashboard still on the old commit and once by one on the new one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createIntegrationLane } from '../integration-lane.js';
import { createIntegrationRoutes } from '../integration-routes.js';
import { createIntegrationNotify, integrationText } from '../integration-notify.js';
import { createDashboardLoad, dashboardText } from '../dashboard-load.js';
import { isLoopback } from '../reporter.js';
import { makeWorld } from './helpers-lane.js';
import { git } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const BASE = { 'server.js': 'export const up = 1;\n', 'VERSION.txt': '1\n', 'package.json': '{"type":"module"}\n' };
const contains = async (dir, newer, older) => { try { execFileSync('git', ['-C', dir, 'merge-base', '--is-ancestor', older, newer], { stdio: 'ignore' }); return true; } catch (e) { return e.status === 1 ? false : null; } };

async function deployed() {
  const w = makeWorld({ name: 'self-repo', base: BASE });
  const live = join(w.root, 'live');
  git(w.root, 'clone', '-q', w.remote, live);
  const prev = git(live, 'rev-parse', 'HEAD').trim();
  w.branch('feat', { 'new.js': 'x\n' });
  const stateDir = tmp('dash-load-');
  const lane = createIntegrationLane({ stateDir, config: { repos: { me: w.cfg({ deploy: { kind: 'self', liveCheckout: live, restartWaitMin: 0 } }) } },
    notify: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), health: async () => true, restart: async () => ({ ok: true }) }).start();
  const r = await lane.wait(lane.enqueue({ repo: 'me', branch: 'feat', session: 's1' }).id, 120000);
  assert.equal(r.state, 'deployed', JSON.stringify(r));
  const on = (running, over = {}) => createDashboardLoad({ liveCheckoutOf: (k) => lane.liveCheckoutOf(k), running: () => running, startedAt: Date.parse('2026-11-29T16:25:08Z'), contains, ...over });
  return { w, lane, stateDir, r, prev, next: git(live, 'rev-parse', 'HEAD').trim(), on };
}

async function status(lane, stateDir, dashboardLoad, id) {
  const routes = createIntegrationRoutes({ lane, stateDir, isLoopback, reporterOk: () => true, dashboardLoad });
  const server = http.createServer((req, res) => { routes.handle(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers: { 'x-ghosty-reporter-token': 't' } })).text();
  try { return { kv: await get(`/api/integration/requests/${id}?format=kv`), json: JSON.parse(await get(`/api/integration/requests/${id}`)), wait: await get(`/api/integration/requests/${id}/wait?timeout=0&format=kv`) }; } finally { server.close(); }
}

test('not loaded: a dashboard still on the old commit is named so in integrate status, wait and the result message', async () => {
  const d = await deployed();
  const load = d.on(d.prev);
  const says = new RegExp(`Running dashboard: has NOT loaded the merged code ${d.r.sha.slice(0, 12)} \\(runs ${d.prev.slice(0, 12)}, started 16:25:08 UTC; restart pending, do not check it live yet\\)\\. Read again: integrate status ${d.r.id}\\.`);
  const s = await status(d.lane, d.stateDir, load, d.r.id);
  assert.match(s.kv, /^dashboardLoaded=no$/m);
  assert.match(s.kv.split('\n').find((l) => l.startsWith('text=')), says, 'the line the CLI prints');
  assert.match(s.wait, says); assert.equal(s.json.dashboardLoaded, 'no');
  const sent = [], events = [];
  await createIntegrationNotify({ dashboardLoad: load, status: () => ({ state: 'done' }), canSend: () => true, send: async (name, text) => sent.push(text), managerEvent: async (e) => events.push(e) })(d.lane.get(d.r.id));
  assert.equal(sent.length, 1); assert.match(sent[0], says);
  assert.doesNotMatch(sent[0], /Not live until the restart/, 'one statement, not two');
});

test('loaded: a dashboard on the merged commit (or a later one) is named so, even with no recorded live time', async () => {
  const d = await deployed();
  const s = await status(d.lane, d.stateDir, d.on(d.next), d.r.id);
  assert.match(s.kv, /^dashboardLoaded=yes$/m);
  assert.match(s.kv, new RegExp(`Running dashboard: has loaded the merged code \\(runs ${d.next.slice(0, 12)}, started 16:25:08 UTC\\)\\.`));
  assert.doesNotMatch(s.kv, /NOT loaded|Not live until/);
  assert.equal(d.lane.get(d.r.id).times.liveAt, undefined);
  d.w.branch('later', { 'later.js': 'y\n' });
  const r2 = await d.lane.wait(d.lane.enqueue({ repo: 'me', branch: 'later' }).id, 120000);
  assert.equal((await d.on(r2.sha)(d.lane.get(d.r.id))).loaded, true);
  assert.equal((await d.on(d.next)(d.lane.get(r2.id))).loaded, false);
});

test('unknown is said as unknown; another repo and an unmerged request get no statement', async () => {
  const d = await deployed();
  for (const load of [d.on(null), d.on(d.prev, { contains: async () => { throw new Error('git gone'); } })]) {
    const x = await load(d.lane.get(d.r.id));
    assert.equal(x.loaded, null); assert.match(x.text, /unknown whether it has loaded/);
    assert.ok(integrationText({ ...d.lane.get(d.r.id), dashboard: x }).includes(x.text));
  }
  const load = d.on(d.next);
  assert.equal(await load({ ...d.lane.get(d.r.id), repo: 'other' }), null);
  assert.equal(await load({ ...d.lane.get(d.r.id), state: 'returned' }), null);
  assert.equal(await load({ ...d.lane.get(d.r.id), state: 'queued', sha: null }), null);
  // a merge with no self-deploy record still says it, on the first line of the text
  const x = await d.on(d.prev)({ id: 'int-1', repo: 'me', state: 'merged_ci_red', sha: d.next });
  assert.ok(integrationText({ id: 'int-1', state: 'merged_ci_red', sha: d.next, dashboard: x }).split('\n')[0].endsWith(x.text));
  assert.match(dashboardText({ id: 'int-1', loaded: false, running: d.prev, sha: d.next, restart: 'skipped' }), /docs only, no restart\)\.$/);
});

test('a main-red return restated as stopped is told again; the same notice twice is not', async () => {
  const sent = [];
  const notify = createIntegrationNotify({ status: () => ({ state: 'done' }), canSend: () => true, send: async (n, text) => sent.push(text) });
  const r = { id: 'int-red', repo: 'r', branch: 'feat/x', target: 'main', session: 'w1', state: 'returned', outcome: 'main_red', reason: 'main is red' };
  await notify(r, {});
  assert.equal((await notify(r, {})).dup, true);
  await notify({ ...r, outcome: 'main_red_stopped', reason: 'main stayed red for 24 h' }, {});
  assert.equal(sent.length, 2);
  assert.match(sent[1], /stayed red/);
});

// tester-47aedd67a4: a lane notice parked in the send queue (draft, permission prompt) was typed later with its old "has NOT loaded" sentence
test('a lane notice parked in the send queue is typed with the dashboard sentence read at delivery', async () => {
  const { createSendQueue } = await import('../send-queue.js');
  const { createFreshDashboardText } = await import('../dashboard-load.js');
  const { tmp } = await import('./helpers-tmp.js');
  let loaded = false;
  const fresh = createFreshDashboardText({ request: (id) => (id === 'int-1a22e0a78a9de' ? { id } : null),
    dashboardLoad: async (r) => ({ text: dashboardText({ id: r.id, loaded, running: loaded ? 'b'.repeat(40) : 'c'.repeat(40), sha: 'a'.repeat(40), restart: 'scheduled' }) }) });
  const old = `Integration int-1a22e0a78a9de: merged. ${dashboardText({ id: 'int-1a22e0a78a9de', loaded: false, running: 'c'.repeat(40), sha: 'a'.repeat(40), restart: 'scheduled' })} Rollback: x.`;
  const q = createSendQueue({ file: join(tmp('dash-queue-'), 'q.json') });
  q.enqueue({ session: 's', keys: old, by: 'integration' });
  let held = true; const sent = [];
  const tick = () => q.tick({ status: () => ({ state: 'idle', stall: null }), hasDraft: async () => held, deliver: async (s, e) => sent.push(await fresh(e.keys)) });
  await tick(); assert.equal(sent.length, 0, 'parked while the prompt is open');
  loaded = true; held = false; await tick();   // the restart ran meanwhile, then the prompt went
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^Integration int-1a22e0a78a9de: merged\. Running dashboard: has loaded the merged code \(runs bbbbbbbbbbbb\)\. Rollback: x\.$/);
  assert.equal(await fresh('plain note'), 'plain note');
  assert.equal(await fresh('Running dashboard: has loaded the merged code (runs x). int-ffffffff'), 'Running dashboard: has loaded the merged code (runs x). int-ffffffff', 'unknown request: as is');
});

test('server.js reads the dashboard sentence again on both late paths', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(src, /refresh: \(e\) => freshDashboardText\(e\.text/);
  assert.match(src, /deliver: \(s, e\) => withSessionGate\(s, async \(\) => \{/);
  assert.match(src, /guardedSend\(s, \{[^\n]*await freshDashboardText\(e\.keys\)/);
});
