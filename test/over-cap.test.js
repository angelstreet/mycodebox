import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { CAP_DEFAULTS, capConfig, sessionContexts, overCap, capEvent, createOverCap, ctxOf, fmtK, skipsByStatus, JOURNAL_NAME } from '../over-cap.js';
import { createRulesExecutor } from '../manager-rules-exec.js';
import { createManagerEvents } from '../manager-events.js';
import { tmp } from './helpers-tmp.js';

const NOW = 1_800_000_000_000;
const row = (label, ts, agent = 'minimax', usage = {}) => ({ label, agent, ts, session: label, usage: { input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...usage } });
// The watcher tests: every session started small (1k) hours ago, and the line is 50k of growth, so a 62k call is over it.
const CFG = () => capConfig({ growth: 50e3 });
const withStart = (rows) => [...new Set(rows.map((r) => r.label))].map((l) => row(l, NOW - 20 * 3600e3, 'minimax', { cache_read: 1e3 })).concat(rows);

test('pure: the settings come from manager.json', () => {
  assert.equal(capConfig({}).growth, 75e3, 'the cap line is 75k tokens of context growth by default');
  assert.equal(capConfig({}).mode, 'live');
  assert.equal(capConfig({ mode: 'off' }).mode, 'off');
  assert.equal(capConfig({ growth: 100e3 }).growth, 100e3);
  assert.equal(capConfig({ growth: 10 }).growth, CAP_DEFAULTS.growth, 'a cap line under 1k is a typo, not a setting');
  assert.equal(capConfig({ step: 0 }).step, 0, 'a step of 0 judges the session on every tick after the cooldown');
  assert.deepEqual(capConfig({ agents: ['claude', 'manager'] }).agents, ['claude'], 'the manager is never covered');
});

test('pure: the context of a session is what its newest call re-reads', () => {
  const rows = [
    row('a', NOW - 3600e3, 'minimax', { cache_read: 10e3 }),
    row('a', NOW - 60e3, 'minimax', { input: 2e3, cache_read: 60e3 }),
    row('b', NOW - 120e3, 'claude', { input: 30e3 }),
    row('c', NOW - 60e3, 'manager', { input: 999e3 }),
  ];
  const t = sessionContexts(rows, NOW - 24 * 3600e3, NOW, { agents: [] });
  assert.equal(t.get('a').ctx, 62e3, 'the newest call is the context it re-reads now');
  assert.equal(t.get('a').calls, 2);
  assert.equal(t.get('a').tokens, 72e3);
  assert.equal(t.get('a').base, 10e3, 'the smallest call is where the session started');
  assert.equal(t.get('a').growth, 52e3, 'growth = newest call - smallest call');
  assert.equal(t.get('b').ctx, 30e3);
  assert.equal(t.get('b').growth, 0, 'one call: nothing grew yet');
  assert.equal(t.has('c'), false, 'the manager is not a session');
  const only = sessionContexts(rows, NOW - 24 * 3600e3, NOW, { agents: ['claude'] });
  assert.equal(only.has('a'), false);
  assert.equal(only.has('b'), true);
  assert.equal(ctxOf({ usage: { input: 1, cache_read: 2, cache_write_5m: 3, cache_write_1h: 4 } }), 10);
});

test('pure: the sessions whose context grew past the cap line, the biggest growth first', () => {
  const t = new Map([['small', { session: 'small', ctx: 120e3, growth: 74e3 }], ['big', { session: 'big', ctx: 150e3, growth: 100e3 }], ['mid', { session: 'mid', ctx: 125e3, growth: 75e3 }]]);
  const over = overCap(t, capConfig({})).map((e) => e.session);
  assert.deepEqual(over, ['big', 'mid'], 'the line itself counts');
  // the arduino-host case (2026-12-05): a 49k start-up load and a few steps is not a waste
  const start = sessionContexts([row('fresh', NOW - 120e3, 'claude', { cache_read: 49e3 }), row('fresh', NOW - 60e3, 'claude', { cache_read: 69e3 })], NOW - 24 * 3600e3, NOW, {});
  assert.deepEqual(overCap(start, capConfig({})), [], 'a session that only carries its start-up load is never over the cap');
  // a compaction resets the start: the growth counts from what the compaction left
  const compacted = sessionContexts([row('long', NOW - 9e6, 'claude', { cache_read: 49e3 }), row('long', NOW - 6e6, 'claude', { cache_read: 160e3 }), row('long', NOW - 3e6, 'claude', { cache_read: 40e3 }), row('long', NOW - 60e3, 'claude', { cache_read: 120e3 })], NOW - 24 * 3600e3, NOW, {});
  assert.equal(compacted.get('long').growth, 80e3);
  assert.equal(fmtK(62e3), '62k');
  assert.equal(fmtK(1.25e6), '1.3M');
});

