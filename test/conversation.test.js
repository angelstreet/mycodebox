import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';  import path from 'node:path';
import { renderConversation, findSessionFile, findSessionFileForPane, readConversation } from '../conversation.js';

const L = (o) => JSON.stringify(o);
const sample = [
  L({ type: 'user', message: { content: 'fix the bug\nplease' } }),
  L({ type: 'user', isMeta: true, message: { content: 'meta' } }),
  L({ type: 'user', message: { content: [{ type: 'text', text: '<system-reminder>hidden</system-reminder>' }] } }),
  L({ type: 'user', message: { content: '<task-notification>\n<task-id>b1</task-id>\n</task-notification>' } }),
  L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } }),
  L({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
  L({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'side' }] } }),
  L({ type: 'attachment' }), 'not json',
  L({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private reasoning' }] } }),
  L({ type: 'assistant', thinkingDisplay: 'updates', message: { content: [{ type: 'thinking', thinking: 'Wave 1 holds.' }] } }),
  L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } }),
].join('\n');

test('renderConversation: prompts quoted, replies and tool lines kept, terminal progress updates kept; meta / sidechain / reminders / results / other thinking dropped', () => {
  assert.equal(renderConversation(sample), '> fix the bug\n> please\n\nLooking.\n\n`Bash npm test`\n\nWave 1 holds. · summary\n\nDone.');
});
test('a progress update never shows the closing section it drafts, so the reader frames one Verification (owner 2026-12-05)', () => {
  const jsonl = [
    L({ type: 'assistant', thinkingDisplay: 'updates', message: { content: [{ type: 'thinking', thinking: 'Draft:\n\nVerification: checked - one.\n\nSTATUS: needs-owner: x\n\nLet me finalize.' }] } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Summary:\nWhat happened: one.\n\nVerification: checked - one.\n\nSTATUS: done - x' }] } }),
  ].join('\n');
  assert.equal(renderConversation(jsonl), 'Draft:\n\nLet me finalize. · summary\n\nSummary:\nWhat happened: one.\n\nVerification: checked - one.\n\nSTATUS: done - x');
});
test('one closing section per turn: a stop-hook rewrite replaces the earlier draft (owner 2026-12-05, "reader summary is shown twice")', () => {
  const block = (n) => `Summary:\nTurn ${n}.\n\nVerification:\n- pass\n\nSTATUS: done — ${n}`;
  const jsonl = [
    L({ type: 'assistant', message: { content: [{ type: 'text', text: block('draft') }] } }),
    L({ type: 'user', isMeta: true, message: { content: 'Stop hook feedback:\nClosing check: shorten the summary.' } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: block('real') }] } }),
  ].join('\n');
  assert.equal(renderConversation(jsonl), block('real'));
});
test('a check prompt is not a new turn, a new owner prompt is: the reader keeps one closing block per turn', () => {
  const jsonl = [
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Work one.\n\nSummary:\nFirst.\n\nSTATUS: done — one' }] } }),
    L({ type: 'user', message: { content: '\n\n<pasted_content id="1">\nDone check: rewrite the done line.\n</pasted_content id="1">' } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Summary:\nFirst, corrected.\n\nSTATUS: done — one again' }] } }),
    L({ type: 'user', message: { content: 'a new task' } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Summary:\nSecond.\n\nSTATUS: done — two' }] } }),
  ].join('\n');
  assert.equal(renderConversation(jsonl), 'Work one.\n\n(summary sent here before the check; the newer one is below)\n\n> <pasted_content id="1">\n> Done check: rewrite the done line.\n> </pasted_content id="1">\n\nSummary:\nFirst, corrected.\n\nSTATUS: done — one again\n\n> a new task\n\nSummary:\nSecond.\n\nSTATUS: done — two');
});
test('the backwards reader cuts the same duplicate closing block (the reader tail path)', async () => {
  const root = fs.realpathSync(makeTmp('convo-'));
  const f = path.join(root, 's.jsonl');
  fs.writeFileSync(f, [
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Summary:\nDraft.\n\nSTATUS: done — draft' }] } }),
    L({ type: 'user', message: { content: '\n\n<pasted_content id="1">\nDone check: rewrite the done line.\n</pasted_content id="1">' } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Summary:\nReal.\n\nSTATUS: done — real' }] } }),
  ].join('\n') + '\n');
  assert.equal(await readConversation(f), '(summary sent here before the check; the newer one is below)\n\n> <pasted_content id="1">\n> Done check: rewrite the done line.\n> </pasted_content id="1">\n\nSummary:\nReal.\n\nSTATUS: done — real');
  fs.rmSync(root, { recursive: true });
});
test('a piece cannot leave its ``` fence open: the pieces after it stay prose, not code (owner 2026-12-09)', () => {
  const jsonl = [
    L({ type: 'assistant', thinkingDisplay: 'updates', message: { content: [{ type: 'thinking', thinking: 'Before.\n```js\nconst a = 1;' }] } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Concern: `page.waitForSelector(x)` may be hidden.' }] } }),
  ].join('\n');
  // the thinking piece is cut mid-block by the next tool call: its fence is closed before the next piece
  assert.equal(renderConversation(jsonl), 'Before.\n```js\nconst a = 1; · summary\n```\n\nConcern: `page.waitForSelector(x)` may be hidden.');
  // a block a piece closes itself is left exactly as it was
  const closed = L({ type: 'assistant', message: { content: [{ type: 'text', text: '```\nx\n```' }] } });
  assert.equal(renderConversation(closed), '```\nx\n```');
});
test('the backwards reader closes a fence a piece left open too', async () => {
  const root = fs.realpathSync(makeTmp('convo-fence-'));
  const f = path.join(root, 's.jsonl');
  fs.writeFileSync(f, [
    L({ type: 'assistant', thinkingDisplay: 'updates', message: { content: [{ type: 'thinking', thinking: 'Before.\n```js\nlet x = 1;' }] } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'After prose.' }] } }),
  ].join('\n') + '\n');
  assert.equal(await readConversation(f), 'Before.\n```js\nlet x = 1; · summary\n```\n\nAfter prose.');
  fs.rmSync(root, { recursive: true });
});

test('findSessionFile finds <id>.jsonl under any project dir, refuses a bad id', async () => {
  const root = fs.realpathSync(makeTmp('convo-'));
  fs.mkdirSync(path.join(root, '-proj-a')); fs.writeFileSync(path.join(root, '-proj-a', 'abcdef12-3456.jsonl'), sample);
  assert.equal(await findSessionFile('abcdef12-3456', [root]), path.join(root, '-proj-a', 'abcdef12-3456.jsonl'));
  assert.equal(await findSessionFile('../etc/passwd', [root]), null);
  assert.equal(await findSessionFile('00000000-0000', [root]), null);
  assert.match(await readConversation(path.join(root, '-proj-a', 'abcdef12-3456.jsonl')), /Done\.$/);
  assert.equal(await readConversation(path.join(root, '-proj-a', 'abcdef12-3456.jsonl'), { maxChars: 3 }), 'Done.');   // newest first, stops once enough text
  fs.rmSync(root, { recursive: true });
});

test('a prompt sent while the agent worked (queued_command) is the owner\'s; big tool results are skipped unparsed', async () => {
  const root = fs.realpathSync(makeTmp('convo-'));
  const f = path.join(root, 's.jsonl');
  const big = 'x'.repeat(5 * 1024 * 1024);   // bigger than one read chunk: the backwards reader must carry it across chunks
  fs.writeFileSync(f, [
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'First.' }] } }),
    L({ type: 'user', message: { content: [{ type: 'tool_result', content: big }] } }),
    L({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'and the reader?' } }),
    L({ type: 'queue-operation', operation: 'enqueue', content: 'and the reader?' }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Last.' }] } }),
  ].join('\n') + '\n');
  assert.equal(await readConversation(f), 'First.\n\n> and the reader?\n\nLast.');
  fs.rmSync(root, { recursive: true });
});

