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
  const pages = loadMap().pages;
  // a view of the dashboard is walked as `?flag=`; a page that is a document of its own (the rules page) is walked as that
  // document and carries the flag it answers in `deep`
  for (const f of [...flags, ...platforms]) assert.ok(pages.some((p) => p.deep === f || p.url.includes(`${f}=`)), `deep link ?${f}= is not in scripts/ui-pages.json`);
  assert.match(app, /get\('rules'\)\) openPage\('\/rules\.html'\)/, 'the rules page is the one the ?rules= link opens');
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
  assert.match(app, /map-projects/, 'the sheet offers the projects to switch to');
  assert.match(app, /\/api\/map\?project=/, 'the map is asked for by project');
});

test('the harness opens as a shared page over the session area, not as a copy the dashboard keeps', () => {
  const app = readFileSync(join(ROOT, 'public/app.js'), 'utf8');
  assert.match(app, /id: 'harness', label: 'Harness', url: '\/p\/harness-poster\/'/, 'the harness is a shared page, served by pages.js');
  assert.match(app, /harnessBtn'\)\.onclick = \(\) => openPageById\('harness'\)/, 'it opens in the page pane, over the session area');
});

test('the More menu opens the shared repo page (agent-home) in the page pane', () => {
  const app = readFileSync(join(ROOT, 'public/app.js'), 'utf8');
  const html = readFileSync(join(ROOT, 'public/index.html'), 'utf8');
  assert.match(html, /id="agentHomeBtn"[\s\S]{0,300}<span class="ml">Shared repo<\/span>/, 'the menu row is there');
  assert.match(app, /id: 'agenthome', label: 'Shared repo', url: '\/p\/agent-home\/'/, 'it is the published page');
  assert.match(app, /agentHomeBtn'\)\.onclick = \(\) => openPageById\('agenthome'\)/, 'it opens over the session area');
});

test('the map sheet keeps one fixed height, so it does not flash open small and jump once drawn', () => {
  const app = readFileSync(join(ROOT, 'public/app.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'public/style.css'), 'utf8');
  assert.match(app, /classList\.add\('uv-sheet', 'map-sheet'\)/, 'the map sheet carries its own height class');
  const rule = css.match(/\.sheet\.map-sheet\{([^}]*)\}/);
  assert.ok(rule, 'the map sheet has a style rule');
  assert.match(rule[1], /height:\s*min\(86dvh, 860px\)/, 'its height does not follow the content');
});

test('the map sheet draws one picture with the words and the areas beside it: no second view to switch to', () => {
  const app = readFileSync(join(ROOT, 'public/app.js'), 'utf8');
  assert.match(app, /mountMapGraph\(pane, data/, 'the sheet mounts the picture from the answer of /api/map');
  assert.match(app, /import \{ mountMapGraph \} from '\/map-graph\.js';/, 'the picture comes from its own module');
  assert.doesNotMatch(app, /mapView|mapGraphPanes/, 'one drawing: nothing is behind a switch');
  assert.doesNotMatch(app, /mountMap\(/, 'and the matrix mount is gone with the matrix');
  const css = readFileSync(join(ROOT, 'public/style.css'), 'utf8');
  assert.match(css, /\.map-body\{[^}]*grid-template-columns/, 'the picture and the words sit side by side on a wide screen');
  assert.match(css, /@media \(max-width:820px\)/, 'and stack on a phone');
  const sw = readFileSync(join(ROOT, 'public/sw.js'), 'utf8');
  assert.match(sw, /'\/map-graph\.js'/, 'the shell caches the picture module');
  assert.match(sw, /'\/map-view\.js'/, 'and the words of the map');
});
