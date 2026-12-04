import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createMoveTransaction, verifyTarget, verifyTimeoutReason, verifyWindowMs, moveJournalFile, sessionKillRefusedDuringMove, TERMINAL } from '../move-transaction.js';

const NOW = 1_800_000_000_000;

function rig({ busy = false, failStop = false, failStart = false, failVerify = false, restoreOk = true, startProc = 'p2', keepSource = false } = {}) {
  const dir = tmp('move-tx-');
  const file = moveJournalFile(dir);
  const log = [];
  let procs = [{ processId: 'p1', seat: 'claude:seat-a' }];
  let busyVal = busy;
  let restores = 0, starts = 0;
  const effects = {
    isBusy: async () => { log.push('busy'); return busyVal ? 'working' : null; },
    identity: async () => { log.push('identity'); return procs[0] ? { ...procs[0] } : null; },
    collectRecovery: async () => { log.push('collect'); return { goal: 'keep me', pendingInputs: 1 }; },
    stop: async () => { log.push('stop'); if (failStop) throw new Error('synthetic stop failure'); if (!keepSource) procs = []; },
    start: async (_s, target) => { log.push('start'); starts += 1; if (failStart) throw new Error('synthetic start failure'); procs = [{ processId: startProc, seat: target.id, conversationId: 'same-conversation' }]; return { processId: startProc, conversationId: 'same-conversation' }; },
    verify: async () => { log.push('verify'); if (failVerify) return { ok: false, reason: 'not attached' }; return { ok: true, seat: 'claude:seat-b', processId: startProc }; },
    snapshot: async () => ({ processes: procs.map((p) => ({ ...p })) }),
    restore: async () => { log.push('restore'); restores += 1; if (restoreOk) { procs = [{ processId: 'p1', seat: 'claude:seat-a' }]; return { ok: true }; } return { ok: false, reason: 'source unavailable' }; },
  };
  const tx = createMoveTransaction({ file, effects, now: () => NOW });
  return {
    dir, file, tx, log, effects,
    setBusy: (v) => { busyVal = v; }, setProcs: (v) => { procs = v; }, procs: () => procs,
    counts: () => ({ restores, starts }),
  };
}

const req = (over = {}) => ({
  session: 'task', from: 'claude:seat-a', to: 'claude:seat-b', expectedRevision: 0,
  idempotencyKey: 'idem-1', plan: { target: { id: 'claude:seat-b' } }, ...over,
});

test('a move blocks external session closes but permits its explicit internal stop', () => {
  assert.equal(sessionKillRefusedDuringMove({ moveActive: false }), false);
  assert.equal(sessionKillRefusedDuringMove({ moveActive: true }), true);
  assert.equal(sessionKillRefusedDuringMove({ moveActive: true, internalMoveStop: true }), false);
});

function journalRecord(over = {}) {
  const now = NOW;
  return {
    id: 'rec-1', session: 'task', idempotencyKey: 'idem-1', revision: 1, baseRevision: 0,
    request: { from: 'claude:seat-a', to: 'claude:seat-b', at: now },
    state: 'starting', source: { processId: 'p1', seat: 'claude:seat-a' }, target: { processId: 'p2', id: 'claude:seat-b' },
    recovery: { pendingInputs: [] }, history: [{ state: 'requested', at: now }], createdAt: now, updatedAt: now,
    ...over,
  };
}

function seed(file, record) {
  writeFileSync(file, JSON.stringify({ version: 1, sessions: { [record.session]: record } }, null, 2));
}

test('happy native move: stop, start, verify, one input delivery, revision committed', async () => {
  const e = rig();
  const out = await e.tx.request(req());
  assert.equal(out.ok, true);
  assert.equal(out.state, 'committed');
  assert.equal(out.revision, 1);
  assert.deepEqual(out.inputHandover, { owner: 'send-queue', pending: 1 });
  assert.deepEqual(e.log.filter((x) => x !== 'busy'), ['identity', 'collect', 'identity', 'stop', 'start', 'verify']);
  const rec = e.tx.view('task');
  assert.equal(rec.state, 'committed');
  assert.equal(rec.resultRevision, 1);
  assert.equal(rec.source.processId, 'p1');
  assert.equal(rec.target.processId, 'p2');
  assert.equal(rec.history.map((h) => h.state).join(','), 'requested,stopping,starting,verifying,committed');
  assert.deepEqual(e.counts(), { restores: 0, starts: 1 });
});

