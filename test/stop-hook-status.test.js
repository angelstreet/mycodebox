// bug-19f86c8c: older notices asked an idle session for `STATUS: acknowledged`; the Stop hook must accept it (and every
// STATUS value AGENTS.md defines).
// The plugin reads the server's STATUS parser and vocabulary (a copy of public/status-line.js inside the plugin folder: Claude Code
// loads a plugin only from there). These tests are the drift guard: the copy must be the server's file, and the plugin must accept
// exactly the words the server knows (session conflictharness, 2026-12-06).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasStatusLine, STATUS_REASON } from '../claude-plugin/ghosty-reporter/hooks/report.ts';
import { isStatusWord, lastStatus, STATUS_WORD_SET, STATUS_WORDS } from '../public/status-line.js';
import { pluginStatusOf, PLUGIN_STATUS_FILE } from '../scripts/sync-plugin-status.js';

const ROOT = new URL('..', import.meta.url).pathname;

test('Stop hook accepts acknowledged and needs-manager', () => {
  for (const l of ['STATUS: acknowledged', 'STATUS: needs-manager: merge? [1 yes]', 'STATUS: done — x · bugs: none'])
    assert.equal(hasStatusLine(`text\n${l}\n`), true, l);
  assert.equal(hasStatusLine('STATUS: maybe'), false);
  assert.equal(hasStatusLine('we acknowledged the status'), false);
});

test('the plugin\'s copy of the STATUS parser is the server\'s file, byte for byte', () => {
  assert.equal(readFileSync(join(ROOT, PLUGIN_STATUS_FILE), 'utf8'), pluginStatusOf(ROOT),
    'the plugin\'s copy of public/status-line.js is stale: run node scripts/sync-plugin-status.js');
});

test('the plugin accepts every STATUS word the server knows, and no other', () => {
  for (const w of STATUS_WORD_SET) assert.equal(hasStatusLine(`work\nSTATUS: ${w}: x\n`), true, w);
  for (const w of ['maybe', 'later', 'whatever', 'finito']) assert.equal(hasStatusLine(`STATUS: ${w}`), false, w);
});

test('the plugin reads the same STATUS line as the server, and knows the same words', () => {
  for (const t of ['STATUS: done', 'work\nSTATUS: running: x\n', 'STATUS: done\na\nb\nc', 'no status here',
    'The status: done is fine', 'STATUS: maybe', 'STATUS: done — x\nmore text\nSTATUS: blocked: y'])
    assert.equal(hasStatusLine(t), !!lastStatus(t) && isStatusWord(lastStatus(t)?.kind ?? ''), t);
});

test('the message that asks for a STATUS line names the server\'s words, and no other', () => {
  const named = new Set([...STATUS_REASON.matchAll(/STATUS: ([a-z][\w-]*)/gi)].map((m) => m[1].toLowerCase()));
  for (const w of STATUS_WORDS) assert.equal(named.has(w), w !== 'needs-manager', w);   // retired: read, never asked for
  for (const w of named) assert.ok(isStatusWord(w), w);
});
