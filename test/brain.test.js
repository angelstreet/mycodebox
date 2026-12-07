import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makeTmp } from '../scripts/tmp-mark.js';
import { fileURLToPath } from 'node:url';
import { buildBrain, mergeSessions, parseAreas, parseRoutines, importsOf, coveredBy, classify, shortLabel } from '../brain.js';
import { indexMap, areaRows, areaListHtml, nodeMatches, relationsHtml, areaColor, bucketOf, esc } from '../public/map-view.js';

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

test('a skill the repository ships is a skill, in both formats, and an area holds it', () => {
  const root = makeTmp('brain-skills');
  const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  try {
    put('app/skills/definitions/navigate/SKILL.md', '---\nname: navigate\ndescription: Walk the tree\n---\nRun `scripts/go.py`.\n');
    put('app/skills/definitions/device-control.yaml', 'name: device-control\ndescription: Press keys\n');
    put('app/skills/definitions/README.md', '# not a skill\n');
    put('scripts/go.py', '# go\n');
    put('snapshot/copy/SKILL.md', '# a copy\n');
    put('.gitignore', 'snapshot/\n');
    execFileSync('git', ['init', '-q', root]);
    const b = buildBrain({ root, skills: false });
    const found = b.nodes.filter((n) => n.kind === 'skill');
    assert.deepEqual(found.map((n) => [n.label, n.note, n.area]).sort(), [['device-control', 'Press keys', 'Project skills'], ['navigate', 'Walk the tree', 'Project skills']]);
    assert.ok(b.links.some((l) => l.how === 'uses' && l.t === 'scripts/go.py'));
    assert.deepEqual(areaRows(b, { kind: 'skill' }).map((r) => [r.name, r.total]), [['Project skills', 2]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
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

test('the view: the area list has a line per area, biggest first, with what it holds', () => {
  const b = buildBrain({ root: ROOT });
  const rows = areaRows(b, {});
  assert.ok(rows.length > 3, 'the map has several areas');
  assert.ok(rows[0].total >= rows[1].total, 'the biggest area comes first');
  const html = areaListHtml(b, {});
  assert.match(html, /class="map-areas"/);
  assert.equal((html.match(/class="map-arow/g) || []).length, rows.length, 'one line per area');
  assert.match(html, /data-map-area=/);
  assert.match(html, /map-ak/, 'a line says what the area holds, in words');
  assert.match(html, /class="map-akinds" title="[^"]+"/, 'the three biggest kinds are one run of text, and its title holds them when the line is cut');
  assert.match(html, /map-swatch/, 'and carries the colour of its cluster');
  const empty = areaListHtml(b, { q: 'nothing-matches-this' });
  assert.match(empty, /map-empty/);
});

test('a picked kind hides the areas that hold nothing of it, instead of dimming them (owner 2026-12-05)', () => {
  const b = buildBrain({ root: ROOT });
  const ix = indexMap(b);
  const all = areaRows(b, {});
  const only = areaRows(b, { kind: 'skill' });
  assert.ok(only.length < all.length, 'the skill view must have fewer areas than the whole map');
  const skillAreas = new Set(ix.areas.filter((a) => a.nodes.some((n) => n.kind === 'skill')).map((a) => a.name));
  for (const r of only) assert.ok(skillAreas.has(r.name), `${r.name} holds no skill and must be hidden`);
  const html = areaListHtml(b, { kind: 'skill' });
  assert.doesNotMatch(html, /\bdim\b/, 'nothing is dimmed: what is out is not in the list');
  assert.doesNotMatch(html, /map-arow dim/, 'and no line is left behind in a faded state');
});

test('with a kind picked, a line counts that kind and points at a node of it', () => {
  const b = buildBrain({ root: ROOT });
  const ix = indexMap(b);
  const rows = areaRows(b, { kind: 'skill' });
  assert.ok(rows.length > 0, 'the map has skills');
  for (const r of rows) {
    assert.equal(ix.byId.get(r.best).kind, 'skill', `${r.name} points at a skill`);
    assert.deepEqual(Object.keys(r.counts), ['skill'], `${r.name} counts skills only`);
    assert.equal(r.total, r.counts.skill);
  }
  const html = areaListHtml(b, { kind: 'skill' });
  assert.doesNotMatch(html, /map-ak/, 'and the count is not said twice');
});

test('a search keeps the areas that hold a match, and points at a node that matches', () => {
  const b = buildBrain({ root: ROOT });
  const ix = indexMap(b);
  const needle = 'ghosty';
  const rows = areaRows(b, { q: needle });
  assert.ok(rows.length > 0 && rows.length < areaRows(b, {}).length, 'the search narrows the list');
  for (const r of rows) {
    assert.ok(nodeMatches(ix.byId.get(r.best), needle), `${r.name} points at a node that matches`);
    assert.ok(Object.keys(r.counts).length > 0, 'a kept area still says what it holds');
  }
});

test('the words of a node say what leads into it and what it leads to', () => {
  const b = buildBrain({ root: ROOT });
  const ix = indexMap(b);
  const timer = b.nodes.find((n) => n.id === 'systemd/ghosty-daily-checks.timer');
  const rel = relationsHtml(b, timer.id, ix);
  assert.match(rel, /map-sel-h/);
  assert.match(rel, /leads into it|it leads to/);
  assert.match(rel, /map-rel/);
  assert.match(rel, /runs|is covered by|imports/);
  assert.match(rel, /map-link/, 'every relation names the other end, and it can be picked');
  assert.match(rel, /<span class="map-path" title="[^"]+">/, 'the row is one line: the path is cut, and its title holds the whole of it');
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
