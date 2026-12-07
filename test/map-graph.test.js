import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBrain } from '../brain.js';
import { bucketOf, indexMap, areaRows, KIND_ORDER } from '../public/map-view.js';
import { layoutGraph, graphVisible, graphSvg, graphHtml, pickSelection, placedLabels, HALO_KINDS, HOW_ORDER } from '../public/map-graph.js';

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

test('one cluster per bucket, and the area list holds the same areas', () => {
  const buckets = new Map();
  for (const n of brain.nodes) buckets.set(bucketOf(n), (buckets.get(bucketOf(n)) || 0) + 1);
  assert.deepEqual(new Set(layout.clusters.map((c) => c.name)), new Set(buckets.keys()));
  for (const c of layout.clusters) assert.equal(c.n, buckets.get(c.name), `${c.name} holds every node of its bucket`);
  assert.ok(layout.clusters.every((c) => c.r > 0 && Number.isFinite(c.x) && Number.isFinite(c.y)));
  // the list and the picture are two drawings of the same areas: every line of the list has its cluster
  const clusters = new Set(layout.clusters.map((c) => c.name));
  for (const r of areaRows(brain, {})) assert.ok(clusters.has(r.name), `${r.name} is in the list and in the picture`);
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

test('a kind chip isolates its kind and a search hides what does not match: a filter hides, never fades', () => {
  const all = graphVisible(layout, {});
  assert.equal(all.nodes.size, layout.nodes.length);
  assert.equal(all.links.size, layout.links.length);

  const skills = graphVisible(layout, { kind: 'skill' });
  assert.ok(skills.nodes.size > 0 && skills.nodes.size < layout.nodes.length);
  for (const id of skills.nodes) assert.equal(layout.nodes.find((n) => n.id === id).kind, 'skill', 'only skills are left');
  for (const i of skills.links) { const l = layout.links[i]; assert.ok(skills.nodes.has(l.s) && skills.nodes.has(l.t)); }

  const q = graphVisible(layout, { q: 'BRAIN' });
  assert.ok(q.nodes.size > 0 && q.nodes.size < layout.nodes.length);
  for (const id of q.nodes) { const n = layout.nodes.find((x) => x.id === id); assert.ok(`${n.label} ${n.path || ''} ${n.id}`.toLowerCase().includes('brain')); }
});

test('a selected node keeps the whole picture and marks what it links to', () => {
  const pick = layout.nodes.find((n) => n.kind === 'module' && n.degree > 3);
  const sel = graphVisible(layout, { selected: pick.id });
  assert.equal(sel.nodes.size, layout.nodes.length, 'a selection is not a filter: nothing is hidden');
  assert.ok(sel.near.has(pick.id), 'the selected node is in its own neighbourhood');
  const touching = layout.links.filter((l) => l.s === pick.id || l.t === pick.id);
  assert.equal(sel.hot.size, touching.length, 'every link of the selected node is marked');
  for (const i of sel.hot) { const l = layout.links[i]; assert.ok(l.s === pick.id || l.t === pick.id); }
  for (const id of sel.near) {
    const linked = id === pick.id || touching.some((l) => l.s === id || l.t === id);
    assert.ok(linked, `${id} touches the selected node`);
  }
  assert.ok(sel.near.size > 1 && sel.near.size < layout.nodes.length);
});

test('the sheet always has something selected: the most linked node of the first area the filter leaves', () => {
  const first = areaRows(brain, {})[0];
  assert.equal(pickSelection(brain, layout, {}), first.best, 'with no filter the first area of the list is the one selected');
  const ix = indexMap(brain);
  const mine = ix.areas.find((a) => a.name === first.name).nodes;
  assert.equal(ix.byId.get(first.best).degree, Math.max(...mine.map((n) => n.degree || 0)), 'and it is the node with the most links of that area');

  const skill = areaRows(brain, { kind: 'skill' })[0];
  const module = layout.nodes.find((n) => n.kind === 'module');
  assert.equal(pickSelection(brain, layout, { kind: 'skill', selected: module.id }), skill.best, 'a selection the filter hides is replaced');
  assert.equal(ix.byId.get(skill.best).kind, 'skill', 'and what replaces it is something the filter shows');
  assert.equal(pickSelection(brain, layout, { kind: 'skill', selected: skill.best }), skill.best, 'a selection the filter shows is kept');
  assert.equal(pickSelection(brain, layout, { q: 'nothing-matches-this' }), null, 'with nothing left there is nothing to select');
});

test('the overview names the areas whose names fit, biggest first, and no two names touch', () => {
  const rect = { width: 900, height: 700 };
  const k = Math.min(rect.width / layout.width, rect.height / layout.height) * 0.98;
  const view = { k, x: (rect.width - layout.width * k) / 2, y: (rect.height - layout.height * k) / 2 };
  const placed = placedLabels(layout.clusters, view, rect);
  const names = new Set(placed.map((p) => p.name));
  assert.ok(placed.length >= 3, `the overview carries names (${placed.length})`);
  assert.ok(names.has(layout.clusters[0].name), 'the biggest area is named');
  assert.deepEqual(placed.map((p) => p.name), layout.clusters.filter((c) => names.has(c.name)).map((c) => c.name), 'the names come biggest cluster first');
  const box = (p) => {
    const c = layout.clusters.find((x) => x.name === p.name);
    const w = c.name.length * 6.2 + 10, sx = c.x * view.k + view.x, sy = p.y * view.k + view.y;
    return { x0: sx - w / 2, x1: sx + w / 2, y0: sy - 11, y1: sy + 3 };
  };
  const boxes = placed.map(box);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      assert.ok(a.x0 >= b.x1 || a.x1 <= b.x0 || a.y0 >= b.y1 || a.y1 <= b.y0, `${placed[i].name} and ${placed[j].name} must not touch`);
    }
  }
  for (const b of boxes) assert.ok(b.x0 >= 0 && b.x1 <= rect.width && b.y0 >= 0 && b.y1 <= rect.height, 'a name is inside the picture');
  assert.equal(placedLabels(layout.clusters, view, { width: 40, height: 30 }).length, 0, 'a picture too small for a name draws none');
  const capped = placedLabels(layout.clusters, view, rect, undefined, { max: 3 });
  assert.ok(capped.length <= 3, 'the overview names a few areas, not every one of them');
  const here = layout.clusters[7].name;
  const withHere = placedLabels(layout.clusters, view, rect, undefined, { max: 3, always: here });
  assert.ok(withHere.length <= 4, 'the area of the selected node may take one place more');
  if (withHere.length === 4) assert.equal(withHere[3].name, here, 'and that place is the one where you are');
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

test('the sheet carries the search, every kind chip, the relations behind one control and the areas, and nothing is dimmed', () => {
  const html = graphHtml(layout, { kind: 'skill', q: 'brain' });
  assert.match(html, /data-mapg-q/);
  assert.match(html, /value="brain"/);
  for (const k of KIND_ORDER) assert.ok(html.includes(`data-mapg-kind="${k}"`), `${k} chip`);
  for (const h of HOW_ORDER) assert.ok(html.includes(`data-mapg-how="${h}"`), `${h} relation`);
  assert.match(html, /<details class="map-rels">/, 'the relations sit behind one control');
  assert.match(html, /class="map-kind on" data-mapg-kind="skill"/, 'the picked kind is the one that reads as picked');
  assert.match(html, /data-mapg-areas/, 'the areas have a place of their own, beside the picture');
  assert.match(html, /<div class="map-areas-box">\s*<div class="map-areas-h">areas<\/div>\s*<div data-mapg-areas><\/div>\s*<\/div>/, 'the areas sit in a box of their own, so long words cannot push them out of the column');
  assert.match(html, /data-mapg-focus/, 'and so do the words of the selected node');
  assert.doesNotMatch(html, /\bdim\b/, 'a hidden thing is hidden, never dimmed');
});