test('pure: the event names the session, the line and the numbers', () => {
  const e = capEvent({ session: 'intwait', ctx: 130e3, base: 50e3, growth: 80e3, tokens: 1.2e6, calls: 84 }, capConfig({}), '2026-12-04T12:00:00Z');
  assert.equal(e.key, 'intwait:over-cap');
  assert.equal(e.session, 'intwait');
  assert.match(e.title, /intwait: over the context cap \(\+80k tokens\)/);
  assert.match(e.body, /grew by 80k tokens \(from 50k to 130k; the cap line is \+75k\)/);
  assert.match(e.body, /84 calls/);
});

test('the watcher records one event per session, then waits for the cooldown and the step', async () => {
  const events = [];
  let t = NOW;
  const ctx = { runaway: 62e3, small: 10e3 };
  const rows = () => Object.entries(ctx).map(([label, c]) => row(label, t - 60e3, 'minimax', { cache_read: c }));
  const w = createOverCap({
    stateDir: null,
    cfg: CFG,
    readRows: () => withStart(rows()),
    record: async (e) => { events.push(e); },
    isLive: () => true,
    now: () => t,
  });
  assert.equal(await w.tick(), 1, 'only the session over the line');
  assert.equal(events.length, 1);
  assert.equal(events[0].key, 'runaway:over-cap');
  assert.equal(await w.tick(), 0, 'the cooldown holds it');
  t += 91 * 60e3;
  assert.equal(await w.tick(), 0, 'the context did not grow: the step holds it');
  ctx.runaway = 90e3;
  assert.equal(await w.tick(), 1, 'it grew past the step, so it is judged again');
  ctx.runaway = 95e3;
  t += 91 * 60e3;
  assert.equal(await w.tick(), 0, 'and again the step holds it until it grows');
});

test('the watcher skips a session that stopped and one the board does not know', async () => {
  const events = [];
  let t = NOW;
  const rows = [row('idle', NOW - 3600e3, 'minimax', { cache_read: 62e3 }), row('gone', NOW - 60e3, 'minimax', { cache_read: 62e3 })];
  const w = createOverCap({
    stateDir: null, cfg: CFG, readRows: () => withStart(rows), record: async (e) => events.push(e),
    isLive: (n) => n !== 'gone', now: () => t,
  });
  assert.equal(await w.tick(), 0, 'one stopped spending, the other is unknown');
  assert.equal(events.length, 0);
});

test('pure: the rule does not fire on a session that said done, handed off, or that waits on an integration', () => {
  assert.equal(skipsByStatus({ status: 'done' }).skip, true, 'a finished turn is not judged');
  assert.equal(skipsByStatus({ status: 'handoff', info: 'seat -> repl-session by 14:00' }).skip, true, 'a handoff already handed the turn over');
  assert.equal(skipsByStatus({ status: 'waiting', waitLane: { id: 'int-1a23c70000aa0001' } }).skip, true, 'the lane owns the next step');
  assert.equal(skipsByStatus({ status: 'waiting', info: 'integration int-1a23c70000aa0001' }).skip, true, 'the STATUS line names an integration');
  assert.equal(skipsByStatus({ status: 'waiting', info: 'approval of feat/vpt-mf1-stream' }).skip, true, 'the lane names the branch, not the id');
  assert.equal(skipsByStatus({ status: 'waiting', info: 'a lease from the owner' }).skip, false, 'a wait on something else is still judged');
  assert.equal(skipsByStatus({ status: 'waiting', info: 'approval of the owner' }).skip, false, 'the owner approval is not a lane wait');
  assert.equal(skipsByStatus({ status: 'needs-manager' }).skip, false);
  assert.equal(skipsByStatus({ status: 'running' }).skip, false);
  assert.equal(skipsByStatus({}).skip, false, 'an unknown status is judged as before');
  assert.equal(skipsByStatus(null).skip, false);
});

test('the watcher leaves a finished session and a lane-waiting one alone', async () => {
  const events = [];
  const rows = [
    row('finished', NOW - 60e3, 'minimax', { cache_read: 62e3 }),
    row('onlane', NOW - 60e3, 'minimax', { cache_read: 62e3 }),
    row('working', NOW - 60e3, 'minimax', { cache_read: 62e3 }),
  ];
  const statusOf = (n) => ({
    finished: { status: 'done', info: 'shipped' },
    onlane: { status: 'waiting', info: 'integration int-1a23c70000aa0001' },
    working: { status: 'running', info: '' },
  }[n] || null);
  const w = createOverCap({
    stateDir: null, cfg: CFG, readRows: () => withStart(rows), record: async (e) => events.push(e),
    isLive: () => true, statusOf, now: () => NOW,
  });
  assert.equal(await w.tick(), 1, 'only the session still at work');
  assert.deepEqual(events.map((e) => e.key), ['working:over-cap']);
});

