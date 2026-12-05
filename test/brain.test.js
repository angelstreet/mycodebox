import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makeTmp } from '../scripts/tmp-mark.js';
import { fileURLToPath } from 'node:url';
import { buildBrain, mergeSessions, parseAreas, parseRoutines, importsOf, coveredBy, classify, shortLabel } from '../brain.js';
import { indexMap, mapMatrixHtml, chainSvg, relationsHtml, areaColor, bucketOf, esc } from '../public/map-view.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// A tiny repository, shaped like ours: a signpost with one ownership table, a timer that runs a service
// that runs a script, a plugin (a skill), a module, a test and a doc that names the module.
function fixture() {
  const dir = makeTmp('brain-');
  const put = (rel, text = '') => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
  put('docs/MAP.md', [
    '# Repository map',
    '## Code ownership map',
    '',
    '| Concern | Entry points | Tests |',
    '|---|---|---|',
    '| HTTP routes | `server.js` | `test/server.test.js` |',
    '| Operations | `scripts/` | |',
    '',
    '## Persistent data',
    '',
    '| Location | Contents | Handling |',
    '|---|---|---|',
    '| `$GHOSTY_STATE_DIR` | state | private |',
  ].join('\n'));
  put('systemd/ghosty-daily-checks.timer', '[Timer]\nOnCalendar=*-*-* 07:00:00 Europe/Zurich\n');
  put('systemd/ghosty-daily-checks.service', '[Service]\nExecStart=/usr/local/bin/node /home/<user>/ghosty-sessions/scripts/daily-checks.js\n');
  put('scripts/daily-checks.js', "import { readFileSync } from 'node:fs';\nimport { report } from './report.js';\n");
  put('scripts/report.js', 'export const report = () => 1;\n');
  put('server.js', "import { buildBrain } from './brain.js';\nimport { report } from './scripts/report.js';\n");
  put('brain.js', 'export const buildBrain = () => ({});\n');
  put('test/server.test.js', "import { buildBrain } from '../brain.js';\n");
  put('docs/REFERENCE.md', 'The server routes live in `server.js` and the map is `brain.js`.\n');
  put('claude-plugin/ghosty-reporter/plugin.json', '{}\n');
  put('claude-plugin/ghosty-reporter/hooks/report.ts', 'export const report = 1;\n');
  return dir;
}

test('classify: kinds by where the file lives, systemd plumbing is not a routine', () => {
  assert.equal(classify('systemd/ghosty-daily-checks.timer'), 'routine');
  assert.equal(classify('systemd/ghosty-daily-checks.service'), 'routine');
  assert.equal(classify('systemd/codebox.slice'), null);
  assert.equal(classify('scripts/daily-checks.js'), 'script');
  assert.equal(classify('public/app.js'), 'view');
  assert.equal(classify('test/x.test.js'), 'test');
  assert.equal(classify('docs/MAP.md'), 'doc');
  assert.equal(classify('orchestration/goal-loop.js'), 'module');
});

