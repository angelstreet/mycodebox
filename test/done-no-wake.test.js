// Owner 2026-12-03: a session that already ended on STATUS: done is not woken again by a routine lane result (merged, deployed) or by
// the restart-done notice; a returned request is still told. A one-line CSS change was woken twice after its done line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPendingWakes } from '../pending-wakes.js';
import { createIntegrationNotify, saidDone, isQuietState } from '../integration-notify.js';

const DONE = 'Aligned the token line.\n\nSTATUS: done — dock token line aligned · goal: achieved · closing review: docs none needed · leftovers none · unverified none · bugs: none';
const WAITING = 'STATUS: waiting: integration int-1';
const st = (closing) => ({ state: 'done', stall: { closing } });

test('saidDone: the last STATUS line of the closing text decides', () => {
  assert.equal(saidDone(st(DONE)), true);
  assert.equal(saidDone(st(`${DONE}\n\nSTATUS: running: checking`)), false, 'a later line wins');
  for (const c of [WAITING, 'no status here', '', undefined]) assert.equal(saidDone(st(c)), false, String(c));
  assert.equal(saidDone(undefined), false);
  assert.equal(saidDone({ stall: { excerpt: DONE } }), true, 'an excerpt is read when there is no closing text');
  assert.deepEqual(['merged', 'deployed', 'merged_ci_superseded'].map(isQuietState), [true, true, true]);
  assert.equal(isQuietState('returned'), false);
});

function world(closing) {
  const sent = [];
  const notify = createIntegrationNotify({ status: () => st(closing), isRemote: () => false, canSend: () => true, settled: saidDone,
    send: async (s, text) => { sent.push([s, text]); }, feed() {}, digest() {}, managerEvent: async () => {}, log: () => {} });
  return { sent, notify };
}
const req = (state, over = {}) => ({ id: 'int-1', repo: 'mycodebox', branch: 'feat/x', target: 'main', session: 's1', state, sha: 'abcdef1234567890', ...over });

test('a routine result (merged, deployed) is not typed into a session that ended on STATUS: done; a return still is', async () => {
  const done = world(DONE);
  for (const state of ['merged', 'deployed', 'merged_ci_superseded']) {
    const r = await done.notify(req(state));
    assert.equal(r.sent, false, state);
    assert.equal(r.why, 'session already ended on STATUS: done', state);
  }
  assert.equal(done.sent.length, 0, 'nothing typed');
  const back = await done.notify(req('returned', { outcome: 'conflict', reason: 'conflicts: public/style.css' }));
  assert.equal(back.sent, true, 'a return is the session\'s to fix');
  assert.match(done.sent[0][1], /^Integration int-1 \(feat\/x\) returned:/);
  const red = await done.notify(req('deploy_failed', { reason: 'restart refused' }));
  assert.equal(red.sent, true, 'a failed deploy is still told');
});

test('a session that did not end on done gets the result as before', async () => {
  const waiting = world(WAITING);
  const r = await waiting.notify(req('deployed'));
  assert.equal(r.sent, true);
  assert.match(waiting.sent[0][1], /^Integration int-1: merged feat\/x into main at abcdef123456/);
  const noStatus = world('Working on it, no STATUS line');
  assert.equal((await noStatus.notify(req('merged'))).sent, true);
});

test('a kept lane result is dropped at the stop when the session ended on done; the next wake of that session still goes', async () => {
  const sent = [], logs = [];
  let done = false;
  const pw = createPendingWakes({ now: () => 1000, setTimer: () => ({ unref() {} }), clearTimer() {}, canSend: () => true,
    send: async (s, text) => { sent.push(text); }, log: (r) => logs.push(r),
    drop: async (e) => (done && e.by === 'integration' ? 'the session already ended on STATUS: done' : null) });
  pw.add({ session: 's1', key: 'integration:int-1:deployed:s1', text: 'Integration int-1: merged', by: 'integration' });
  pw.add({ session: 's1', key: 'granted:t1', text: 'Lease granted', by: 'lease' });
  done = true;
  assert.equal(await pw.onStop('s1'), 2);
  assert.deepEqual(sent, ['Lease granted'], 'the lane result is not typed, the lease grant is');
  assert.equal(pw.has('s1'), false);
  assert.ok(logs.some((r) => r.type === 'pending_wake_dropped' && r.key === 'integration:int-1:deployed:s1'));
  assert.deepEqual(pw.add({ session: 's1', key: 'integration:int-1:deployed:s1', text: 'again', by: 'integration' }), { dup: true }, 'never queued again');
});