test('same-target and dry-run are no-ops and write nothing', async () => {
  const dir = tmp('move-tx-noop-');
  const file = moveJournalFile(dir);
  const e = rig();
  e.tx = createMoveTransaction({ file, effects: e.effects, now: () => NOW });
  const same = await e.tx.request(req({ to: 'claude:seat-a' }));
  assert.deepEqual(same, { ok: true, state: 'noop', noop: true, revision: 0, id: null });
  const dry = await e.tx.request(req({ dryRun: true, plan: { transition: 'stop-and-resume' } }));
  assert.equal(dry.dryRun, true);
  assert.equal(dry.state, 'planned');
  assert.deepEqual(e.log, []);
  assert.throws(() => readFileSync(file, 'utf8'), /ENOENT/);
});

test('a different in-flight key is refused before side effects', async () => {
  const e = rig({ busy: true });
  await e.tx.request(req());
  await assert.rejects(() => e.tx.request(req({ expectedRevision: 1, idempotencyKey: 'idem-2' })), /already in progress/);
  assert.equal(e.counts().starts, 0);
});

test('a stale revision is refused after a committed move', async () => {
  const e = rig();
  await e.tx.request(req());
  await assert.rejects(() => e.tx.request(req({ idempotencyKey: 'idem-2', expectedRevision: 0, from: 'claude:seat-b', to: 'claude:seat-a', plan: { target: { id: 'claude:seat-a' } } })), /stale revision/);
  assert.equal(e.counts().starts, 1);
});

test('busy session parks the move at waiting-idle and retry finishes it once', async () => {
  const e = rig({ busy: true });
  const first = await e.tx.request(req());
  assert.equal(first.ok, false);
  assert.equal(first.state, 'waiting-idle');
  assert.equal(first.retryable, true);
  assert.equal(e.tx.view('task').state, 'waiting-idle');
  assert.equal(e.counts().starts, 0);
  e.setBusy(false);
  const out = await e.tx.retry({ session: 'task', idempotencyKey: 'idem-1' });
  assert.equal(out.ok, true);
  assert.equal(out.state, 'committed');
  assert.equal(out.revision, 1);
  assert.equal(e.counts().starts, 1);
});

test('idempotent repeat returns the same result with no new effects', async () => {
  const e = rig();
  const a = await e.tx.request(req());
  const before = e.log.length;
  const b = await e.tx.request(req());
  assert.equal(b.idempotent, true);
  assert.equal(b.state, 'committed');
  assert.equal(b.revision, a.revision);
  assert.equal(e.log.length, before);
});

test('stop failure restores the source and never starts a target', async () => {
  const e = rig({ failStop: true });
  const out = await e.tx.request(req());
  assert.equal(out.ok, false);
  assert.equal(out.state, 'rolled-back');
  assert.equal(out.restored, true);
  assert.equal(e.counts().starts, 0);
  assert.equal(e.counts().restores, 0, 'a still-present source is verified, not resumed');
  assert.equal(e.tx.revisionOf('task'), 0);
});

test('a source that will not stop is not replaced by a second agent', async () => {
  const e = rig({ keepSource: true });
  const out = await e.tx.request(req());
  assert.equal(out.ok, false);
  assert.equal(out.state, 'rolled-back');
  assert.equal(out.code, 'source-still-running');
  assert.equal(e.counts().starts, 0);
});

