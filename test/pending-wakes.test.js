// Pending wakes: a wake for a busy session is kept and typed at its next stop, exactly once, across a restart, by timeout, for lease tickets too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPendingWakes, MAX_ATTEMPTS } from '../pending-wakes.js';
import { refreshDashboardSentence } from '../dashboard-load.js';
import { createIntegrationNotify } from '../integration-notify.js';
import { eventNote } from '../lease-source.js';
import { tmp } from './helpers-tmp.js';
import { join } from 'node:path';

// fake clock + timers
function world(o = {}) {
  const w = { t: 1_000_000, timers: [], sent: [], logs: [], stopped: false, exists: true, forceOk: true };
  const mk = (extra = {}) => createPendingWakes({ file: o.file, now: () => w.t, timeoutMs: 1000,
    setTimer: (fn, ms) => { const x = { fn, at: w.t + ms, off: false, unref() {} }; w.timers.push(x); return x; }, clearTimer: (x) => { if (x) x.off = true; },
    canSend: () => w.stopped, canForce: () => w.forceOk, exists: () => w.exists, send: async (s, text, by) => { w.sent.push({ s, text, by }); }, log: (r) => w.logs.push(r), ...extra });
  w.mk = mk; w.pw = mk();
  w.advance = async (ms) => { w.t += ms; for (const x of [...w.timers]) if (!x.off && x.at <= w.t) { x.off = true; await x.fn(); } };
  return w;
}

test('a wake queued while the session is busy is delivered on its next stop', async () => {
  const w = world();
  assert.deepEqual(w.pw.add({ session: 's1', key: 'integration:int-1:merged', text: 'Integration int-1: merged' }), { queued: true });
  assert.equal(await w.pw.onStop('s1'), 0, 'still busy: nothing typed');
  assert.equal(w.sent.length, 0);
  w.stopped = true;
  assert.equal(await w.pw.onStop('s1'), 1);
  assert.deepEqual(w.sent.map((x) => x.text), ['Integration int-1: merged']);
  assert.equal(w.pw.has('s1'), false, 'cleared once delivered');
});

test('delivered once only: a repeated stop, a repeated add and the timer do not send again', async () => {
  const w = world(); w.stopped = true;
  w.pw.add({ session: 's1', key: 'k1', text: 't' });
  await w.pw.onStop('s1'); await w.pw.onStop('s1');
  assert.deepEqual(w.pw.add({ session: 's1', key: 'k1', text: 't' }), { dup: true });
  await w.advance(10_000);
  assert.equal(w.sent.length, 1);
  // two stops racing: one send
  const w2 = world(); w2.stopped = true; w2.pw.add({ session: 's', key: 'k', text: 't' });
  await Promise.all([w2.pw.onStop('s'), w2.pw.onStop('s')]);
  assert.equal(w2.sent.length, 1);
});

test('the pending wake survives a restart: reloaded from the file, still delivered once', async () => {
  const file = join(tmp('pw-'), 'pending-wakes.json');
  const a = world({ file }); a.pw.add({ session: 's1', key: 'k1', text: 'hello' }); a.pw.add({ session: 's2', key: 'k2', text: 'bye' });
  a.stopped = true; await a.pw.onStop('s2');                        // k2 delivered before the restart
  a.pw.stop();
  const b = world({ file });
  assert.equal(b.pw.restore(), 1, 'only k1 is still pending');
  assert.deepEqual(b.pw.pendingOf('s1').map((x) => x.key), ['k1']);
  b.stopped = true; assert.equal(await b.pw.onStop('s1'), 1);
  assert.deepEqual(b.sent.map((x) => x.text), ['hello']);
  assert.deepEqual(b.pw.add({ session: 's2', key: 'k2', text: 'bye' }), { dup: true }, 'the delivered key is remembered across the restart');
  const c = world({ file }); assert.equal(c.pw.restore(), 0);
});

test('a session that never stops gets the wake after N s, and once more after 2N s, then it is dropped', async () => {
  const w = world(); w.forceOk = false;
  w.pw.add({ session: 's1', key: 'k1', text: 'late' });
  await w.advance(1000);                                      // N: cannot type (a draft): kept, re-armed
  assert.equal(w.sent.length, 0); assert.equal(w.pw.has('s1'), true);
  w.forceOk = true;
  await w.advance(1000);                                      // the one more try
  assert.deepEqual(w.sent.map((x) => x.text), ['late']);
  assert.equal(w.pw.has('s1'), false);
  const g = world(); g.forceOk = false; g.pw.add({ session: 's', key: 'k', text: 't' });
  for (let i = 0; i < MAX_ATTEMPTS + 1; i++) await g.advance(1000);
  assert.equal(g.sent.length, 0); assert.equal(g.pw.size(), 0, 'dropped after the second try');
  assert.ok(g.logs.some((l) => l.type === 'pending_wake_gave_up'));
});

