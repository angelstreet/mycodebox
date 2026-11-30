// The dashboard's re-read files (2026-11-30): manager.json / goals.json parsed again only when they change, the ledger tail and the
// conversation reader reading only appended bytes. Each is checked equal to a full read after appends, rewrites, truncation and replacement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, renameSync, truncateSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmp as makeTmpDir } from './helpers-tmp.js';
import { createJsonFileCache, createJsonlAppendReader } from '../json-file-cache.js';
import { readFileSync, rmSync } from 'node:fs';
import { createGoalStore } from '../goal-check.js';
import { readLedgerTail, createLedgerTailReader } from '../usage-window.js';
import { readConversation, createConversationReader, lastReplyText } from '../conversation.js';

const old = (f) => { const t = new Date(Date.now() - 5000); utimesSync(f, t, t); };   // past the racy window, as a settled file is

test('json cache: a settings change is seen at once, without a restart', () => {
  const d = makeTmpDir('jfc'), f = join(d, 'manager.json');
  writeFileSync(f, JSON.stringify({ a: 1, list: ['x'] })); old(f);
  const c = createJsonFileCache(f);
  assert.deepEqual(c.read(), { a: 1, list: ['x'] });
  c.read().list.push('changed by a caller');
  assert.deepEqual(c.read().list, ['x'], 'callers get a copy');
  writeFileSync(f, JSON.stringify({ a: 2, list: ['x'] }));   // same size, in place, right away
  assert.equal(c.read().a, 2);
  old(f); assert.equal(c.read().a, 2);
  writeFileSync(f, JSON.stringify({ a: 3, list: ['x'] })); old(f);   // same size, settled times: the times still differ from the last read
  assert.equal(c.read().a, 3);
  writeFileSync(join(d, 'n.json'), JSON.stringify({ a: 4 })); renameSync(join(d, 'n.json'), f);   // atomic replace
  assert.equal(c.read().a, 4);
  truncateSync(f, 0);
  assert.throws(() => c.read(), SyntaxError, 'a truncated file throws as JSON.parse would');
  writeFileSync(f, '{"a":5}');
  assert.equal(c.read().a, 5);
});

test('json cache: a missing file throws ENOENT, then is read when it appears', () => {
  const d = makeTmpDir('jfc'), f = join(d, 'manager.json');
  const c = createJsonFileCache(f);
  assert.throws(() => c.read(), (e) => e.code === 'ENOENT');
  writeFileSync(f, '{"on":true}');
  assert.equal(c.read().on, true);
});

test('goal store: get returns a copy, captures and outside rewrites are seen', () => {
  const d = makeTmpDir('goals');
  const g = createGoalStore({ stateDir: d, taskIds: () => false });
  assert.equal(g.get('s1'), null);
  g.capture('s1', 'Goal: fix the reader\nDone when:\n1. tests pass', 'prompt');
  assert.equal(g.get('s1').goal, 'fix the reader');
  g.get('s1').goal = 'mutated';
  assert.equal(g.get('s1').goal, 'fix the reader');
  writeFileSync(join(d, 'goals.json'), JSON.stringify({ s1: { goal: 'from outside' } }));
  assert.equal(g.get('s1').goal, 'from outside');
  g.forget('s1');
  assert.equal(g.get('s1'), null);
});

const row = (i, pad = '') => JSON.stringify({ i, label: `s${i % 3}`, pad }) + '\n';
test('ledger tail reader: the same rows as a full tail read through appends, rewrites, truncation and replacement', () => {
  const d = makeTmpDir('ledger'), f = join(d, 'usage-ledger.jsonl'), B = 400;
  const read = createLedgerTailReader(B);
  const same = (why) => assert.deepEqual(read(f), readLedgerTail(f, B), why);
  same('missing file');
  writeFileSync(f, ''); same('empty');
  let n = 0;
  for (let k = 0; k < 6; k++) appendFileSync(f, row(n++)); same('small file');
  for (let k = 0; k < 40; k++) { appendFileSync(f, row(n++, 'x'.repeat(k % 7))); same(`append ${k}`); }
  appendFileSync(f, '{"i":"half'); same('a torn last line');
  appendFileSync(f, '"}\n'); same('the line completed');
  appendFileSync(f, '{"i":"no newline"}'); same('a parseable last line without newline');
  appendFileSync(f, '\nnot json\n'); same('a bad line');
  const text = Array.from({ length: 30 }, (_, i) => row(1000 + i)).join('');
  writeFileSync(f, text); same('rewritten in place, other content');
  writeFileSync(f, text.slice(0, 120)); same('truncated (shorter)');
  writeFileSync(join(d, 'n'), Array.from({ length: 50 }, (_, i) => row(2000 + i)).join('')); renameSync(join(d, 'n'), f); same('replaced (new inode)');
  for (let k = 0; k < 10; k++) { appendFileSync(f, row(n++)); same(`append after replace ${k}`); }
  truncateSync(f, 0); same('truncated to empty');
  appendFileSync(f, row(1)); same('one line after truncation');
});

