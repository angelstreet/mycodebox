// MiniMax (mcode) draws its task list and "Tasks · N background active" between the conversation and the input box. Read as
// conversation, its current item ("● …") was the newest reply, so "last reply only" showed the bar and nothing else (owner 2026-11-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { todoPanelStart, mcodeToolsStart } from '../stall.js';

const REPLY = ['  ● The example fix is merged.', '', '    STATUS: waiting: bg_example — the check', ''];
const TOOLS = ['  ├ • Thought for 0.1s', '  └ • Ran  List the example commits · 20 output lines', ''];
const cut = (lines) => lines.slice(0, todoPanelStart(lines, lines.length));

test('the task list, its footer and the spinner under it are not conversation', () => {
  const panel = [
    '    ✓ example bug: fixed and merged', '    ✓ Full example suite', '    ● Example deploy + live verification of both items with a long',
    '      second row of the same item', '    … +4 more · 6/7 done · 0 pending · Ctrl+T expand', '  ◐ Tasks · 3 background active · /tasks details',
    '    ⠹ Loading 2min12s · Alt+Enter queue · Esc stop',
  ];
  assert.deepEqual(cut([...REPLY, ...TOOLS, ...panel]), [...REPLY, ...TOOLS]);
});

test('a short list with only its count line, and the footer alone', () => {
  assert.deepEqual(cut([...REPLY, '    ✓ one', '    ○ two', '    … +2 more · 1/4 done · 3 pending · Ctrl+T expand', '']), REPLY);
  assert.deepEqual(cut([...REPLY, '  ◐ Tasks · 1 agent active · /tasks details']), REPLY);
});

test('a reply that only talks about tasks, or ends in a check list, is left alone', () => {
  for (const tail of [['  ● Tasks: 6/7 done, 0 pending.'], ['    ✓ built', '    ✓ tested'], ['  ● Tasks · both are finished']]) {
    const lines = [...REPLY, ...tail];
    assert.equal(todoPanelStart(lines, lines.length), lines.length, tail.join(' '));
  }
});

test('a footer far above the end is history, not the live panel', () => {
  const lines = ['  ◐ Tasks · 3 background active · /tasks details', ...Array(8).fill('  later text of a reply')];
  assert.equal(todoPanelStart(lines, lines.length), lines.length);
});

// With the panel gone, a working mcode screen ends on its tool rows: the reply above them is still the last reply.
test('MiniMax tool rows under a reply are stepped over to reach it', () => {
  const lines = [...REPLY, '  ● Now the example doc.', '', '  ├ • Ran  Make the example branch · 2 output lines', '  ├ • Thought for 0.2s', '  └ • Edited (/tmp/example.md)', ''];
  assert.equal(lines[mcodeToolsStart(lines, lines.length) - 1], '');
  assert.equal(lines[mcodeToolsStart(lines, lines.length) - 2], '  ● Now the example doc.');
});

test('other tool and tree rows are not MiniMax tool rows', () => {
  for (const tail of [['  ⎿  Read 3 lines'], ['  └ plain tree leaf'], ['● Done.']]) assert.equal(mcodeToolsStart(tail, tail.length), tail.length);
});

// every form mcode builds: five footer icons, and the count line with no footer, with skipped items, or cut for a narrow window
test('every form of the bar is cut', () => {
  const bars = [
    ...['×', '◉', '◐', '■', '✓'].map((i) => `  ${i} Tasks · 1 result ready · /tasks details`),
    '  ✓ Tasks · 2 results ready · /tasks details', '  × Tasks · 1 failed · /tasks details', '  ■ Tasks · 2 cancelled · /tasks details',
    '  ◉ Tasks · 1 agent waiting · /tasks d', '    3/7 done · 4 pending', '    3/7 done · 1 skipped · 3 pending', '  … +4 · 3/7 · Ctrl+T expand',
  ];
  for (const bar of bars) assert.deepEqual(cut([...REPLY, bar, '    Message · Enter send']), REPLY, bar);
});
