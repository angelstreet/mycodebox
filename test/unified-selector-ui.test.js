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
  assert.match(fn, /sendJson\(`\/api\/sessions\/\$\{encodeURIComponent\(name\)\}\/move`, payload\)/);
  assert.match(fn, /expectedRevision: rev/);
  assert.match(fn, /idempotencyKey: key/);
});

test('the seat sheet shows the usage naming when the server supplies it', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'));
  assert.match(fn, /o\.displayLabel \|\| o\.label/);
  assert.doesNotMatch(fn, /o\.displayDetail/, 'the sheet keeps one line per seat (owner 2026-12-05)');
});

test('a seat moves on the picked model, its documented default preselected', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'));
  assert.match(fn, /data-model/);
  assert.match(fn, /o\.defaultModel/);
  assert.match(fn, /o\.modelLabels/, 'an OpenCode choice shows the New session name and carries the proxy id');
  assert.match(fn, /model: pick\.value/);
  assert.doesNotMatch(fn, /models\.length > 1/, 'every eligible seat offers its models, like the New session dialog');
});

test('the seat action is a compact Switch button, on a single line', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'), app.indexOf('// Accounts panel actions'));
  assert.match(fn, /sbtn-seat/);
  assert.match(fn, />Switch</);
  assert.doesNotMatch(fn, /Moving parks the session and resumes it there/);
  assert.doesNotMatch(fn, /<small>/, 'one line per seat: no detail line under the name');
});

test('a waiting-idle move (HTTP 202) is reported, never claimed as done', () => {
  const fn = app.slice(app.indexOf('async function openMoveSheet'));
  assert.match(fn, /r\.status === 202/);
  assert.match(fn, /will move when its turn ends/);
});
