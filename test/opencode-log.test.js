// Owner 2026-12-02: the reader shows an OpenCode session from OpenCode's own database, not the boxed terminal screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { renderOpencodeMessage, readOpencodeLog, findOpencodeSession, lastOpencodeReply } from '../opencode-log.js';

function fixture() {
  const file = join(tmp('oc-'), 'opencode.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE session (id text primary key, directory text, parent_id text, time_archived integer, time_updated integer, time_created integer);'
    + 'CREATE TABLE message (id text primary key, session_id text, time_created integer, data text);'
    + 'CREATE TABLE part (id text primary key, message_id text, session_id text, time_created integer, data text);');
  const ses = (id, dir, t, extra = {}) => db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?)').run(id, dir, extra.parent || null, extra.archived || null, t, extra.created ?? t);
  const msg = (id, s, t, role) => db.prepare('INSERT INTO message VALUES (?,?,?,?)').run(id, s, t, JSON.stringify({ role }));
  let n = 0;
  const part = (m, s, t, d) => db.prepare('INSERT INTO part VALUES (?,?,?,?,?)').run(`p${n++}`, m, s, t, JSON.stringify(d));
  return { file, db, ses, msg, part };
}

test('a prompt, a reply and a tool call become reader text; reasoning, steps and tool output do not', () => {
  const out = renderOpencodeMessage({ role: 'user', parts: [{ type: 'text', text: 'fix the table\nplease' }] });
  assert.deepEqual(out, ['> fix the table\n> please']);
  const a = renderOpencodeMessage({ role: 'assistant', parts: [
    { type: 'step-start' }, { type: 'reasoning', text: 'hm' }, { type: 'text', text: 'Looking.\n' },
    { type: 'tool', tool: 'grep', state: { status: 'completed', input: { pattern: 'viewer', include: '*.md' }, output: 'big' } },
    { type: 'step-finish' }, { type: 'text', text: 'STATUS: done — ok' }] });
  assert.deepEqual(a, ['Looking.', '`grep viewer`', 'STATUS: done — ok']);
});

test('the conversation is read from the database in order, and tail-cut to maxChars', async () => {
  const f = fixture();
  f.ses('ses_a', '/work/a', 10);
  f.msg('m1', 'ses_a', 1, 'user'); f.part('m1', 'ses_a', 1, { type: 'text', text: 'hello' });
  f.msg('m2', 'ses_a', 2, 'assistant'); f.part('m2', 'ses_a', 2, { type: 'text', text: 'Hi there' });
  f.db.close();
  assert.equal(await readOpencodeLog('ses_a', { dbPath: f.file }), '> hello\n\nHi there');
  assert.equal(await readOpencodeLog('ses_a', { dbPath: f.file, maxChars: 8 }), 'Hi there');
  assert.equal(await readOpencodeLog('ses_none', { dbPath: f.file }), '');
});

test('the session of a pane is the newest top-level, unarchived one of its folder', async () => {
  const f = fixture();
  f.ses('old', '/w', 1); f.ses('new', '/w', 5); f.ses('child', '/w', 9, { parent: 'new' }); f.ses('arch', '/w', 8, { archived: 7 }); f.ses('other', '/x', 50);
  f.db.close();
  assert.equal(await findOpencodeSession('/w', { dbPath: f.file }), 'new');
  assert.equal(await findOpencodeSession('/nowhere', { dbPath: f.file }), null);
  assert.equal(await findOpencodeSession('/w', { dbPath: join(tmp('oc-'), 'missing.db') }), null, 'no database: nothing, never a throw');
});

test('the last reply is the assistant text after the last user message', async () => {
  const f = fixture();
  f.ses('s', '/w', 1);
  f.msg('m1', 's', 1, 'user'); f.part('m1', 's', 1, { type: 'text', text: 'q1' });
  f.msg('m2', 's', 2, 'assistant'); f.part('m2', 's', 2, { type: 'text', text: 'old answer' });
  f.msg('m3', 's', 3, 'user'); f.part('m3', 's', 3, { type: 'text', text: 'q2' });
  f.msg('m4', 's', 4, 'assistant'); f.part('m4', 's', 4, { type: 'text', text: 'new answer' });
  f.db.close();
  assert.equal(await lastOpencodeReply('s', f.file), 'new answer');
});

test('two panes in one folder get their own session: `-s` first, else the one created right after the process started', async () => {
  const f = fixture();
  f.ses('ses_one', '/w', 900000, { created: 100000 }); f.ses('ses_two', '/w', 800000, { created: 500000 });
  f.db.close();
  assert.equal(await findOpencodeSession('/w', { dbPath: f.file, startMs: 97000 }), 'ses_one');
  assert.equal(await findOpencodeSession('/w', { dbPath: f.file, startMs: 497000 }), 'ses_two');
  assert.equal(await findOpencodeSession('/w', { dbPath: f.file, startMs: 1, args: 'opencode -s ses_two' }), 'ses_two');
  assert.equal(await findOpencodeSession('/w', { dbPath: f.file, startMs: 9e9 }), 'ses_one', 'no match: the newest of the folder');
});

// Seven panes shared this repo folder (owner 2026-12-03): a session created *before* the process started belongs to another pane,
// so it must not win over the pane's own session. The grok-bot pane was given the conversation of the pane that had run two
// seconds earlier, and the panel read that other session's prompts and reply.
test('a session created before the process started belongs to another pane', async () => {
  const f = fixture();
  f.ses('older', '/w', 900000, { created: 90000 }); f.ses('mine', '/w', 800000, { created: 125000 });
  f.db.close();
  assert.equal(await findOpencodeSession('/w', { dbPath: f.file, startMs: 100000 }), 'mine');
});
