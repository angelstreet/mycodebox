// Integration time statistics (owner 2026-11-29): pure numbers and the view block, then the route through the real lane routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { integrationStats, summarize, statsHtml, bottleneck } from '../public/integration-stats.js';

const NOW = Date.parse('2026-11-29T16:00:00Z');
const at = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
// created c min ago, started s min ago, ended e min ago
const req = (repo, state, c, s, e) => ({ repo, state, createdAt: at(c), startedAt: s == null ? undefined : at(s), endedAt: e == null ? undefined : at(e) });

test('summarize: min, nearest-rank median and 90%, average, max; empty is null', () => {
  assert.deepEqual(summarize([1, 2, 3, 4, 10]), { n: 5, min: 1, median: 3, avg: 4, p90: 10, max: 10 });
  assert.deepEqual(summarize([5]), { n: 1, min: 5, median: 5, avg: 5, p90: 5, max: 5 });
  assert.equal(summarize([]), null);
  assert.equal(summarize([NaN, -1]), null);
});

test('integrationStats: per repo and window, by end time; cancelled and unfinished requests left out', () => {
  const s = integrationStats([
    req('a', 'merged', 30, 20, 10),          // queue 10, work 10, total 20
    req('a', 'returned', 60, 58, 50),        // queue 2, work 8, total 10
    req('a', 'deployed', 3 * 1440, 3 * 1440 - 1, 3 * 1440 - 5),   // only in the 7-day window
    req('a', 'cancelled', 40, null, 39),
    req('a', 'running', 5, 4, null),
    req('b', 'merged', 9 * 1440, 9 * 1440, 8 * 1440),             // outside both
  ], { now: NOW });
  const [d1, d7] = s.windows;
  assert.equal(d1.days, 1); assert.equal(d7.days, 7);
  assert.deepEqual(d1.repos.map((g) => [g.repo, g.n, g.merged]), [['a', 2, 1]]);
  assert.deepEqual(d1.repos[0].total, { n: 2, min: 10, median: 10, avg: 15, p90: 20, max: 20 });
  assert.deepEqual(d1.repos[0].queue, { n: 2, min: 2, median: 2, avg: 6, p90: 10, max: 10 });
  assert.deepEqual(d7.repos.map((g) => [g.repo, g.n, g.merged]), [['a', 3, 2]]);
});

test('statsHtml: one table for both windows, wait and work side by side; nothing when no stats', () => {
  const html = statsHtml(integrationStats([req('<x>', 'merged', 100, 30, 10)], { now: NOW }));
  assert.match(html, /integration time/);
  assert.equal((html.match(/<table/g) || []).length, 1);
  assert.match(html, /&lt;x&gt;<br><span class="dim">1 done, 100% merged<\/span>/);
  assert.match(html, /<td>1h10 \/ 1h10<\/td><td>20m \/ 20m<\/td><td>1h30<\/td>/);
  assert.equal(statsHtml(null), '');
  assert.match(statsHtml(integrationStats([], { now: NOW })), /no integration ended in these windows/);
});

test('statsHtml: the folded line names the bottleneck, or says ok', () => {
  const slow = statsHtml(integrationStats([req('a', 'merged', 100, 30, 10)], { now: NOW }));
  assert.match(slow, /24h queue-bound a 70m/);
  const fast = statsHtml(integrationStats([req('a', 'merged', 1, 0.5, 0.1)], { now: NOW }));
  assert.match(fast, /24h ok/);
  assert.deepEqual(bottleneck({ repos: [{ repo: 'a', queue: { avg: 0.2 }, work: { avg: 3 } }] }), { repo: 'a', kind: 'work', q: 0.2, k: 3, t: 3 });
  assert.equal(bottleneck({ repos: [{ repo: 'a', queue: { avg: 0.2 }, work: { avg: 0.3 } }] }), null);
});

test('statsHtml: one fold, open unless the caller remembers it folded', () => {
  const s = integrationStats([req('a', 'merged', 30, 20, 10)], { now: NOW });
  assert.match(statsHtml(s), /<details class="lv-env is-stats iv-fold" data-iv-fold="stats" open>/);
  assert.match(statsHtml(s, { collapsed: new Set(['stats']) }), /data-iv-fold="stats">/);
});

