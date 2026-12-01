// suggestion 4 of plain-words-fast-20261201: "Suggestion 1 is now live: ..." in a done report was read as a new suggestion
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestionsIn } from '../suggestions.js';

test('a line that reports a numbered suggestion as finished adds no item', () => {
  for (const line of [
    'Suggestion 1 is now live: older everyday-word texts are checked against the current word list. None needed rewriting.',
    '⏺ Suggestion 4 is live: the reader skips report lines.',
    'Suggestion 2 was merged and deployed: the list now shows the age of each row.',
    'Suggestion 3 has been built: a retry button on the row.',
    'Suggestions 1 and 3 are now done: both checks run on every start.',
  ]) assert.deepEqual(suggestionsIn(`${line}\n\nSTATUS: done`), [], line);
});

test('real suggestions are still read', () => {
  const read = (t) => suggestionsIn(t).map((i) => i.text);
  assert.deepEqual(read('Suggestions:\n1. Show the age of each row.'), ['Show the age of each row.']);
  assert.deepEqual(read('Suggestion 1: fix the flaky test'), ['fix the flaky test']);
  assert.deepEqual(read('Suggestion 1: live reload for the list'), ['live reload for the list']);
  assert.deepEqual(read('Suggestion 2 is not built yet: add a retry button'), ['add a retry button']);
  assert.deepEqual(read('Suggestions for the live dashboard:\n1. Show the age of each row.'), ['Show the age of each row.']);
});
