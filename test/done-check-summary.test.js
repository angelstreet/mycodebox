import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createReporter } from '../reporter.js';
import { createDoneCheck, summaryGapOf, summaryMessage, summaryModeOf, MESSAGE_HOLD_MS } from '../done-check.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const WITH = 'answer\n\nSummary:\n- It works now.\n\nVerification:\n1. pass\n\nSTATUS: done — fixed';
const done = (x) => `answer\n\nSTATUS: done — ${x}`;

function harness(t, { sessions, summary = 'live', listDone = async () => [], replyTextOf, now, lastMessageAt, goalEntryOf = async () => null }) {
  const dir = makeTmp('done-check-summary-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('no git'); }, listDone, listSessions: async () => sessions(), summaryMode: () => summary, replyTextOf, now, lastMessageAt, goalEntryOf,
    mode: () => 'live', log: { error() {} }, pressure: () => ({ loadPerCore: 0.2, ramAvailPct: 60 }), send: async (n, text) => { sent.push([n, text]); } });
  return { w, dir, sent };
}

test('summaryGapOf: only closing kinds (done, failed, blocked) are asked; a good summary is none', () => {
  assert.equal(summaryGapOf(WITH), null);
  assert.deepEqual(summaryGapOf(done('x')), { kind: 'done', missing: true, tooLong: false, lineCount: 0 });
  assert.equal(summaryGapOf('STATUS: waiting: integration int-1'), null);
  assert.equal(summaryGapOf('STATUS: running — tests'), null);
  assert.equal(summaryGapOf('no status at all'), null);
  for (const k of ['failed', 'blocked']) assert.equal(summaryGapOf(`STATUS: ${k} — x`)?.kind, k);
  // approved suggestion 8: a needs-* turn that only asks gets the STATUS line alone, so no summary is asked there
  for (const k of ['needs-manager', 'needs-owner', 'needs-starter']) assert.equal(summaryGapOf(`STATUS: ${k} — x`), null, k);
  assert.equal(summaryGapOf('Summary:\n' + '- a\n'.repeat(11) + 'STATUS: done — x').tooLong, true);
  assert.match(summaryMessage(), /no `Summary:` block.*1 to 10 short plain-language lines.*repeat the STATUS line unchanged/);
});

test('tick (R): the first run only records the lines it finds; a new line without summary is pushed once', async (t) => {
  let s = [{ name: 'a', text: done('one') }, { name: 'b', text: WITH }, { name: 'c', text: 'STATUS: waiting: integration int-1' }];
  const h = harness(t, { sessions: () => s });
  const r1 = await h.w.tick();
  assert.equal(h.sent.length, 0, 'the rollout never reopens an old turn');
  assert.deepEqual(r1.missingSummary, []);
  s = [{ name: 'a', text: done('two') }, { name: 'b', text: WITH }, { name: 'c', text: done('three') }];
  const r2 = await h.w.tick();
  assert.deepEqual(h.sent.map((x) => x[0]).sort(), ['a', 'c']);
  assert.equal(h.sent[0][1], summaryMessage());
  assert.deepEqual(r2.missingSummary.sort(), ['a', 'c']);
  await h.w.tick();
  assert.equal(h.sent.length, 2, 'once per STATUS line');
});

test('tick (R): never a working or drafting session, at most 2 a day, dry journals only, off does nothing', async (t) => {
  let s = [];
  const h = harness(t, { sessions: () => s });
  await h.w.tick();   // baseline
  s = [{ name: 'w', text: done('w'), working: true }, { name: 'd', text: done('d'), draft: true }];
  await h.w.tick();
  assert.equal(h.sent.length, 0);
  for (const x of ['1', '2', '3']) { s = [{ name: 'k', text: done(x) }]; await h.w.tick(); }
  assert.equal(h.sent.filter((x) => x[0] === 'k').length, 2, 'two pushes a day');

  let ds = [];
  const dry = harness(t, { sessions: () => ds, summary: 'dry' });
  await dry.w.tick(); ds = [{ name: 'k', text: done('x') }]; await dry.w.tick(); await dry.w.tick();
  assert.equal(dry.sent.length, 0);
  const lines = readFileSync(join(dry.dir, 'done-check.jsonl'), 'utf8').trim().split('\n').filter((l) => l.includes('"summary"'));
  assert.equal(lines.length, 1, 'dry journals once per line');

  const off = harness(t, { sessions: () => [{ name: 'k', text: done('x') }], summary: 'off' });
  await off.w.tick(); await off.w.tick();
  assert.equal(off.sent.length, 0);
  assert.equal(existsSync(join(off.dir, 'done-check.jsonl')), false);
});

