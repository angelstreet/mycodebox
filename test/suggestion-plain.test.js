// Suggestions left to the owner are shown in everyday words (suggestion 1 of tester-7e196cb92e, 2026-11-30). All names are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plainGaps, writePlain } from '../suggestion-plain.js';
import { createSuggestions } from '../suggestions.js';
import { createSuggestionTriage } from '../suggestion-triage.js';
import { parkedRowsHtml, parkedNoteHtml, undeliveredRowsHtml } from '../public/parked-view.js';

const TECH = 'add a --json switch to server.js so the harness reads ownerStop from the lane';
const PLAIN = 'Add a button that shows what the system decided for you today.';

test('a text with code words, or too short, is refused', () => {
  assert.match(plainGaps(TECH), /technical words/);
  assert.match(plainGaps('Do it'), /too short/);
  assert.equal(plainGaps(PLAIN), '');
});

test('a refused text is sent back to its writer once, with what was wrong', async () => {
  const prompts = [];
  const r = await writePlain([{ n: 1, text: TECH }], async (p) => { prompts.push(p); return { ok: true, text: prompts.length === 1 ? `1: ${TECH}` : `1: ${PLAIN}` }; });
  assert.deepEqual(r.texts, { 1: PLAIN });
  assert.match(prompts[1], /was refused: technical words/);
  const never = await writePlain([{ n: 1, text: TECH }], async () => ({ ok: true, text: `1: ${TECH}` }));
  assert.deepEqual(never.texts, {});
});

test('an owner item gets its everyday text in the ledger and in the list; its own words stay in the hover text', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plain-sugg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = createSuggestions({ stateDir: dir });
  ledger.observe('zz-a', `Suggestions:\nWorth doing:\n1. ${TECH}\n\nSTATUS: needs-owner: improvement suggestions above, nothing built`);
  assert.equal(ledger.openOf('zz-a').length, 1);
  let reply = { ok: false, error: 'limit' };
  const triage = createSuggestionTriage({ stateDir: dir, ledger, askPlain: async () => reply, ask: async () => ({ ok: true, text: '1: OWNER feature proposed yes - new' }),
    send: async () => {}, apply: async (n, d) => { ledger.triaged(n, d); } });
  await triage.triage('zz-a');
  await triage.plain();
  for (let i = 0; i < 4; i++) await triage.plain();   // a writer that cannot be reached costs no try
  assert.equal(ledger.toPlain().length, 1);
  reply = { ok: true, text: `1: ${PLAIN}` };
  assert.deepEqual(await triage.plain(), ['zz-a']);
  const items = ledger.ownerItems();
  assert.equal(items[0].plain, PLAIN);
  const html = parkedRowsHtml(items);
  assert.match(html, new RegExp(`</b> ${PLAIN.replace('.', '\\.')}`));
  assert.match(html, /title="[^"]*--json switch/);
  assert.match(parkedNoteHtml(items), /If you do nothing: it is not built/);
  assert.equal(ledger.toPlain().length, 0);
});

test('a list still being sorted does not promise that nothing is built', () => {
  assert.equal(parkedNoteHtml([{ session: 's', n: 1, text: 't', open: true }]), '');
});

test('after the last failed try the row says it was not simplified; before that it says nothing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plain-sugg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = createSuggestions({ stateDir: dir });
  ledger.observe('zz-hard', `Suggestions:\nWorth doing:\n1. ${TECH}\n\nSTATUS: needs-owner: improvement suggestions above, nothing built`);
  ledger.triaged('zz-hard', [{ n: 1, decision: 'owner', why: 'new', proposed: 'yes' }]);
  for (let i = 0; i < 2; i++) ledger.setPlain('zz-hard', [1], {});
  assert.equal(ledger.ownerItems()[0].unsimplified, undefined);
  assert.doesNotMatch(parkedRowsHtml(ledger.ownerItems()), /Not simplified/);
  ledger.setPlain('zz-hard', [1], {});
  assert.equal(ledger.ownerItems()[0].unsimplified, true);
  assert.match(parkedRowsHtml(ledger.ownerItems()), /Not simplified: it could not be put in everyday words/);
});

