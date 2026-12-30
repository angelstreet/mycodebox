// The badge of the left list shows the model a session runs, not the word "claude" (owner 2026-12-03: with the unified seats
// every session runs Claude Code, so the CLI name says nothing). A model that looks like a path is never shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { listBadgeLabel, modelProvider } from '../public/state.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('a session shows the model it runs', () => {
  assert.equal(listBadgeLabel('Opus 5.5', 'claude'), 'Opus 5.5');
  assert.equal(listBadgeLabel('Sonnet 5.5', 'claude'), 'Sonnet 5.5');
  assert.equal(listBadgeLabel('minimax/MiniMax-M3', 'claude'), 'MiniMax-M3', 'the vendor prefix is dropped');
  assert.equal(listBadgeLabel('claude-sonnet-4-6', 'claude'), 'sonnet-4-6', 'the vendor prefix is dropped');
  assert.equal(listBadgeLabel('MiniMax-M3[1m]', 'claude'), 'MiniMax-M3', 'the seat context tag is not part of the name');
});

test('a pane guess that is not a model never reaches the badge (owner 2026-12-04, regression)', () => {
  // The server used to read a vendor id out of a URL or a device path and the list showed its last segment.
  assert.equal(listBadgeLabel('api/v1/llm', 'claude'), 'claude', 'a URL path is not a model');
  assert.equal(listBadgeLabel('io/mavis/api/v1/llm', 'claude'), 'claude');
  assert.equal(listBadgeLabel('vpt-nipogi/DEVICE7', 'claude'), 'claude', 'a device path is not a model');
});

test('a session on its own CLI shows its model too', () => {
  assert.equal(listBadgeLabel('gpt-6.1-terra', 'codex'), 'gpt-6.1-ter…');
  assert.equal(listBadgeLabel('M3', 'minimax'), 'minimax-M3', 'a bare MiniMax id names its provider');
  assert.equal(listBadgeLabel('deepseek/deepseek-v4.1-flash:free', 'opencode'), 'deepseek-v4…');
});

test('a model that is really a path is never shown', () => {
  assert.equal(listBadgeLabel('home/someone', 'claude'), 'claude', 'a user name is not a model');
  assert.equal(listBadgeLabel('/home/someone/virtualpytest', 'claude'), 'claude', 'a project path is not a model');
  assert.equal(listBadgeLabel('src/server.js', 'codex'), 'codex');
});

test('a session whose model is not known yet falls back to the CLI name', () => {
  assert.equal(listBadgeLabel('', 'claude'), 'claude');
  assert.equal(listBadgeLabel(null, 'claude'), 'claude');
  assert.equal(listBadgeLabel(undefined, 'claude'), 'claude');
});

test('a long model id is cut, never spills on the age', () => {
  assert.equal(listBadgeLabel('deepseek/deepseek-v4.1-flash:free', 'claude'), 'deepseek-v4…');
  assert.equal(listBadgeLabel('claude-sonnet-4-6', 'claude'), 'sonnet-4-6');
});

test('the badge colour follows the model, not the CLI (owner 2026-12-03: MiniMax is purple)', () => {
  assert.equal(modelProvider('MiniMax-M3'), 'minimax');
  assert.equal(modelProvider('MiniMax-M3[1m]'), 'minimax', 'the seat context tag keeps the MiniMax colour');
  assert.equal(modelProvider('M3'), 'minimax');
  assert.equal(modelProvider('minimax/MiniMax-M3'), 'minimax');
  assert.equal(modelProvider('gpt-6.1-sol'), 'codex');
  assert.equal(modelProvider('Opus 5.5'), 'claude');
  assert.equal(modelProvider('Sonnet 5.5'), 'claude');
  assert.equal(modelProvider('opencode-go/deepseek-v4.1-flash'), 'opencode', 'the OpenCode Go seat is green, not the Claude orange (owner 2026-12-04)');
  assert.equal(modelProvider('opencode/deepseek-v4.1-flash-free'), 'opencode');
  assert.equal(modelProvider('deepseek/deepseek-v4.1-flash'), 'opencode', 'the AI Gateway Token Pass model keeps the OpenCode green (owner 2026-12-30, regression)');
  assert.equal(modelProvider('openrouter/deepseek/deepseek-v4.1-flash'), '', 'a model we do not know keeps the CLI colour');
  assert.equal(modelProvider('home/someone'), '', 'a path is not a model');
});

test('the left list uses that badge; the cards keep the agent name and the model beside it', () => {
  const side = app.slice(app.indexOf('function syncSide('), app.indexOf('function tickSide('));
  assert.match(side, /sideBadgeHtml\(n\)/);
  assert.doesNotMatch(side, /agentBadgeHtml\(n, \{ model: false \}\)/, 'the old CLI-name badge is gone from the left list');
  const badge = app.slice(app.indexOf('function sideBadgeHtml('), app.indexOf('function sideBadgeHtml(') + 900);
  assert.match(badge, /listBadgeLabel\(st\.model, AGENT_LABEL\[a\] \|\| a\)/);
  assert.match(badge, /modelProvider\(st\.model\) \|\| a/, 'the model decides the colour');
  assert.match(badge, /class="agent \$\{p\}"/, 'the provider keeps its colour');
  assert.match(badge, /escapeHtml\(label\)/, 'the label is escaped');
});

test('the badge has the room it needs', () => {
  assert.match(css, /body\.side-docked \.session-list \.sub \.ag\{ width:84px;/, 'the docked column fits a model name');
  assert.match(css, /\.session-list \.sub \.ag \.agent\{[^}]*text-overflow:ellipsis/, 'a long name is cut, not spilled');
});

test('the docked time keeps its margins tight, so the session name has the room', () => {
  assert.match(css, /body\.side-docked \.session-list \.sub:not\(\.rb\)\{[^}]*gap:3px/, 'a 3 px gap either side of the time');
  assert.match(css, /body\.side-docked \.session-list \.sub \.sst\{ width:34px/, 'the age column is only as wide as 14h44');
});

test('a bot row keeps its columns aligned with the session rows (owner 2026-12-29)', () => {
  // In the docked list the bot's gear must not sit in the row flow: it used to push the model pill 23 px left.
  assert.match(app, /class="edit bset"/, "the bot settings button also rides the row's hover bar");
  assert.match(css, /body\.side-docked \.session-list li\.bot-row \.bgear,\nbody\.side-docked \.session-list li\.bot-row \.bgear\[hidden\]\{ display:none; \}/, 'no standalone gear in the docked row');
  assert.match(css, /body\.side-docked \.session-list li\.bot-row \.bset\{ display:flex !important; \}/, 'the gear is in the docked hover bar');
});