test('areas come from the ownership table only: the other tables in MAP.md are not areas', () => {
  const dir = fixture();
  try {
    const { areas, areaOf } = parseAreas(readFileSync(join(dir, 'docs/MAP.md'), 'utf8'), ['server.js', 'scripts/daily-checks.js', 'docs/REFERENCE.md']);
    const names = areas.map((a) => a.name);
    assert.deepEqual(names, ['HTTP routes', 'Operations']);
    assert.equal(areaOf.get('server.js'), 'HTTP routes');
    assert.equal(areaOf.get('scripts/daily-checks.js'), 'Operations');
    assert.equal(areaOf.get('docs/REFERENCE.md'), undefined);   // the "Persistent data" table is not an area
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('shortLabel keeps a long concern readable', () => {
  assert.equal(shortLabel('Shared pages: `page publish` -> `/p/<slug>/`'), 'Shared pages');
  assert.ok(shortLabel('x'.repeat(60)).length <= 28);
});

test('a routine points at the script it runs, through the service', () => {
  const dir = fixture();
  try {
    const rs = parseRoutines(dir, ['systemd/ghosty-daily-checks.timer', 'systemd/ghosty-daily-checks.service', 'scripts/daily-checks.js']);
    const timer = rs.find((r) => r.unit.endsWith('.timer'));
    const service = rs.find((r) => r.unit.endsWith('.service'));
    assert.equal(timer.schedule, '*-*-* 07:00:00 Europe/Zurich');
    assert.equal(timer.service, 'systemd/ghosty-daily-checks.service');
    assert.equal(service.target, 'scripts/daily-checks.js');   // the deployed path is resolved to the checkout path
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('imports are read from the source, bare packages are not part of the map', () => {
  const files = ['server.js', 'brain.js', 'scripts/report.js'];
  assert.deepEqual(importsOf('server.js', "import { buildBrain } from './brain.js';\nimport { report } from './scripts/report.js';\nimport { WebSocket } from 'ws';\n", files).sort(), ['brain.js', 'scripts/report.js']);
});

test('a test covers what it imports, or what its name says', () => {
  assert.deepEqual(coveredBy('test/server.test.js', ['brain.js'], ['brain.js']), ['brain.js']);
  assert.deepEqual(coveredBy('test/v2-goal-loop.test.js', [], ['orchestration/goal-loop.js']), ['orchestration/goal-loop.js']);
});

test('buildBrain on a fixture: nodes, kinds, and the edges that were found', () => {
  const dir = fixture();
  try {
    const b = buildBrain({ root: dir, now: Date.UTC(2026, 9, 14) });
    const ids = b.nodes.map((n) => n.id);
    assert.ok(ids.includes('systemd/ghosty-daily-checks.timer'));
    assert.ok(ids.includes('claude-plugin/ghosty-reporter'), 'the plugin is a skill');
    assert.ok(ids.includes('scripts/daily-checks.js'));
    const byId = new Map(b.nodes.map((n) => [n.id, n]));
    assert.equal(byId.get('claude-plugin/ghosty-reporter').kind, 'skill');
    assert.equal(byId.get('systemd/ghosty-daily-checks.timer').kind, 'routine');
    const how = (s, t) => b.links.filter((l) => l.s === s && l.t === t).map((l) => l.how);
    assert.ok(how('systemd/ghosty-daily-checks.timer', 'systemd/ghosty-daily-checks.service').includes('runs'));
    assert.ok(how('systemd/ghosty-daily-checks.service', 'scripts/daily-checks.js').includes('runs'));
    assert.ok(how('server.js', 'brain.js').includes('imports'));
    assert.ok(how('test/server.test.js', 'brain.js').includes('covers'));
    assert.ok(how('docs/REFERENCE.md', 'server.js').includes('documents'));
    assert.ok(how('claude-plugin/ghosty-reporter', 'claude-plugin/ghosty-reporter/plugin.json').includes('ships'));
    // every link points at nodes that exist
    for (const l of b.links) { assert.ok(byId.has(l.s), `link source missing: ${l.s}`); assert.ok(byId.has(l.t), `link target missing: ${l.t}`); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('buildBrain on this repository: the map is real and every edge points at a real node', () => {
  const b = buildBrain({ root: ROOT });
  const byId = new Map(b.nodes.map((n) => [n.id, n]));
  assert.ok(b.nodes.length > 200, `expected a real map, got ${b.nodes.length} nodes`);
  for (const l of b.links) { assert.ok(byId.has(l.s), `link source missing: ${l.s}`); assert.ok(byId.has(l.t), `link target missing: ${l.t}`); }
  const timers = b.nodes.filter((n) => n.kind === 'routine' && n.id.endsWith('.timer'));
  assert.ok(timers.length >= 3, 'the systemd timers must show up');
  const daily = b.nodes.find((n) => n.id === 'systemd/ghosty-daily-checks.timer');
  assert.ok(daily, 'the daily checks timer must show up');
  const runs = b.links.filter((l) => l.s === daily.id && l.how === 'runs');
  assert.ok(runs.length, 'the timer must link to what it fires');
  assert.ok(b.nodes.some((n) => n.kind === 'skill'), 'the reporter plugin must show up as a skill');
  assert.ok(!b.nodes.some((n) => n.id.startsWith('certs/')), 'the private keys are never in the map');
  assert.ok(!b.nodes.some((n) => n.id.includes('.env')), 'no .env in the map');
});

test('the live layer: a session links to the script it runs and to the checkout', () => {
  const dir = fixture();
  try {
    const b = buildBrain({ root: dir });
    assert.ok(b.nodes.some((n) => n.id === 'mycodebox' && n.kind === 'root'), 'the repository itself is a node');
    mergeSessions(b, [{ name: 'daily-checks', agent: 'bash', cwd: '/home/<user>/ghosty-sessions', state: 'working' }]);
    const s = b.nodes.find((n) => n.id === 'session:daily-checks');
    assert.ok(s, 'the session is a node');
    assert.equal(s.kind, 'session');
    assert.equal(s.layer, 'runtime');
    const links = b.links.filter((l) => l.s === 'session:daily-checks');
    assert.ok(links.some((l) => l.t === 'scripts/daily-checks.js' && l.how === 'runs'), 'it runs that script');
    assert.ok(links.some((l) => l.t === 'mycodebox' && l.how === 'works in'), 'it works in this checkout');
    assert.ok(b.nodes.find((n) => n.id === 'mycodebox').degree > 0, 'the root counts its links');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a session is not linked to a script that merely shares part of its name', () => {
  const dir = fixture();
  try {
    const b = buildBrain({ root: dir });
    mergeSessions(b, [{ name: 'daily', agent: 'claude' }]);
    // scripts/daily-checks.js starts with "daily" but the session does not run it
    assert.ok(!b.links.some((l) => l.s === 'session:daily' && l.t === 'scripts/daily-checks.js'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a session whose name matches no script still shows up', () => {
  const dir = fixture();
  try {
    const b = buildBrain({ root: dir });
    mergeSessions(b, [{ name: 'somebody-else', agent: 'claude' }]);
    assert.ok(b.nodes.some((n) => n.id === 'session:somebody-else'));
    assert.ok(!b.links.some((l) => l.s === 'session:somebody-else' && l.how === 'runs'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the view: the matrix has a row per area and a column per kind', () => {
  const b = buildBrain({ root: ROOT });
  const html = mapMatrixHtml(b, {});
  assert.match(html, /map-matrix/);
  assert.match(html, /data-map-cell=/);
  assert.match(html, /Routines/); assert.match(html, /Skills/); assert.match(html, /Tests/);
  const empty = mapMatrixHtml(b, { q: 'nothing-matches-this' });
  assert.match(empty, /map-empty/);
});

test('a picked kind hides the other columns instead of dimming them (owner 2026-12-05)', () => {
  const b = buildBrain({ root: ROOT });
  const all = mapMatrixHtml(b, {});
  assert.match(all, /<th class="k-test">Tests<\/th>/);
  assert.match(all, /<th class="k-skill">Skills<\/th>/);

  const only = mapMatrixHtml(b, { kind: 'skill' });
  // the other columns are gone, not dimmed: no header, no cell of another kind
  assert.match(only, /<th class="k-skill">Skills<\/th>/);
  assert.doesNotMatch(only, /<th class="k-test">/);
  assert.doesNotMatch(only, /<th class="k-module">/);
  assert.doesNotMatch(only, /class="map-cell dim"/);
  // and every cell is a skill cell
  for (const cell of only.matchAll(/data-map-cell="[^"]*\|(\w+)"/g)) assert.equal(cell[1], 'skill');
});

test('a picked kind also hides the rows that hold nothing of that kind', () => {
  const b = buildBrain({ root: ROOT });
  const ix = indexMap(b);
  const allRows = mapMatrixHtml(b, {});
  const skillRows = mapMatrixHtml(b, { kind: 'skill' });
  const rowNames = (html) => [...html.matchAll(/data-map-area="([^"]*)"/g)].map((m) => m[1]);
  const skillAreas = new Set(ix.areas.filter((a) => a.nodes.some((n) => n.kind === 'skill')).map((a) => a.name));
  const shown = rowNames(skillRows);
  assert.ok(shown.length < rowNames(allRows).length, 'the skill view must have fewer rows than the whole map');
  for (const name of shown) assert.ok(skillAreas.has(name), `${name} holds no skill and must be hidden`);
});

test('the chain draws the selected node with what leads into it and what it leads to', () => {
  const b = buildBrain({ root: ROOT });
  const ix = indexMap(b);
  const timer = b.nodes.find((n) => n.id === 'systemd/ghosty-daily-checks.timer');
  const svg = chainSvg(b, timer.id, ix);
  assert.match(svg, /<svg class="map-chain"/);
  assert.match(svg, /map-edge/);
  assert.match(svg, /runs|is covered by|imports/);
  const rel = relationsHtml(b, timer.id, ix);
  assert.match(rel, /leads into it|it leads to/);
  assert.match(rel, /map-rel/);
});

test('area colours are stable and the bucket falls back to the folder', () => {
  assert.equal(areaColor('Leases'), areaColor('Leases'));
  assert.notEqual(areaColor('Leases'), areaColor('Usage'));
  assert.equal(bucketOf({ area: 'Leases', path: 'x.js' }), 'Leases');
  assert.match(bucketOf({ area: '', path: 'orchestration/goal-loop.js' }), /orchestration .* not in MAP\.md/);
  assert.match(bucketOf({ area: '', path: 'server.js' }), /\(root\).* not in MAP\.md/);
});

test('the view escapes what it prints', () => {
  assert.equal(esc('<a "x">'), '&lt;a &quot;x&quot;&gt;');
});
