// A request for the manager is never swallowed because it reads like an earlier one (2026-11-29: 8 needs-manager stops never woke the
// manager). Real feed writer -> real wake filter, one filter run per wake like manager-wait.sh; temp state, fake sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createManagerEvents } from '../manager-events.js';
import { findUnanswered } from '../stop-answer.js';

const FILTER = fileURLToPath(new URL('../scripts/manager-event-filter.sh', import.meta.url));
const T0 = Date.parse('2026-11-13T09:00:00Z');
const at = (sec) => new Date(T0 + sec * 1000).toISOString();

function chain({ turns = {} } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'ghosty-wake-'));
  const events = createManagerEvents({ stateDir, turnOf: (s) => turns[s] ?? null });
  let read = 0;
  // record one stop, then run the filter on the lines the feed gained: the number of events that wake the manager
  const stop = async (sec, text, session = 'fake-a') => {
    await events.record({ at: at(sec), key: `${session}:needs-manager`, title: `${session}: needs the manager (you started it)`, body: `${session} needs the manager: ${text}` });
    let lines = [];
    try { lines = readFileSync(events.file, 'utf8').split('\n').filter(Boolean); } catch {}
    const fresh = lines.slice(read); read = lines.length;
    if (!fresh.length) return 0;
    return execFileSync('bash', [FILTER], { input: `${fresh.join('\n')}\n`, env: { ...process.env, GHOSTY_STATE_DIR: stateDir } }).toString().split('\n').filter(Boolean).length;
  };
  return { stop, turns };
}

const ASK = 'merge the fake branch? reply yes or no to the question in the report';

test('re-sends of one unanswered stop wake once: same words, and other words after the first 40 characters', async () => {
  const { stop } = chain({ turns: { 'fake-a': 1000 } });
  assert.equal(await stop(0, ASK), 1);
  assert.equal(await stop(60, ASK), 0);
  assert.equal(await stop(600, `${ASK} (cut differently on the re-fire)`), 0);
});

test('after the manager answered, the same words from the next turn wake the manager again', async () => {
  const { stop, turns } = chain({ turns: { 'fake-a': 1000 } });
  assert.equal(await stop(0, ASK), 1);
  turns['fake-a'] = 2000;   // the answer reached the session, which finished another turn and asks
  assert.equal(await stop(34, ASK), 1);
  assert.equal(await stop(90, ASK), 0, 'and that new stop is again one wake');
});

test('after new work, a different request with the same first 40 characters wakes the manager', async () => {
  const { stop, turns } = chain({ turns: { 'fake-a': 1000 } });
  assert.equal(await stop(0, 'run the line above in a terminal on your machine, then reply when KEY-ADDED prints'), 1);
  turns['fake-a'] = 5000;
  assert.equal(await stop(760, 'run the line above in a terminal on your machine, then reply with the user name'), 1);
});

test('a Mac session is looked up by its full name: the same words from its next posted turn wake again', async () => {
  const { stop, turns } = chain({ turns: { 'mac:fake-b': 1000 } });
  assert.equal(await stop(0, ASK, 'mac:fake-b'), 1);
  assert.equal(await stop(30, ASK, 'mac:fake-b'), 0);
  turns['mac:fake-b'] = 2000;
  assert.equal(await stop(600, ASK, 'mac:fake-b'), 1);
});

test('a quoted word near the start does not merge two different requests', async () => {
  const { stop } = chain();   // no turn identity known: the text alone decides
  assert.equal(await stop(0, 'approve "alpha" merge into main'), 1);
  assert.equal(await stop(60, 'approve "beta" deploy to the lab host'), 1);
});

test('a session without a turn identity keeps the 6 h rule on the first 40 characters', async () => {
  const { stop } = chain();
  assert.equal(await stop(0, ASK), 1);
  assert.equal(await stop(60, `${ASK} again`), 0);
});

const ev = (sec, extra = {}) => ({ at: at(sec), key: 'fake-a:needs-manager', kind: 'needs-manager', session: 'fake-a', title: 'fake-a: needs the manager', ...extra });
const decision = (sec) => ({ at: at(sec), kind: 'decision', session: 'fake-a' });
const open = (events, actions) => findUnanswered({ events, actions, sends: [], now: T0 + 20 * 60 * 1000 }).map((u) => u.at);

test('the answer to the previous stop does not count for a new stop made seconds later: the new one is reminded', () => {
  assert.deepEqual(open([ev(0, { stopTurn: 1 }), ev(34, { stopTurn: 2 })], [decision(15)]), [at(34)]);
  assert.deepEqual(open([ev(0), ev(34)], [decision(15)]), [at(34)], 'without a turn identity too');
});

test('a decision written just before the feed line still counts when no earlier stop is in the lead, or the lines are one stop', () => {
  assert.deepEqual(open([ev(34)], [decision(31)]), []);
  assert.deepEqual(open([ev(0, { stopTurn: 1 }), ev(34, { stopTurn: 1 })], [decision(15)]), []);
});