test('start failure restores when possible, and says failed when it cannot', async () => {
  const ok = rig({ failStart: true });
  const a = await ok.tx.request(req());
  assert.equal(a.state, 'rolled-back');
  assert.equal(ok.counts().starts, 1);
  const bad = rig({ failStart: true, restoreOk: false });
  const b = await bad.tx.request(req());
  assert.equal(b.state, 'failed');
  assert.equal(b.restored, false);
  assert.equal(bad.tx.view('task').sourceAlive, false);
});

test('verify failure never claims success and never leaves a false rollback', async () => {
  const e = rig({ failVerify: true, restoreOk: false });
  const out = await e.tx.request(req());
  assert.equal(out.ok, false);
  assert.equal(out.state, 'failed');
  assert.equal(out.code, 'verify-failed');
  assert.equal(out.restored, false);
});

test('recovery at every persisted boundary: no second launch, source or target identity decides', async () => {
  const cases = [
    { state: 'requested', procs: [{ processId: 'p1' }], expect: 'rolled-back' },
    { state: 'waiting-idle', procs: [], expect: 'rolled-back' },
    { state: 'stopping', procs: [{ processId: 'p1' }], expect: 'rolled-back' },
    { state: 'stopping', procs: [], expect: 'failed' },
    { state: 'starting', procs: [{ processId: 'p2' }], expect: 'committed' },
    { state: 'starting', procs: [{ processId: 'p1' }, { processId: 'p2' }], expect: 'failed' },
    { state: 'verifying', procs: [{ processId: 'p2' }], expect: 'committed' },
    { state: 'verifying', procs: [], expect: 'failed' },
    { state: 'verifying', procs: [{ processId: 'p1' }], expect: 'rolled-back' },
  ];
  for (const c of cases) {
    const e = rig();
    seed(e.file, journalRecord({ state: c.state }));
    const tx = createMoveTransaction({ file: e.file, effects: { ...e.effects, snapshot: async () => ({ processes: c.procs }) }, now: () => NOW });
    const out = await tx.recover();
    const rec = tx.view('task');
    assert.equal(rec.state, c.expect, `${c.state} with ${c.procs.map((p) => p.id).join('+') || 'no process'}`);
    assert.equal(e.counts().starts, 0, 'recovery never launches');
    assert.ok(out.committed.length + out.rolledBack.length + out.failed.length === 1);
  }
});

test('recovered commit verifies the target and keeps the revision', async () => {
  const e = rig();
  seed(e.file, journalRecord({ state: 'verifying' }));
  const tx = createMoveTransaction({ file: e.file, effects: { ...e.effects, snapshot: async () => ({ processes: [{ processId: 'p2' }] }) }, now: () => NOW });
  const out = await tx.recover();
  assert.deepEqual(out.committed.map((x) => x.session), ['task']);
  const rec = tx.view('task');
  assert.equal(rec.state, 'committed');
  assert.equal(rec.resultRevision, 1);
  assert.equal(rec.verified.recovered, true);
});

test('after restart, a second request sees the committed revision and a rerun does not double charge', async () => {
  const e = rig();
  await e.tx.request(req());
  const reloaded = createMoveTransaction({ file: e.file, effects: e.effects, now: () => NOW });
  assert.equal(reloaded.revisionOf('task'), 1);
  const again = await reloaded.request(req({ idempotencyKey: 'idem-1', expectedRevision: 1 }));
  assert.equal(again.idempotent, true);
  const next = await reloaded.request(req({ idempotencyKey: 'idem-2', expectedRevision: 1, from: 'claude:seat-b', to: 'claude:seat-a', plan: { target: { id: 'claude:seat-a' } } }));
  assert.equal(next.ok, true);
  assert.equal(next.revision, 2);
  assert.ok(TERMINAL.has(reloaded.view('task').state));
});