test('an undelivered approval gets everyday text too, also once its session is gone, and its row says what no answer does', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plain-sugg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = createSuggestions({ stateDir: dir });
  for (const name of ['mac:zz-a', 'mac:zz-gone']) {
    ledger.observe(name, `Suggestions:\nWorth doing:\n1. ${TECH}\n\nSTATUS: needs-owner: improvement suggestions above, nothing built`);
    ledger.triaged(name, [{ n: 1, decision: 'yes', why: 'technical' }]);
  }
  ledger.newRound('mac:zz-gone');   // the name taken again: the approval moves to the backlog
  assert.deepEqual(ledger.toPlain().map((x) => x.session).sort(), ['mac:zz-a', 'mac:zz-gone']);
  const triage = createSuggestionTriage({ stateDir: dir, ledger, askPlain: async () => ({ ok: true, text: `1: ${PLAIN}` }), ask: async () => ({ ok: false }), send: async () => {}, apply: async () => {} });
  await triage.plain();
  assert.equal(ledger.toPlain().length, 0);
  const rows = ledger.undelivered();
  assert.deepEqual(rows.map((r) => r.plain), [PLAIN, PLAIN]);
  const html = undeliveredRowsHtml(rows);
  assert.ok(html.includes(`</b> ${PLAIN}`));
  assert.match(html, /title="[^"]*--json switch/);
  assert.match(html, /If you do nothing: it stays approved/);
  assert.match(undeliveredRowsHtml([{ ...rows[0], by: 'owner' }]), /Nothing to answer: it stays approved/);
  assert.match(parkedNoteHtml([{}], { approvedBelow: true }), /Rows without an "Approved by" label: Yes/);
});

test('an approval not delivered whose text stayed technical says it was not simplified', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plain-sugg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = createSuggestions({ stateDir: dir });
  ledger.observe('mac:zz-hard', `Suggestions:\nWorth doing:\n1. ${TECH}\n\nSTATUS: needs-owner: improvement suggestions above, nothing built`);
  ledger.triaged('mac:zz-hard', [{ n: 1, decision: 'yes', why: 'technical' }]);
  for (let i = 0; i < 3; i++) ledger.setPlain('mac:zz-hard', [1], {});
  assert.equal(ledger.undelivered()[0].unsimplified, true);
  assert.match(undeliveredRowsHtml(ledger.undelivered()), /Not simplified/);
});

