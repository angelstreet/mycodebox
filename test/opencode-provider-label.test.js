// OpenCode Go is a flat monthly plan like the others (owner 2026-12-03: "opencode as also monthly"), so the
// usage sheets name it like Anthropic, OpenAI and MiniMax instead of showing a raw agent id.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providersHtml } from '../public/usage-view.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const usageView = readFileSync(new URL('../public/usage-view.js', import.meta.url), 'utf8');

const opencodeModel = { agent: 'opencode', total: 50000, cost: null, input: 10, output: 20, cache_read: 30, cache_creation: 0, unpriced: 2 };
const ui = { view: 'overview', dim: 'model', range: 7, selDay: null, f: { agent: '', project: '', q: '' }, openAgents: new Set() };

test('both usage sheets name OpenCode like the other providers', () => {
  assert.match(usageView, /opencode: 'OpenCode'/);
  assert.match(app, /opencode: 'OpenCode'/);
});

test('the providers section says OpenCode, and its flat fee is a dash, never $0', () => {
  const h = providersHtml({ today: { perModel: { 'opencode/big-pickle': opencodeModel } } }, 'today', [], ui);
  assert.match(h, /OpenCode/);
  assert.doesNotMatch(h, />opencode</, 'not the raw agent id');
  assert.match(h, /&mdash;/, 'no list price: a dash, never $0');
  assert.doesNotMatch(h, /\$0\.00/, 'a flat monthly plan is never a measured zero');
});
