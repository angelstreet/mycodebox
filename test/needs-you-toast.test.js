// The "<session> needs you" toast and browser notification follow the NEEDS YOU rule (isOwnersTurn): a stop routed to the session's starter or
// to the manager pops nothing on the owner's screen (owner 2026-11-30; found on the live dashboard: a starter-routed child still toasted).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isOwnersTurn } from '../public/ask-model.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const start = app.indexOf('function alertTransitions() {');
const end = app.indexOf('\n}\n', start) + 2;
const src = app.slice(start, end);

function run(status) {
  const toasts = [];
  const state = { sessions: Object.keys(status).map((name) => ({ name })), status, prevState: Object.fromEntries(Object.keys(status).map((n) => [n, 'working'])), workStart: {}, doneToasted: {} };
  const f = new Function('state', 'stateOf', 'isOwnersTurn', 'toast', 'displayName', 'navigator', 'document', `${src}; return alertTransitions;`)(
    state, (n) => state.status[n]?.state || 'offline', isOwnersTurn, (t) => toasts.push(t), (n) => n, {}, { hidden: false });
  f();
  return toasts;
}

test('a needs-owner stop toasts the owner; the same stop routed to its starter does not', () => {
  const stop = { state: 'waiting', stall: { status: 'needs-owner', case: 'needs_owner', question: 'which layout?' } };
  assert.match(src, /isOwnersTurn\(state\.status\[s\.name\]\)/);
  assert.deepEqual(run({ plain: { ...stop } }), ['plain needs you']);
  assert.deepEqual(run({ kid: { ...stop, starter: 'lead' } }), []);
  assert.deepEqual(run({ kid: { ...stop, starter: 'lead' }, plain: { ...stop } }), ['plain needs you']);
});
