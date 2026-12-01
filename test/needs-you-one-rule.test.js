// Owner 2026-11-30 (critical): a session stopped on "STATUS: needs-owner: which route ... [1 paid developer account (99 USD/year) / 2 ...]"
// showed teal (manager) in the list and on its card, not red. Three parts, each failing before this change:
//   1. the open tab ran the code from before the owner-step fix: nothing reloads a tab on a deploy unless sw.js changes (frontend-build.js,
//      public/build-reload.js);
//   2. the badge and the sort order read displayState alone, the dot and filters needsOwnerNow: one rule now (ask-model.js shownState);
//   3. a manager-started stop on a payment was not an owner step unless its wording also named an Apple ID (owner-step.js).
// Also depends on app.js, state.js, sw.js, server.js. All names are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, utimesSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { shownState, isOwnersTurn } from '../public/ask-model.js';
import { ownerStepOf } from '../owner-step.js';
import { buildStep, RELOAD_GAP_MS } from '../public/build-reload.js';
import { frontendBuildOf, createFrontendBuild } from '../frontend-build.js';

const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const shown = (st) => shownState('s1', { s1: st }, [{ name: 's1' }], []);
const needsOwner = (question) => ({ case: 'owner_decision', status: 'needs-owner', no_status: false, source: 'rule', question, at: '2026-11-30T14:47:32.275Z' });
// the server's row for a manager-started session (server.js: ownerStep from owner-step.js)
const managerRow = (stall, extra = {}) => { const step = ownerStepOf({ name: 's1', stall, asks: [] }); return { state: 'done', managerStarted: true, stall, ...(step ? { ownerStep: step } : {}), ...extra }; };

const ROUTE = 'which route for our app on a real TV box? [1 paid developer account (about 99 USD/year), I install it remotely / 2 a box at your home, free Apple ID / 3 simulator only for now]';
const MONEY_ONLY = 'which route for our app on a real TV box? [1 paid developer account (99 USD/year), I install it remotely / 2 simulator only for now]';

test('the reported stop, replayed with its live status fields, reads needs you on every surface', () => {
  const st = managerRow(needsOwner(ROUTE), { reporter: { backgroundWork: 1, crons: 0 } });
  assert.equal(st.ownerStep, 'line');
  assert.equal(shown(st), 'waiting');
  assert.equal(isOwnersTurn(st), true);
});

test('a manager-started stop on a payment alone is an owner step (red), a technical needs-owner stop stays the manager\'s (teal)', () => {
  assert.equal(shown(managerRow(needsOwner(MONEY_ONLY))), 'waiting');
  for (const q of ['should I pay for a 20 EUR plan or keep the free tier?', 'buy a licence for the tool? [1 yes / 2 no]', 'renew the subscription to the paid plan?']) {
    assert.equal(shown(managerRow(needsOwner(q))), 'waiting', q);
  }
  for (const q of ['which of the two merge orders? [1 / 2]', 'retry the run on the other box?', 'the script reads $1 as the port: keep it?', 'raise the timeout to 99 s?']) {
    assert.equal(shown(managerRow(needsOwner(q))), 'manager', q);
  }
});

test('an owner-started needs-owner stop: one colour for the dot, the badge and the sort order (shownState)', () => {
  const st = { state: 'done', stall: needsOwner('which poster do you want? [A / B]'), triage: null };
  assert.equal(shown(st), 'waiting');
  const app = src('public/app.js');
  assert.match(app, /const vstateOf = \(name\) => shownState\(/);
  assert.match(app, /const listStateOf = vstateOf;/);
  assert.doesNotMatch(app, /displayStateOf\(|needsOwnerNow\(/, 'app.js colours a session only through shownState');
});

test('running stays green, accepted or answered stays not red', () => {
  assert.equal(shown({ state: 'working', managerStarted: true, stall: needsOwner(ROUTE), ownerStep: 'line' }), 'working');
  assert.equal(shown({ state: 'working', stall: null }), 'working');
  assert.notEqual(shown(managerRow(needsOwner(ROUTE), { acceptedFinal: { at: 1 } })), 'waiting');
  assert.equal(shown({ state: 'done', stall: needsOwner('pick A or B'), ownerStop: 'manager' }), 'done');
});

test('an open tab reloads once when the served files change, never in a loop', () => {
  assert.deepEqual(buildStep({ loaded: '', incoming: 'a1' }), { loaded: 'a1', reload: false });
  assert.deepEqual(buildStep({ loaded: 'a1', incoming: 'a1' }), { loaded: 'a1', reload: false });
  assert.deepEqual(buildStep({ loaded: 'a1', incoming: undefined }), { loaded: 'a1', reload: false });   // an older server sends none
  assert.deepEqual(buildStep({ loaded: 'a1', incoming: 'b2', lastReloadAt: 0, now: 1e12 }), { loaded: 'a1', reload: true });
  assert.equal(buildStep({ loaded: 'a1', incoming: 'b2', lastReloadAt: 1e12, now: 1e12 + RELOAD_GAP_MS - 1 }).reload, false);
  const app = src('public/app.js');
  assert.match(app, /msg\.type === 'status'\) \{\s*onBuild\(msg\.build\);/);
  assert.match(src('server.js'), /type: 'status', status: pageStatus\(status\), build: frontendBuild\.get\(\)/);
  assert.match(src('server.js'), /type: 'status', status: pageStatus\(known\.status\), build: frontendBuild\.get\(\)/);
  assert.match(src('public/sw.js'), /'\/build-reload\.js'/);
});

test('the build id follows the served files only', () => {
  const dir = tmp('build-'); mkdirSync(join(dir, 'vendor'));
  writeFileSync(join(dir, 'app.js'), 'a'); writeFileSync(join(dir, 'icon-192.png'), 'p');
  const b1 = frontendBuildOf(dir);
  assert.match(b1, /^[0-9a-f]{12}$/);
  writeFileSync(join(dir, 'icon-192.png'), 'pp'); writeFileSync(join(dir, 'vendor', 'x.js'), 'v');
  assert.equal(frontendBuildOf(dir), b1);
  utimesSync(join(dir, 'app.js'), new Date(), new Date(Date.now() + 5000));
  assert.notEqual(frontendBuildOf(dir), b1);
  assert.equal(frontendBuildOf(join(dir, 'missing')), '');
  let t = 0; const fb = createFrontendBuild({ dir, ttlMs: 1000, now: () => t });
  const first = fb.get(); writeFileSync(join(dir, 'app.js'), 'changed');
  assert.equal(fb.get(), first);
  t = 1000; assert.notEqual(fb.get(), first);
});
