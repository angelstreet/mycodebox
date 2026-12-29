import test from 'node:test';
import assert from 'node:assert/strict';
import { keepTablesCols } from '../table-width.js';

const border = (w, [a, b] = ['┌', '┐']) => `  ${a}${'─'.repeat(w - 4)}${b}`;

test('a resize just under a printed table is granted the table width', () => {
  assert.equal(keepTablesCols(112, `text\n${border(117)}\n  │ a │\n${border(117, ['└', '┘'])}\n`), 117);
});

test('a much narrower card keeps its own width', () => {
  assert.equal(keepTablesCols(60, border(117)), 60);
});

test('narrower tables, prose and rules without corners change nothing', () => {
  assert.equal(keepTablesCols(112, `${border(90)}\n${'x'.repeat(130)}\n${'─'.repeat(130)}`), 112);
});
