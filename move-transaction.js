// Durable per-session move transaction (docs/tasks/TASK-284-unified-claude-code-plan.md, phase 2).
// One journal per session, intent written before every side effect, one lock shared by manual moves and recovery.
// The module never launches a second agent: recovery only verifies or rolls back what the journal says already exists.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

export const STATES = ['requested', 'waiting-idle', 'stopping', 'starting', 'verifying', 'committed', 'failed', 'rolled-back'];
export const TERMINAL = new Set(['committed', 'failed', 'rolled-back']);
export const SIDE_EFFECT_STATES = new Set(['stopping', 'starting', 'verifying']);

// External close requests stay blocked during a move. The transaction's own stop effect must be able to close its
// parked pane, so it passes an explicit internalMoveStop capability rather than relying on an actor label.
export function sessionKillRefusedDuringMove({ moveActive = false, internalMoveStop = false } = {}) {
  return moveActive && !internalMoveStop;
}

// The message for an expired confirmation window: it says which case it was and that the switch may have happened anyway.
export function verifyTimeoutReason(sawProcess, ms = 15000) {
  const sec = Math.round(ms / 1000);
  return sawProcess
    ? `the target agent started but was not confirmed on the expected account/model within ${sec} s (it may still be booting); the conversation may have switched anyway: check the seat list`
    : `no target agent attached within ${sec} s; the conversation may have switched anyway: check the seat list`;
}

// Confirmation window: GHOSTY_MOVE_VERIFY_MS (default 15 s, 2 s to 5 min). While an agent process has been seen but does not
// match yet (a slow boot), the window is extended once by the same amount before the move is called failed.
export function verifyWindowMs(env = process.env) {
  const n = Number(env.GHOSTY_MOVE_VERIFY_MS);
  return Number.isFinite(n) && n >= 2000 && n <= 300000 ? n : 15000;
}