const user = (t) => JSON.stringify({ type: 'user', message: { role: 'user', content: t } }) + '\n';
const asst = (t) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] } }) + '\n';
const tool = (t) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: t }] } }) + '\n';
test('conversation reader: the same text as readConversation through appends, rewrites, truncation and replacement', async () => {
  const d = makeTmpDir('conv'), f = join(d, 's.jsonl');
  const reader = createConversationReader();
  const same = async (why, opts = { maxChars: 600 }) => assert.equal(await reader.read(f, opts), await readConversation(f, opts), why);
  writeFileSync(f, '');
  await same('empty');
  let n = 0;
  const turn = () => { n++; return user(`question ${n} ${'q'.repeat(n % 13)}`) + tool('T'.repeat(200)) + asst(`answer ${n} ${'a'.repeat(n % 29)}`); };
  appendFileSync(f, turn()); await same('one turn');
  for (let k = 0; k < 40; k++) { appendFileSync(f, turn()); await same(`append ${k}`); await same(`append ${k}, large window`, { maxChars: 200000 }); }
  appendFileSync(f, asst('a reply being written').slice(0, 30)); await same('a torn last line');
  appendFileSync(f, asst('x').slice(30)); await same('the torn line completed');
  appendFileSync(f, asst('ends without newline').trimEnd()); await same('a last line without newline');
  appendFileSync(f, '\n' + turn()); await same('more after it');
  writeFileSync(f, Array.from({ length: 30 }, (_, i) => user(`rewritten ${i}`)).join('')); await same('rewritten in place');
  writeFileSync(f, user('short')); await same('truncated');
  writeFileSync(join(d, 'n'), turn() + turn()); renameSync(join(d, 'n'), f); await same('replaced (new inode)');
  for (let k = 0; k < 10; k++) { appendFileSync(f, turn()); await same(`append after replace ${k}`); }
});

test('found bugs: rows come from the cache until the file changes; an outside append is seen; callers get copies', async () => {
  const { createFoundBugs } = await import('../found-bugs.js');
  const { appendFileSync, writeFileSync } = await import('node:fs');
  const dir = makeTmpDir('dr-bugs-'), file = join(dir, 'found-bugs.jsonl');
  const row = (id, t) => JSON.stringify({ id, session: 's', title: t, at: new Date().toISOString(), repro: 'r', blocking: false, test: true }) + '\n';
  writeFileSync(file, row('bug-00000001', 'one'));
  const fb = createFoundBugs({ stateDir: dir });
  const a = await fb.list({ limit: 50 });
  assert.deepEqual(a.map((b) => b.id), ['bug-00000001']);
  a[0].title = 'changed by a caller';
  assert.equal((await fb.list({ limit: 50 }))[0].title, 'one', 'the cache is not changed through a returned row');
  appendFileSync(file, row('bug-00000002', 'two'));
  assert.deepEqual((await fb.list({ limit: 50 })).map((b) => b.id), ['bug-00000001', 'bug-00000002'], 'an append by another process is seen');
  writeFileSync(file, row('bug-00000003', 'three'));
  assert.deepEqual((await fb.list({ limit: 50 })).map((b) => b.id), ['bug-00000003'], 'a rewrite is read in full');
  writeFileSync(file, '');
  assert.deepEqual(await fb.list({ limit: 50 }), [], 'a truncation');
});

