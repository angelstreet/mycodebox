// The automatic checks never type over a live draft, and leave throwaway zz- test sessions alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDoneCheck } from '../done-check.js';
import { createOwnJobs } from '../own-jobs.js';
import { checksSkip, heldByDraft, noticeSkip, itemSession, managerSkip, managerSkipEvent } from '../check-guard.js';
import { createManagerEvents } from '../manager-events.js';
import { findUnanswered } from '../stop-answer.js';
import { createPush, createAlerts, tierConfig } from '../push.js';
import { tmp } from './helpers-tmp.js';

const NO_BUGS = 'STATUS: done — example work merged · closing review: docs none needed · leftovers none · unverified none';
const doneCheck = (over) => {
  const sent = [];
  const w = createDoneCheck({ stateDir: tmp('check-guard-'), git: async () => '', log: { error() {} }, mode: () => 'live',
    pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), send: async (n, text) => { sent.push([n, text]); }, ...over });
  return { w, sent };
};

test('zz- sessions are skipped by checks unless GHOSTY_ZZ_CHECKS=1; other names never are', () => {
  assert.equal(checksSkip('zz-drill', {}), true);
  assert.equal(checksSkip('zz-drill', { GHOSTY_ZZ_CHECKS: '1' }), false);
  for (const name of ['example', 'fuzz-test', 'mac:zz']) assert.equal(checksSkip(name, {}), false);
});

test('a draft read that fails counts as a draft', async () => {
  assert.equal(await heldByDraft(async () => { throw new Error('no pane'); }, 's'), true);
  assert.equal(await heldByDraft(async () => false, 's'), false);
});

test('done check: held while the pane shows a draft or cannot be read, then sent once', async () => {
  let box = 'draft';
  const h = doneCheck({ listDone: async () => [{ name: 's', cwd: '/w', text: NO_BUGS.replace(/ · closing review.*/, ''), draft: false }],
    draftNow: async () => { if (box === 'unreadable') throw new Error('no pane'); return box === 'draft'; } });
  await h.w.tick(); box = 'unreadable'; await h.w.tick();
  assert.equal(h.sent.length, 0);
  box = 'empty'; await h.w.tick();
  assert.equal(h.sent.length, 1);
  await h.w.tick();
  assert.equal(h.sent.filter((x) => x[1] === h.sent[0][1]).length, 1);
});

test('done check and goal check: the goal question is held over a draft and not counted until it is sent', async () => {
  let typed = true; const counted = [];
  const h = doneCheck({ listDone: async () => [{ name: 's', cwd: '/w', text: `${NO_BUGS} · bugs: none` }], draftNow: async () => typed,
    goalGate: { forget: async () => {}, evaluate: async () => ({ kind: 'ask', message: 'example goal question' }), sent: async (n, d) => { counted.push(d.kind); } } });
  await h.w.tick();
  assert.deepEqual([h.sent.length, counted.length], [0, 0]);
  typed = false; await h.w.tick();
  assert.deepEqual([h.sent, counted], [[['s', 'example goal question']], ['ask']]);
});

test('done check: a skipped session gets no check, an ordinary one still does', async () => {
  const h = doneCheck({ skipSession: (n) => checksSkip(n, {}),
    listDone: async () => ['zz-drill', 's'].map((name) => ({ name, cwd: '/w', text: 'STATUS: done — example' })) });
  await h.w.tick(); await h.w.tick();
  assert.deepEqual([...new Set(h.sent.map((x) => x[0]))], ['s']);
});

