import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderMinimaxRecord, readMinimaxLog, minimaxSessionFiles } from '../minimax-log.js';
import { createCodexLogFinder } from '../codex-log.js';

const rec = (message) => JSON.stringify({ message_id: 'm', turn_id: 't', message });
const user = (c) => rec({ role: 'user', content: c });
const asst = (content) => rec({ role: 'assistant', content });

test('a prompt, a reply and a tool call become reader text; notices, thinking and results do not', () => {
  assert.deepEqual(renderMinimaxRecord(JSON.parse(user([{ type: 'text', text: '<system-reminder>\nrules\n</system-reminder>\n\nfix the table\nplease' }]))), ['> fix the table\n> please']);
  assert.deepEqual(renderMinimaxRecord(JSON.parse(user('<background-task-finished>\nx\n</background-task-finished>'))), []);
  assert.deepEqual(renderMinimaxRecord(JSON.parse(asst([{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Done.' }, { type: 'toolCall', id: 'c', name: 'bash', arguments: { command: 'ls  -la' } }]))), ['Done.', '`bash ls -la`']);
  assert.deepEqual(renderMinimaxRecord(JSON.parse(rec({ role: 'toolResult', content: [{ type: 'text', text: 'big' }] }))), []);
  assert.deepEqual(renderMinimaxRecord(JSON.parse(rec({ role: 'compactionSummary', summary: 's' }))), []);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mmx-'));
  const mk = (day, name, lines) => { const d = join(root, '2026', '12', day, name); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'messages.jsonl'), lines.join('\n') + '\n'); return join(d, 'messages.jsonl'); };
  return { root, mk };
}

test('readMinimaxLog reads the conversation of a made-up session file', async () => {
  const { mk } = fixture();
  const f = mk('01', '10-00-00-000-session_a', [user('hello there'), asst([{ type: 'text', text: 'Hi, how can I help?' }])]);
  assert.equal(await readMinimaxLog(f, 10000), '> hello there\n\nHi, how can I help?');
});

test('minimaxSessionFiles lists newest first across days; the finder proves the file from the pane text', async () => {
  const { root, mk } = fixture();
  const a = mk('01', '09-00-00-000-session_a', [user('first topic'), asst([{ type: 'text', text: 'The nightly report for the cameras is attached below in the table.' }])]);
  const b = mk('01', '10-00-00-000-session_b', [user('second topic'), asst([{ type: 'text', text: 'Another long answer about the dashboard reader and its fallback.' }])]);
  const c = mk('02', '08-00-00-000-session_c', [user('third'), asst([{ type: 'text', text: 'Nothing related to the screen at all, just filler text.' }])]);
  const files = await minimaxSessionFiles(root);
  assert.equal(files.length, 3);
  assert.equal(files[0], c);
  const find = createCodexLogFinder({ list: async () => files, read: readMinimaxLog });
  const screen = '  ● Another long answer about the dashboard reader and its fallback.\n  Loading 12min44s Alt+Enter queue';
  assert.equal(await find({ key: 'k1', cwd: '/x', screen }), b);
  assert.equal(await find({ key: 'k2', cwd: '/x', screen: 'unrelated screen text with nothing' }), null);
  void a;
});