test('task docs: the incremental reader returns what taskDocsWritten returns, through appends, a sliding window, a cut match, a rewrite and a truncation', async () => {
  const { taskDocsWritten, createTaskDocsReader } = await import('../conversation.js');
  const { readFileSync } = await import('node:fs');
  const dir = makeTmpDir('convo-'), f = join(dir, 's.jsonl');
  const W = 4096;   // a small window, so docs slide out of it
  const read = createTaskDocsReader(W, { overlap: 512 });
  const doc = (n) => `{"type":"assistant","message":{"content":[{"type":"tool_use","input":{"file_path":"/w/r${n % 7}/docs/tasks/TASK-${n % 5}-é.md"}}]}}\n`;
  const noise = (n) => `{"type":"user","message":{"content":"${'x'.repeat(n)}"}}\n`;
  writeFileSync(f, '');
  let rnd = 7; const next = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648);
  for (let i = 0; i < 300; i++) {
    const k = next() % 10;
    if (k < 4) appendFileSync(f, doc(next()));
    else if (k < 9) appendFileSync(f, noise(next() % 900));
    else {   // one line written in two parts: the reader runs between them (a match cut by the old end)
      const line = doc(next()); const cut = 20 + (next() % (line.length - 30));
      appendFileSync(f, line.slice(0, cut));
      assert.deepEqual(await read(f), await taskDocsWritten(f, W), `step ${i} (half line)`);
      appendFileSync(f, line.slice(cut));
    }
    assert.deepEqual(await read(f), await taskDocsWritten(f, W), `step ${i}`);
  }
  assert.ok((await read(f)).length > 1, 'the window held several docs');
  assert.ok((await read(f)).some((p) => p.includes('é')), 'a UTF-8 path comes back as UTF-8');
  const whole = readFileSync(f, 'utf8');
  writeFileSync(f, whole.slice(0, whole.length >> 1));   // truncated
  assert.deepEqual(await read(f), await taskDocsWritten(f, W), 'truncated');
  writeFileSync(f, doc(3) + noise(10));                  // rewritten, shorter
  assert.deepEqual(await read(f), await taskDocsWritten(f, W), 'rewritten');
  assert.deepEqual(await read(join(dir, 'missing.jsonl')), []);
});

// The decision journal (2026-11-30): the incremental JSONL reader returns what a whole-file read returns, after any mix of appends
// (half-written lines, bad lines, UTF-8), a rewrite in place, a truncation, a rename over it and a missing file.
test('createJsonlAppendReader equals a whole-file JSONL read at every step', async () => {
  const d = makeTmpDir('jsonl-'), f = join(d, 'merge-decisions.jsonl');
  const whole = () => { try { return readFileSync(f, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }); } catch { return []; } };
  const reader = createJsonlAppendReader(f);
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const line = (i) => JSON.stringify({ decision_id: `d-${i}`, kind: rnd(2) ? 'merge' : 'push', note: rnd(3) ? 'é ✓ naïve' : 'x'.repeat(rnd(300)) });
  let pending = Buffer.alloc(0), n = 0;
  for (let k = 0; k < 300; k++) {
    const op = rnd(20);
    if (op === 0) { writeFileSync(f, `${line(n++)}\n`); pending = Buffer.alloc(0); }                                   // rewrite in place
    else if (op === 1) { truncateSync(f, 0); pending = Buffer.alloc(0); }                                              // truncation
    else if (op === 2) { writeFileSync(join(d, 'n'), `${line(n++)}\n${line(n++)}\n`); renameSync(join(d, 'n'), f); pending = Buffer.alloc(0); }   // rotation
    else if (op === 3) { rmSync(f, { force: true }); pending = Buffer.alloc(0); }                                      // missing
    else if (op === 4) appendFileSync(f, 'not json\n');
    else {
      if (!pending.length) pending = Buffer.from(`${line(n++)}\n`);
      const cut = rnd(3) ? pending.length : 1 + rnd(pending.length);   // sometimes half a line, at any byte (inside a UTF-8 char too)
      appendFileSync(f, pending.subarray(0, cut));
      pending = pending.subarray(cut);
    }
    assert.deepEqual(await reader.read(), whole(), `step ${k} (op ${op})`);
  }
});

// lastReplyText keeps its answer for an unchanged file and reads again after any change (2026-11-30).
test('lastReplyText: a cached answer equals a fresh read after appends and rewrites', async () => {
  const d = makeTmpDir('reply-'), f = join(d, 's.jsonl');
  const msg = (t) => `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] } })}\n`;
  const old = Date.now() / 1000 - 10;
  const step = async (write) => { write(); utimesSync(f, old, old); const a = await lastReplyText(f), b = await lastReplyText(f, 1024 * 1024 + 1); assert.equal(a, b); return a; };
  const first = await step(() => writeFileSync(f, msg('one')));
  assert.equal(await lastReplyText(f), first);
  const second = await step(() => appendFileSync(f, msg('two')));
  assert.notEqual(second, first);
  const third = await step(() => writeFileSync(f, msg('three')));
  assert.notEqual(third, second);
  assert.equal(await lastReplyText(join(d, 'missing.jsonl')), '');
});
