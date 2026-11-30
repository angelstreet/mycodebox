// The files the dashboard re-read whole on current main (2026-11-30 trace: tasks.jsonl, tester/runs.jsonl, the owner-question
// ledger, the decision records) are read from disk again only when they change, and every change is still seen at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, renameSync, utimesSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createTextCache } from '../json-file-cache.js';
import { createTasks } from '../tasks.js';
import { readLedger } from '../owner-asks.js';
import { createDecisionStore } from '../session-decision-store.js';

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
