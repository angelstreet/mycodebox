// The alert row's four status tiles (owner 2026-11-29, mockup option A): public/status-tiles.js builders, and the wiring in app.js / index.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tileHeadHtml, needsModel, deployModel, deployRowsHtml, integrationModel, integrationRowsHtml, testingModel, testingRowsHtml, leaseModel, waitText, leaseRows, leaseRowsHtml, inProject, projectBarHtml, suggestionsModel as sgModel } from '../public/status-tiles.js';
import { nameDevices, shortResource } from '../public/platforms.js';

const pub = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

test('index.html holds the six tiles in order, app.js imports the builders, the service worker caches them', () => {
  const html = readFileSync(join(pub, 'index.html'), 'utf8');
  const ids = [...html.matchAll(/class="tile [a-z]+ idle" id="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['attention', 'suggBar', 'deployBanner', 'integBar', 'testBar', 'leaseBar']);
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
  assert.equal(m.line, '<b>s</b> · tests'); assert.equal(m.meta, '1 queued');
  // the session leads a row in bold, the branch sits under it; without a session the branch leads (owner 2026-11-30)
  assert.match(integrationRowsHtml(m.rows), /<b>s<\/b><span class="tbr">fix\/a<\/span>/);
  assert.match(integrationRowsHtml(m.rows), /<b>feat\/b<\/b><span>/);
  const rows = integrationRowsHtml(m.rows);
  assert.match(rows, /data-iv="i1"[\s\S]*mycodebox · tests<\/span><span class="tiid">i1</); assert.match(rows, /data-iv-all/);
  assert.match(rows, /mycodebox · #1<\/span><span class="tiid">i2</); assert.doesNotMatch(rows, /queued/, 'a row says #1, not "queued"');
  assert.equal(integrationModel([]).line, 'Lane empty');
  assert.equal(integrationModel([], { error: 'HTTP 500' }).line, 'Lane unavailable');
  assert.equal(integrationModel([{ id: 'x', state: 'returned', outcome: 'tests_red', reason: 'tests red' }]).line, 'Lane empty');
});

test('Integration: an open hold the owner must answer counts as "1 needs you", not an empty lane', () => {
  const sha = 'a'.repeat(40);
  const hold = {
    id: 'int-1a2462147d4a10006', repo: 'virtualpytest', branch: 'cloud-tv-cockpit-live-tv', target: 'main',
    state: 'returned', outcome: 'needs_approval', needsOwner: true, ownerApprovable: true, branchSha: sha,
    ownerEscalated: { at: '2026-12-05T12:45:00.000Z', mins: 30, sha },
    realert: { stop: 'expired to owner', at: '2026-12-05T12:45:00.000Z' },
    session: 'cloud-session', endedAt: '2026-12-05T12:45:00.000Z',
  };
  const m = integrationModel([hold]);
  assert.equal(m.idle, false);
  assert.equal(m.count, 1);
  assert.equal(m.line, '1 needs you');
  const rows = integrationRowsHtml(m.rows);
  assert.match(rows, /data-iv="int-1a2462147d4a10006"/);
  assert.match(rows, /cloud-tv-cockpit-live-tv/);
  assert.match(rows, /needs you/);
  const mgr = integrationModel([{ id: 'int-mgr', state: 'returned', outcome: 'needs_approval', ownerApprovable: true, branchSha: sha, branch: 'manager-hold', repo: 'virtualpytest' }]);
  assert.equal(mgr.idle, false);
  assert.equal(mgr.count, 1);
  assert.equal(mgr.line, '1 waiting for approval');
  const superseded = integrationModel([{ ...hold, ownerApprovable: false, needsOwner: false }]);
  assert.equal(superseded.line, 'Lane empty');
  const mixed = integrationModel([
    { id: 'i1', state: 'running', branch: 'fix/a', repo: 'mycodebox', live: { step: 'tests' }, session: 's' },
    hold,
  ]);
  assert.equal(mixed.count, 2);
  assert.equal(mixed.line, '<b>s</b> · tests');
  assert.equal(mixed.meta, '1 needs you');
  assert.match(readFileSync(join(pub, 'app.js'), 'utf8'), /get\('returned', 1\)/);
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

test('each integration and lease row says how long it has been queued or processing', () => {
  const now = Date.parse('2026-11-29T16:40:00Z');
  assert.equal(waitText(now - 30000, 'queued', now), '<1m queued');
  assert.equal(waitText(now - 65 * 60000, 'processing', now), '1h05 processing');
  assert.equal(waitText(null, 'queued', now), '');
  const m = integrationModel([
    { id: 'a', state: 'running', branch: 'feat/a', repo: 'r', step: 'deploy', createdAt: '2026-11-29T16:00:00Z', startedAt: '2026-11-29T16:37:50Z' },
    { id: 'b', state: 'queued', position: 2, branch: 'fix/b', repo: 'r', createdAt: '2026-11-29T16:28:00Z' },
  ], { now });
  assert.deepEqual(m.rows.map((r) => r.wait), ['2m processing', '12m']);
  assert.match(integrationRowsHtml(m.rows), /<b>fix\/b <i>12m<\/i><\/b>/);
  assert.notEqual(integrationModel([{ id: 'b', state: 'queued', branch: 'fix/b', createdAt: '2026-11-29T16:28:00Z' }], { now: now + 60000 }).key,
    integrationModel([{ id: 'b', state: 'queued', branch: 'fix/b', createdAt: '2026-11-29T16:28:00Z' }], { now }).key, 'the open list is redrawn as the minutes tick');
  // held leases carry sinceMs (central) or since in seconds (the registry client); a queued claim its ticket's creation
  const rows = leaseRows([{ env: 'e', resource: 'vpt-pi1/stb4', agent: 'codebox:a', purpose: '<run>', ttlLeftMin: 40, sinceMs: now - 7 * 60000 }, { env: 'e', resource: 'vpt-mf1', agent: 'codebox:b', since: (now - 3 * 60000) / 1000 }],
    [{ env: 'e', resources: ['vpt-pi3'], agent: 'codebox:c', createdMs: now - 4 * 60000 }], { now });
  assert.deepEqual(rows.map((r) => r.wait), ['7m processing', '3m processing', '4m queued']);
  const h = leaseRowsHtml(rows);
  assert.match(h, /<b>a <i>7m processing<\/i><\/b><span>vpt-pi1\/stb4 · &lt;run&gt;<\/span>/);
  assert.match(h, /lease ends in 40m/);
  assert.doesNotMatch(h, /<i>40m<\/i>/);
});

test('project filter: each list shows one project, counts what each choice would show, and never loses an item with no project', () => {
  assert.equal(inProject(['mycodebox'], ''), true); assert.equal(inProject(['mycodebox'], 'virtualpytest'), false);
  assert.equal(inProject([''], 'virtualpytest'), true, 'no known project: shown in every view');
  const bar = projectBarHtml([['virtualpytest'], ['mycodebox'], ['']], 'virtualpytest');
  assert.match(bar, /data-pf="" aria-pressed="false">All <i>3</);
  assert.match(bar, /data-pf="virtualpytest" aria-pressed="true">virtualpytest <i>2</);
  assert.match(bar, /data-pf="mycodebox" aria-pressed="false">mycodebox <i>2</);

  const lane = [{ id: 'a', state: 'running', branch: 'fix/a', repo: 'mycodebox', session: 'one' }, { id: 'b', state: 'queued', branch: 'fix/b', repo: 'virtualpytest', session: 'two', position: 1 }];
  const m = integrationModel(lane, { project: 'virtualpytest', name: (s) => s.toUpperCase() });
  assert.equal(m.count, 1); assert.equal(m.title, 'Integration · virtualpytest'); assert.match(m.line, /^<b>TWO<\/b>/); assert.deepEqual(m.rows.map((r) => r.id), ['b']);
  const none = integrationModel(lane.slice(0, 1), { project: 'virtualpytest' });
  assert.equal(none.count, 0); assert.equal(none.idle, false, 'the choice stays reachable'); assert.equal(none.line, 'Nothing for virtualpytest'); assert.equal(none.meta, '1 elsewhere');
  assert.notEqual(none.key, integrationModel(lane.slice(0, 1)).key);

  const projectFor = (s) => ({ vpt: 'virtualpytest', box: 'mycodebox' })[s] || '';
  const ny = needsModel({ waiting: [{ name: 'vpt', label: 'vpt' }, { name: 'box', label: 'box' }], mgrAsks: [{ session: 'box' }, { session: 'owner-direct' }], project: 'virtualpytest', projectFor });
  assert.deepEqual(ny.shownWaiting.map((w) => w.name), ['vpt']); assert.deepEqual(ny.shownMgr.map((q) => q.session), ['owner-direct']); assert.equal(ny.count, 2);
  const nyNone = needsModel({ waiting: [{ name: 'box', label: 'box' }], project: 'virtualpytest', projectFor });
  assert.equal(nyNone.idle, false); assert.equal(nyNone.line, 'Nothing for virtualpytest');

  const parked = [{ session: 'box', n: 1, text: 'a' }, { session: 'box', n: 2, text: 'b', also: [{ session: 'vpt', n: 1 }] }];
  const sg = sgModel(parked, { project: 'virtualpytest', projectFor });
  assert.deepEqual(sg.shown.map((i) => i.n), [2], 'a merged row counts for each of its sessions'); assert.equal(sg.count, 1);
  assert.equal(sgModel(parked.slice(0, 1), { project: 'virtualpytest', projectFor }).line, 'Nothing for virtualpytest');
});

test('suggestions: the project choice covers approvals not delivered too', () => {
  const parked = [{ session: 'demo-a', n: 1, text: 'one' }], undelivered = [{ session: 'mac:demo-b', n: 2, text: 'two' }];
  const projectFor = (s) => (s === 'demo-a' ? 'mycodebox' : 'virtualpytest');
  const at = (project) => sgModel(parked, { undelivered, project, projectFor });
  assert.deepEqual([at('').shown.length, at('').lost.length, at('').count, at('').meta], [1, 1, 1, '1 not delivered']);
  assert.deepEqual([at('mycodebox').shown.length, at('mycodebox').lost.length, at('mycodebox').meta], [1, 0, '']);
  assert.deepEqual([at('virtualpytest').shown.length, at('virtualpytest').lost.length, at('virtualpytest').count], [0, 1, 1]);
  assert.match(at('virtualpytest').line, /mac:demo-b/);
});

test('Testing: a tester at work leads with the session it tests; stopped and waiting ones are listed after, per project', () => {
  const now = Date.parse('2026-11-30T12:30:00Z');
  const data = {
    testers: [{ tester: 'tester-aa', developer: 'dev-<one>', repo: 'mycodebox', request: 'int-1', since: '2026-11-30T12:00:00Z', state: 'done' },
      { tester: 'tester-bb', developer: 'dev-two', repo: 'virtualpytest', request: 'int-2', since: '2026-11-30T12:18:00Z', state: 'working' }],
    waiting: [{ developer: 'dev-three', repo: 'mycodebox', request: 'int-3', since: '2026-11-30T12:29:00Z' }],
  };
  const m = testingModel(data, { now });
  assert.equal(m.count, 3);
  assert.equal(m.line, '<b>dev-two</b> · testing');
  assert.equal(m.meta, '1 testing now');
  assert.deepEqual(m.rows.map((r) => r.phase), ['testing', 'no verdict yet', 'waiting to start']);
  assert.equal(m.rows[0].wait, '12m testing');
  const html = testingRowsHtml(m.rows);
  assert.match(html, /data-ts="tester-bb"/);
  assert.match(html, /dev-&lt;one&gt;/);
  assert.equal((html.match(/data-ts=/g) || []).length, 2);   // nothing to open for a tester not started yet
  const starting = testingModel({ testers: [{ ...data.testers[0], state: 'starting' }] }, { now });
  assert.doesNotMatch(testingRowsHtml(starting.rows), /data-ts|<svg/);   // no session to open yet
  const one = testingModel(data, { now, project: 'virtualpytest' });
  assert.deepEqual([one.count, one.title], [1, 'Testing · virtualpytest']);
  assert.notEqual(testingModel({ ...data, testers: [{ ...data.testers[0], state: 'working' }] }, { now }).key, m.key);
  assert.equal(testingModel({ testers: [], waiting: [] }).idle, true);
  assert.equal(testingModel({}, { error: 'HTTP 500' }).line, 'Testers unavailable');
});

test('the boxes write a device id found in free text as the device\'s name (owner 2026-12-01)', () => {
  const names = { 'vpt-zz1/device6': 'Zz Phone', 'vpt-zz1/device60': 'Zz Tablet', 'host-zz-2/device1': 'Zz (TV)' };
  const named = (t) => nameDevices(t, names);
  assert.equal(named('run (Zz Phone) vpt-zz1/device6'), 'run zz1/Zz Phone');
  assert.equal(named('zz1/device6, vpt-zz1/device60 and zz-2/device1.'), 'zz1/Zz Phone, zz1/Zz Tablet and zz-2/Zz (TV).');
  assert.equal(named('vpt-zz9/device6 feat/device6 xzz1/device6'), 'vpt-zz9/device6 feat/device6 xzz1/device6');
  assert.equal(nameDevices('vpt-zz1/device6', undefined), 'vpt-zz1/device6');
  const lease = { env: 'e', resource: 'vpt-zz1/device6', deviceName: 'Zz Phone', holder: 'hourly vpt-zz1/device6', agent: 'deployment:hourly vpt-zz1/device6', purpose: 'scheduled hourly vpt-zz1/device6' };
  const [row] = leaseRows([lease], [], { short: shortResource, named });
  assert.equal(row.resource, 'vpt-zz1/device6');   // the identity a click opens
  for (const k of ['name', 'who', 'title']) assert.doesNotMatch(row[k], /device6/);
  assert.equal(row.who, 'zz1/Zz Phone · scheduled hourly zz1/Zz Phone');
  const dep = deployModel([{ id: 'd', state: 'queued', env: 'e', scope: 'host', ref: 'main', agent: 'm:s', purpose: 'for vpt-zz1/device6', blocking: [{ agent: 'x:run vpt-zz1/device6' }] }], { named });
  assert.equal(dep.rows[0].who, 's · for zz1/Zz Phone');
  assert.deepEqual(dep.rows[0].blocking, ['run zz1/Zz Phone']);
});