test('a session that ended clears its pending wakes', async () => {
  const w = world(); w.pw.add({ session: 's1', key: 'k1', text: 't' });
  w.pw.forget('s1'); assert.equal(w.pw.size(), 0);
  w.pw.add({ session: 's2', key: 'k2', text: 't' }); w.exists = false;
  await w.advance(1000); assert.equal(w.sent.length, 0); assert.equal(w.pw.size(), 0);
});

test('integration notify keeps the wake for a busy or unlisted session instead of dropping it, and the own-job watch is released', async () => {
  const w = world(); const kept = []; let status = { state: 'working' }; const after = [];
  const notify = createIntegrationNotify({ status: () => status, canSend: (st) => st?.state === 'done', send: async () => { throw new Error('must not type now'); },
    defer: (s, r, text) => w.pw.add({ session: s, key: `integration:${r.id}:${r.state}`, text, by: 'integration' }).queued && kept.push(r.id), afterSend: (s, r) => after.push(r.id) });
  const r = { id: 'int-9', session: 'kpi', branch: 'feat/k', target: 'main', state: 'deployed', sha: 'a'.repeat(40), deployed: { version: 'v', env: 'e', scope: 'frontend' } };
  const out = await notify(r);
  assert.equal(out.sent, false); assert.match(out.why, /kept for the next stop/);
  assert.deepEqual(after, ['int-9']);
  status = undefined; const out2 = await notify({ ...r, id: 'int-10' });
  assert.match(out2.why, /session not listed; kept/);
  w.stopped = true; await w.pw.onStop('kpi');
  assert.equal(w.sent.length, 2);
  assert.match(w.sent[0].text, /int-9: merged feat\/k into main/);
  assert.equal((await notify(r)).dup, true, 'the lane reporting it again changes nothing');
});

test('lease ticket grant: kept while the session is busy, typed at its stop, once', async () => {
  const w = world();
  const ev = { kind: 'granted', id: 'L7', ticket: 't-9', env: 'env-a', resources: ['host:h1'], agent: 'codebox:w1', session: 'w1' };
  const note = eventNote(ev);
  assert.deepEqual(w.pw.add({ session: 'w1', key: 'granted:t-9', text: note, by: 'lease-service' }), { queued: true });
  assert.deepEqual(w.pw.add({ session: 'w1', key: 'granted:t-9', text: note, by: 'lease-service' }), { dup: true });
  w.stopped = true; await w.pw.onStop('w1'); await w.pw.onStop('w1');
  assert.equal(w.sent.length, 1); assert.equal(w.sent[0].by, 'lease-service');
  assert.match(w.sent[0].text, /ticket t-9 was granted: lease L7/);
  w.pw.markDone('granted:t-10');
  assert.equal(w.pw.seen('granted:t-10'), true, 'a note sent directly is never queued afterwards');
});

test('sweep: a kept wake for an already stopped session is delivered without a turn-end event; a busy one waits', async () => {
  const w = world();
  w.pw.add({ session: 's1', key: 'integration:int-9:deployed', text: 'Integration int-9: deployed' });
  w.pw.add({ session: 's2', key: 'integration:int-9:deployed:s2', text: 'Integration int-9: deployed (s2)' });
  assert.equal(await w.pw.sweep(), 0, 'both busy');
  w.stopped = true;
  assert.equal(await w.pw.sweep(), 2, 'stopped: both delivered');
  assert.equal(await w.pw.sweep(), 0, 'exactly once');
  assert.deepEqual(w.sent.map((x) => x.s).sort(), ['s1', 's2']);
});

test('the sweep types a wake kept soonMs into a session idle at its prompt, even when canSend says no; held ones are logged once with why', async () => {
  const w = world();
  let idle = false;
  const pw = w.mk({ soonMs: 500, canSoon: () => idle, whyNot: () => 'state idle' });
  pw.add({ session: 's1', key: 'integration:int-9:deployed:s1', text: 'Integration int-9: deployed' });
  assert.equal(await pw.sweep(), 0, 'too young: nothing');
  w.t += 600;
  assert.equal(await pw.sweep(), 0, 'working: held');
  assert.equal(await pw.sweep(), 0);
  assert.equal(w.logs.filter((r) => r.type === 'pending_wake_held').length, 1, 'held logged once');
  assert.equal(w.logs.find((r) => r.type === 'pending_wake_held').why, 'state idle');
  idle = true;
  assert.equal(await pw.sweep(), 1);
  assert.deepEqual(w.sent.map((x) => x.text), ['Integration int-9: deployed']);
  assert.equal(pw.has('s1'), false);
});

