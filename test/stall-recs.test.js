// stalls.jsonl is read once and then only its appended bytes (manager.js stallRecs, 2026-11-29: the whole 65 MB file was parsed
// about 15 times a minute).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';

const dir = tmp('stall-recs-');
process.env.GHOSTY_STATE_DIR = dir;
const { stallRecs, LOG_FILE } = await import('../manager.js');

const line = (o) => JSON.stringify(o) + '\n';

test('stallRecs: appended records only, a half-written line waits, a replaced file is read again', async () => {
  assert.equal(LOG_FILE, join(dir, 'stalls.jsonl'));
  assert.deepEqual(await stallRecs(), [], 'no file yet');
  writeFileSync(LOG_FILE, line({ type: 'stall', id: 'a' }) + 'not json\n' + line({ type: 'answer', id: 'a' }));
  assert.deepEqual((await stallRecs()).map((r) => r.id + r.type), ['astall', 'aanswer'], 'a bad line is skipped');
  // a record cut in the middle of a multi-byte character: nothing until its newline, then the whole text
  const half = line({ type: 'stall', id: 'b', excerpt: 'café ✓' });
  const buf = Buffer.from(half), cut = buf.indexOf(Buffer.from('✓')) + 1;
  appendFileSync(LOG_FILE, buf.subarray(0, cut));
  assert.equal((await stallRecs()).length, 2, 'the half line is not parsed yet');
  appendFileSync(LOG_FILE, buf.subarray(cut));
  const recs = await stallRecs();
  assert.equal(recs.length, 3); assert.equal(recs[2].excerpt, 'café ✓');
  // calls at the same time never read the same bytes twice
  appendFileSync(LOG_FILE, line({ type: 'stall', id: 'c' }));
  const all = await Promise.all([stallRecs(), stallRecs(), stallRecs()]);
  for (const r of all) assert.equal(r.length, 4);
  // replaced (rotated) file, even when it is larger: read whole again
  const next = join(dir, 'next.jsonl');
  writeFileSync(next, line({ type: 'stall', id: 'x' }).repeat(1) + line({ type: 'stall', id: 'y', pad: 'p'.repeat(500) }));
  renameSync(next, LOG_FILE);
  assert.deepEqual((await stallRecs()).map((r) => r.id), ['x', 'y']);
  // truncated in place: read whole again
  writeFileSync(LOG_FILE, line({ type: 'stall', id: 'z' }));
  assert.deepEqual((await stallRecs()).map((r) => r.id), ['z']);
  rmSync(LOG_FILE);
  assert.deepEqual(await stallRecs(), [], 'removed');
});