test('GET /api/integration/stats: through the lane routes; the real lane exposes its records', async () => {
  const { createIntegrationRoutes } = await import('../integration-routes.js');
  const { createIntegrationLane } = await import('../integration-lane.js');
  const { tmp } = await import('./helpers-tmp.js');
  const recent = new Date(Date.now() - 5 * 60000).toISOString(), older = new Date(Date.now() - 25 * 60000).toISOString();
  const lane = { list: () => [], get: () => null, repoKeys: () => [], records: () => [{ repo: 'r', state: 'merged', createdAt: older, startedAt: older, endedAt: recent }] };
  const routes = createIntegrationRoutes({ lane, stateDir: tmp('int-stats-'), isLoopback: () => true, reporterOk: () => true });
  let out = null, code = 0;
  const res = { writeHead(c) { code = c; }, setHeader() {}, end(b) { out = JSON.parse(b || 'null'); } };
  await routes.handle({ method: 'GET', url: '/api/integration/stats', headers: { 'x-ghosty-reporter-token': 'x' }, socket: { remoteAddress: '127.0.0.1' }, on() {} }, res, new URL('http://x/api/integration/stats'));
  assert.equal(code, 200); assert.equal(out.ok, true);
  assert.deepEqual(out.windows.map((w) => [w.days, w.repos[0].repo, w.repos[0].total.median]), [[1, 'r', 20], [7, 'r', 20]]);
  // the dashboard's own fetch (no reporter token, same-origin signal) may read it too; it answered "bad token" live (2026-11-29)
  code = 0; out = null;
  await routes.handle({ method: 'GET', url: '/api/integration/stats', headers: { 'sec-fetch-site': 'same-origin' }, socket: { remoteAddress: '100.64.0.9' }, on() {} }, res, new URL('http://x/api/integration/stats'));
  assert.equal(code, 200); assert.equal(out.ok, true);
  code = 0;
  await routes.handle({ method: 'GET', url: '/api/integration/stats', headers: { 'sec-fetch-site': 'cross-site' }, socket: { remoteAddress: '100.64.0.9' }, on() {} }, res, new URL('http://x/api/integration/stats'));
  assert.equal(code, 403);
  const real = createIntegrationLane({ stateDir: tmp('int-stats-lane-'), config: { repos: {} }, notify: () => {} });
  assert.deepEqual(real.records(), []);
});

// ----- readable view (owner 2026-11-29: "if I select a particular integration I am not able to understand what it is doing") -----
test('storyOf: one plain sentence per state, no id or hash', async () => {
  const { storyOf } = await import('../public/integration-view.js');
  const base = { id: 'int-1', repo: 'r', branch: 'fix/a', target: 'main', session: 'sess-a', createdAt: at(30), startedAt: at(20) };
  const steps = [{ name: 'fetch', startedAt: at(20), endedAt: at(19), ok: true }, { name: 'test', startedAt: at(19), endedAt: at(12), ok: false }];
  const s = (o) => storyOf({ ...base, ...o }, NOW);
  assert.match(s({ state: 'queued', position: 2, deployScope: 'frontend', startedAt: null }), /^A change from the session sess-a, waiting in line \(number 2\)\. .*deployed to the web pages\.$/);
  assert.match(s({ state: 'running', step: 'test', steps }), /being checked now: run the tests \(step 2\)\. Started 20m ago after 10m in line\./);
  assert.match(s({ state: 'deployed', deployScope: 'server', endedAt: at(5) }), /^Done: merged into main and live on the server 5m ago\. It took 25m \(10m waiting in line, 15m of checks\)\.$/);
  assert.match(s({ state: 'merged', endedAt: at(5) }), /merged into main 5m ago; nothing to deploy\./);
  assert.match(s({ state: 'returned', steps, reason: 'tests red (exit 1): 1 failing\nmore', endedAt: at(12) }), /^Sent back to sess-a, nothing merged: it failed at "run the tests"\. The session fixes it and asks again\.$/);
  assert.match(s({ state: 'returned', ownerApprovable: true, reason: 'held' }), /waits for your approval before it can merge\./);
  for (const st of ['queued', 'running', 'deployed', 'returned', 'cancelled', 'merged_ci_red', 'deploy_failed']) assert.doesNotMatch(s({ state: st, sha: 'abcdef1234567890' }), /int-1|abcdef/);
});

