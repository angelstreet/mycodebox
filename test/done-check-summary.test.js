import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDoneCheck, summaryGapOf, summaryMessage, summaryModeOf, SUMMARY_HOLD_MS } from '../done-check.js';

const WITH = 'answer\n\nSummary:\n- It works now.\n\nVerification:\n1. pass\n\nSTATUS: done — fixed';
const done = (x) => `answer\n\nSTATUS: done — ${x}`;

function harness(t, { sessions, summary = 'live', listDone = async () => [], replyTextOf, now, lastMessageAt }) {
  const dir = mkdtempSync(join(tmpdir(), 'done-check-summary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('no git'); }, listDone, listSessions: async () => sessions(), summaryMode: () => summary, replyTextOf, now, lastMessageAt,
    mode: () => 'live', log: { error() {} }, pressure: () => ({ loadPerCore: 0.2, ramAvailPct: 60 }), send: async (n, text) => { sent.push([n, text]); } });
  return { w, dir, sent };
}

test('summaryGapOf: only closing kinds are asked; a good summary is none', () => {
  assert.equal(summaryGapOf(WITH), null);
  assert.deepEqual(summaryGapOf(done('x')), { kind: 'done', missing: true, tooLong: false, lineCount: 0 });
  assert.equal(summaryGapOf('STATUS: waiting: integration int-1'), null);
  assert.equal(summaryGapOf('STATUS: running — tests'), null);
  assert.equal(summaryGapOf('no status at all'), null);
  for (const k of ['failed', 'blocked', 'needs-manager', 'needs-owner']) assert.equal(summaryGapOf(`STATUS: ${k} — x`)?.kind, k);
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
  assert.doesNotMatch(h.sent[0][1], /Summary:/);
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
  clock += SUMMARY_HOLD_MS - 2000;
  await h.w.tick();
  assert.equal(h.sent.length, 0);
  clock += 2000;
  await h.w.tick();
  assert.equal(h.sent.length, 1, 'held, not dropped');
});
