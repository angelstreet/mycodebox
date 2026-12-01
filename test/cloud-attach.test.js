// owner 2026-12-01: files go to a cloud session like to a local one. The send command takes text only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inlineAttachments, CLOUD_ATTACH_MAX } from '../cloud-attach.js';
import { makeTmp } from '../scripts/tmp-mark.js';

function box(t) {
  const dir = makeTmp('cloud-attach-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const up = join(home, '.ghosty', 'uploads');
  mkdirSync(up, { recursive: true });
  const put = (name, body) => { writeFileSync(join(up, name), body); return join(up, name); };
  const run = (text) => inlineAttachments(text.replaceAll('UP', up), { home });
  return { dir, home, up, put, run };
}
test('a message with no attached file is unchanged', (t) => {
  assert.deepEqual(box(t).run('hello @/home/fake/project/file.txt'), { ok: true, text: 'hello @/home/fake/project/file.txt', files: 0 });
});

test('an attached text file goes inside the message, once, and its path does not', (t) => {
  const b = box(t);
  b.put('1-ab-notes.md', 'line one\nline two\n');
  const r = b.run('read @UP/1-ab-notes.md and again @UP/1-ab-notes.md');
  assert.equal(r.ok, true);
  assert.equal(r.files, 1);
  assert.equal(r.text, 'read [attached file: 1-ab-notes.md] and again [attached file: 1-ab-notes.md]\n\n----- attached file: 1-ab-notes.md -----\nline one\nline two\n----- end of 1-ab-notes.md -----');
});

test('a picture, a binary and a file over the limit are refused with the reason', (t) => {
  const b = box(t);
  b.put('shot.jpg', 'x'); b.put('blob.bin', Buffer.from([0, 1, 2, 255])); b.put('big.log', 'a'.repeat(CLOUD_ATTACH_MAX + 1));
  assert.match(b.run('@UP/shot.jpg').error, /picture cannot be sent/);
  assert.match(b.run('@UP/blob.bin').error, /only text files/);
  assert.match(b.run('@UP/big.log').error, /too large/);
});

test('nothing outside the upload folders is read', (t) => {
  const b = box(t);
  const secret = join(b.home, 'secret.env');
  writeFileSync(secret, 'KEY=fake');
  symlinkSync(secret, join(b.up, 'link.txt'));
  for (const text of ['@UP/link.txt', '@UP/../../secret.env', '@UP/missing.txt', `@${b.dir}/other/.ghosty/uploads/x.txt`]) {
    const r = b.run(text);
    assert.equal(r.ok, false, text);
    assert.match(r.error, /only a file attached here/);
  }
});