test('without the owner rule (no drop, no settled) every wake is typed: older callers keep their behaviour', async () => {
  const sent = [];
  const pw = createPendingWakes({ now: () => 1000, setTimer: () => ({ unref() {} }), clearTimer() {}, canSend: () => true, send: async (s, text) => { sent.push(text); }, log: () => {} });
  pw.add({ session: 's1', key: 'integration:int-1:deployed:s1', text: 'Integration int-1: merged', by: 'integration' });
  assert.equal(await pw.onStop('s1'), 1);
  assert.deepEqual(sent, ['Integration int-1: merged']);
  const plain = world(DONE);
  const old = createIntegrationNotify({ status: () => st(DONE), isRemote: () => false, canSend: () => true, send: async (s, text) => { plain.sent.push([s, text]); }, feed() {}, digest() {}, managerEvent: async () => {}, log: () => {} });
  assert.equal((await old(req('deployed'))).sent, true);
});

// Owner 2026-12-06: "after integration it should not have to do anything else". A session that closed on its wait for this request with
// the full closing block is not woken by a clean merge / deploy; a bare wait, a wait on another id, or a return still wakes it.
import { closedWaitOn, settledFor } from '../integration-notify.js';
const CLOSED = 'Summary:\nThe Pi now gets 30 fps.\n\nVerification:\n1. pass — 29.9 fps, 0 dropped\n\nSTATUS: waiting: integration int-1';

test('closedWaitOn: the wait names this id and the closing block is there', () => {
  assert.equal(closedWaitOn(st(CLOSED), 'int-1'), true);
  assert.equal(closedWaitOn(st(CLOSED), 'int-2'), false, 'another request');
  assert.equal(closedWaitOn(st(CLOSED), 'int-10'), false, 'no prefix match');
  assert.equal(closedWaitOn(st(WAITING), 'int-1'), false, 'no closing block');
  assert.equal(settledFor(st(DONE), { id: 'int-9' }), true);
});

// 2026-12-07: offline-map-status-report closed on its wait with a deploy still to check; the deployed result was dropped and it slept.
test('closedWaitOn: a closing that still names open work is not settled, so the lane result wakes it', () => {
  const OPEN = 'Summary:\nFixed, deploying now.\n\nVerification\nDone when\tResult\nA tree with over 100 pictures gets them all\tpass in tests, deploy pending\n'
    + 'home icons selected\tfail\nclosing review: leftovers the two icon pictures · unverified the live Settings tree\n\nSTATUS: waiting: integration int-1';
  assert.equal(closedWaitOn(st(OPEN), 'int-1'), false, 'leftovers, unverified, fail and pending rows');
  const UNVERIFIED = CLOSED.replace('\n\nSTATUS', '\nclosing review: leftovers none · unverified the live page\n\nSTATUS');
  assert.equal(closedWaitOn(st(UNVERIFIED), 'int-1'), false, 'unverified only');
  const FAILROW = CLOSED.replace('1. pass', '1. fail');
  assert.equal(closedWaitOn(st(FAILROW), 'int-1'), false, 'a fail row');
  const CLEAN = CLOSED.replace('\n\nSTATUS', '\nclosing review: leftovers none · unverified none\n\nSTATUS');
  assert.equal(closedWaitOn(st(CLEAN), 'int-1'), true, 'nothing open: still settled');
  assert.equal(closedWaitOn(st(CLOSED), 'int-1'), true, 'no closing review line: still settled');
});

// 2026-12-08: offline-map-handover closed on its wait with a free-form closing review that never said
// `leftovers none · unverified none`; the merged result was dropped and the session slept still waiting.
test('closedWaitOn: a free-form closing review that does not say none is not settled', () => {
  const FREEFORM = CLOSED.replace('\n\nSTATUS', '\nClosing review: I did not check every row by eye; three older pictures remain.\n\nSTATUS');
  assert.equal(closedWaitOn(st(FREEFORM), 'int-1'), false, 'a free-form review names work');
  const INLINE = CLOSED.replace('\n\nSTATUS', '\n\nSTATUS')
    .replace('STATUS: waiting: integration int-1', 'STATUS: waiting: integration int-1 · closing review: I did not check every row');
  assert.equal(closedWaitOn(st(INLINE), 'int-1'), false, 'a free-form review on the STATUS line');
  const MENTION = CLOSED.replace('\n\nSTATUS', '\nI updated the closing review: it is now cleaner.\n\nSTATUS');
  assert.equal(closedWaitOn(st(MENTION), 'int-1'), true, 'a passing mention is not the review');
});