test('own-job wake: held over a live draft canSend does not see, sent once when it is gone', async () => {
  let typed = true, t = 1_700_000_000_000; const sent = [], proc = tmp('check-guard-proc-');
  const stat = (state) => { mkdirSync(join(proc, '4242'), { recursive: true }); writeFileSync(join(proc, '4242', 'stat'), `4242 (python3) ${state} 1 1 1`); };
  stat('S');
  const jobs = createOwnJobs({ now: () => t, canSend: () => true, stillWaiting: () => true, hasDraft: async () => typed,
    procRoot: proc, send: async (s) => { sent.push(s); } });
  assert.equal((await jobs.watch('s', { text: 'example run (pid 4242)', stopAt: 'stop1' })).kind, 'pid');
  await jobs.tick(); stat('Z'); await jobs.tick(); await jobs.tick();
  assert.equal(sent.length, 0);
  typed = false; await jobs.tick(); await jobs.tick();
  assert.deepEqual(sent, ['s']);
});

test('parked wake: held over a live draft, sent once when it is gone', async () => {
  let typed = true, t = Date.UTC(2026, 10, 10, 22, 0); const sent = [];
  const jobs = createOwnJobs({ now: () => t, canSend: () => true, stillWaiting: () => true, hasDraft: async () => typed,
    parkMode: () => 'live', integrationState: async () => ({ id: 'int-1a1c36daf99e2939c', state: 'merged', endedAt: new Date(t).toISOString() }),
    sendParked: async (s) => { sent.push(s); } });
  await jobs.park('s', { text: 'integration int-1a1c36daf99e2939c', stopAt: 'stop1', status: 'waiting' });
  const run = async (min) => { for (let i = 0; i < min; i++) { t += 60e3; await jobs.tick(); } };
  await run(200);
  assert.equal(sent.length, 0);
  typed = false; await run(5);
  assert.deepEqual(sent, ['s']);
});