test('tick (R): a closing-review push carries the summary ask, so the session gets one message', async (t) => {
  let s = [];
  const row = () => ({ name: 'k', cwd: '/nowhere', text: done('fixed · bugs: none') });
  const h = harness(t, { sessions: () => s, listDone: async () => s.map(() => row()) });
  await h.w.tick();   // baseline (nothing listed)
  s = [row()];
  await h.w.tick();
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0][1], /no closing review/);
  assert.match(h.sent[0][1], /Also: your last message has no `Summary:` block/);
  await h.w.tick();
  assert.equal(h.sent.length, 1, 'the summary ask is not sent again for the same line');
});

test('reminders are live unless manager.json says dry or off', () => {
  for (const v of [undefined, '', 'live', 'LIVE?']) assert.equal(summaryModeOf(v), 'live');
  assert.equal(summaryModeOf('dry'), 'dry');
  assert.equal(summaryModeOf('off'), 'off');
});

test('tick (R): the full reply decides: a good summary the screen missed is not pushed, a missing one is', async (t) => {
  let s = [];
  const full = { cut: WITH, bare: done('really none'), newer: 'on it\n\nSTATUS: running — tests' };
  const h = harness(t, { sessions: () => s, replyTextOf: async (n) => { if (n === 'broken') throw new Error('unreadable'); return full[n] || ''; } });
  await h.w.tick();   // baseline
  s = ['cut', 'bare', 'newer', 'nofile', 'broken'].map((name) => ({ name, text: done(name) }));
  const r = await h.w.tick();
  await h.w.tick(); await h.w.tick();
  assert.deepEqual(r.missingSummary.sort(), ['bare', 'broken', 'nofile'], 'no file or an unreadable one keeps the screen answer');
  assert.deepEqual(h.sent.map((x) => x[0]).sort(), ['bare', 'broken', 'nofile']);
});

test('tick (R): the closing-review push adds no summary ask when the full reply has one', async (t) => {
  let s = [];
  const row = () => ({ name: 'k', cwd: '/nowhere', text: done('fixed · bugs: none') });
  const h = harness(t, { sessions: () => s, listDone: async () => s.map(() => row()), replyTextOf: async () => WITH });
  await h.w.tick();
  s = [row()];
  await h.w.tick();
  assert.equal(h.sent.length, 1);
  // the closing review names the `Summary:` block in its combined checklist (owner 2026-12-04); what must not ride along is the separate summary ask
  assert.ok(!h.sent[0][1].includes(summaryMessage()));
  assert.doesNotMatch(h.sent[0][1], /has no `Summary:` block/);
});

test('tick (R): a session on another machine is listed, never sent to', async (t) => {
  let s = [];
  const h = harness(t, { sessions: () => s });
  await h.w.tick();   // baseline
  s = [{ name: 'mac:x', remote: true, text: done('x') }, { name: 'here', text: done('y') }];
  const r = await h.w.tick();
  assert.deepEqual(r.missingSummary.sort(), ['here', 'mac:x']);
  assert.deepEqual(h.sent.map((x) => x[0]), ['here']);
});

test('tick (R): a reminder waits after another message, and is sent later', async (t) => {
  let s = [], clock = Date.parse('2026-01-10T12:00:00Z'), heard = null;
  const h = harness(t, { sessions: () => s, now: () => clock, lastMessageAt: () => heard });
  await h.w.tick();   // baseline
  s = [{ name: 'a', text: done('one') }];
  heard = clock - 1000;
  await h.w.tick();
  assert.equal(h.sent.length, 0, 'one second after another message: held');
  clock += MESSAGE_HOLD_MS - 2000;
  await h.w.tick();
  assert.equal(h.sent.length, 0);
  clock += 2000;
  await h.w.tick();
  assert.equal(h.sent.length, 1, 'held, not dropped');
});

