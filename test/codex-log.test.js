// The reader of a Codex session reads Codex's own log, so a table stays a table (owner 2026-11-30: "codex reader display is still broken").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, appendFile, mkdir, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderCodexRecord, CODEX_RECORDS, lastCodexReply, screenScore, createCodexLogFinder, processStart } from '../codex-log.js';
import { createConversationReader } from '../conversation.js';
import { codexRolloutsOf } from '../parking.js';
import { renderMd } from '../public/md.js';

const msg = (role, text, kinds) => ({ type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }], ...(kinds ? { internal_chat_message_metadata_passthrough: { content_item_kinds: kinds } } : {}) } });
const TABLE = ['| Session | Actual status | Why still open |', '|---|---|---|', '| `zz-one` | Working | Running the made-up checks; no verdict has arrived for them yet. |', '| `zz-two` | Idle, reports running | A newer made-up checker is working, but an older one has no live session. |'].join('\n');
const ANSWER = `At the made-up count, two checkers were open for the sample project.\n\n${TABLE}`;
const lines = (...records) => records.map((r) => `${JSON.stringify(r)}\n`).join('');
const meta = (cwd) => ({ type: 'session_meta', payload: { id: 'zz-0000', cwd } });

test('only typed prompts, replies, commands and the limit notice are read', () => {
  assert.deepEqual(renderCodexRecord(msg('user', '# AGENTS.md instructions for /tmp/zz', ['agents_md.instructions'])), []);
  assert.deepEqual(renderCodexRecord(msg('user', '<environment_context>x</environment_context>')), []);
  assert.deepEqual(renderCodexRecord(msg('developer', 'rules')), []);
  assert.deepEqual(renderCodexRecord(msg('user', 'first line\nsecond line', ['user.text'])), ['> first line\n> second line']);
  assert.deepEqual(renderCodexRecord({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'text(await tools.exec_command({cmd:"echo \\"hi\\""}))' } }), ['`exec echo "hi"`']);
  assert.deepEqual(renderCodexRecord({ type: 'response_item', payload: { type: 'function_call', name: 'wait', arguments: '{}' } }), []);
  assert.deepEqual(renderCodexRecord({ type: 'event_msg', payload: { type: 'task_complete', error: { message: 'usage limit' } } }), ['■ usage limit']);
});