test('a clean merge of the awaited request is not typed into a session that closed on its wait; a return is', async () => {
  const sent = [];
  const notify = createIntegrationNotify({ status: () => st(CLOSED), isRemote: () => false, canSend: () => true, settled: settledFor,
    send: async (s, text) => { sent.push([s, text]); }, feed() {}, digest() {}, managerEvent: async () => {}, log: () => {} });
  for (const state of ['merged', 'deployed']) {
    const r = await notify(req(state));
    assert.equal(r.sent, false, state);
    assert.match(r.why, /closed on its wait/);
  }
  assert.equal((await notify(req('returned', { outcome: 'conflict', reason: 'conflicts' }))).sent, true);
  assert.equal((await notify(req('merged', { id: 'int-2' }))).sent, true, 'another request still wakes it');
});

// 2026-12-09 (vpt-player4-1080p30): a session that closed on STATUS: failed was woken twice after its last closing.
// The first wake was a stale "nothing new" its own newer request had covered. The second was a merge whose sha its closing already reported.
// Each wake produced another full closing block.
import { settledWhy, knownResult } from '../integration-notify.js';
const FAILED = 'Summary\n• docs merged\n\nVerification\n1. fail — about 22 fps\n3. pass — merged into main (309d05da62ae, 604c033cb9be).\n\nSTATUS: failed — goal not achieved: about 22 fps';

function failedWorld(closing = FAILED) {
  const sent = [];
  const notify = createIntegrationNotify({ status: () => st(closing), isRemote: () => false, canSend: () => true, settled: settledFor,
    send: async (s, text) => { sent.push([s, text]); }, feed() {}, digest() {}, managerEvent: async () => {}, log: () => {} });
  return { sent, notify };
}

test('a "nothing new" result made obsolete by the session\'s newer request is not typed, whatever the STATUS', async () => {
  const w = failedWorld();
  const r = await w.notify(req('merged', { id: 'int-a', alreadyMerged: true, branchSha: '3d09c0d73cbd00', newerRequest: 'int-b' }));
  assert.equal(r.sent, false);
  assert.match(r.why, /newer request/);
  assert.equal(w.sent.length, 0);
  // without a newer request it is still told: the session may have forgotten to push
  const alone = await w.notify(req('merged', { id: 'int-c', alreadyMerged: true, branchSha: '3d09c0d73cbd00' }));
  assert.equal(alone.sent, true);
  assert.match(w.sent[0][1], /nothing new/);
});

test('a merge whose sha the closing already reports is not typed; an unreported one, or one with an instruction, still is', async () => {
  const w = failedWorld();
  const known = await w.notify(req('merged', { id: 'int-b', sha: '604c033cb9be1111' }));
  assert.equal(known.sent, false);
  assert.match(known.why, /already reports this merge/);
  const other = await w.notify(req('merged', { id: 'int-d', sha: 'aaaaaaaaaaaa1111' }));
  assert.equal(other.sent, true, 'a sha the closing does not name is news');
  const mig = await w.notify(req('merged', { id: 'int-e', sha: '604c033cb9be1111', unappliedMigrations: ['db/001.sql'] }));
  assert.equal(mig.sent, true, 'an unapplied migration is an instruction');
  const dep = await w.notify(req('deployed', { id: 'int-f', sha: '604c033cb9be1111', version: 'v2', env: 'prod' }));
  assert.equal(dep.sent, true, 'a deploy result is not covered by a merge sha');
});

test('knownResult / settledWhy: pure checks', () => {
  assert.equal(knownResult(st(FAILED), req('merged', { sha: '604c033cb9be0000' })), 'reported');
  assert.equal(knownResult(st(FAILED), req('merged', { sha: '604c033cb9be0000', supersededBy: 'ffff' })), null);
  assert.equal(knownResult(st(FAILED), req('returned', { sha: '604c033cb9be0000' })), null);
  assert.equal(knownResult(st(''), req('merged', { sha: '' })), null);
  assert.equal(settledWhy(st(DONE), req('merged')), 'session already ended on STATUS: done');
  assert.equal(settledWhy(st('STATUS: running: x'), req('merged')), null);
});