test('a failed move replays honestly and an idempotency key is bound to its payload', async () => {
  const e = rig({ failStart: true, restoreOk: false });
  const first = await e.tx.request(req());
  assert.equal(first.ok, false);
  assert.equal(first.state, 'failed');
  const before = e.log.length;
  const again = await e.tx.request(req());
  assert.equal(again.ok, false);
  assert.equal(again.idempotent, true);
  assert.equal(again.state, 'failed');
  assert.match(again.error, /synthetic start failure/);
  assert.equal(e.log.length, before);
  await assert.rejects(() => e.tx.request(req({ to: 'claude:seat-c' })), (err) => err.reason === 'idempotency-mismatch');
});

test('cancel reverses a waiting move before any side effect', async () => {
  const e = rig({ busy: true });
  await e.tx.request(req());
  const out = await e.tx.cancel({ session: 'task', idempotencyKey: 'idem-1' });
  assert.equal(out.ok, true);
  assert.equal(out.state, 'rolled-back');
  assert.equal(out.cancelled, true);
  assert.equal(e.tx.isActive('task'), false);
  assert.equal(e.counts().starts, 0);
});

test('retryWaiting retries only parked moves and revalidates the source', async () => {
  const e = rig({ busy: true });
  await e.tx.request(req());
  assert.equal(e.tx.isActive('task'), true);
  e.setBusy(false);
  const out = await e.tx.retryWaiting();
  assert.equal(out.length, 1);
  assert.equal(out[0].state, 'committed');
  assert.equal(e.tx.isActive('task'), false);
});

test('a source that changed while parked is never stopped for the old move', async () => {
  const e = rig({ busy: true });
  await e.tx.request(req());
  e.setProcs([{ processId: 'p3', seat: 'claude:seat-b' }]);
  e.setBusy(false);
  const out = await e.tx.retry({ session: 'task', idempotencyKey: 'idem-1' });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'source-changed');
  assert.equal(e.counts().starts, 0);
  assert.equal(e.counts().restores, 0);
});

test('the selected model and effort reach the start effect', async () => {
  const e = rig();
  let seen = null;
  const tx = createMoveTransaction({ file: e.file, now: () => NOW, effects: { ...e.effects,
    start: async (_s, target) => { seen = target; return { processId: 'p2' }; } } });
  const out = await tx.request(req({ model: 'sonnet', effort: 'high', plan: { target: { id: 'claude:seat-b', model: 'sonnet', effort: 'high' } } }));
  assert.equal(out.ok, true);
  assert.equal(seen.model, 'sonnet');
  assert.equal(seen.effort, 'high');
  assert.equal(tx.view('task').request.model, 'sonnet');
  assert.equal(tx.view('task').request.effort, 'high');
});

test('an injected shared lock is used and a rejection does not poison later operations', async () => {
  const e = rig();
  let locks = 0;
  const lock = async (_s, fn) => { locks += 1; return fn(); };
  const tx = createMoveTransaction({ file: e.file, effects: e.effects, now: () => NOW, lock });
  await assert.rejects(() => tx.request(req({ expectedRevision: 9 })), /stale revision/);
  const out = await tx.request(req({ expectedRevision: 0 }));
  assert.equal(out.ok, true);
  assert.ok(locks >= 2);
});

test('recovery reconciles a verify-failed record when the target is in fact attached', async () => {
  const e = rig();
  seed(e.file, journalRecord({ state: 'failed', errorCode: 'verify-failed', error: 'verification failed', target: { processId: 'p2' } }));
  const tx = createMoveTransaction({ file: e.file, effects: { ...e.effects, snapshot: async () => ({ processes: [{ processId: 'p2' }] }) }, now: () => NOW });
  const out = await tx.recover();
  assert.deepEqual(out.committed.map((x) => x.session), ['task']);
  assert.equal(tx.view('task').state, 'committed');
  assert.equal(e.counts().starts, 0);
});

test('recovery leaves a verify-failed record alone when the target is not attached', async () => {
  const e = rig();
  seed(e.file, journalRecord({ state: 'failed', errorCode: 'verify-failed', target: { processId: 'p2' } }));
  const tx = createMoveTransaction({ file: e.file, effects: { ...e.effects, snapshot: async () => ({ processes: [] }) }, now: () => NOW });
  await tx.recover();
  assert.equal(tx.view('task').state, 'failed');
});