test('a table is read as written and the reader draws every row in one table', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-log-'));
  try {
    const file = join(dir, 'rollout-a.jsonl');
    await writeFile(file, lines(meta(dir), msg('user', 'why are they open', ['user.text']), msg('assistant', ANSWER)));
    const reader = createConversationReader(CODEX_RECORDS);
    const text = await reader.read(file);
    assert.ok(text.includes(TABLE), text);
    const html = renderMd(text.slice(text.indexOf('At the')));
    assert.equal(html.match(/<table>/g).length, 1);
    assert.equal(html.match(/<tr>/g).length, 3);
    assert.ok(!html.includes('<pre>'), html);
    await appendFile(file, lines(msg('assistant', 'one more line')));
    assert.ok((await reader.read(file)).endsWith('one more line'));
    assert.equal(await lastCodexReply(file), `${ANSWER}\n\none more line`);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a log is used only for the pane that shows its text, also with two sessions in one folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-log-'));
  try {
    const day = join(dir, '2026', '01', '01');
    await mkdir(day, { recursive: true });
    const a = join(day, 'rollout-a.jsonl'), b = join(day, 'rollout-b.jsonl'), other = join(day, 'rollout-c.jsonl');
    await writeFile(a, lines(meta('/tmp/zz-shared'), msg('assistant', ANSWER)));
    await writeFile(b, lines(meta('/tmp/zz-shared'), msg('assistant', 'The second made-up session talks about something else entirely.')));
    await writeFile(other, lines(meta('/tmp/zz-elsewhere'), msg('assistant', ANSWER)));
    const find = createCodexLogFinder({ list: (cwd) => codexRolloutsOf(dir, cwd) });
    const screenA = '  At the made-up count, two checkers were open for the\n  sample project.\n';
    const screenB = '  The second made-up session talks about something\n  else entirely.\n';
    assert.equal(await find({ key: 'zz-a|1', cwd: '/tmp/zz-shared', screen: screenA }), a);
    assert.equal(await find({ key: 'zz-b|2', cwd: '/tmp/zz-shared', screen: screenB }), b);
    assert.equal(await find({ key: 'zz-a|1', cwd: '/tmp/zz-shared', screen: 'only tool output now' }), a, 'a proven log is kept');
    assert.equal(await find({ key: 'zz-new|3', cwd: '/tmp/zz-shared', screen: 'a fresh screen' }), null, 'never a guess');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a screen scrolled into the middle of a table still proves its log; short lines never do', () => {
  const screen = [
    '  zz-two      Idle, reports running   A newer made-up checker is working, but an older one',
    '                                      has no live session.',
    '  ──────────  ──────────────────────  ───────────────────────────────────',
    '  zz-one      Working                 Running the made-up checks; no verdict has',
    '                                      arrived for them yet.',
  ].join('\n');
  assert.ok(screenScore(`${ANSWER}\n\na much later reply that is not on the screen`, screen) >= 2);
  assert.equal(screenScore('continue\n\ndone', 'continue\ndone'), 0);
});

test('a proven match is kept through a dashboard restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-log-'));
  try {
    const day = join(dir, '2026', '01', '01'), store = join(dir, 'codex-logs.json');
    await mkdir(day, { recursive: true });
    const a = join(day, 'rollout-a.jsonl'), b = join(day, 'rollout-b.jsonl');
    await writeFile(a, lines(meta('/tmp/zz-shared'), msg('assistant', ANSWER)));
    await writeFile(b, lines(meta('/tmp/zz-shared'), msg('assistant', 'The second made-up session talks about something else entirely.')));
    const dashboard = (max) => createCodexLogFinder({ list: (cwd) => codexRolloutsOf(dir, cwd), store, max });
    const ask = (find, key, screen) => find({ key, cwd: '/tmp/zz-shared', screen });
    assert.equal(await ask(dashboard(), 'zz-a|1|100', 'At the made-up count, two checkers were open for the'), a);
    assert.equal(await ask(dashboard(), 'zz-a|1|100', 'only command output now'), a, 'after the restart');
    assert.equal(await ask(dashboard(), 'zz-a|1|200', 'only command output now'), null, 'another process with the same number');
    const small = dashboard(1);
    await ask(small, 'zz-b|2|100', 'The second made-up session talks about something else');
    assert.deepEqual(JSON.parse(await readFile(store, 'utf8')), { 'zz-b|2|100': b }, 'the oldest match is dropped');
    await writeFile(store, '{broken');
    assert.equal(await ask(dashboard(), 'zz-a|1|100', 'only command output now'), null, 'an unreadable store is only an empty one');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('two logs that match the screen equally prove nothing, unless one was proven before', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-log-'));
  try {
    const a = join(dir, 'a.jsonl'), b = join(dir, 'b.jsonl');
    await writeFile(a, lines(msg('assistant', ANSWER)));
    let logs = [a];
    const find = createCodexLogFinder({ list: async () => logs });
    const screen = 'At the made-up count, two checkers were open for the';
    assert.equal(await find({ key: 'zz-a|1|1', cwd: '/w', screen }), a);
    await writeFile(b, lines(msg('assistant', ANSWER)));
    logs = [b, a];
    assert.equal(await find({ key: 'zz-new|2|1', cwd: '/w', screen }), null);
    assert.equal(await find({ key: 'zz-a|1|1', cwd: '/w', screen }), a);
    assert.match(await processStart(process.pid), /^\d+$/);
    assert.equal(await processStart(2 ** 30), '');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