// Waits for the target agent to attach with the expected account/model/effort. look(name) -> identity | null,
// arg(args, flag) -> value | null; now/sleep are injectable so a test needs no real waiting.
export async function verifyTarget({ name, target, look, arg, windowMs = verifyWindowMs(), now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let sawProcess = false;   // an agent process was seen but did not match yet (still booting, or another account)
  let deadline = now() + windowMs;
  let extended = false;
  while (now() < deadline || (sawProcess && !extended && (extended = true, deadline += windowMs))) {
    // Every miss waits before the next look: a look that skips the wait gives up before the agent appears
    // (the live failure of 2026-12-04: the move was reported failed while the session already ran on the target account).
    const id = await look(name);
    if (id?.processId) sawProcess = true;
    if (id?.processId
      && (!target?.account || id.account === target.account)
      && (!target?.model || arg(id.args, '--model') === target.model)
      && (!target?.effort || arg(id.args, '--effort') === target.effort)) {
      return { ok: true, processId: id.processId, account: id.account, model: arg(id.args, '--model'), effort: arg(id.args, '--effort'), conversationId: id.conversationId };
    }
    await sleep(500);
  }
  return { ok: false, reason: verifyTimeoutReason(sawProcess, extended ? windowMs * 2 : windowMs) };
}

const recordId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const errOf = (e) => String(e?.message || e || 'move failed').slice(0, 500);
const httpErr = (status, message, reason) => Object.assign(new Error(message), { status, ...(reason ? { reason } : {}) });

function emptyStore() { return { version: 1, sessions: {} }; }
function saneRecord(r, session) {
  return !!r && r.session === session && typeof r.id === 'string' && Number.isFinite(r.revision)
    && STATES.includes(r.state) && typeof r.request === 'object';
}

export function createMoveTransaction({
  file = null,
  effects,
  now = Date.now,
  read = readFileSync,
  write = writeFileSync,
  mkdir = mkdirSync,
  rename = renameSync,
  log = () => {},
  lock = null,
} = {}) {
  if (!effects) throw new Error('createMoveTransaction needs effects');
  const locks = new Map();
  let store = load();

  function load() {
    if (!file) return emptyStore();
    try {
      const j = JSON.parse(read(file, 'utf8'));
      if (!j || typeof j !== 'object' || !j.sessions || typeof j.sessions !== 'object') return emptyStore();
      const sessions = {};
      for (const [name, r] of Object.entries(j.sessions)) if (saneRecord(r, name)) sessions[name] = r;
      return { version: 1, sessions };
    } catch { return emptyStore(); }
  }
  function save() {
    if (!file) return;
    mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}`;
    write(tmp, JSON.stringify(store, null, 2));
    rename(tmp, file);
  }
  function withLock(session, fn) {
    if (typeof lock === 'function') return lock(session, fn);
    const prev = locks.get(session) || Promise.resolve();
    const run = prev.then(fn, fn);
    // Store a *tail* that never rejects: the caller gets `run` and handles its rejection, while the
    // queue's next link still runs and the map is cleared (the old code compared the wrong promise).
    let tail;
    tail = run.then(() => {}, () => {}).then(() => { if (locks.get(session) === tail) locks.delete(session); });
    locks.set(session, tail);
    return run;
  }
  const clone = (r) => (r ? structuredClone(r) : null);
  const setState = (rec, state, note = null) => {
    rec.state = state;
    rec.updatedAt = now();
    rec.history.push({ state, at: rec.updatedAt, ...(note ? { note: String(note).slice(0, 300) } : {}) });
    save();
    log(`[move] ${rec.session} -> ${state}${note ? ` (${note})` : ''}`);
  };
  const currentRevision = (rec) => (rec ? (Number.isFinite(rec.resultRevision) ? rec.resultRevision : rec.baseRevision) : 0);

  function validateRequest({ session, from, to, idempotencyKey, expectedRevision } = {}) {
    if (!session || typeof session !== 'string' || session.length > 40) throw httpErr(400, 'invalid session');
    if (!from || !to) throw httpErr(400, 'from and to seats are required');
    if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.length > 120) throw httpErr(400, 'idempotencyKey is required (max 120 characters)');
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw httpErr(400, 'expectedRevision must be a non-negative integer');
  }

  // A confirmation that timed out while the target was still booting: the agent may be attached now. Reconcile only when the
  // source is gone and the target verifies; never launch anything.
  const RECONCILE_WINDOW_MS = 30 * 60 * 1000;
  const isReconcilable = (rec, nowMs = null) => rec.state === 'failed' && rec.errorCode === 'verify-failed' && !rec.verified
    && (nowMs == null || nowMs - (rec.updatedAt || 0) <= RECONCILE_WINDOW_MS);
  function reconcileOne(session, rec, out, when) {
    return withLock(session, async () => {
      try {
        if (!isReconcilable(rec)) return;
        const processes = (await effects.snapshot(session))?.processes || [];
        if (processes.some((p) => sameProcess(p, rec.source)) || !processes.some((p) => sameProcess(p, rec.target))) return;
        const v = await effects.verify(session, rec.plan?.target || rec.request, rec.target?.processId);
        if (v?.ok !== true) return;
        rec.verified = { at: now(), recovered: true, ...v };
        rec.resultRevision = rec.revision;
        delete rec.error; delete rec.errorCode;
        setState(rec, 'committed', `reconciled ${when}: target is attached`);
        out.committed.push({ session, id: rec.id });
      } catch (e) { log(`[move] reconcile ${session}: ${errOf(e)}`); }
    });
  }

  function sameProcess(a, b) {
    if (!a || !b) return false;
    if (a.account && b.account && a.account !== b.account) return false;
    if (a.processId != null && b.processId != null) return String(a.processId) === String(b.processId);
    if (a.conversationId && b.conversationId) return a.conversationId === b.conversationId;
    return false;
  }

  async function run(rec, plan) {
    const session = rec.session;
    try {
      if (rec.state === 'requested' || rec.state === 'waiting-idle') {
        const current = await effects.identity(session);
        if (rec.source && !sameProcess(current, rec.source)) throw httpErr(409, 'the source process changed while waiting; not stopping it', 'source-changed');
        if (!rec.source && current) { rec.source = current; save(); }
        const busy = await effects.isBusy(session);
        if (busy) {
          if (rec.state !== 'waiting-idle') setState(rec, 'waiting-idle', busy === true ? 'busy' : String(busy));
          return { ok: false, state: 'waiting-idle', retryable: true, reason: busy === true ? 'session is busy' : String(busy), revision: rec.baseRevision, id: rec.id };
        }
        save();
        setState(rec, 'stopping');
      }
      if (rec.state === 'stopping') {
        if (!rec.recovery) {
          rec.recovery = {
            ...(await effects.collectRecovery(session, rec.source)),
            options: plan,
          };
          save();
        }
        if (rec.source) {
          const current = await effects.identity(session);
          if (!sameProcess(current, rec.source)) throw httpErr(409, 'the source process changed before the stop; not stopping it', 'source-changed');
        }
        await effects.stop(session, rec.source);
        const snap = await effects.snapshot(session);
        const sourceAlive = (snap?.processes || []).some((p) => sameProcess(p, rec.source));
        if (sourceAlive) throw httpErr(409, 'the source process is still running after the stop; not starting a second agent', 'source-still-running');
        setState(rec, 'starting');
      }
      if (rec.state === 'starting') {
        const started = await effects.start(session, plan.target, rec.recovery);
        rec.target = { ...(plan.target || {}), ...(started || {}) };
        rec.targetUpdatedAt = now();
        save();
        setState(rec, 'verifying');
      }
      if (rec.state === 'verifying') {
        const v = await effects.verify(session, plan.target, rec.target?.processId);
        if (!v || v.ok !== true) throw httpErr(409, `verification failed: ${v?.reason || 'target not attached'}`, 'verify-failed');
        rec.verified = { at: now(), ...v };
        // Pending input stays in the send queue: its one guarded owner delivers it with the original actor and
        // durable per-input acknowledgement. The move never types it a second time.
        rec.inputHandover = { owner: 'send-queue', pending: Number(rec.recovery?.pendingInputs) || 0 };
        rec.resultRevision = rec.revision;
        setState(rec, 'committed');
        return { ok: true, state: 'committed', revision: rec.resultRevision, id: rec.id, inputHandover: rec.inputHandover };
      }
      return { ok: rec.state === 'committed', state: rec.state, revision: currentRevision(rec), id: rec.id };
    } catch (e) {
      rec.error = errOf(e);
      rec.errorCode = e?.reason || null;
      let sourceAlive = false;
      if (rec.errorCode !== 'source-changed') {
        try {
          sourceAlive = sameProcess(await effects.identity(session), rec.source);
          if (!sourceAlive) {
            await effects.restore(session, rec.source, rec.recovery);
            sourceAlive = sameProcess(await effects.identity(session), rec.source);
          }
        } catch (re) { rec.restoreError = errOf(re); }
      }
      setState(rec, sourceAlive ? 'rolled-back' : 'failed', rec.error);
      rec.sourceAlive = sourceAlive;
      return { ok: false, state: rec.state, error: rec.error, code: rec.errorCode, restored: sourceAlive, id: rec.id };
    }
  }

  return {
    // request -> plan -> run. dryRun and same-target are decided before the journal is written.
    async request(args) {
      validateRequest(args);
      const { session, from, to, idempotencyKey, expectedRevision, dryRun = false, plan = {} } = args;
      return withLock(session, async () => {
        let rec = store.sessions[session];
        if (rec && rec.idempotencyKey === idempotencyKey) {
          const samePayload = rec.request?.from === from && rec.request?.to === to
            && (rec.request?.model || null) === (args.model || null) && (rec.request?.effort || null) === (args.effort || null);
          if (!samePayload) throw httpErr(409, 'idempotencyKey was already used for a different move payload', 'idempotency-mismatch');
          return {
            ok: rec.state === 'committed', idempotent: true, state: rec.state, revision: currentRevision(rec), id: rec.id,
            ...(TERMINAL.has(rec.state) ? {} : { inProgress: true }),
            ...(rec.error ? { error: rec.error } : {}), ...(rec.errorCode ? { code: rec.errorCode } : {}),
            ...(rec.state === 'committed' ? {} : { restored: rec.sourceAlive === true }),
          };
        }
        if (rec && !TERMINAL.has(rec.state)) throw httpErr(409, `a move for ${session} is already in progress (${rec.state})`, 'move-in-progress');
        const current = currentRevision(rec);
        if (expectedRevision !== current) throw httpErr(409, `stale revision: expected ${expectedRevision}, current ${current}`, 'stale-revision');
        if (from === to && !args.model) return { ok: true, state: 'noop', noop: true, revision: current, id: rec?.id || null };
        if (dryRun) return { ok: true, dryRun: true, state: 'planned', revision: current, plan };
        rec = {
          id: recordId(), session, idempotencyKey, revision: current + 1, baseRevision: current,
          request: { from, to, at: now(), allowMetered: args.allowMetered === true, ...(args.model ? { model: args.model } : {}), ...(args.effort ? { effort: args.effort } : {}) },
          plan: { from, to, ...plan },
          state: 'requested', source: null, target: null, recovery: null,
          history: [{ state: 'requested', at: now() }], createdAt: now(), updatedAt: now(),
        };
        store.sessions[session] = rec;
        save();
        try { return await run(rec, { from, to, ...plan }); }
        catch (e) { return { ok: false, state: rec.state, error: errOf(e), id: rec.id }; }
      });
    },

    // Continue a move that stopped at waiting-idle once the session is free. Same idempotency key.
    async retry({ session, idempotencyKey, plan = {} } = {}) {
      if (!session || !idempotencyKey) throw httpErr(400, 'session and idempotencyKey are required');
      return withLock(session, async () => {
        const rec = store.sessions[session];
        if (!rec) throw httpErr(404, 'no move for this session');
        if (rec.idempotencyKey !== idempotencyKey) throw httpErr(409, 'idempotencyKey does not match the recorded move', 'idempotency-mismatch');
        if (TERMINAL.has(rec.state)) return { ok: rec.state === 'committed', idempotent: true, state: rec.state, revision: currentRevision(rec), id: rec.id,
          ...(rec.error ? { error: rec.error } : {}), ...(rec.errorCode ? { code: rec.errorCode } : {}), ...(rec.state === 'committed' ? {} : { restored: rec.sourceAlive === true }) };
        return run(rec, { ...(rec.plan || rec.request), ...plan });
      });
    },

    // Cancel a move that has not touched the process yet. A side effect already in flight is never cancelled blindly.
    async cancel({ session, idempotencyKey } = {}) {
      if (!session || !idempotencyKey) throw httpErr(400, 'session and idempotencyKey are required');
      return withLock(session, async () => {
        const rec = store.sessions[session];
        if (!rec) throw httpErr(404, 'no move for this session');
        if (rec.idempotencyKey !== idempotencyKey) throw httpErr(409, 'idempotencyKey does not match the recorded move', 'idempotency-mismatch');
        if (TERMINAL.has(rec.state)) return { ok: rec.state === 'committed', idempotent: true, state: rec.state, revision: currentRevision(rec), id: rec.id };
        if (rec.state !== 'requested' && rec.state !== 'waiting-idle') throw httpErr(409, `move is already ${rec.state}; it cannot be cancelled safely`, 'not-cancellable');
        setState(rec, 'rolled-back', 'cancelled before any side effect');
        rec.sourceAlive = true;
        return { ok: true, state: rec.state, revision: currentRevision(rec), id: rec.id, cancelled: true };
      });
    },

    // The safe scheduler: retry every parked move whose session is now free. Revalidation happens in run().
    async retryWaiting() {
      const out = [];
      for (const rec of Object.values(store.sessions)) {
        if (rec.state !== 'waiting-idle') continue;
        try { out.push({ session: rec.session, ...(await this.retry({ session: rec.session, idempotencyKey: rec.idempotencyKey })) }); }
        catch (e) { out.push({ session: rec.session, ok: false, error: errOf(e), code: e?.reason || null }); }
      }
      return out;
    },

    // Periodic: a move wrongly marked failed (slow boot) is corrected without a restart. Only recent records are looked at.
    async reconcileFailed() {
      const out = { committed: [] };
      for (const [session, rec] of Object.entries(store.sessions)) if (isReconcilable(rec, now())) await reconcileOne(session, rec, out, 'on the retry timer');
      return out.committed;
    },

    // True from intent until a terminal state: the send queue must not deliver into a session while it is true.
    isActive(session) { const rec = store.sessions[session]; return !!rec && !TERMINAL.has(rec.state); },

    // After a restart: every intermediate state is resolved without launching anything new.
    async recover() {
      const out = { committed: [], rolledBack: [], failed: [], untouched: [] };
      for (const [session, rec] of Object.entries(store.sessions)) {
        if (isReconcilable(rec)) { await reconcileOne(session, rec, out, 'after restart'); continue; }
        if (TERMINAL.has(rec.state)) continue;
        await withLock(session, async () => {
          const snap = await effects.snapshot(session);
          const processes = snap?.processes || [];
          const sourceAlive = processes.some((p) => sameProcess(p, rec.source));
          const targetAlive = processes.some((p) => sameProcess(p, rec.target));
          if (rec.state === 'requested' || rec.state === 'waiting-idle') {
            // Intent was written, no side effect had started: reverse it without a launch.
            setState(rec, 'rolled-back', 'recovered before any side effect');
            out.rolledBack.push({ session, id: rec.id });
            return;
          }
          if (sourceAlive && targetAlive) {
            setState(rec, 'failed', 'two processes after restart; left for a person, no second launch');
            out.failed.push({ session, id: rec.id, reason: 'multiple-processes' });
            return;
          }
          if (targetAlive && !sourceAlive && (rec.state === 'verifying' || rec.state === 'starting')) {
            try {
              const v = await effects.verify(session, rec.plan?.target || rec.request, rec.target?.processId);
              if (v?.ok === true) {
                rec.verified = { at: now(), recovered: true, ...v };
                rec.resultRevision = rec.revision;
                setState(rec, 'committed', 'recovered after restart');
                out.committed.push({ session, id: rec.id });
                return;
              }
            } catch (e) { rec.error = errOf(e); }
            setState(rec, 'failed', 'target process present but verification failed after restart');
            out.failed.push({ session, id: rec.id, reason: 'verify-failed' });
            return;
          }
          if (sourceAlive && !targetAlive) {
            setState(rec, 'rolled-back', 'source still present after restart; intent reversed without a launch');
            out.rolledBack.push({ session, id: rec.id });
            return;
          }
          if (!sourceAlive && !targetAlive) {
            setState(rec, 'failed', 'neither source nor target process is present; left stopped and resumable');
            out.failed.push({ session, id: rec.id, reason: 'stopped-resumable' });
            return;
          }
          out.untouched.push({ session, id: rec.id, state: rec.state });
        });
      }
      return out;
    },

    view(session) {
      const rec = clone(store.sessions[session]);
      return rec ? { ...rec, currentRevision: currentRevision(rec) } : null;
    },
    list() { return Object.values(store.sessions).map((r) => ({ ...clone(r), currentRevision: currentRevision(r) })); },
    revisionOf(session) { return currentRevision(store.sessions[session]); },
    _reload() { store = load(); return this; },
  };
}

export const moveJournalFile = (stateDir) => `${stateDir}/unified-moves.json`;
