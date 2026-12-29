// owner 2026-12-01: files go to a cloud session like to a local one. The send command takes text only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { inlineAttachments, CLOUD_ATTACH_MAX, CLOUD_PICTURE_MAX, CODEX_PICTURE_MAX } from '../cloud-attach.js';
import { makeTmp } from '../scripts/tmp-mark.js';

function box(t) {
  const dir = makeTmp('cloud-attach-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const up = join(home, '.ghosty', 'uploads');
  mkdirSync(up, { recursive: true });
  const put = (name, body) => { writeFileSync(join(up, name), body); return join(up, name); };
  const run = (text, opts) => inlineAttachments(text.replaceAll('UP', up), { home, ...opts });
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

test('a picture: the command in the message cuts it out of the session transcript, nothing is retyped (owner 2026-12-17)', (t) => {
  const b = box(t), tag = `zz${process.pid}`, names = [`1-${tag}-a.png`, `2-${tag}-b.png`, `3-${tag}-c.png`, `4-${tag}-d.png`];
  names.forEach((n, i) => execFileSync('convert', ['-size', '900x700', '-seed', String(i), 'plasma:', join(b.up, n)]));
  const r = b.run(`look at ${names.map((n) => `@UP/${n}`).join(' ')}`);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.files, 4);
  assert.ok(Buffer.byteLength(r.text) < CLOUD_ATTACH_MAX + 1000, 'four pictures share the room');
  const cmds = r.text.split('\n').filter((l) => l.startsWith('grep -rhoE '));
  assert.equal(cmds.length, 4);
  assert.ok(r.text.indexOf(cmds[3]) < r.text.indexOf('----- attached picture'), 'the command comes before the data');
  // the VM's transcript: the message, and the command itself as a tool call, in a file that is read first
  const dir = join(b.home, '.claude', 'projects', '-home-user-repo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', input: { command: cmds.join('\n') } }] } }) + '\n');
  writeFileSync(join(dir, 'b.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: r.text } }) + '\n');
  const env = { ...process.env, HOME: b.home }; delete env.CLAUDE_CONFIG_DIR;
  const seen = new Set();
  for (const c of cmds) {
    const out = c.split('> ').pop();
    t.after(() => rmSync(out, { force: true }));
    execSync(c, { env });
    assert.match(execFileSync('identify', [out], { encoding: 'utf8' }), /WEBP/);
    seen.add(execFileSync('sha256sum', [out], { encoding: 'utf8' }).slice(0, 64));
  }
  assert.equal(seen.size, 4, 'each command gets its own picture');
});

test('Codex Cloud has no Claude transcript: a picture is a small base64 block that decodes to a JPEG', (t) => {
  const b = box(t);
  const png = join(b.up, '1-ab-shot.png');
  execFileSync('convert', ['-size', '1600x1200', 'gradient:red-blue', png]);
  const r = b.run('look at @UP/1-ab-shot.png please', { transcript: false });
  assert.equal(r.ok, true);
  assert.match(r.text, /^look at \[attached picture: 1-ab-shot.png\] please/);
  const m = r.text.match(/<<'EOF_PICTURE'\n([\s\S]*?)\nEOF_PICTURE/);
  const jpg = Buffer.from(m[1].replace(/\n/g, ''), 'base64');
  assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.ok(r.text.length < CODEX_PICTURE_MAX + 1500);
  assert.match(r.text, /Read tool/);
});

test('a picture that cannot fit, a binary and a file over the limit are refused with the reason', (t) => {
  const b = box(t);
  b.put('shot.jpg', 'x'); b.put('blob.bin', Buffer.from([0, 1, 2, 255])); b.put('big.log', 'a'.repeat(CLOUD_ATTACH_MAX + 1));
  assert.match(b.run('@UP/shot.jpg').error, /too large for a cloud message even shrunk/);   // not an image: nothing to shrink
  assert.match(b.run('@UP/blob.bin').error, /only text files, pictures and PDFs/);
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

// A PDF with one page per item: a string is a page of text, null is a page without any (a scan).
function pdfOf(pages) {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}]>>`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  pages.forEach((p, i) => {
    const s = p === null ? '100 100 300 400 re f' : `BT /F1 10 Tf 12 TL 40 800 Td ${p.split('\n').map((l) => `(${l}) Tj T*`).join(' ')} ET`;
    objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`, `<</Length ${s.length}>>stream\n${s}\nendstream`);
  });
  let out = '%PDF-1.4\n'; const at = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj${o}endobj\n`; });
  const x = out.length;
  return `${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF\n`;
}
const noPoppler = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return false; } catch { return 'poppler-utils is not installed'; } })();

test('a PDF: its text and a picture of each page, a scanned page as a picture (owner 2026-12-29)', { skip: noPoppler }, (t) => {
  const b = box(t), name = `1-zz${process.pid}-offer.pdf`;
  b.put(name, pdfOf(['Total 1250 EUR', null]));
  const r = b.run(`read @UP/${name}`);
  assert.equal(r.ok, true, r.error);
  assert.match(r.text, /^read \[attached PDF: 1-zz\d+-offer\.pdf\]/);
  assert.match(r.text, /\(2 pages; text of page 1 below; picture of page 1-2\) -----\n\[page 1\]\nTotal 1250 EUR/);
  const dir = join(b.home, '.claude', 'projects', 'p');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.jsonl'), JSON.stringify({ message: { content: r.text } }) + '\n');
  const env = { ...process.env, HOME: b.home }; delete env.CLAUDE_CONFIG_DIR;
  const cmds = r.text.split('\n').filter((l) => l.startsWith('grep -rhoE '));
  assert.equal(cmds.length, 2);
  for (const c of cmds) { const out = c.split('> ').pop(); t.after(() => rmSync(out, { force: true })); execSync(c, { env }); assert.match(execFileSync('identify', [out], { encoding: 'utf8' }), /WEBP 70\dx1000/); }
  const codex = b.run(`read @UP/${name}`, { transcript: false });
  assert.match(codex.text, /Total 1250 EUR/);
  assert.match(codex.text, /no pictures; NOT SENT: page 2/);
});

test('a PDF over the room: whole pages that fit, the others named; a damaged one and a scan for Codex are refused', { skip: noPoppler }, (t) => {
  const b = box(t);
  b.put('long.pdf', pdfOf(Array.from({ length: 30 }, (_, i) => Array.from({ length: 60 }, (_, l) => `page ${i + 1} line ${l} ${'word '.repeat(14)}`).join('\n'))));
  b.put('bad.pdf', 'x'); b.put('scan.pdf', pdfOf([null]));
  const r = b.run('@UP/long.pdf');
  assert.equal(r.ok, true, r.error);
  assert.ok(Buffer.byteLength(r.text) < CLOUD_ATTACH_MAX + 1000);
  assert.match(r.text, /30 pages; text of page 1-\d+ below; .*NOT SENT: page \d+-30\. Tell the user/);
  assert.match(b.run('@UP/bad.pdf').error, /cannot be read/);
  assert.match(b.run('@UP/scan.pdf', { transcript: false }).error, /no text that fits/);
});
