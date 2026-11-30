// A lost end-of-turn report arrives as `late`: applied only while it is still the newest thing known about the session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReporter } from '../reporter.js';

async function world(t) {
  const dir = mkdtempSync(join(tmpdir(), 'done-check-heard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const w = { clock: Date.parse('2026-01-10T12:00:00Z') };
  const r = await (async () => { const x = createReporter({ stateDir: dir, now: () => w.clock }); await x.init(); return x; })();
  t.after(() => r.flush());
  w.r = r;
  w.ev = (event, extra = {}) => r.ingest({ v: 1, session: 'a', sessionId: 'sid', event, ...extra });
  w.late = (of, ago, extra = {}) => w.ev('late', { of, ago, ...extra });
  w.wait = (ms) => { w.clock += ms; };
  return w;
}
const END = { text: 'new answer', reason: 'answer', usage: { input_tokens: 5, output_tokens: 7 } };
const STOP = { text: 'new answer', backgroundWork: 1, background: [{ type: 'shell', status: 'running' }] };
const firstTurn = (w) => { w.ev('prompt', { text: 'one' }); w.wait(1000); w.ev('turn.end', { text: 'old answer', reason: 'answer' }); w.ev('stop', { text: 'old answer' }); w.wait(60_000); };

test('a late turn end counts from when the turn ended, closes the meter, and holds for the stop it belongs to', async (t) => {
  const w = await world(t);
  firstTurn(w);
  w.ev('prompt', { text: 'two' }); w.wait(30_000);
  const endedAt = w.clock;
  w.wait(7000);
  assert.deepEqual(w.late('turn.end', 7000, END), { ok: true });
  const turn = w.r.turnForStop('a', endedAt + 2000);
  assert.equal(turn.text, 'new answer');
  assert.equal(turn.at, endedAt);
  assert.equal(w.r.meterOf('a').endAt, endedAt);
  assert.equal(w.r.meterOf('a').elapsedMs, 30_000);
});

test('the two late reports of one turn join, in either order, and so does one late with one on time', async (t) => {
  for (const order of [['turn.end', 'stop'], ['stop', 'turn.end']]) {
    const w = await world(t);
    firstTurn(w);
    w.ev('prompt', { text: 'two' }); w.wait(30_000);
    w.wait(2000);
    for (const of of order) { assert.equal(w.late(of, 2000, of === 'stop' ? STOP : END).ok, true); w.wait(3); }
    const turn = w.r.detail('a').lastTurn;
    assert.equal(turn.backgroundWork, 1, order.join(' then '));
    assert.equal(turn.reason, 'answer');
    assert.ok(turn.stopAt);
  }
  const w = await world(t);
  w.ev('prompt', { text: 'two' }); w.wait(30_000);
  w.ev('stop', STOP); w.wait(5000);
  assert.deepEqual(w.late('turn.end', 5000, END), { ok: true });
  assert.equal(w.r.detail('a').lastTurn.backgroundWork, 1);
  assert.equal(w.r.detail('a').lastTurn.reason, 'answer');
});

test('a late report is ignored once anything newer has arrived, and leaves every fact as it was', async (t) => {
  const newer = {
    'a prompt': (w) => w.ev('prompt', { text: 'two' }),
    'a job notice': (w) => w.ev('prompt', { text: '<task-notification>', synthetic: true }),
    'a message told late itself': (w) => w.ev('heard', { ago: 1000 }),
    'a newer turn': (w) => w.ev('turn.end', { text: 'newest', reason: 'answer' }),
    'a newer Stop report': (w) => { w.wait(20_000); w.ev('stop', { text: 'newest' }); },
    'a permission prompt': (w) => w.ev('waiting', { kind: 'permission', message: 'Permission requested' }),
    'the session end': (w) => w.ev('session.end', { reason: 'exit' }),
    'another conversation': (w) => w.ev('session.start', { sessionId: 'next', interactive: true }),
  };
  for (const [what, arrive] of Object.entries(newer)) {
    const w = await world(t);
    firstTurn(w);
    const lostAt = w.clock;
    w.wait(5000);
    arrive(w);
    w.wait(2000);
    const before = structuredClone({ d: w.r.detail('a'), heard: w.r.messageAt('a') });
    for (const of of ['turn.end', 'stop']) assert.ok(w.late(of, w.clock - lostAt, of === 'stop' ? STOP : END).ignored, `${what}: ${of}`);
    assert.deepEqual({ d: w.r.detail('a'), heard: w.r.messageAt('a') }, before, what);
  }
});

test('a late copy of a report that did arrive, one with no age, a subagent or a headless one changes nothing', async (t) => {
  const w = await world(t);
  w.ev('prompt', { text: 'two' }); w.wait(1000);
  w.ev('turn.end', END); w.ev('stop', STOP); w.wait(4000);
  const before = structuredClone(w.r.detail('a').lastTurn);
  assert.ok(w.late('turn.end', 4000, END).ignored);
  assert.ok(w.late('stop', 4000, STOP).ignored);
  w.wait(60_000);
  for (const bad of [{ ago: 'junk' }, { ago: -1 }, { of: 'prompt', ago: 5 }, { of: 'turn.end', ago: 5, agentId: 'x' }, { of: 'turn.end', ago: 5, headless: true }]) {
    assert.ok(w.ev('late', { of: 'turn.end', ...END, ...bad }).ignored, JSON.stringify(bad));
  }
  assert.deepEqual(w.r.detail('a').lastTurn, before);
  assert.equal(w.r.detail('never'), null);
});