test('verify timeout message tells never-attached from still-booting and warns the switch may have happened', () => {
  const never = verifyTimeoutReason(false);
  const booting = verifyTimeoutReason(true);
  assert.match(never, /no target agent attached/);
  assert.match(booting, /may still be booting/);
  for (const m of [never, booting]) assert.match(m, /may have switched anyway/);
});

test('verify window is configurable within bounds and the message names the real seconds', () => {
  assert.equal(verifyWindowMs({}), 15000);
  assert.equal(verifyWindowMs({ GHOSTY_MOVE_VERIFY_MS: '40000' }), 40000);
  assert.equal(verifyWindowMs({ GHOSTY_MOVE_VERIFY_MS: '5' }), 15000);
  assert.equal(verifyWindowMs({ GHOSTY_MOVE_VERIFY_MS: 'x' }), 15000);
  assert.match(verifyTimeoutReason(false, 40000), /within 40 s/);
});

test('reconcileFailed (retry timer) corrects a recent failed move without a restart, and ignores old ones', async () => {
  const e = rig();
  seed(e.file, journalRecord({ state: 'failed', errorCode: 'verify-failed', updatedAt: NOW }));
  const tx = createMoveTransaction({ file: e.file, effects: { ...e.effects, snapshot: async () => ({ processes: [{ processId: 'p2' }] }) }, now: () => NOW });
  assert.equal((await tx.reconcileFailed()).length, 1);
  assert.equal(tx.view('task').state, 'committed');
  const e2 = rig();
  seed(e2.file, journalRecord({ state: 'failed', errorCode: 'verify-failed', updatedAt: NOW - 3600000 }));
  const tx2 = createMoveTransaction({ file: e2.file, effects: { ...e2.effects, snapshot: async () => ({ processes: [{ processId: 'p2' }] }) }, now: () => NOW });
  assert.equal((await tx2.reconcileFailed()).length, 0);
  assert.equal(tx2.view('task').state, 'failed');
});

// suggestion 1: the unifiedVerify loop is tested through verifyTarget (server.js cannot be imported).
function clockRig() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}
const argOf = (args, f) => (new RegExp(`${f}\\s+(\\S+)`).exec(args || '') || [])[1] || null;

test('verifyTarget: never attached gives the never-attached message after the window', async () => {
  const r = await verifyTarget({ name: 's', target: { account: 'b' }, look: async () => null, arg: argOf, windowMs: 15000, ...clockRig() });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no target agent attached within 15 s/);
  assert.match(r.reason, /may have switched anyway/);
});

test('verifyTarget: a process seen but not matching extends the window once and says booting', async () => {
  const c = clockRig();
  const r = await verifyTarget({ name: 's', target: { account: 'b' }, look: async () => ({ processId: 1, account: 'a', args: '' }), arg: argOf, windowMs: 15000, ...c });
  assert.equal(r.ok, false);
  assert.match(r.reason, /started but was not confirmed.*within 30 s.*may still be booting/);
  assert.ok(c.now() >= 30000);
});

test('verifyTarget: a slow boot that matches inside the extension succeeds', async () => {
  const c = clockRig();
  const look = async () => (c.now() < 20000 ? { processId: 1, account: 'a', args: '' } : { processId: 2, account: 'b', args: '--model m --effort high' });
  const r = await verifyTarget({ name: 's', target: { account: 'b', model: 'm', effort: 'high' }, look, arg: argOf, windowMs: 15000, ...c });
  assert.equal(r.ok, true);
  assert.equal(r.processId, 2);
  assert.equal(r.model, 'm');
});

test('verifyTarget: wrong model does not match', async () => {
  const r = await verifyTarget({ name: 's', target: { model: 'x' }, look: async () => ({ processId: 1, account: 'a', args: '--model y' }), arg: argOf, windowMs: 2000, ...clockRig() });
  assert.equal(r.ok, false);
});
