// The reader shows the screen's newest reply before Claude writes it to the session file (owner 2026-11-29: reader 2 s+ behind the terminal).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { liveTailOf } from '../public/reader-live.js';

const RULE = '─'.repeat(60);
const pane = (body) => [...body, '', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on'].join('\n');
const turn = [
  '❯ fix the reader lag',
  '',
  '⏺ The pane shows the text first. Looking at the reader',
  '  code now, then the server.',
  '',
  '⏺ Bash(grep -n reader public/app.js)',
  '  ⎿  12: reader',
  '',
  '⏺ Why it was late: the session file is written after',
  '  the whole message is done.',
  '  - first point that wraps',
  '    onto a second line',
  '',
  '✻ Galloping… (36s · ↓ 4.3k tokens)',
];

test('the reply on screen that the file lacks is added, wrapped lines joined, tool calls left out', () => {
  const file = '> fix the reader lag\n\nThe pane shows the text first. Looking at the reader code now, then the server.\n\n`Bash(grep -n reader public/app.js)`';
  assert.equal(liveTailOf(pane(turn), file), 'Why it was late: the session file is written after the whole message is done.\n- first point that wraps onto a second line');
});

test('a blinking compaction spinner never changes the live reply', () => {
  const file = '> next\n\nThe first update is already saved.';
  const reply = 'The newest update is still on the screen.';
  const body = ['❯ next', '⏺ The first update is already saved.', '', `⏺ ${reply}`, ''];
  for (const spinner of ['', '· Compacting conversation… (1m 31s · ↓ 4.5k tokens)', '', '* Compacting conversation… (1m 32s · ↓ 4.5k tokens)']) {
    assert.equal(liveTailOf(pane([...body, spinner]), file), reply);
  }
  assert.equal(liveTailOf(pane([...body, '· Compacting conversation…', '', '⏺ A real progress update follows.']), file), `${reply}\n\nA real progress update follows.`);
});

test('nothing is added once the file has the newest reply (markdown and wrapping do not matter)', () => {
  const file = 'The pane shows the text first.\n\n**Why it was late:** the session file is written after the whole message is done.\n- first point that wraps onto a second line';
  assert.equal(liveTailOf(pane(turn), file), '');
});

test('only the current turn: text above the last prompt is never added; harness notices are skipped', () => {
  const p = pane(['⏺ An old answer from the turn before this one.', '', '❯ next', '', '⏺ Background command "probe" completed (exit code 0)']);
  assert.equal(liveTailOf(p, ''), '');
});

test('app wiring: the working reader repaints on each screen change and adds the live tail', () => {
  const s = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(s, /import \{ liveTailOf \} from '\/reader-live\.js';/);
  assert.match(s, /if \(stateOf\(session\) === 'working'\) repaintReader\(session\);/);
  assert.match(s, /if \(text && stateOf\(n\) === 'working'\) \{ const live = liveTailOf\(stripAnsi\(state\.paneText\.get\(n\) \|\| ''\), text\);/);
});

test('app wiring: a scroll that lands at the bottom does not hold the next live repaint', () => {
  const s = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(s, /if \(e\.type !== 'scroll' \|\| el\.scrollHeight - el\.scrollTop - el\.clientHeight >= 24\) busy\(\);/);
});
