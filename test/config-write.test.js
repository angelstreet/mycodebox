// A settings save keeps what the config file got since the server read it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepDiskKeys, writeFileAtomic } from '../config-write.js';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a later settings save does not undo a hand edit made since the server read the file', () => {
  const memory = { autoSend: true, delayMs: 5, switchKey: { on: true }, handKey: 1 };   // as read at start
  const disk = { autoSend: true, switchKey: { on: false }, testerWorker: { on: true } };   // edited since
  assert.deepEqual(keepDiskKeys({ before: memory, after: { ...memory, delayMs: 9 }, disk }),
    { autoSend: true, delayMs: 9, switchKey: { on: false }, testerWorker: { on: true }, handKey: 1 });
  assert.deepEqual(keepDiskKeys({ before: memory, after: memory, disk: null }), memory);
});

test('a reader never sees a half-written file while it is saved, also with two saves at once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zz-config-write-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'manager.json'), body = JSON.stringify({ diskGuard: { holdPct: 0 }, pad: 'x'.repeat(20000) });
  writeFileSync(file, body);
  let bad = 0, reads = 0;
  for (let n = 0; n < 100; n++) {
    let done = false;
    const saves = Promise.all([writeFileAtomic(file, body), writeFileAtomic(file, body)]).finally(() => { done = true; });
    while (!done) { reads++; if (readFileSync(file, 'utf8') !== body) bad++; await new Promise(setImmediate); }
    await saves;
  }
  assert.equal(bad, 0, `${bad} of ${reads} reads were incomplete`);
  assert.deepEqual(readdirSync(dir), ['manager.json'], 'no temp file is left');
});

test('the atomic save keeps the file mode and a link, and creates a missing file', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zz-config-write-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const real = join(dir, 'real.json'), link = join(dir, 'manager.json');
  writeFileSync(real, '{}'); chmodSync(real, 0o600); symlinkSync(real, link);
  await writeFileAtomic(link, '{"a":1}');
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(readFileSync(real, 'utf8'), '{"a":1}');
  assert.equal(statSync(real).mode & 0o777, 0o600);
  await writeFileAtomic(join(dir, 'new.json'), '{}');
  assert.equal(readFileSync(join(dir, 'new.json'), 'utf8'), '{}');
});
