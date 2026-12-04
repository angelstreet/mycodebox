// The provider of a call is the API that served it (usage.js `providerOfModel`), and both sheets name it like
// the New session dialog: OpenCode (Go) is a flat monthly plan like the others (owner 2026-12-03).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providersHtml } from '../public/usage-view.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const usageView = readFileSync(new URL('../public/usage-view.js', import.meta.url), 'utf8');
const usage = readFileSync(new URL('../public/usage.js', import.meta.url), 'utf8');

const opencodeModel = { agent: 'opencode', total: 50000, cost: null, input: 10, output: 20, cache_read: 30, cache_creation: 0, unpriced: 2 };
const ui = { view: 'overview', dim: 'model', range: 7, selDay: null, f: { agent: '', project: '', q: '' }, openAgents: new Set() };

test('the provider names live in one place, and both sheets use them', () => {
  assert.match(usage, /opencode: 'OpenCode'/);
  assert.match(usageView, /providerLabel\(providerOfModel\(/);
  assert.match(app, /providerLabel\(providerOfModel\(/);
});

test('the providers section says OpenCode, and its flat fee is a dash, never $0', () => {
  const h = providersHtml({ today: { perModel: { 'opencode/big-pickle': opencodeModel } } }, 'today', [], ui);
  assert.match(h, /OpenCode/);
  assert.doesNotMatch(h, />opencode</, 'not the raw agent id');
  assert.match(h, /&mdash;/, 'no list price: a dash, never $0');
  assert.doesNotMatch(h, /\$0\.00/, 'a flat monthly plan is never a measured zero');
});
