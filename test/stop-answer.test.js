import test from 'node:test';
import assert from 'node:assert/strict';
import { findUnanswered, stopSession, reminderText } from '../stop-answer.js';

const NOW = Date.parse('2026-11-13T09:00:00Z');
const ev = (o) => ({ at: '2026-11-13T08:00:00.000Z', ...o });
const stop = ev({ key: 'campaign-x:asks', kind: 'asks', session: 'campaign-x', title: 'campaign-x asks you' });
const mac = ev({ key: 'mac:TASK-208-foo:asks', kind: 'TASK-208-foo:asks', session: 'mac', title: 'mac:TASK-208-foo asks you' });

test('stopSession reads asks, needs-manager, mac keys and manager-item asks; not other events or handled ones', () => {
  assert.equal(stopSession(stop), 'campaign-x');
  assert.equal(stopSession(mac), 'mac:TASK-208-foo');
  assert.equal(stopSession(ev({ key: 'lease:1:manager-item', body: 'sess-y asks: lease ticket' })), 'sess-y');
  assert.equal(stopSession(ev({ key: 'disk', kind: 'disk' })), null);
  assert.equal(stopSession({ ...stop, handled: 'session' }), null);
});

test('an old stop with no send and no decision line is unanswered; a send or a decision line answers it', () => {
  assert.equal(findUnanswered({ events: [stop, mac], now: NOW }).length, 2);
  const sends = [{ type: 'send', by: 'manager-agent', session: 'campaign-x', at: '2026-11-13T08:05:00Z' }];
  const actions = [{ at: '2026-11-13T08:20:00Z', kind: 'decision', session: 'mac:TASK-208-foo', decision: 'x' }];
  assert.deepEqual(findUnanswered({ events: [stop, mac], sends, actions, now: NOW }), []);
});

test('a send by the owner, or before the stop, does not answer it', () => {
  const sends = [{ type: 'send', by: 'owner', session: 'campaign-x', at: '2026-11-13T08:05:00Z' }, { type: 'send', by: 'manager-agent', session: 'campaign-x', at: '2026-11-13T07:00:00Z' }];
  assert.equal(findUnanswered({ events: [stop], sends, now: NOW }).length, 1);
});

test('a stop inside the grace, one that is too old and an already reminded one are left alone', () => {
  assert.equal(findUnanswered({ events: [stop], now: Date.parse('2026-11-13T08:05:00Z') }).length, 0);
  assert.equal(findUnanswered({ events: [stop], now: Date.parse('2026-11-13T20:00:00Z') }).length, 0);
  const [u] = findUnanswered({ events: [stop], now: NOW });
  assert.equal(findUnanswered({ events: [stop], now: NOW, done: new Set([u.key]) }).length, 0);
});

test('the reminder names the sessions', () => {
  assert.match(reminderText(findUnanswered({ events: [stop], now: NOW })), /campaign-x/);
});

import { reminderTarget } from '../stop-answer.js';
test('the reminder goes to the Claude manager, not the failover standby listed first in managerSessions', () => {
  const standby = (n) => n === 'mm-manager';
  assert.equal(reminderTarget(['mm-manager', 'manager'], standby), 'manager');
  assert.equal(reminderTarget(['manager'], standby), 'manager');
  assert.equal(reminderTarget(['mm-manager', 'manager'], () => false), 'mm-manager');   // standby active: a manager like any other
  assert.equal(reminderTarget(['mm-manager'], standby), 'mm-manager');                    // nothing else configured
  assert.equal(reminderTarget([], standby), null);
});

import { closingOwnerQuestion, ownerQuestionWithoutOpus, opusFirstText } from '../stop-answer.js';
test('opus before the owner: a turn ending on an owner question with no ask-opus in 15 min is flagged; a recent opus record, a ledger id, a statement are not', () => {
  const reply = 'Merged.\n\nShould I restart the live service now, or wait for the 14:00 trigger window?\n\nSTATUS: waiting: owner';
  const now = Date.parse('2026-12-03T16:00:00Z');
  assert.match(closingOwnerQuestion(reply), /^Should I restart/);
  const f = ownerQuestionWithoutOpus({ reply, asks: [], now });
  assert.ok(f); assert.match(opusFirstText(f), /ask-opus\.js/); assert.match(opusFirstText(f), /never block/);
  assert.ok(ownerQuestionWithoutOpus({ reply, asks: [{ at: '2026-12-03T15:30:00Z', point: 'opus' }], now }), 'older than 15 min');
  assert.equal(ownerQuestionWithoutOpus({ reply, asks: [{ at: '2026-12-03T15:50:00Z', point: 'opus' }], now }), null);
  assert.equal(ownerQuestionWithoutOpus({ reply, asks: [{ at: '2026-12-03T15:50:00Z', point: 'jev' }], now })?.question.length > 0, true, 'only an opus record counts');
  assert.equal(closingOwnerQuestion('Filed Q340 · mgr · restart now?'), null);
  assert.equal(closingOwnerQuestion('All handled. Nothing needs you.'), null);
  assert.equal(closingOwnerQuestion('ok?'), null);
});