test('every skipped session leaves one journal line with its reason', async () => {
  const dir = tmp('over-cap-journal-');
  let t = NOW;
  const rows = [
    row('finished', NOW - 60e3, 'minimax', { cache_read: 62e3 }),
    row('working', NOW - 60e3, 'minimax', { cache_read: 62e3 }),
  ];
  let status = { finished: { status: 'done', info: 'shipped' }, working: { status: 'running', info: '' } };
  const events = [];
  const w = createOverCap({
    stateDir: dir, cfg: CFG, readRows: () => withStart(rows), record: async (e) => events.push(e),
    isLive: () => true, statusOf: (n) => status[n], now: () => t,
  });
  const read = () => readFileSync(join(dir, JOURNAL_NAME), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(await w.tick(), 1, 'only the session still at work is judged');
  let lines = read();
  assert.equal(lines.length, 1, 'the skipped session leaves one line');
  assert.equal(lines[0].session, 'finished');
  assert.equal(lines[0].status, 'done');
  assert.match(lines[0].reason, /done/);
  assert.equal(lines[0].ctx, 62e3);
  t += 30e3;
  assert.equal(await w.tick(), 0, 'the judgement still waits on its cooldown');
  assert.equal(read().length, 1, 'the same skip is not journalled on every tick');
  status = { ...status, finished: { status: 'handoff', info: 'seat -> repl-session by 14:00' } };
  t += 30e3;
  await w.tick();
  lines = read();
  assert.equal(lines.length, 2, 'a new reason is journalled at once');
  assert.match(lines[1].reason, /handoff/);
});

test('the state survives a restart: no wave of judge calls', async () => {
  const dir = tmp('over-cap-state-');
  const file = join(dir, 'over-cap.json');
  const events = [];
  const rows = [row('runaway', NOW - 60e3, 'minimax', { cache_read: 62e3 })];
  const mk = () => createOverCap({
    stateDir: dir, cfg: CFG, readRows: () => withStart(rows), record: async (e) => events.push(e),
    isLive: () => true, now: () => NOW,
  });
  assert.equal(await mk().tick(), 1);
  assert.ok(existsSync(file), 'the state is written');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.runaway.ctx, 62e3);
  assert.equal(await mk().tick(), 0, 'a new watcher reads the state and does not fire again');
  assert.equal(events.length, 1);
});

test('end to end: the watcher event reaches the feed, the judge and the session', async () => {
  const lines = [], sends = [], notices = [];
  const fs = { mkdir: async () => {}, stat: async () => { throw new Error('x'); }, rename: async () => {}, appendFile: async (_f, l) => lines.push(JSON.parse(l)), readFile: async () => '', writeFile: async () => {} };
  const ex = createRulesExecutor({
    config: () => ({ rulesAct: true }),
    appendAction: () => {},
    send: async (s, text) => { sends.push({ s, text }); },
    ownerNotice: async (n) => notices.push(n),
    exec: async () => JSON.stringify({ result: JSON.stringify({ verdict: 'waste', message: 'save your state', reason: 'it re-reads everything' }), total_cost_usd: 0.01 }),
    facts: async () => ({ lastPrompt: 'do the thing', lastTurn: 'I read the whole repo again' }),
    log: { error: () => {} },
  });
  const ev = createManagerEvents({ stateDir: '/x', fs, onRecord: (r) => ex.handle(r) });
  const w = createOverCap({
    stateDir: null, cfg: CFG,
    readRows: () => withStart([row('intwait', NOW - 60e3, 'minimax', { cache_read: 62e3 })]),
    record: (e) => ev.record(e), isLive: () => true, now: () => NOW,
  });
  assert.equal(await w.tick(), 1);
  await new Promise((r) => setTimeout(r, 50));   // the executor runs off the record (onRecord is not awaited)
  assert.equal(lines.length, 1);
  assert.equal(lines[0].kind, 'over-cap', 'the key decides the kind');
  assert.equal(lines[0].session, 'intwait');
  assert.equal(sends.length, 1, 'the judge sent the session its instruction');
  assert.equal(sends[0].s, 'intwait');
  assert.match(sends[0].text, /short steps/);
  assert.equal(notices.length, 0, 'the owner is not asked');
});
