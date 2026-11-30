// Q334 / Q335 (manager 2026-11-29): a bare option typed on the session card closes the ask only when nothing is guessed, and a
// session that moves on never closes a permission ask by inference. Temp state dir, synthetic wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { recordOwnerTyped, resolveMovedOn, readLedger, readOpenAsks } from '../owner-asks.js';

const T0 = '2026-11-29T14:40:00.000Z';
const ask = (n, o = {}) => ({ at: '2026-11-29T14:43:00.000Z', id: `Q${n}`, session: `manager:S${n}`, source: `S${n}`, question: `Synthetic ${n}?`,
  options: ['1 - do it', '2 - hold', '3 - hold and switch off'], floor: 'history_rewrite', state: 'open', ...o });
const seed = (rows) => { const d = tmp('ask-typed-'); const f = join(d, 'manager-owner-asks.jsonl'); writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); return f; };
const ids = async (f) => (await readOpenAsks(f)).map((a) => a.id);
const now = new Date('2026-11-29T15:00:00.000Z');

test('a bare "1" from the owner closes the one open ask its stop names, with the option label', async () => {
  for (const text of ['1', ' 1 ', '1.', 'option 1']) {
    const f = seed([ask(1), ask(2)]);
    const r = await recordOwnerTyped(f, { ownerScreen: true, session: 'S1', text, now, stop: { status: 'needs-owner', excerpt: 'STATUS: needs-owner: Q1 — 1 do it / 2 hold', at: T0 } });
    assert.deepEqual(r, { id: 'Q1', option: 1, label: '1 - do it' }, text);
    assert.deepEqual(await ids(f), ['Q2']);
    const last = (await readLedger(f)).records.at(-1);
    assert.deepEqual([last.state, last.via, last.answer], ['answered', 'owner-typed', 'option 1: 1 - do it']);
  }
});

test('the needs-owner stop the ask was filed during counts without the id; a needs-manager stop must name it', async () => {
  const f = seed([ask(1)]);
  assert.equal((await recordOwnerTyped(f, { ownerScreen: true, session: 'S1', text: '2', now, stop: { status: 'needs-owner', excerpt: 'needs the owner', at: T0 } }))?.id, 'Q1');
  const g = seed([ask(1)]);
  assert.equal((await recordOwnerTyped(g, { ownerScreen: true, session: 'S1', text: '1', now, stop: { status: 'needs-manager', excerpt: 'Q1 filed for the owner', at: T0 } }))?.id, 'Q1');
});

test('nothing is guessed: another question since, two open asks, an option out of range or no stop close nothing', async () => {
  const later = { status: 'needs-owner', excerpt: 'STATUS: needs-owner: which colour?', at: '2026-11-29T14:50:00.000Z' };
  for (const [rows, text, stop, why] of [
    [[ask(1)], '1', later, /does not point at Q1/],
    [[ask(1)], '1', { status: 'running', excerpt: 'working', at: T0 }, /does not point at Q1/],
    [[ask(1)], '1', null, /no stop is known/],
    [[ask(1)], '1', { status: 'needs-manager', excerpt: 'STATUS: needs-manager: 1 merge / 2 hold', at: T0 }, /does not point at Q1/],
    [[ask(1), ask(2, { session: 'S1', source: undefined })], '1', { status: 'needs-owner', excerpt: 'Q1', at: T0 }, /2 open asks/],
    [[ask(1)], '4', { status: 'needs-owner', excerpt: 'Q1', at: T0 }, /not one of the 3 options/],
  ]) {
    const f = seed(rows);
    const r = await recordOwnerTyped(f, { ownerScreen: true, session: 'S1', text, now, stop });
    assert.match(r?.unmatched || '', why); assert.ok(r.ids.includes('Q1'));
    assert.ok((await ids(f)).includes('Q1'), 'still open');
  }
});

test('not the owner, not a bare option, or no ask for the session: null, ledger untouched', async () => {
  const f = seed([ask(1)]);
  const stop = { status: 'needs-owner', excerpt: 'Q1', at: T0 };
  assert.equal(await recordOwnerTyped(f, { ownerScreen: true, session: 'S1', by: 'manager-agent', text: '1', stop, now }), null);
  assert.equal(await recordOwnerTyped(f, { ownerScreen: true, session: 'S1', text: '1 but wait', stop, now }), null);
  assert.equal(await recordOwnerTyped(f, { ownerScreen: true, session: 'S9', text: '1', stop, now }), null);
  assert.equal(await recordOwnerTyped(f, { session: 'S1', by: 'owner', text: '1', stop, now }), null, 'by "owner" alone is not the owner screen');
  assert.equal((await readLedger(f)).records.length, 1);
});

test('moving on never closes a permission ask: one unconfirmed line, the manager told once; an owner fact still closes', async () => {
  const f = seed([ask(1, { session: 'S1', source: undefined, floor: 'host_units' }), ask(2, { session: 'S1', source: undefined, floor: 'owner_fact', at: '2026-11-29T14:44:00.000Z' })]);
  const held = [];
  for (const status of ['running', 'done', 'merged']) assert.deepEqual(await resolveMovedOn(f, 'S1', { status, now, onHeld: (h) => held.push(h) }), status === 'running' ? ['Q2'] : []);
  assert.deepEqual(held.map((h) => [h.id, h.floor, h.status]), [['Q1', 'host_units', 'running']]);
  assert.deepEqual(await ids(f), ['Q1']);
  assert.equal((await readLedger(f)).records.filter((r) => r.state === 'moved-on-unconfirmed').length, 1);
});
