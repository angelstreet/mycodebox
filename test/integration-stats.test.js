// Integration time statistics (owner 2026-11-29): pure numbers and the view block, then the route through the real lane routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { integrationStats, summarize, statsHtml } from '../public/integration-stats.js';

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

test('statsHtml: one table per window, the repo once with its count, minutes and hours; nothing when no stats', () => {
  const html = statsHtml(integrationStats([req('<x>', 'merged', 100, 30, 10)], { now: NOW }));
  assert.match(html, /integration time/);
  assert.match(html, /last 24 h/); assert.match(html, /last 7 days/);
  assert.match(html, /&lt;x&gt;<br><span class="dim">1 done, 100% merged<\/span>/);
  assert.match(html, /<td>total<\/td><td>1h30<\/td>/);
  assert.match(html, /<td>queue wait<\/td><td>1h10<\/td>/);
  assert.equal(statsHtml(null), '');
  assert.match(statsHtml(integrationStats([], { now: NOW })), /no integration ended in this window/);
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
  const real = createIntegrationLane({ stateDir: tmp('int-stats-lane-'), config: { repos: {} }, notify: () => {} });
  assert.deepEqual(real.records(), []);
});