import { tailChars, MAX_CHARS as MAXC } from '../conversation.js';
import { makeTmp } from '../scripts/tmp-mark.js';
test('tailChars: absent or junk = everything (0); else clamped between 5000 and MAX_CHARS', () => {
  assert.equal(tailChars(undefined), 0); assert.equal(tailChars(null), 0); assert.equal(tailChars('abc'), 0); assert.equal(tailChars('-5'), 0); assert.equal(tailChars('0'), 0);
  assert.equal(tailChars('40000'), 40000); assert.equal(tailChars('100'), 5000); assert.equal(tailChars('99999999'), MAXC);
});

test('lastReplyOf: the assistant text since the last owner prompt; tool results, sidechains and notices skipped', async () => {
  const { lastReplyOf } = await import('../conversation.js');
  const rec = (o) => JSON.stringify(o);
  const jsonl = [
    rec({ type: 'user', message: { content: 'first prompt' } }),
    rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'old reply\nSummary:\n- old' }] } }),
    rec({ type: 'user', message: { content: 'second prompt' } }),
    rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'working on it' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }),
    rec({ type: 'user', message: { content: [{ type: 'tool_result', content: 'a\nb' }] } }),
    rec({ type: 'user', message: { content: '<system-reminder>note</system-reminder>' } }),
    rec({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent text' }] } }),
    rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Summary:\n- new\n\nSTATUS: done — x' }] } }),
  ].join('\n');
  assert.equal(lastReplyOf(jsonl), 'working on it\n\nSummary:\n- new\n\nSTATUS: done — x');
  assert.equal(lastReplyOf(''), '');
});

