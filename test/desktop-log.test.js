import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { makeTmp } from '../scripts/tmp-mark.js';

const { appendLog, MAX_BYTES } = createRequire(import.meta.url)('../desktop/lib/log.cjs');

test('appendLog writes one timestamped line per call, newlines folded', () => {
  const dir = makeTmp('desktop-log-');
  const f = path.join(dir, 'desktop.log');
  appendLog(f, 'page gone: crashed\nexit=1', new Date('2026-12-19T17:00:00Z'));
  appendLog(f, 'enter fullscreen', new Date('2026-12-19T17:00:01Z'));
  assert.equal(fs.readFileSync(f, 'utf8'),
    '2026-12-19T17:00:00.000Z page gone: crashed exit=1\n2026-12-19T17:00:01.000Z enter fullscreen\n');
});

test('appendLog rotates a full log and never throws', () => {
  const dir = makeTmp('desktop-log-');
  const f = path.join(dir, 'desktop.log');
  fs.writeFileSync(f, 'x'.repeat(MAX_BYTES + 1));
  appendLog(f, 'after rotate');
  assert.equal(fs.statSync(`${f}.1`).size, MAX_BYTES + 1);
  assert.match(fs.readFileSync(f, 'utf8'), /after rotate\n$/);
  assert.doesNotThrow(() => appendLog(path.join(dir, 'missing', 'dir', 'x.log'), 'no dir'));
});