// suggestion 5: a result kept across a restart said "has NOT loaded the merged code" while the dashboard already ran it.
test('a kept wake is read again right before it is typed; a failing refresh types the kept text', async () => {
  const w = world();
  let now = 'Running dashboard: has loaded the merged code (runs bbbbbbbbbbbb, started 20:16:35 UTC).';
  const pw = w.mk({ refresh: async (e) => refreshDashboardSentence(e.text, now) });
  const old = 'Integration int-9: merged. Running dashboard: has NOT loaded the merged code aaaaaaaaaaaa (runs cccccccccccc, started 19:00:00 UTC; restart pending, do not check it live yet). Read again: integrate status int-9. Next line.';
  pw.add({ session: 's', key: 'integration:int-9:deployed:s', text: old });
  w.stopped = true; await pw.onStop('s');
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].text, `Integration int-9: merged. ${now} Next line.`);
  const pw2 = w.mk({ refresh: async () => { throw new Error('git failed'); } });
  pw2.add({ session: 's', key: 'integration:int-10:deployed:s', text: old });
  await pw2.onStop('s');
  assert.equal(w.sent[1].text, old);
  assert.ok(w.logs.some((l) => l.type === 'pending_wake_refresh_failed'));
  now = null;
  assert.equal(refreshDashboardSentence(old, now), old, 'nothing known now: the kept sentence stays');
  for (const s of ['Running dashboard: unknown whether it has loaded the merged code aaaaaaaaaaaa.', 'Running dashboard: has loaded the merged code (runs aaaaaaaaaaaa).'])
    assert.equal(refreshDashboardSentence(`x. ${s} y.`, 'NEW.'), 'x. NEW. y.');
});

test('a refreshed wake a restart interrupted in mid-send is cleared by the text that was typed, so it is not typed twice (tester-3eb945285b)', async () => {
  const file = join(tmp('pending-wakes-sent-'), 'pending-wakes.json');
  // the send never returns: the process "dies" with the new text in the pane
  const before = createPendingWakes({ file, canSend: () => true, refresh: async () => 'new text', send: () => new Promise(() => {}) });
  before.add({ session: 's', key: 'k', text: 'old text' });
  before.onStop('s');
  await new Promise((r) => setTimeout(r, 20));
  before.stop();
  const after = createPendingWakes({ file });
  assert.equal(after.restore(), 1);
  after.delivered('s', 'new text');   // what send-journal.js recovery reports
  assert.equal(after.size(), 0);
  assert.deepEqual(after.add({ session: 's', key: 'k', text: 'old text' }), { dup: true });
  after.stop();
});

// suggestion 4: a pane that refuses the text (no agent pane) was retried every 20 s for ten minutes: 27 refusals for one wake.
// The sweep counts a refusal now, so the wake ends in gave_up and the manager is told.
test('the sweep counts a refusal: a pane that cannot take the text ends the wake in gave_up (suggestion 4)', async () => {
  const w = world();
  const pw = w.mk({ soonMs: 100, canSoon: () => true, send: async () => { throw new Error('not an agent pane: s1 (no claude/codex/minimax process running in the pane)'); } });
  pw.add({ session: 's1', key: 'integration:int-9:deployed:s1', text: 'Integration int-9: deployed' });
  w.t += 200;                                     // older than soonMs
  assert.equal(await pw.sweep(), 0);
  assert.equal(pw.has('s1'), true, 'one refusal is not yet a give-up');
  assert.equal(await pw.sweep(), 0);
  assert.equal(pw.has('s1'), false, 'the second refusal ends the wake');
  assert.ok(w.logs.some((l) => l.type === 'pending_wake_gave_up'), 'gave up');
  assert.equal(w.logs.filter((l) => l.type === 'pending_wake_send_failed').length, MAX_ATTEMPTS, 'no more attempts than the cap');
  assert.equal(w.sent.length, 0, 'nothing was typed');
});