// A new row is rewritten as it joins the list, with no call to plain() and no timer (2026-12-01)
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const listIn = (ledger, name) => ledger.observe(name, `Suggestions:\nWorth doing:\n1. ${TECH}\n\nSTATUS: needs-owner: improvement suggestions above, nothing built`);
function watched(t, askPlain) {
  const dir = mkdtempSync(join(tmpdir(), 'plain-sugg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = createSuggestions({ stateDir: dir });
  const calls = [];
  createSuggestionTriage({ stateDir: dir, ledger, askPlain: async (p) => { calls.push(p); return askPlain(p, calls.length); }, ask: async () => ({ ok: false }), send: async () => {}, apply: async () => {} });
  return { dir, ledger, calls };
}

test('a row is rewritten as soon as it joins the list: parked with the owner, or approved for a Mac session (by triage or by an answer)', async (t) => {
  const { ledger, calls } = watched(t, () => ({ ok: true, text: `1: ${PLAIN}` }));
  listIn(ledger, 'zz-a'); listIn(ledger, 'mac:zz-b'); listIn(ledger, 'mac:zz-c'); listIn(ledger, 'zz-plain-yes');
  await settle();
  assert.equal(calls.length, 0);   // still being sorted: no row yet
  ledger.triaged('zz-a', [{ n: 1, decision: 'owner', why: 'new', proposed: 'yes' }]);
  await settle();
  assert.equal(ledger.ownerItems()[0].plain, PLAIN);
  ledger.triaged('mac:zz-b', [{ n: 1, decision: 'yes', why: 'technical' }]);
  await settle();
  ledger.answer('mac:zz-c', { 1: 'yes' }, { by: 'manager' });
  await settle();
  assert.deepEqual(ledger.undelivered().map((r) => r.plain), [PLAIN, PLAIN]);
  ledger.triaged('zz-plain-yes', [{ n: 1, decision: 'yes', why: 'technical' }]);   // no row for the owner: no call
  await settle();
  assert.equal(calls.length, 3);
});

test('rows that join while a rewrite runs are taken by it, and a failing writer is not called again for the same row', async (t) => {
  let release;
  const { ledger, calls } = watched(t, (p, k) => (k === 1 ? new Promise((r) => { release = () => r({ ok: true, text: `1: ${PLAIN}` }); }) : { ok: true, text: `1: ${PLAIN}` }));
  const park = (name) => { listIn(ledger, name); ledger.triaged(name, [{ n: 1, decision: 'owner', why: 'new', proposed: 'yes' }]); };
  park('zz-1'); await settle();
  for (const n of ['zz-2', 'zz-3', 'zz-4', 'zz-5', 'zz-6']) park(n);
  release(); await settle();
  assert.equal(ledger.toPlain().length, 0);
  assert.equal(calls.length, 6);
  const hard = watched(t, () => ({ ok: true, text: `1: ${TECH}` }));
  listIn(hard.ledger, 'zz-hard'); hard.ledger.triaged('zz-hard', [{ n: 1, decision: 'owner', why: 'new', proposed: 'yes' }]);
  await settle();
  assert.equal(hard.calls.length, 2);   // the write and its one send-back
  const down = watched(t, () => ({ ok: false, error: 'limit' }));
  listIn(down.ledger, 'zz-down'); down.ledger.triaged('zz-down', [{ n: 1, decision: 'owner', why: 'new', proposed: 'yes' }]);
  await settle();
  assert.equal(down.calls.length, 1);
});

// suggestion 1 of plain-words-fast-20261201: a text saved under an older, looser word check is held to the current one
test('a saved text the word check now refuses is rewritten; it shows until replaced, and goes after 3 failed tries', async (t) => {
  const OLD = 'Make the film player use the GPUs less so films play smoothly.';   // passed before plurals were refused
  const dir = mkdtempSync(join(tmpdir(), 'plain-sugg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = createSuggestions({ stateDir: dir });
  for (const name of ['zz-fixed', 'zz-stuck', 'zz-good']) { listIn(first, name); first.triaged(name, [{ n: 1, decision: 'owner', why: 'new', proposed: 'yes' }]); }
  first.setPlain('zz-fixed', [1], {}); first.setPlain('zz-fixed', [1], {});   // two earlier failures do not use up the new tries
  first.setPlain('zz-fixed', [1], { 1: OLD }); first.setPlain('zz-stuck', [1], { 1: OLD }); first.setPlain('zz-good', [1], { 1: PLAIN });
  const ledger = createSuggestions({ stateDir: dir });   // the restart that brings the stricter check
  const row = (s) => ledger.ownerItems().find((i) => i.session === s);
  assert.deepEqual(ledger.toPlain().map((x) => x.session).sort(), ['zz-fixed', 'zz-stuck']);
  for (let i = 0; i < 2; i++) { ledger.setPlain('zz-fixed', [1], {}); ledger.setPlain('zz-stuck', [1], {}); }
  assert.equal(row('zz-stuck').plain, OLD);
  ledger.setPlain('zz-fixed', [1], { 1: PLAIN }); ledger.setPlain('zz-stuck', [1], {});
  assert.equal(row('zz-fixed').plain, PLAIN);
  assert.equal(row('zz-stuck').plain, undefined);
  assert.equal(row('zz-stuck').unsimplified, true);
  assert.equal(row('zz-good').plain, PLAIN);
  assert.equal(ledger.toPlain().length, 0);
});