test('focus: the picked request alone, with its steps in plain words; rows open it; an unknown id shows the list', async () => {
  const { viewHtml, stepsHtml, storyOf } = await import('../public/integration-view.js');
  const run = { id: 'int-2', repo: 'r', branch: 'feat/b', state: 'running', session: 's', createdAt: at(10), startedAt: at(8),
    steps: [{ name: 'merge', startedAt: at(8), endedAt: at(7), ok: true }, { name: 'test', startedAt: at(7) }], live: { tail: 'line <1>' } };
  const done = { id: 'int-3', repo: 'r', branch: 'fix/c', state: 'merged', createdAt: at(50), startedAt: at(40), endedAt: at(30), steps: [] };
  const data = { ok: true, requests: [run, done] };
  const all = viewHtml(data, { now: NOW });
  assert.match(all, /data-iv-focus="int-2"/); assert.match(all, /data-iv-focus="int-3"/);
  assert.match(all, /class="lv-c iv-story">A change from the session s, being checked now: run the tests/);
  const one = viewHtml(data, { now: NOW, focus: 'int-2' });
  assert.doesNotMatch(one, /fix\/c/);
  assert.match(one, /data-iv-focus="">.* all requests/);
  assert.match(one, /<li class="is-ok">.*merge it with main<\/span><span class="dim">1m<\/span><\/li><li class="is-now">.*run the tests<\/span><span class="dim">running 7m<\/span>/);
  assert.match(one, /line &lt;1&gt;/);
  assert.match(viewHtml(data, { now: NOW, focus: 'int-404' }), /fix\/c/);
  assert.match(stepsHtml({ state: 'queued' }), /waits in line/);
  // a restarted request: only its last try, and how many came before; the picked view says why it stopped
  const retried = { ...done, state: 'returned', reason: 'tests red\nmore', steps: [{ name: 'fetch', startedAt: at(40), endedAt: at(39), ok: true }, { name: 'push', startedAt: at(39) },
    { name: 'fetch', startedAt: at(35), endedAt: at(34), ok: true }, { name: 'test', startedAt: at(34), endedAt: at(31), ok: false }] };
  const h = stepsHtml(retried, NOW);
  const [cur, old] = h.split('<details');
  assert.equal((cur.match(/<li /g) || []).length, 2); assert.doesNotMatch(cur, /publish it on main/);
  assert.match(old, /restarted once .*publish it on main<\/span><span class="dim">stopped/);
  // the lane's own second "get the branch" right after a finished one is the same try
  const twice = stepsHtml({ state: 'merged', steps: [{ name: 'fetch', startedAt: at(9), endedAt: at(8) }, { name: 'fetch', startedAt: at(8), endedAt: at(7) }, { name: 'test', startedAt: at(7), endedAt: at(6) }] }, NOW);
  assert.doesNotMatch(twice, /restarted/); assert.equal((twice.match(/<li /g) || []).length, 3);
  assert.match(viewHtml({ ok: true, requests: [retried] }, { now: NOW, focus: 'int-3' }), /class="iv-why lv-over">.* tests red<\/p>/);
  assert.match(storyOf({ ...done, state: 'deployed', env: 'live' }, NOW), /live on the dashboard/);
  // elapsed total in the Checks header: counts up while running, shows total once done
  const { totalElapsed } = await import('../public/integration-view.js');
  assert.equal(totalElapsed(run, NOW), '10m');
  assert.match(viewHtml(data, { now: NOW, focus: 'int-2' }), /Checks<\/h4><span class="dim iv-total">total 10m<\/span>/);
  assert.match(viewHtml({ ok: true, requests: [done] }, { now: NOW, focus: 'int-3' }), /Checks<\/h4><span class="dim iv-total">total 20m<\/span>/);
});