import { mayRemind, MIN_GAP_MS } from '../stop-answer.js';
test('harness check: at most one per 30 min', () => {
  const now = Date.parse('2026-12-03T16:20:00Z');
  assert.equal(mayRemind({ lastAt: 0, now }), true, 'the first one');
  assert.equal(mayRemind({ lastAt: now - 3 * 60 * 1000, now }), false, '3 minutes later (16:18 then 16:21 on 2026-12-03)');
  assert.equal(mayRemind({ lastAt: now - MIN_GAP_MS + 1000, now }), false);
  assert.equal(mayRemind({ lastAt: now - MIN_GAP_MS, now }), true);
});

import { classifyUnanswered, ownerLine, repeatText } from '../stop-answer.js';
const T = (m) => `2026-12-03T${m}:00.000Z`;
const ownerStop = (at, n) => ({ at: T(at), key: 'unified-ccode:asks', kind: 'asks', session: 'unified-ccode', title: 'unified-ccode asks you', body: `fund seat B for ${n} dollars? needs you` });
test('owner-only ask: the first check gets one harness decision line, a second check for the same ask wakes nobody', () => {
  const now = Date.parse(T('18:00'));
  const escalated = { type: 'escalated', at: T('16:49'), session: 'unified-ccode', case: 'owner_decision', reason: 'owner' };
  const e1 = ownerStop('16:49', 5);
  const first = classifyUnanswered({ list: findUnanswered({ events: [e1], now }), events: [e1], sends: [escalated], now });
  assert.equal(first.owner.length, 1); assert.equal(first.rest.length, 0); assert.equal(first.owner[0].held, false);
  const line = ownerLine(first.owner[0], new Date(T('17:00')));
  assert.match(line.decision, /escalated to owner/); assert.equal(line.by, 'harness');
  // the same ask again (number changed): recorded line exists, owner has not answered -> held, no new line, no reminder
  const e2 = ownerStop('17:30', 7), ev = [e1, e2];
  const second = classifyUnanswered({ list: findUnanswered({ events: ev, actions: [line], now }), events: ev, sends: [escalated], actions: [line], now });
  assert.equal(second.rest.length, 0); assert.deepEqual(second.owner.map((u) => u.held), [true]);
  // once the owner sent to the session, the same ask is a fresh one
  const sends = [escalated, { type: 'send', by: 'owner', session: 'unified-ccode', at: T('17:10') }];
  const third = classifyUnanswered({ list: findUnanswered({ events: ev, actions: [line], sends, now }), events: ev, sends, actions: [line], now });
  assert.equal(third.owner.length, 0);
});

test('repeated question: the manager answer is re-sent by the harness, no reminder to the manager', () => {
  const now = Date.parse(T('18:00'));
  const q = (at) => ({ at: T(at), key: 'goals:asks', kind: 'asks', session: 'goals', title: 'goals asks you', body: 'which tasks are open?' });
  const events = [q('16:39'), q('16:52')];
  const sends = [{ type: 'send', by: 'manager-agent', session: 'goals', at: T('16:41'), text: 'only open ones, hide done' }];
  const unanswered = findUnanswered({ events, now }).filter((u) => u.at === T('16:52'));
  const r = classifyUnanswered({ list: unanswered, events, sends, now });
  assert.equal(r.repeats.length, 1); assert.equal(r.rest.length, 0);
  assert.match(repeatText(r.repeats[0]), /only open ones, hide done/);
  assert.equal(classifyUnanswered({ list: unanswered, events, sends: [], now }).repeats.length, 0, 'no earlier answer: normal check');
});
