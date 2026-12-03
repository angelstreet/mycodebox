// The Bugs tile and the Bugs page: HTML over a grouped live list. No DOM, no fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groupBugs } from '../public/bug-projects.js';
import { bugsTileModel, bugsTileRowsHtml, bugsViewHtml } from '../public/bugs-view.js';

const pub = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const bug = (over) => ({ title: 'a real bug', state: 'open', blocking: false, repo: '', endpoint: '', session: 'sess', at: '2026-12-01T12:00:00.000Z', ...over });

function sample() {
  return groupBugs([
    bug({ id: 'bug-1', title: 'parser drops <a line>', repo: 'mycodebox', blocking: true, error: 'expected 2 got 1' }),
    bug({ id: 'bug-2', title: 'idea: fold the old colours', repo: 'mycodebox' }),
    bug({ id: 'bug-3', title: 'tile contrast', repo: 'virtualpytest', session: 'player' }),
    bug({ id: 'bug-4', title: 'no checkout', endpoint: 'GET /api/health' }),
  ]);
}

test('the board has a Bugs tile and a Bugs page, and the shell caches both modules', () => {
  const html = readFileSync(join(pub, 'index.html'), 'utf8');
  assert.match(html, /id="bugBar"/);
  assert.ok(html.indexOf('id="bugsBtn"') > 0 && html.indexOf('id="bugsBtn"') < html.indexOf('id="legacyGroup"'));
  const app = readFileSync(join(pub, 'app.js'), 'utf8');
  assert.match(app, /from '\/bugs-view\.js'/);
  assert.match(app, /\/api\/bugs\?state=open&limit=5000/);
  const sw = readFileSync(join(pub, 'sw.js'), 'utf8');
  assert.match(sw, /'\/bug-projects\.js'/);
  assert.match(sw, /'\/bugs-view\.js'/);
});

test('the tile count is open bugs, ideas excluded, with blocking on the line and one row per project', () => {
  const m = bugsTileModel(sample());
  assert.equal(m.count, 3);
  assert.equal(m.idle, false);
  assert.equal(m.hot, true);
  assert.match(m.line, /1 blocking/);
  assert.match(m.meta, /1 idea/);
  const rows = bugsTileRowsHtml(m.rows);
  assert.match(rows, /mycodebox/);
  assert.match(rows, /1 open · 1 blocking · 1 idea/);
  assert.match(rows, /Unassigned/);
  assert.match(rows, /data-bg-all/);
  const onlyIdeas = bugsTileModel(groupBugs([bug({ title: 'idea: later', repo: 'mycodebox' })]));
  assert.equal(onlyIdeas.count, 0);
  assert.equal(onlyIdeas.line, 'ideas only');
  assert.equal(bugsTileModel(groupBugs([])).idle, true);
  assert.match(bugsTileModel({ projects: [], totals: { open: 0, blocking: 0, ideas: 0 } }, { error: 'HTTP 500' }).line, /unavailable/);
});

test('the page lists each project and hides ideas until asked', () => {
  const g = sample();
  const hidden = bugsViewHtml(g);
  assert.match(hidden, /3 open/);
  assert.match(hidden, /1 blocking/);
  assert.match(hidden, /1 idea not counted/);
  assert.match(hidden, /data-project="mycodebox"/);
  assert.match(hidden, /data-project="virtualpytest"/);
  assert.match(hidden, /data-project="Unassigned"/);
  assert.match(hidden, /parser drops &lt;a line&gt;/);
  assert.match(hidden, /bug-1/);
  assert.match(hidden, /class="bg-tag block"/);
  assert.doesNotMatch(hidden, /fold the old colours/);
  assert.match(hidden, /Show ideas/);
  const shown = bugsViewHtml(g, { showIdeas: true });
  assert.match(shown, /fold the old colours/);
  assert.match(shown, /class="bg-tag idea"/);
  assert.match(shown, /Hide ideas/);
  assert.match(shown, /aria-pressed="true"/);
});
