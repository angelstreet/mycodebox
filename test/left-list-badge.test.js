// The badge of the left list shows the model a session runs, not the word "claude" (owner 2026-12-03: with the unified seats
// every session runs Claude Code, so the CLI name says nothing). A pane still on its own CLI keeps the CLI name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { listBadgeLabel } from '../public/state.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('a Claude Code session shows the model it runs', () => {
  assert.equal(listBadgeLabel('claude', 'Opus 5.5', 'claude'), 'Opus 5.5');
  assert.equal(listBadgeLabel('claude', 'Sonnet 5.5', 'claude'), 'Sonnet 5.5');
  assert.equal(listBadgeLabel('claude', 'minimax/MiniMax-M3', 'claude'), 'MiniMax-M3', 'the vendor prefix is dropped');
});

test('a session still on its own CLI keeps the CLI name', () => {
  assert.equal(listBadgeLabel('codex', 'gpt-6.1-terra', 'codex'), 'codex');
  assert.equal(listBadgeLabel('minimax', 'M3', 'minimax'), 'minimax');
  assert.equal(listBadgeLabel('opencode', 'deepseek/deepseek-v4.1-flash:free', 'opencode'), 'opencode');
});

test('a Claude session whose model is not known yet falls back to the CLI name', () => {
  assert.equal(listBadgeLabel('claude', '', 'claude'), 'claude');
  assert.equal(listBadgeLabel('claude', null, 'claude'), 'claude');
  assert.equal(listBadgeLabel('claude', undefined, 'claude'), 'claude');
});

test('a long model id is cut, never spills on the age', () => {
  assert.equal(listBadgeLabel('claude', 'deepseek/deepseek-v4.1-flash:free', 'claude'), 'deepseek-v4…');
  assert.equal(listBadgeLabel('claude', 'claude-sonnet-4-6', 'claude'), 'claude-sonn…');
});

test('the left list uses that badge; the cards keep the agent name and the model beside it', () => {
  const side = app.slice(app.indexOf('function syncSide('), app.indexOf('function tickSide('));
  assert.match(side, /sideBadgeHtml\(n\)/);
  assert.doesNotMatch(side, /agentBadgeHtml\(n, \{ model: false \}\)/, 'the old CLI-name badge is gone from the left list');
  const badge = app.slice(app.indexOf('function sideBadgeHtml('), app.indexOf('function sideBadgeHtml(') + 900);
  assert.match(badge, /listBadgeLabel\(a, st\.model, AGENT_LABEL\[a\] \|\| a\)/);
  assert.match(badge, /class="agent \$\{a\}"/, 'the provider keeps its colour');
  assert.match(badge, /escapeHtml\(label\)/, 'the label is escaped');
});

test('the badge has the room it needs', () => {
  assert.match(css, /body\.side-docked \.session-list \.sub \.ag\{ width:96px;/, 'the docked column fits a model name');
  assert.match(css, /\.session-list \.sub \.ag \.agent\{[^}]*text-overflow:ellipsis/, 'a long name is cut, not spilled');
});
