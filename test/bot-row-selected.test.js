// With a bot card open the bot's row is the selected one: no session row or tab keeps the highlight (owner 2026-12-06).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('an open bot card takes the highlight off the sessions, and closing it gives it back', () => {
  const src = app.match(/const markedSession = .*;/)[0];
  const marked = (botsView) => new Function('botsView', 'state', `${src} return markedSession();`)(botsView, { active: 's1' });
  assert.equal(marked({}), null);
  assert.equal(marked(null), 's1');
  const rows = app.slice(app.indexOf('function syncBotRows'), app.indexOf('function buildBotRow'));
  assert.match(rows, /syncSide\(\);\s+syncTabs\(\);/);
});

test('the selected bot row wears the same frame as a focused session row', () => {
  assert.match(css, /li\.shown\.active, \.session-list li\.bot-row\.on\{ box-shadow:inset 0 0 0 1px var\(--accent\)/);
});

test('the unread count sits in the age slot, so it moves no column of the bot row', () => {
  assert.match(app, /<span class="sst"><span class="bt-badge hidden"><\/span><\/span><span class="tok"><\/span>/);
});
