import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLastSend, KEEP_MS } from '../last-send.js';

const tmp = () => join(mkdtempSync(join(tmpdir(), 'last-send-')), 'last-send.json');

test('a send time survives a restart; a deleted session and old rows are dropped', () => {
  const file = tmp(); let t = 1_000_000_000;
  const a = createLastSend({ file, now: () => t });
  a.note('one'); a.note('two');
  assert.equal(createLastSend({ file, now: () => t }).at('one'), t);
  a.drop('two');
  assert.equal(createLastSend({ file }).at('two'), null);
  t += KEEP_MS + 1; a.note('three');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['three']);
});

test('a broken file reads as empty, and a failed save never throws', () => {
  const file = tmp(); writeFileSync(file, 'not json');
  assert.equal(createLastSend({ file }).at('one'), null);
  const s = createLastSend({ file: join(file, 'under-a-file.json'), log: { error() {} } });
  s.note('one');
  assert.ok(s.at('one'));
});

test('server.js records every send there and the reminder hold reads it', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.equal(src.match(/lastSendAt\.set\(session, Date\.now\(\)\); lastSend\.note\(session\);/g)?.length, 2);
  assert.equal(src.match(/lastSendAt\.set\(/g).length, 2);
  assert.match(src, /lastMessageAt: \(n\) => Math\.max\(lastSend\.at\(n\) \?\? 0, reporter\.messageAt\(n\) \?\? 0\) \|\| null/);
  assert.match(src, /lastSendAt\.delete\(name\); lastSend\.drop\(name\);/);
});
