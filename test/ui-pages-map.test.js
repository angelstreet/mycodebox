import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMap, verdict, syntheticSummary } from '../scripts/ui-overflow-check.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('every deep-linked view opened at boot (public/app.js) is in the page map the 390 px check walks', () => {
  const app = readFileSync(join(ROOT, 'public/app.js'), 'utf8');
  const boot = app.slice(app.indexOf('(async function boot()'));
  // views opened by a query flag: `get('flag')) openX(` — voice needs a microphone and `s`/`review` are session/flow state, not pages
  const flags = [...boot.matchAll(/get\('([a-z-]+)'\)\) (?:open\w+|startReview)\(/g)].map((m) => m[1]).filter((f) => !['voice', 'review'].includes(f));
  const platforms = ['platforms', 'deploys'];
  const mapped = loadMap().pages.map((p) => p.url);
  for (const f of [...flags, ...platforms]) assert.ok(mapped.some((u) => u.includes(`${f}=`)), `deep link ?${f}= is not in scripts/ui-pages.json`);
  assert.ok(loadMap().viewport.width === 390);
});

test('verdict: the document wider than the viewport, or an unclipped element past the edge, is an overflow', () => {
  assert.equal(verdict({ doc: 390, vw: 390, over: [] }), '');
  assert.match(verdict({ doc: 420, vw: 390, over: [] }), /document 420px > viewport 390px/);
  assert.match(verdict({ doc: 390, vw: 390, over: [{ sel: 'svg.spark', right: 397 }] }), /svg\.spark reaches 397px of 390px/);
});

test('the synthetic summary has what the usage page needs (a Waste finding and a Trending row)', () => {
  const s = syntheticSummary(Date.UTC(2026, 10, 28));
  assert.ok(s.waste.findings.length && s.burn.length && s.loops.length);
  assert.ok(Object.values(s.perDayModel).every((d) => Object.values(d).every((m) => m.total > 0)));
});

test('the map page keeps its picture between openings: a copy younger than the window is not fetched again', async () => {
  const { mapIsStale, MAP_FRESH_MS } = await import('../public/map-view.js');
  const now = Date.now();
  assert.equal(mapIsStale(0, now), true, 'no copy yet: the first opening fetches');
  assert.equal(mapIsStale(now - 1000, now), false, 'a fresh copy is kept');
  assert.equal(mapIsStale(now - MAP_FRESH_MS - 1, now), true, 'an old copy is refreshed');
  const app = readFileSync(join(ROOT, 'public/app.js'), 'utf8');
  assert.match(app, /const mapData = \{\}, mapDataAt = \{\}, mapPanes = \{\};/, 'the map keeps a payload, a time and a drawn pane per project');
  assert.match(app, /loadMapFor\(holder, mapProject\)/, 'the sheet loads the map of the project it is on');
  assert.match(app, /mapIsStale\(mapDataAt\[project\]\)/, 'the fetch only happens when the copy is stale');
  assert.match(app, /if \(!harnessData \|\| mapIsStale\(harnessAt\)\)/, 'the harness page keeps its copy too');
  assert.match(app, /map-projects/, 'the sheet offers the projects to switch to');
  assert.match(app, /\/api\/map\?project=/, 'the map is asked for by project');
});

test('the map sheet keeps one fixed height, so it does not flash open small and jump once drawn', () => {
  const app = readFileSync(join(ROOT, 'public/app.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'public/style.css'), 'utf8');
  assert.match(app, /classList\.add\('uv-sheet', 'map-sheet'\)/, 'the map sheet carries its own height class');
  const rule = css.match(/\.sheet\.map-sheet\{([^}]*)\}/);
  assert.ok(rule, 'the map sheet has a style rule');
  assert.match(rule[1], /height:\s*min\(86dvh, 860px\)/, 'its height does not follow the content');
});