test('server.js wires both rules to the checks, and leaves ordinary sends alone', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  // skipChecks = a zz- session or one started without the harness (the new-session harness tick, owner 2026-12-06)
  assert.match(src, /function skipChecks\(name\) \{ return checksSkip\(name\) \|\| sessionMeta\.noHarness\(name\); \}/);
  assert.match(src, /draftNow: checkDraft, skipSession: skipChecks,/);
  assert.match(src, /canSend: \(n\) => !skipChecks\(n\) && canType\(n\), hasDraft: checkDraft,/);
  assert.match(src, /function noCheckIn\(name\) \{\n  if \(sessionMeta\.noHarness\(name\)\) throw/);
  assert.equal(src.match(/checksSkip\(/g).length, 2);   // skipChecks and harnessSend's noCheckIn: not the API send, queue or lane notes
  assert.equal(src.match(/skipChecks\(/g).length, 2);   // the done check's skipSession is passed by name, plus the own-job canSend
});

test('a notice about a zz- session is not pushed, queued or listed; every other notice still is', async () => {
  const hidden = (item) => noticeSkip(itemSession(item), {});
  const push = createPush({ stateDir: tmp('zz-notice-'), hidden, log: { error() {} } });
  const sent = [];
  let t = Date.parse('2026-10-05T12:00:00Z');
  const a = createAlerts({ push: { notify: async (i) => { sent.push(i.title); return push.notify(i); }, record: push.record }, hidden, now: () => t,
    tiering: { config: () => tierConfig({}), managerSessions: () => [] } });
  for (const s of ['zz-throwaway', 'real']) {
    a.alert(`${s}:waiting`, { title: `${s} needs you`, url: `/?s=${s}` });                 // digest tier
    a.alert(`${s}:asks`, { title: `${s} urgent`, url: `/?s=${s}`, priority: 'urgent' });   // interrupt tier
    a.queueDigest(`integration:${s}`, { title: `${s} merged`, meta: { session: s } });
    await push.notify({ title: `${s} queued message sent`, url: `/?s=${s}` });
    push.record({ session: s, title: `${s} recorded` });
  }
  assert.deepEqual(a.pendingDigest().map((p) => p.key), ['real:waiting', 'integration:real']);
  assert.deepEqual(sent, ['real urgent']);
  assert.deepEqual(push.feedSince(0).map((i) => i.title), ['real urgent', 'real queued message sent', 'real recorded']);
  // an owner alert whose title only mentions a zz- name is about its own session, so it stays
  assert.equal(noticeSkip(itemSession({ key: 'manager-agent:manager-fresh-failed-zz-x', url: '/' }), {}), false);
  assert.equal(noticeSkip('zz-x', { GHOSTY_ZZ_NOTIFY: '1' }), false);
});

test('server.js hides zz- notices from both the push feed and the alerts', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(src, /createPush\(\{ stateDir: STATE_DIR, hidden: noticeHidden \}\)/);
  assert.match(src, /createAlerts\(\{ push, hidden: noticeHidden,/);
});

test('a throwaway session never reaches the manager: no feed line, no annotation call, no unanswered-stop reminder', async () => {
  const dir = tmp('zz-manager-');
  const annotated = [];
  const feed = createManagerEvents({ stateDir: dir, skip: (e) => managerSkipEvent(e, {}), annotate: async (e) => { annotated.push(e.key); } });
  const events = [
    { key: 'zz-drill:asks', title: 'zz-drill asks', body: 'Which one?' },
    { key: 'zz-drill:waiting', title: 'zz-drill needs you' },
    { key: 'zz-drill:needs-manager', title: 'zz-drill: needs the manager', session: 'zz-drill' },
    { key: 'deploy:x1:manager-item', title: 'zz-drill: deploy stop', session: 'zz-drill' },
    { key: 'suggestions:zz-drill', title: 'suggestions' },
    { key: 'zz-a+zz-b:overlap', title: 'overlap' },
    { key: 'unowned:zz-lane-note:1796311853', title: 'zz-lane-note was opened outside the harness' },   // suggestion 2
  ];
  for (const e of events) assert.equal(await feed.record(e), false, e.key);
  assert.deepEqual(annotated, []);
  for (const key of ['real:asks', 'zz-a+real:overlap', 'zz-drill:bug', 'quota:claude:5h', 'unowned:ghosty:1796311706']) assert.equal(await feed.record({ key, title: key, body: key }), true, key);
  const rows = await feed.tail({ limit: 20 });
  assert.deepEqual(rows.map((r) => r.key), ['real:asks', 'zz-a+real:overlap', 'zz-drill:bug', 'quota:claude:5h', 'unowned:ghosty:1796311706']);
  assert.deepEqual(findUnanswered({ events: rows, now: Date.now() + 20 * 60_000 }).map((s) => s.session), ['real']);
});

test('GHOSTY_ZZ_MANAGER=1 turns the manager path back on, to test it on a temp server', () => {
  assert.equal(managerSkip('zz-drill', {}), true);
  assert.equal(managerSkip('zz-drill', { GHOSTY_ZZ_MANAGER: '1' }), false);
  assert.equal(managerSkipEvent({ key: 'zz-drill:asks' }, { GHOSTY_ZZ_MANAGER: '1' }), false);
  for (const name of ['example', 'fuzz-test', 'mac:zz', '', null]) assert.equal(managerSkip(name, {}), false);
});

test('server.js and manager.js wire the manager rule to the feed and to every model call on a stop', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.match(read('server.js'), /createManagerEvents\(\{[^\n]*skip: managerSkipEvent,/);
  assert.match(read('server.js'), /!managerSkip\(s\.name\) && !managerOwned\(s\.name\)[^\n]*ownerStopTriage\.check\(/);
  const m = read('manager.js');
  assert.match(m, /async function jev\(stall, ctx = \{\}\) \{\n\s*if \(managerSkip\(ctx\.session\)\) return/);
  assert.match(m, /config\.routerShadow === false \|\| managerSkip\(session\)/);
  assert.match(m, /config\.aiTriage === 'off' \|\| managerSkip\(name\)\) return null;/);
  assert.equal(m.match(/mergeJev\(b\)/g).length, m.match(/managerSkip\(name\) \? \{ skipped: 'test session' \} : mergeJev\(b\)/g).length);
});
