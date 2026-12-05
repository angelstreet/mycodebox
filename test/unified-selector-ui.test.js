// Phase 4 of docs/tasks/TASK-284-unified-claude-code-plan.md: the account badge opens the unified seat selector when the
// feature is on, and the legacy account sheet when it is off. Source-shape checks (the repo tests its UI this way): the
// gate, the fallback and the move payload (expectedRevision + idempotencyKey) must stay in public/app.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the account badge routes through the unified seat selector', () => {
  assert.match(app, /querySelector\('\.acct'\)\.onclick = \(e\) => \{ e\.stopPropagation\(\); openSeatOrAccount\(s\.name\); \}/);
});

test('the selector is gated on the server feature flag and falls back to the legacy sheet', () => {
  const fn = app.slice(app.indexOf('async function openSeatOrAccount'), app.indexOf('async function openMoveSheet'));
  assert.match(fn, /refreshUnified\(\)/);
  assert.match(fn, /u\.enabled && agentOf\(name\) === 'claude'/);
  assert.match(fn, /return openAccountSheet\(name\)/);
});

test('the feature flag comes from GET /api/providers and is off on any error', () => {
  const fn = app.slice(app.indexOf('async function refreshUnified'), app.indexOf('async function openSeatOrAccount'));
  assert.match(fn, /fetch\('\/api\/providers'\)/);
  assert.match(fn, /catch \{ \/\* off on any error \*\/ \}/);
});

test('the move posts expectedRevision and an idempotency key to the move route', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'));
  assert.match(fn, /\/api\/sessions\/\$\{encodeURIComponent\(name\)\}\/move-options/);
  assert.match(fn, /\/move`, \{ method: 'POST'/);
  assert.match(fn, /expectedRevision: rev/);
  assert.match(fn, /idempotencyKey: key/);
});

test('the seat sheet shows the usage naming when the server supplies it', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'));
  assert.match(fn, /o\.displayLabel \|\| o\.label/);
  assert.match(fn, /o\.displayDetail/);
});

test('a seat with model choices (MiniMax M3/M4) moves on the picked model, M3 preselected', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'));
  assert.match(fn, /data-model/);
  assert.match(fn, /o\.defaultModel/);
  assert.match(fn, /model: pick\.value/);
});

test('the seat action is a compact Switch button, with no helper line', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'));
  assert.match(fn, /sbtn-seat/);
  assert.match(fn, />Switch</);
  assert.doesNotMatch(fn, /Moving parks the session and resumes it there/);
});

test('a waiting-idle move (HTTP 202) is reported, never claimed as done', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'));
  assert.match(fn, /r\.status === 202/);
  assert.match(fn, /will move when its turn ends/);
});
