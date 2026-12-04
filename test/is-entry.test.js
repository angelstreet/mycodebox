// The entry guard of every script: is this file the one the process was started with?
//
// The plain comparison (import.meta.url === `file://${process.argv[1]}`) is false as soon as the path is not spelled the
// same way in both places. On macOS /tmp is a symlink to /private/tmp and /var to /private/var, so a script run from a
// temp folder never matched: it did nothing at all, silently, without a word. The real path of the entry is compared.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, symlinkSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeTmp } from '../scripts/tmp-mark.js';
import { isEntry } from '../scripts/is-entry.js';

test('the entry is the file the process was started with', () => {
  const dir = makeTmp('isentry-');
  try {
    const file = join(dir, 'a-script.js');
    writeFileSync(file, '');
    // import.meta.url is always the real path of the module, so the url is built from the real path too
    const url = pathToFileURL(realpathSync(file)).href;
    assert.equal(isEntry(url, file), true, 'the same path matches');
    assert.equal(isEntry(url, join(dir, 'other.js')), false, 'another file does not match');
    assert.equal(isEntry(url, undefined), false, 'no entry at all matches nothing');
    assert.equal(isEntry(url, join(dir, 'not-there.js')), false, 'a path that is not there matches nothing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a path that reaches the file by another name still matches (macOS: /tmp is /private/tmp)', () => {
  const dir = makeTmp('isentry-');
  try {
    const real = join(dir, 'real', 'a-script.js');
    mkdirSync(join(dir, 'real'), { recursive: true });
    writeFileSync(real, '');
    const link = join(dir, 'link.js');
    symlinkSync(real, link);
    const url = pathToFileURL(realpathSync(real)).href;
    assert.equal(isEntry(url, link), true, 'the symlink to the entry is the entry');
    assert.equal(isEntry(url, real), true, 'and the real path too');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
