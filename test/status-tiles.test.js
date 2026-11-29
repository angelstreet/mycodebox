// The alert row's four status tiles (owner 2026-11-29, mockup option A): public/status-tiles.js builders, and the wiring in app.js / index.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tileHeadHtml, needsModel, needsRowsHtml, deployModel, deployRowsHtml, integrationModel, integrationRowsHtml, leaseModel } from '../public/status-tiles.js';

const pub = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

test('index.html holds the five tiles in order, app.js imports the builders, the service worker caches them', () => {
  const html = readFileSync(join(pub, 'index.html'), 'utf8');
  const ids = [...html.matchAll(/class="tile [a-z]+ idle" id="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['attention', 'suggBar', 'deployBanner', 'integBar', 'leaseBar']);
  assert.match(readFileSync(join(pub, 'app.js'), 'utf8'), /from '\/status-tiles\.js'/);
  assert.match(readFileSync(join(pub, 'sw.js'), 'utf8'), /'\/status-tiles\.js'/);
});

test('tile head: count, name, one line; an idle tile is a disabled button without a chevron', () => {
  const h = tileHeadHtml({ count: 3, title: 'Leases', line: '<b>mf1</b>' });
  assert.match(h, /<span class="tn">3<\/span>/); assert.match(h, /<span class="tk">Leases<\/span>/); assert.match(h, /<b>mf1<\/b>/);
  assert.match(tileHeadHtml({ count: 1, title: 'Deploying', line: 'x', meta: '47s' }), /<span class="tk">Deploying <span class="tm">· 47s<\/span><\/span>/);
  assert.match(h, /aria-expanded="false"/); assert.doesNotMatch(h, /disabled/);
  const idle = tileHeadHtml({ count: 0, title: 'Integration', line: 'Lane empty', idle: true });
  assert.match(idle, /disabled/); assert.match(idle, /<span class="tn">0<\/span>/);
});

test('Needs you: manager first, then sessions; suggestions are not in it', () => {
  const m = needsModel({ waiting: [{ name: 's1', label: 'ui-audit', sub: '' }], mgrAsks: [{}, {}], parked: [{}, {}, {}] });
  assert.equal(m.count, 3);
  assert.equal(m.line, '<b>manager</b> · 2 questions'); assert.equal(m.meta, '+1 more');
  assert.deepEqual(m.items.map((i) => i.kind), ['mgr', 'session']);   // the suggestions have their own tile
  const rows = needsRowsHtml(m.items);
  assert.match(rows, /data-mgr="1"/); assert.match(rows, /data-session="s1"/); assert.doesNotMatch(rows, /data-parked/); assert.match(rows, /data-needs/);
  const only = needsModel({ parked: [{}] });
  assert.equal(only.count, 0); assert.equal(only.idle, true);
  const none = needsModel({});
  assert.equal(none.idle, true); assert.equal(none.line, 'Nothing to answer');
  assert.match(needsModel({ waiting: [{ name: 'x', label: '<x>' }] }).line, /&lt;x&gt;/);
});

test('Deploying: the running one leads with its time, the rest is one "n queued"; nothing active = idle', () => {
  const deploys = [
    { id: 'd2', state: 'queued', env: 'node1-vpt', scope: 'host', ref: 'abc', created: 2 },
    { id: 'd1', state: 'running', env: 'node1-vpt', scope: 'host', ref: '04e9f44aaaaaaaa', created: 1, agent: 'codebox:lane' },
    { id: 'd0', state: 'done', env: 'x', scope: 'host' },
  ];
  const m = deployModel(deploys, { now: 50000, since: (id) => (id === 'd1' ? 3000 : null), dur: (s) => `${Math.round(s)}s` });
  assert.equal(m.count, 2); assert.equal(m.title, 'Deploying'); assert.equal(m.spin, true);
  assert.equal(m.line, '<b>node1-vpt</b> host'); assert.equal(m.meta, '<i data-since="3000">47s</i> · 1 queued');
  assert.match(deployRowsHtml(m.rows), /data-dep-open="d1"[\s\S]*running · lane/);
  const ask = deployModel([{ id: 'a', state: 'awaiting-approval', env: 'e', scope: 'server' }]);
  assert.equal(ask.title, 'Deploy needs approval'); assert.equal(ask.wait, true);
  assert.deepEqual([deployModel([]).idle, deployModel([]).line], [true, 'Nothing running']);
});

test('Integration: the running request and its step lead, queued ones are counted on the name line', () => {
  const m = integrationModel([
    { id: 'i2', state: 'queued', branch: 'feat/b', repo: 'mycodebox', position: 1 },
    { id: 'i1', state: 'running', branch: 'fix/a', repo: 'mycodebox', live: { step: 'tests' }, session: 's' },
  ]);
  assert.equal(m.count, 2);
  assert.equal(m.line, '<b>fix/a</b> · tests'); assert.equal(m.meta, '1 queued');
  const rows = integrationRowsHtml(m.rows);
  assert.match(rows, /data-iv="i1"[\s\S]*mycodebox · tests · s/); assert.match(rows, /data-iv-all/);
  assert.equal(integrationModel([]).line, 'Lane empty');
  assert.equal(integrationModel([], { error: 'HTTP 500' }).line, 'Lane unavailable');
});

test('Leases: count and hosts; a lease in the way of a deploy says so', () => {
  assert.deepEqual(leaseModel([{}, {}], { summary: 'mf1 · pi1' }), { count: 2, line: 'mf1 · pi1', idle: false, blocks: false });
  assert.match(leaseModel([{}], { summary: 'pi1', blocks: true }).line, /blocks a deploy/);
  assert.equal(leaseModel([]).line, 'All hosts free');
  assert.equal(leaseModel([], { error: 'down' }).line, 'Registry unavailable');
});

test('Suggestions: its own tile, the first one on the line, idle when none', async () => {
  const { suggestionsModel } = await import('../public/status-tiles.js');
  const m = suggestionsModel([{ session: 'zz-a', n: 1, text: 'Show <it> once' }, { session: 'zz-a', n: 2, text: 'x' }, { session: 'zz-b', n: 1, text: 'y' }], { name: (s) => s.toUpperCase() });
  assert.equal(m.count, 3); assert.equal(m.idle, false);
  assert.equal(m.line, '<b>ZZ-A</b> · Show &lt;it&gt; once'); assert.equal(m.meta, '2 sessions');
  assert.equal(suggestionsModel([{ session: 'a', n: 1, text: 't' }]).meta, '');
  const none = suggestionsModel([]);
  assert.equal(none.idle, true); assert.equal(none.count, 0);
});
