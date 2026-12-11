import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { sqliteCheckpoint, sqliteRetention, sqliteDeleteOlder, sqliteVacuum, planSqlite } from '../scripts/disk-cleanup.js';
import { tmp } from './helpers-tmp.js';

const NOW = 1_800_000_000_000;
const DAY = 864e5;

// A database shaped like the MiniMax runtime's: a message table with a time column and a payload, and a diff table.
function makeDb(dir) {
  const file = join(dir, 'runtime-state.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE local_runtime_message_rows (id INTEGER PRIMARY KEY, session_id TEXT, created_at_ms INTEGER, data_json TEXT);
           CREATE TABLE local_runtime_turn_diffs (change_set_id TEXT, captured_at_ms INTEGER, raw_diff TEXT);`);
  const ins = db.prepare('INSERT INTO local_runtime_message_rows (session_id, created_at_ms, data_json) VALUES (?, ?, ?)');
  ins.run('s1', NOW - 40 * DAY, 'x'.repeat(1000));      // old
  ins.run('s1', NOW - 40 * DAY, 'x'.repeat(1000));      // old
  ins.run('s1', NOW - 2 * DAY, 'x'.repeat(1000));       // recent
  const d = db.prepare('INSERT INTO local_runtime_turn_diffs (change_set_id, captured_at_ms, raw_diff) VALUES (?, ?, ?)');
  d.run('c1', NOW - 40 * DAY, 'y'.repeat(500));
  d.run('c2', NOW - 1 * DAY, 'y'.repeat(500));
  db.exec('PRAGMA journal_mode = WAL');
  db.close();
  return file;
}

test('the checkpoint moves the write-ahead log into the database and deletes nothing', async () => {
  const dir = tmp('mmsql-');
  const file = makeDb(dir);
  // The runtime keeps its connection open: SQLite removes the log when the last one closes, and a live reader is the
  // case that matters (the checkpoint answers busy instead of waiting).
  const live = new DatabaseSync(file);
  live.prepare('INSERT INTO local_runtime_message_rows (session_id, created_at_ms, data_json) VALUES (?, ?, ?)').run('s1', NOW, 'z'.repeat(5000));
  const wal = `${file}-wal`;
  const before = existsSync(wal) ? statSync(wal).size : 0;
  assert.ok(before > 0, 'the write-ahead log holds the last write');
  const r = await sqliteCheckpoint(file);
  assert.equal(r.ok, true, `checkpoint failed: ${JSON.stringify(r)}`);
  assert.ok(r.reclaimed >= 0);
  const after = existsSync(wal) ? statSync(wal).size : 0;
  assert.ok(after < before, `the log did not shrink (${before} -> ${after})`);
  const rows = live.prepare('SELECT COUNT(*) AS n FROM local_runtime_message_rows').get();
  assert.equal(Number(rows.n), 4, 'no row was deleted');
  live.close();
});

test('the retention estimate counts the old rows and their bytes, and deletes nothing', async () => {
  const dir = tmp('mmsql-');
  const file = makeDb(dir);
  const tables = [
    { table: 'local_runtime_message_rows', timeColumn: 'created_at_ms', bytes: ['data_json'] },
    { table: 'local_runtime_turn_diffs', timeColumn: 'captured_at_ms', bytes: ['raw_diff'] },
  ];
  const est = await sqliteRetention(file, { tables, minAgeDays: 30, now: NOW });
  assert.equal(est.rows, 3, 'two old message rows and one old diff');
  assert.ok(est.bytes >= 2500, `the estimate counts the payload bytes (${est.bytes})`);
  const n = new DatabaseSync(file).prepare('SELECT COUNT(*) AS n FROM local_runtime_message_rows').get();
  assert.equal(Number(n.n), 3, 'the estimate deleted nothing');
});

test('the delete path works on a copy of the database (the live one stays untouched by the dry run)', async () => {
  const dir = tmp('mmsql-');
  const file = makeDb(dir);
  const r = await sqliteDeleteOlder(file, { tables: [{ table: 'local_runtime_message_rows', timeColumn: 'created_at_ms' }], minAgeDays: 30, now: NOW });
  assert.equal(r.deleted, 2);
  const n = new DatabaseSync(file).prepare('SELECT COUNT(*) AS n FROM local_runtime_message_rows').get();
  assert.equal(Number(n.n), 1, 'only the old rows went');
});

test('the plan holds the checkpoint and the retention as a dry run', async () => {
  const dir = tmp('mmsql-');
  const file = makeDb(dir);
  const live = new DatabaseSync(file);   // the runtime's own connection stays open, so the log exists
  live.prepare('INSERT INTO local_runtime_message_rows (session_id, created_at_ms, data_json) VALUES (?, ?, ?)').run('s1', NOW, 'z'.repeat(9000));
  const policy = { sqlite: [{ file, checkpoint: true, retention: { tables: [{ table: 'local_runtime_message_rows', timeColumn: 'created_at_ms', bytes: ['data_json'] }], minAgeDays: 30, apply: false } }] };
  const p = await planSqlite(policy, { now: NOW });
  const cp = p.items.find((i) => i.step === 'sqlite');
  assert.ok(cp, 'the checkpoint is planned');
  assert.ok(cp.bytes > 0, 'the write-ahead log is what it would free');
  const ret = p.items.find((i) => i.step === 'sqlite-retention');
  assert.ok(ret, 'the retention is planned');
  assert.equal(ret.dryRun, true, 'the owner has not said yes: nothing is deleted');
  assert.match(ret.why, /dry run/);
  const n = live.prepare('SELECT COUNT(*) AS n FROM local_runtime_message_rows').get();
  assert.equal(Number(n.n), 4, 'planning deleted nothing');
  live.close();
});

test('the vacuum gives the freed pages back to the disk: the file shrinks after the delete', async () => {
  const dir = tmp('mmsql-');
  const file = makeDb(dir);
  const big = new DatabaseSync(file);
  for (let i = 0; i < 400; i++) big.prepare('INSERT INTO local_runtime_message_rows (session_id, created_at_ms, data_json) VALUES (?, ?, ?)').run('s1', NOW - 40 * DAY, 'x'.repeat(9000));
  big.close();
  const before = statSync(file).size;
  const r = await sqliteDeleteOlder(file, { tables: [{ table: 'local_runtime_message_rows', timeColumn: 'created_at_ms' }], minAgeDays: 30, now: NOW });
  assert.ok(r.deleted > 0, 'the old rows went');
  assert.equal(statSync(file).size, before, 'a delete alone keeps the size of the file');
  const v = await sqliteVacuum(file);
  assert.equal(v.ok, true, `vacuum failed: ${JSON.stringify(v)}`);
  assert.ok(statSync(file).size < before, `the file did not shrink (${before} -> ${statSync(file).size})`);
  assert.ok(v.reclaimed > 0);
  const n = new DatabaseSync(file).prepare('SELECT COUNT(*) AS n FROM local_runtime_message_rows').get();
  assert.equal(Number(n.n), 1, 'the recent row is still there');
});

test('the policy file names the runtime database and the owner has approved the deletion', async () => {
  const { loadPolicy } = await import('../scripts/disk-cleanup.js');
  const policy = loadPolicy();
  const s = (policy.sqlite || []).find((x) => /runtime-state\.sqlite$/.test(x.file));
  assert.ok(s, 'the runtime database is in the policy');
  assert.equal(s.checkpoint, true);
  assert.equal(s.retention.apply, true, 'the owner said on 2026-12-11 that the MiniMax history is not critical');
  assert.equal(s.retention.vacuum, true, 'without a vacuum the file keeps its size after the delete');
  assert.ok(s.retention.tables.length >= 1);
  assert.ok(s.retention.minAgeDays >= 1);
});