test('findSessionFile remembers a found path, searches again once it is gone, and never remembers a miss', async () => {
  const root = fs.realpathSync(makeTmp('convo-'));
  const id = 'abcdef12-9999', at = (d) => path.join(root, d, `${id}.jsonl`);
  const put = (d) => { fs.mkdirSync(path.join(root, d), { recursive: true }); fs.writeFileSync(at(d), sample); };
  assert.equal(await findSessionFile(id, [root]), null);
  put('-proj-b');
  assert.equal(await findSessionFile(id, [root]), at('-proj-b'), 'the miss before was not remembered');
  put('-proj-a');
  assert.equal(await findSessionFile(id, [root]), at('-proj-b'), 'remembered: no new search');
  fs.rmSync(at('-proj-b'));
  assert.equal(await findSessionFile(id, [root]), at('-proj-a'));
  assert.equal(await findSessionFile(id, [path.join(root, 'nowhere')]), null, 'another set of roots has its own answer');
  fs.rmSync(root, { recursive: true });
});

test('findSessionFileForPane: a finished Claude pane finds its own conversation by folder and a line it still shows', async () => {
  // The CLI exited (the pane stays): status.claudeSessionId is null, though the JSONL is on disk. The pane's cwd names the project folder.
  const root = fs.realpathSync(makeTmp('convo-'));
  const dir = path.join(root, '-home-u-work-v2'), elsewhere = path.join(root, '-home-u-work-v3');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(elsewhere, { recursive: true });
  const reply = (t) => L({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
  const shown = 'The shared ctl/view per board is one file.';
  const older = path.join(dir, 'old.jsonl'), newer = path.join(dir, 'new.jsonl'), other = path.join(elsewhere, 'newest.jsonl');
  fs.writeFileSync(older, reply(`Summary:\nEarlier plan.\n\n${shown}\n\nSTATUS: done — old`));
  fs.writeFileSync(newer, reply(`Summary:\n${shown} (checked: pushed head \`b683e2985d\`, merge withheld on purpose)\n\nSTATUS: done — new`));
  fs.writeFileSync(other, reply(`Summary:\n${shown}\n\nSTATUS: done — elsewhere`));
  fs.utimesSync(older, new Date('2026-01-01'), new Date('2026-01-01'));
  fs.utimesSync(newer, new Date('2026-06-01'), new Date('2026-06-01'));
  fs.utimesSync(other, new Date('2026-09-01'), new Date('2026-09-01'));
  assert.equal(await findSessionFileForPane('/home/u/work.v2', shown, { roots: [root] }), newer, 'the newest matching file in the pane folder, not another folder');
  assert.equal(await findSessionFileForPane('/home/u/work.v2', 'b683e2985d, merge withheld on purpose', { roots: [root] }), newer, 'the terminal hides markdown marks: the pane line has no backticks');
  assert.equal(await findSessionFileForPane('/home/u/work.v2', 'The shared ctl/vi\new per board is one file.', { roots: [root] }), newer, 'the pane wraps a word where the file has none');
  assert.equal(await findSessionFileForPane('/home/u/work.v2', 'a line the pane never showed', { roots: [root] }), null, 'no match, no guess');
  assert.equal(await findSessionFileForPane('/home/u/work.v2', 'Done.', { roots: [root] }), null, 'a short line would match any transcript');
  assert.equal(await findSessionFileForPane('/home/u/nowhere', shown, { roots: [root] }), null);
  fs.rmSync(root, { recursive: true });
});

test('MiniMax reasoning marked "updates" is private thinking, never shown', async () => {
  const { renderRecord } = await import('../conversation.js');
  const rec = (model) => ({ type: 'assistant', thinkingDisplay: 'updates', message: { model, content: [{ type: 'thinking', thinking: 'The user asked...' }] } });
  assert.deepEqual(renderRecord(rec('MiniMax-M3')), []);
  assert.deepEqual(renderRecord(rec('claude-opus-5-5')), ['The user asked... · summary']);
});