// suggestion 3: a result that never reached its session is the manager's, with the branch and the sha it names.
test('a wake that gave up logs the lane result it never typed (suggestion 3)', async () => {
  const w = world();
  const pw = w.mk({ soonMs: 100, canSoon: () => true, send: async () => { throw new Error('not an agent pane: s1'); } });
  pw.add({ session: 's1', key: 'integration:int-9:deployed:s1', text: 'Integration int-9: merged docs/task-71 into main at abc123456789, deployed live ghosty at abc123456789.\nSecond line.' });
  w.t += 200;
  await pw.sweep(); await pw.sweep();
  const gave = w.logs.find((l) => l.type === 'pending_wake_gave_up');
  assert.ok(gave, 'gave up');
  assert.equal(gave.outcome, 'Integration int-9: merged docs/task-71 into main at abc123456789, deployed live ghosty at abc123456789.', 'the outcome names the branch and the sha');
});

// 2026-12-13: a lane return for a parked session (agent exited, tmux removed) was ended as session_gone and never typed after the resume
test('a parked session keeps its wake (no timer, no attempt) and gets it after the resume', async () => {
  const w = world(); w.parked = false;
  w.pw = w.mk({ parked: () => w.parked });
  w.pw.add({ session: 's1', key: 'integration:int-9:returned:s1', text: 'Integration int-9 returned: fix it' });
  w.exists = false; w.parked = true;
  await w.advance(10_000);
  await w.pw.sweep();
  assert.equal(w.sent.length, 0);
  assert.equal(w.pw.has('s1'), true, 'held, not session_gone');
  assert.deepEqual(w.pw.pendingOf('s1').map((e) => [e.attempts, e.parked]), [[0, true]]);
  assert.equal(w.logs.filter((r) => r.type === 'pending_wake_parked').length, 1, 'held logged once');
  assert.ok(!w.logs.some((r) => r.type === 'pending_wake_session_gone' || r.type === 'pending_wake_gave_up'));
  // resumed: the tmux session is back; the next stop (or the timer) types it
  w.exists = true; w.parked = false;
  assert.equal(w.pw.resumed('s1'), 1);
  w.stopped = true;
  assert.equal(await w.pw.onStop('s1'), 1);
  assert.deepEqual(w.sent.map((x) => x.text), ['Integration int-9 returned: fix it']);
});

test('a resumed session that never stops gets its held wake by the timer', async () => {
  const w = world(); w.parked = true; w.exists = false;
  w.pw = w.mk({ parked: () => w.parked });
  w.pw.add({ session: 's1', key: 'k-park', text: 't' });
  await w.advance(5000);
  assert.equal(w.sent.length, 0);
  w.exists = true; w.parked = false; w.pw.resumed('s1');
  await w.advance(1000);
  assert.equal(w.sent.length, 1);
});

test('a session that is gone and not parked still ends session_gone; a discarded parked session too', async () => {
  const w = world(); w.exists = false; w.parked = false;
  w.pw = w.mk({ parked: () => w.parked });
  w.pw.add({ session: 's1', key: 'a', text: 't' });
  await w.advance(1000);
  assert.equal(w.pw.has('s1'), false);
  assert.ok(w.logs.some((r) => r.type === 'pending_wake_session_gone' && r.key === 'a'));
  w.parked = true;
  w.pw.add({ session: 's2', key: 'b', text: 't' });
  await w.advance(1000);
  assert.equal(w.pw.has('s2'), true);
  w.pw.gone('s2');
  assert.equal(w.pw.has('s2'), false);
  assert.ok(w.logs.some((r) => r.type === 'pending_wake_session_gone' && r.key === 'b'));
});

test('a held parked wake survives a restart unarmed and is armed by the resume', async () => {
  const file = join(tmp('pw-park-'), 'pending-wakes.json');
  const w = world({ file }); w.parked = true; w.exists = false;
  w.pw = w.mk({ parked: () => w.parked });
  w.pw.add({ session: 's1', key: 'k', text: 't' });
  await w.advance(1000);
  const before = w.timers.filter((x) => !x.off).length;
  const pw2 = w.mk({ parked: () => w.parked });
  assert.equal(pw2.restore(), 1);
  assert.equal(w.timers.filter((x) => !x.off).length, before, 'no timer for a parked wake');
  assert.deepEqual(pw2.pendingOf('s1').map((e) => e.parked), [true]);
  w.exists = true; w.parked = false;
  assert.equal(pw2.resumed('s1'), 1);
  await w.advance(1000);
  assert.equal(w.sent.length, 1);
});