test('tick (R): a job notice or a peer message holds the reminder too, also after a dashboard restart', async (t) => {
  const dir = makeTmp('done-check-heard-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-01-10T12:00:00Z');
  const make = async () => { const r = createReporter({ stateDir: dir, now: () => clock }); await r.init(); return r; };
  const ev = (r, event, extra) => r.ingest({ v: 1, session: 'a', sessionId: 'sid', event, ...extra });
  const NOTICE = '<task-notification><task-id>b1</task-id></task-notification>';
  const arrivals = {
    notice: (r) => ev(r, 'prompt', { text: NOTICE, synthetic: true }),
    peer: (r) => ev(r, 'peer.recv', { text: 'a message from another session, long enough' }),
    // the feed drops this one as the other half of the send, but it still arrived
    'peer recorded at its send': (r) => { r.ingest({ v: 1, session: 'b', sessionId: 'other', event: 'peer.send', to: 'a', text: 'the same words, sent and received' }); assert.equal(ev(r, 'peer.recv', { text: 'the same words, sent and received' }).ignored, 'duplicate peer'); },
  };
  for (const [what, arrive] of Object.entries(arrivals)) {
    const first = await make();
    arrive(first);
    assert.equal(first.messageAt('a'), clock, what);
    await first.flush();
    let reporter = await make(), s = [];
    assert.equal(reporter.messageAt('a'), clock, `${what}: kept across a restart`);
    const h = harness(t, { sessions: () => s, now: () => clock, lastMessageAt: (n) => reporter.messageAt(n) });
    await h.w.tick();   // baseline
    s = [{ name: 'a', text: done(what) }];
    clock += 98_000;
    await h.w.tick();
    assert.equal(h.sent.length, 0, `${what}: 98 s later is still held`);
    clock += MESSAGE_HOLD_MS - 98_000;
    await h.w.tick();
    assert.equal(h.sent.length, 1, `${what}: held, not dropped`);
    clock += 60_000;
  }
});

test('a message told late as `heard` counts from when it arrived, changes nothing else and survives a restart', async (t) => {
  const dir = makeTmp('done-check-heard-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-01-10T12:00:00Z');
  const r = createReporter({ stateDir: dir, now: () => clock }); await r.init();
  const ev = (event, extra = {}) => r.ingest({ v: 1, session: 'a', sessionId: 'sid', event, ...extra });
  ev('turn.end', { text: 'finished' });
  ev('session.end');
  const before = { ...r.detail('a') };
  clock += 17_000;
  ev('heard', { ago: 7000, sessionId: 'older' });
  assert.equal(r.messageAt('a'), clock - 7000);
  assert.equal(r.detail('a').live, false, 'a late report does not revive an ended session');
  assert.deepEqual(r.detail('a').lastTurn, before.lastTurn, 'nor drop its turn');
  ev('heard', { ago: 60_000 });
  assert.equal(r.messageAt('a'), clock - 7000, 'an older arrival never moves it back');
  ev('heard', { ago: 0, headless: true });
  assert.equal(r.messageAt('a'), clock - 7000, 'a headless child is not this session');
  r.ingest({ v: 1, session: 'new', sessionId: 's', event: 'heard', ago: 'junk' });
  assert.equal(r.messageAt('new'), clock);
  await r.flush();
  const again = createReporter({ stateDir: dir, now: () => clock }); await again.init();
  assert.equal(again.messageAt('a'), clock - 7000);
  assert.equal(again.messageAt('new'), clock);
});

test('the reporter counts no headless child prompt and nothing for a session it never heard from', async (t) => {
  const dir = makeTmp('done-check-heard-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = createReporter({ stateDir: dir }); await r.init();
  r.ingest({ v: 1, session: 'a', sessionId: 'child', event: 'prompt', text: 'ask', headless: true });
  assert.equal(r.messageAt('a'), null);
  assert.equal(r.messageAt('never'), null);
  await r.flush();
});

test('tick: an answer-only turn owes no closing review, bugs field or Summary; a reply that cites an integration id does (suggestion 1, 2026-12-06)', async (t) => {
  const entries = {
    q: { goal: 'read ~/handovers/next.md and explain if you understood the goal', parts: [] },
    w: { goal: 'fix the lease catch-up', parts: [] },
  };
  const rows = () => [
    { name: 'q', text: 'The goal is the Pi 4 player, measured end to end.\n\nSTATUS: done — answered' },
    { name: 'w', text: 'Work done.\n\nSTATUS: done — shipped' }];
  const h = harness(t, { sessions: rows, listDone: async () => rows(), goalEntryOf: async (n) => entries[n] });
  await h.w.tick();
  assert.deepEqual([...new Set(h.sent.map((x) => x[0]))], ['w'], 'only the work session is asked for a closing block');
  const h2 = harness(t, { sessions: () => [{ name: 'q', text: 'Merged it.\n\nSTATUS: done — int-1a24af1e1a55e8ce8' }],
    listDone: async () => [{ name: 'q', text: 'Merged it.\n\nSTATUS: done — int-1a24af1e1a55e8ce8' }], goalEntryOf: async (n) => entries[n] });
  await h2.w.tick();
  assert.ok(h2.sent.some((x) => x[0] === 'q'), 'a reply citing an integration id reports work, even under an answer-only goal');
});
