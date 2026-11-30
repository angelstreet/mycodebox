// The files the dashboard re-read whole on current main (2026-11-30 trace: tasks.jsonl, tester/runs.jsonl, the owner-question
// ledger, the decision records) are read from disk again only when they change, and every change is still seen at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, renameSync, utimesSync, chmodSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createTextCache } from '../json-file-cache.js';
import { createTasks } from '../tasks.js';
import { readLedger } from '../owner-asks.js';
import { createDecisionStore } from '../session-decision-store.js';
import { readJsonl } from '../scorecard.js';

const old = (f) => { const t = new Date(Date.now() - 5000); utimesSync(f, t, t); };   // past the racy window, as a settled file is
const notRoot = process.getuid?.() !== 0;

test('text cache: appends, same-size rewrites, replacement and removal are seen at once', () => {
  const d = tmp('txt'), f = join(d, 'a.jsonl');
  writeFileSync(f, 'one\n'); old(f);
  const read = createTextCache(f);
  assert.equal(read(), 'one\n');
  appendFileSync(f, 'two\n'); assert.equal(read(), 'one\ntwo\n');
  old(f); assert.equal(read(), 'one\ntwo\n');
  writeFileSync(f, 'ONE\nTWO\n'); old(f); assert.equal(read(), 'ONE\nTWO\n');
  writeFileSync(join(d, 'n'), 'new\n'); renameSync(join(d, 'n'), f); assert.equal(read(), 'new\n');
  rmSync(f); assert.throws(read, { code: 'ENOENT' });
  writeFileSync(f, 'back\n'); assert.equal(read(), 'back\n');
});

// chmod 000 changes ctime but not the content: a second read of an unchanged file would need to open it, so it proves no re-read
test('text cache: an unchanged file is not opened again, and a failed read is not kept', { skip: !notRoot }, () => {
  const d = tmp('txt2'), f = join(d, 'a');
  writeFileSync(f, 'x'); chmodSync(f, 0o000);
  const read = createTextCache(f);
  assert.throws(read, { code: 'EACCES' });
  assert.throws(read, { code: 'EACCES' });
  chmodSync(f, 0o600);
  assert.equal(read(), 'x');
});

test('task events and the question ledger: a new line is seen at once, callers never share rows', async () => {
  const d = tmp('tsk'), tasks = createTasks({ stateDir: d });
  assert.deepEqual(tasks.read(), []);
  tasks.record('T-261130-aaaaaa', 'goal', { session: 's', goal: 'g' }); old(tasks.file);
  const a = tasks.read(); a[0].goal = 'changed by a caller';
  assert.equal(tasks.read()[0].goal, 'g');
  tasks.record('T-261130-aaaaaa', 'done', { session: 's' });
  assert.equal(tasks.read().length, 2);

  const q = join(d, 'asks.jsonl');
  assert.deepEqual(await readLedger(q), { records: [], damaged: [], readError: null });
  writeFileSync(q, JSON.stringify({ id: 'Q1', status: 'open', question: 'q' }) + '\n'); old(q);
  const first = await readLedger(q);
  const n = first.records.length; first.records.length = 0;
  assert.equal((await readLedger(q)).records.length, n);
  appendFileSync(q, JSON.stringify({ id: 'Q2', status: 'open', question: 'q2' }) + '\n');
  assert.equal((await readLedger(q)).records.length, n + 1);
});

test('decision store: records appended after the first load are listed by the next one', async () => {
  const d = tmp('dec'), f = join(d, 'manager-actions.jsonl');
  const row = (at, decision) => JSON.stringify({ at, session: 's', decision }) + '\n';
  writeFileSync(f, row('2026-01-01T00:00:00Z', 'first'));
  let t = 0;
  const store = createDecisionStore({ stateDir: d, stallRecs: async () => [], readJournal: async () => [], ttlMs: 10, now: () => t });
  assert.equal((await store.get()).total, 1);
  appendFileSync(f, row('2026-01-02T00:00:00Z', 'second'));
  t = 100;
  assert.equal((await store.get()).total, 2);
  writeFileSync(f, row('2026-01-03T00:00:00Z', 'rotated'));
  t = 200;
  assert.deepEqual((await store.get()).items.map((x) => x.a), ['rotated']);
});

test('scorecard reads: a later since-read skips the old start of the file and still matches a read from the start', async () => {
  const d = tmp('since'), f = join(d, 'usage-ledger.jsonl'), copy = join(d, 'copy.jsonl');
  const row = (ts, id) => JSON.stringify({ ts: 1_000_000_000_000 + ts, id, pad: 'é'.repeat(100) }) + '\n';
  const since = (n) => ({ since: 1_000_000_000_000 + n, silent: true });
  writeFileSync(f, Array.from({ length: 50 }, (_, i) => row(i, `r${i}`)).join(''));
  const ids = async (file, n) => (await readJsonl(file, since(n))).map((r) => r.id);
  const same = async (n, why) => { writeFileSync(join(d, 'tmp'), readFileSync(f)); renameSync(join(d, 'tmp'), copy);   // a new inode: no floor
    assert.deepEqual(await ids(f, n), await ids(copy, n), why); };
  await same(30, 'first read'); await same(40, 'later window');
  appendFileSync(f, row(5, 'late-old') + row(60, 'new')); await same(40, 'an old row appended late stays out, a new one is in');
  await same(10, 'an earlier window reads from further back');
  assert.equal((await ids(f, 0)).length, 52);
  // proof that the start is skipped: a row changed in place before the saved offset is not looked at again
  await ids(f, 30);
  const text = readFileSync(f, 'utf8').split('\n');
  text[10] = text[10].replace('1000000000010', '1000000000099');
  writeFileSync(f, text.join('\n'));
  assert.ok(!(await ids(f, 35)).includes('r10'), 'not read again');
  writeFileSync(f, row(99, 'rewritten') + row(1, 'old'));
  assert.deepEqual(await ids(f, 40), ['rewritten'], 'a shorter, rewritten file is read from the start');
  writeFileSync(join(d, 'n'), row(70, 'replaced') + readFileSync(f, 'utf8')); renameSync(join(d, 'n'), f);
  assert.deepEqual(await ids(f, 45), ['replaced', 'rewritten']);
});
