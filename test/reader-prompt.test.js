// A waiting session's question must be in the reader, in the whole-conversation view too (owner 2026-11-29).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { promptBoxOf } from '../public/reader-prompt.js';

const rule = '─'.repeat(60);
const question = [
  '  Estimate: about a day.', rule, '←  ☒ First  ☐ Second  ✔ Submit  →', '', 'Which hosts may run it?', '',
  '❯ 1. Every host (Recommended)', '     Any host.', '  2. Only the clones', '     Two hosts.', '  3. Type something.', rule,
  '  4. Chat about this', '', 'Enter to select · Esc to cancel', `${rule} demo-session ─`, '', '',
].join('\n');

test('a question box: header, question, every choice and the keys, without the text above it or the rules', () => {
  const box = promptBoxOf(question);
  assert.ok(box.startsWith('←  ☒ First  ☐ Second'));
  for (const s of ['Which hosts may run it?', '❯ 1. Every host', '2. Only the clones', '4. Chat about this', 'Esc to cancel']) assert.ok(box.includes(s), s);
  assert.ok(!box.includes('Estimate') && !box.includes('─────'));
});

test('the cursor further down still gives the whole box', () => {
  const box = promptBoxOf(question.replace('❯ 1.', '  1.').replace('  2. Only', '❯ 2. Only'));
  assert.ok(box.includes('Which hosts may run it?') && box.includes('1. Every host'));
});

test('a permission box keeps the command that is asked about', () => {
  const box = promptBoxOf([rule, ' Bash command', '   ls /tmp', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n'));
  assert.ok(box.includes('ls /tmp') && box.includes('Do you want to proceed?'));
});

test('no open box: nothing, also for a numbered list in a reply or one numbered line at the input', () => {
  assert.equal(promptBoxOf('Options:\n1. one\n2. two\nSTATUS: needs-owner'), '');
  assert.equal(promptBoxOf(`text\n${rule}\n❯ 1. typed by someone\n${rule}`), '');
  assert.equal(promptBoxOf(''), '');
});

test('app wiring: the box goes after whatever the reader shows, and a waiting reader repaints on new terminal text', () => {
  const s = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(s, /if \(full && c\.full\) text = c\.full;\s*\/\/[^\n]*\n\s*if \(stateOf\(n\) === 'waiting'\)/);
  assert.match(s, /createLiveSync\(\(n\) => \{[\s\S]{0,200}stateOf\(n\) === 'waiting'\) repaintReader\(n\)/);
});
