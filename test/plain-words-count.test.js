// The week's count of the plain-words rule, fed by what the real checker logs (suggestion 1, 2026-11-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnerStopTriage, FILE_NAME, PLAIN_FILE } from '../owner-stop-triage.js';
import { fileAsk } from '../owner-asks.js';
import { count, report } from '../scripts/plain-words-count.js';

const PLAIN = `Summary:
What happened: the four checks passed, but we still do not know why the picture freezes.
You decide: is this report good enough for now?
Choice 1: accept it - the freeze problem stays open until a long freeze is recorded.
Choice 2: reject it - the session keeps looking for the cause now.
I recommend: choice 1, because there is nothing to study until a long freeze happens.
If you do nothing: the problem stays open and nothing else changes.
STATUS: needs-owner: accept the report?`;
const rowsOf = (dir, file = PLAIN_FILE) => readFileSync(join(dir, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('a good rewrite counts as fixed also when the new turn cleared the stop; the third send-back is shown as written', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plain-ask-count-'));
  const t = createOwnerStopTriage({ stateDir: dir, ask: async () => ({ ok: true, text: 'OWNER - x' }), rewrite: async () => {} });
  const stop = (name, question, context) => { t.check(name, { question, context, direct: true }); };
  stop('good', 'first wording', 'technical');
  t.clear('good');                                  // the session works on the send-back
  stop('good', 'second wording', PLAIN);
  t.clear('good');
  stop('good', 'second wording', PLAIN);            // the pane flickers: the same question counts once
  for (const q of ['a', 'b', 'c']) { stop('stubborn', q, 'technical'); t.clear('stubborn'); }
  stop('mac:laptop', 'q', 'technical');
  stop('quiet', 'q', 'technical'); t.clear('quiet');
  stop('first-try', 'q', PLAIN);
  const c = count(rowsOf(dir), { sinceMs: 0 });
  assert.equal(c.sentBack, 4);
  assert.equal(c.fixed, 1);
  assert.equal(c.again, 1);
  assert.deepEqual(c.asWrittenAfter, ['stubborn: sent back twice today already']);
  assert.deepEqual(c.asWrittenNever, ['mac:laptop: no pane to send to']);
  assert.deepEqual(c.noAnswer, ['quiet']);
  assert.deepEqual(c.passed, ['first-try']);
  assert.match(report(c), /sent back for plainer wording: 4; then written plainly: 1;.*shown as written after a send-back: 1/);
  // the verdict log the health check reads gets no outcome row
  assert.equal(rowsOf(dir, FILE_NAME).filter((r) => r.outcome).length, 0);
});

test('a manager question refused for its wording is counted; one refused for another rule is not logged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plain-ask-count-'));
  const file = join(dir, 'manager-owner-asks.jsonl');
  const ask = { session: 'manager', question: 'Pay the hosting invoice or let it lapse?', what: 'The hosting invoice is overdue today.', options: ['1 pay the invoice now', '2 let the account lapse'], recommend: '1', floor: 'money', why: 'It spends the owner money.' };
  assert.equal((await fileAsk(file, { ...ask, why: '' })).ok, false);
  assert.equal(existsSync(join(dir, PLAIN_FILE)), false);
  assert.equal((await fileAsk(file, ask)).ok, false);
  assert.equal(existsSync(file), false, 'a refused ask is not a question');
  const c = count(rowsOf(dir), { sinceMs: 0 });
  assert.equal(c.managerRefused.length, 1);
  assert.match(c.managerRefused[0], /--if-nothing is empty/);
});

test('the first line of a manager question must make sense on its own', async () => {
  const { checkAsk } = await import('../owner-asks.js');
  const ask = { question: 'Pay the hosting invoice or let it lapse?', options: ['1 pay the invoice now', '2 let the account lapse'], recommend: '1', floor: 'money', why: 'It spends the owner money.', ifNothing: 'The account is suspended in three days.' };
  const of = (what) => checkAsk({ ...ask, what });
  assert.deepEqual(of('The hosting invoice is overdue today.\nIt is the yearly one.'), { ok: true });
  assert.match(of('Overdue invoice.\nThe hosting one, due since Monday.').why, /too short/);
  assert.match(of('The company that hosts the site wants\nits yearly invoice paid this week.').why, /not a whole sentence/);
  for (const w of ['This week the hosting invoice is overdue.', 'This is about the lab router.', 'These two lab phones need a new cable.', 'That payment card on the hosting account expired.']) assert.deepEqual(of(w), { ok: true }, w);
  for (const w of ['It is still overdue since last Monday.', 'This replaces the earlier invoice question I asked.', 'This is still overdue since Monday.', 'This question follows the one about invoices.', 'This is about the same invoice as before.', "That's the invoice from last week again."]) assert.match(of(w).why, /does not show/, w);
});

test('a rewrite that goes to the manager is counted on its own, also over a restart; the day limit stays (suggestion 1)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plain-ask-count-'));
  let reply = 'OWNER - x';
  const make = () => createOwnerStopTriage({ stateDir: dir, ask: async () => ({ ok: true, text: reply }), rewrite: async () => {} });
  let t = make();
  const stop = async (name, question, context = 'technical') => {
    t.check(name, { question, context });
    await new Promise((r) => setTimeout(r, 20));
    t.clear(name);
  };
  await stop('routed', 'first wording');
  await stop('restarted', 'first wording');
  reply = 'MANAGER - technical';
  await stop('routed', 'second wording');
  await stop('never-back', 'a technical call');   // routed with no send-back: not in the week's count
  t = make();                                     // the restart forgets the send-back; the file does not
  await stop('restarted', 'second wording');
  const first = count(rowsOf(dir), { sinceMs: 0 });
  assert.deepEqual(first.toManager, ['routed', 'restarted']);
  assert.deepEqual(first.noAnswer, []);
  assert.match(report(first), /sent back for plainer wording: 2;.*went to the manager after a send-back: 2; no later question: 0/);

  reply = 'OWNER - x';
  t = make();
  await stop('limit', 'a');
  reply = 'MANAGER - technical';
  await stop('limit', 'b');
  reply = 'OWNER - x';
  await stop('limit', 'c', PLAIN);                // the send-back was already answered: plain at once, not 'fixed'
  assert.deepEqual(rowsOf(dir).filter((r) => r.session === 'limit').map((r) => r.outcome), ['sent-back', 'to-manager', 'passed']);
  for (const q of ['d', 'e']) await stop('capped', q);
  reply = 'MANAGER - technical';
  await stop('capped', 'f');
  reply = 'OWNER - x';
  await stop('capped', 'g');                      // two send-backs today: going to the manager does not reset that
  assert.deepEqual(rowsOf(dir).filter((r) => r.session === 'capped').map((r) => r.outcome), ['sent-back', 'sent-back', 'to-manager', 'as-written']);
  const c = count(rowsOf(dir), { sinceMs: 0 });
  assert.equal(c.fixed, 0);
});
