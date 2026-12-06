import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBrain } from '../brain.js';
import { bucketOf, KIND_ORDER } from '../public/map-view.js';
import { layoutGraph, graphVisible, graphSvg, graphHtml, HALO_KINDS, HOW_ORDER } from '../public/map-graph.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The real repository, without the skills of the agent home: the picture must not depend on the machine.
const brain = buildBrain({ root: ROOT, skills: false });
const layout = layoutGraph(brain);
const count = (text, needle) => text.split(needle).length - 1;

test('the layout places every node once, and every link has two ends', () => {
  assert.equal(layout.nodes.length, brain.nodes.length);
  assert.equal(new Set(layout.nodes.map((n) => n.id)).size, brain.nodes.length, 'no node twice');
  for (const n of layout.nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `${n.id} has a place`);
  const ids = new Set(layout.nodes.map((n) => n.id));
  for (const l of layout.links) assert.ok(ids.has(l.s) && ids.has(l.t), 'a line never points at nothing');
  assert.equal(layout.links.length, brain.links.length, 'no edge of the map is dropped');
  assert.ok(layout.width > 0 && layout.height > 0);
  const aspect = layout.width / layout.height;
  assert.ok(aspect > 0.4 && aspect < 2.5, `a picture a phone can fill (width/height ${aspect.toFixed(2)})`);
});

test('the same map draws the same picture', () => {
  assert.equal(JSON.stringify(layoutGraph(brain)), JSON.stringify(layout));
});

test('one cluster per bucket: the same buckets the matrix draws as rows', () => {
  const buckets = new Map();
  for (const n of brain.nodes) buckets.set(bucketOf(n), (buckets.get(bucketOf(n)) || 0) + 1);
  assert.deepEqual(new Set(layout.clusters.map((c) => c.name)), new Set(buckets.keys()));
  for (const c of layout.clusters) assert.equal(c.n, buckets.get(c.name), `${c.name} holds every node of its bucket`);
  assert.ok(layout.clusters.every((c) => c.r > 0 && Number.isFinite(c.x) && Number.isFinite(c.y)));
});

test('the code sits in the middle of its cluster and the tests and docs are the halo around it', () => {
  const halo = new Set(HALO_KINDS);
  let mixed = 0;
  for (const c of layout.clusters) {
    const mine = layout.nodes.filter((n) => n.bucket === c.name);
    const core = mine.filter((n) => !halo.has(n.kind)), rim = mine.filter((n) => halo.has(n.kind));
    if (!core.length || !rim.length) continue;
    mixed++;
    const mean = (list) => list.reduce((s, n) => s + Math.hypot(n.x - c.x, n.y - c.y), 0) / list.length;
    assert.ok(mean(core) < mean(rim), `${c.name}: the halo is further out than the code`);
  }
  assert.ok(mixed > 5, 'the repository has clusters that mix code and tests');
});

test('a kind chip isolates its kind, the search hides what does not match, and a selected node keeps only its neighbourhood', () => {
  const all = graphVisible(layout, {});
  assert.equal(all.nodes.size, layout.nodes.length);
  assert.equal(all.links.size, layout.links.length);

  const skills = graphVisible(layout, { kind: 'skill' });
  assert.ok(skills.nodes.size > 0 && skills.nodes.size < layout.nodes.length);
  for (const id of skills.nodes) assert.equal(layout.nodes.find((n) => n.id === id).kind, 'skill', 'only skills are left');
  for (const i of skills.links) { const l = layout.links[i]; assert.ok(skills.nodes.has(l.s) && skills.nodes.has(l.t)); }

  const q = graphVisible(layout, { q: 'BRAIN' });
  assert.ok(q.nodes.size > 0 && q.nodes.size < layout.nodes.length);
  for (const id of q.nodes) { const n = layout.nodes.find((x) => x.id === id); assert.ok(`${n.label} ${n.path || ''}`.toLowerCase().includes('brain')); }

  const pick = layout.nodes.find((n) => n.kind === 'module' && n.degree > 3);
  const near = graphVisible(layout, { selected: pick.id });
  assert.ok(near.nodes.has(pick.id));
  for (const id of near.nodes) {
    const linked = id === pick.id || layout.links.some((l) => (l.s === pick.id && l.t === id) || (l.t === pick.id && l.s === id));
    assert.ok(linked, `${id} touches the selected node`);
  }
  assert.ok(near.nodes.size < layout.nodes.length, 'the rest of the picture is hidden, not faded');
});

test('a relation chip that is off hides its lines and nothing else', () => {
  const off = graphVisible(layout, { howOff: new Set(['imports']) });
  assert.equal(off.nodes.size, layout.nodes.length);
  assert.ok(off.links.size < layout.links.length);
  for (const i of off.links) assert.notEqual(layout.links[i].how, 'imports');
  // the tree alone has no `works in` (the live layer adds it) and no `uses` here (the agent home is not read):
  // every edge the picture draws is one the chips know
  for (const l of layout.links) assert.ok(HOW_ORDER.includes(l.how), `${l.how} is a relation the chips name`);
  assert.ok(new Set(layout.links.map((l) => l.how)).size >= 5, 'the map has several kinds of edge');
});

test('the picture holds every node and every link once, and a label for every cluster of more than one node', () => {
  const svg = graphSvg(layout);
  assert.equal(count(svg, 'data-mapg-node="'), layout.nodes.length);
  assert.equal(count(svg, 'data-mapg-link="'), layout.links.length);
  assert.equal(count(svg, 'data-mapg-cluster="'), layout.clusters.filter((c) => c.n > 1).length);
  assert.ok(svg.startsWith('<svg class="mapg-svg" role="img" aria-label="'));
});

test('the sheet carries the search, every kind chip and every relation chip, and nothing is dimmed', () => {
  const html = graphHtml(layout, { kind: 'skill', q: 'brain' });
  assert.match(html, /data-mapg-q/);
  assert.match(html, /value="brain"/);
  for (const k of KIND_ORDER) assert.ok(html.includes(`data-mapg-kind="${k}"`), `${k} chip`);
  for (const h of HOW_ORDER) assert.ok(html.includes(`data-mapg-how="${h}"`), `${h} chip`);
  assert.match(html, /class="map-kind on" data-mapg-kind="skill"/, 'the picked kind is the one that reads as picked');
  assert.doesNotMatch(html, /\bdim\b/, 'a hidden thing is hidden, never dimmed');
});
