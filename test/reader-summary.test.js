import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summaryOf, summaryWhy, spokenSummaryOf, closingKind, SUMMARY_MAX_LINES } from '../public/reader-summary.js';

const TURN = `The fix is in.

Summary:
- Resume failed when the folder was gone.
- 390 parked sessions had that problem.
- Resume now rebuilds the folder first.

Verification:
1. pass — tests green

STATUS: done — resume fix merged`;

test('summaryOf: the lines between Summary: and Verification:, bullets stripped', () => {
  assert.deepEqual(summaryOf(TURN), { lines: ['Resume failed when the folder was gone.', '390 parked sessions had that problem.', 'Resume now rebuilds the folder first.'], lineCount: 3, tooLong: false, bulleted: true });
});

test('summaryOf: a bullet is a bullet, and a bare Verification row ends the block (owner 2026-12-06)', () => {
  const user = ['Summary:', ...Array.from({ length: 8 }, (_, i) => `• bullet ${i + 1}`), '',
    'Verification', '1. fail — no display', '2. fail — no player', '3. fail — no output', 'STATUS: needs-owner: check the Pi'].join('\n');
  const sm = summaryOf(user);
  assert.deepEqual(sm.lines, Array.from({ length: 8 }, (_, i) => `bullet ${i + 1}`));
  assert.equal(sm.lineCount, 8, 'the Verification rows are not summary lines');
  assert.equal(sm.tooLong, false);
  assert.equal(sm.bulleted, true);
  // a plain first line then glyph bullets: every bullet stays on its own row
  assert.deepEqual(summaryOf('Summary:\nA plain first line.\n  • bullet one\n  • bullet two\nSTATUS: done — x').lines,
    ['A plain first line.', 'bullet one', 'bullet two']);
  // a blank line between bullets does not end the list
  assert.deepEqual(summaryOf('Summary:\n• one\n\n• two\nSTATUS: done — x').lines, ['one', 'two']);
  assert.equal(summaryOf('Summary:\nPlain one.\nPlain two.\nSTATUS: done — x').bulleted, false);
  // a sentence that only starts with the word Status does not end the block
  assert.deepEqual(summaryOf('Summary:\nStatus of the Pi is fine.\nSTATUS: done — x').lines, ['Status of the Pi is fine.']);
});

test('summaryOf: none, the last block wins, markdown header, ends at STATUS without a blank line', () => {
  assert.equal(summaryOf('just a reply\nSTATUS: done — x'), null);
  assert.equal(summaryOf(''), null);
  const two = 'Summary:\n- old turn\n\n> next prompt\n\n**Summary:**\n- new turn\nSTATUS: done — y';
  assert.deepEqual(summaryOf(two).lines, ['new turn']);
  assert.deepEqual(summaryOf('**Summary**:\nPlain sentence one.\nPlain sentence two.\nSTATUS: waiting: x').lines, ['Plain sentence one.', 'Plain sentence two.']);
});

test('summaryOf: 11 lines or a 161-character line is too long; an empty block has no lines', () => {
  const eleven = 'Summary:\n' + Array.from({ length: SUMMARY_MAX_LINES + 1 }, (_, i) => `- line ${i}`).join('\n');
  assert.equal(summaryOf(eleven).tooLong, true);
  assert.equal(summaryOf(eleven).lineCount, 11);
  assert.equal(summaryOf('Summary:\n- ' + 'a'.repeat(161)).tooLong, true);
  assert.equal(summaryOf('Summary:\n- ' + 'a'.repeat(160)).tooLong, false);
  assert.deepEqual(summaryOf('Summary:\n\nVerification:\n1. pass').lines, []);
});

test('summaryOf: a narrow pane wraps a bullet over rows; the wrapped rows join the line above', () => {
  const pane = [
    '⏺ Summary:',
    '  - Resume failed when the folder of a parked',
    '    session was gone.',
    '  - Merged and live.',
    '',
    '  Verification:',
    '  STATUS: done — x',
  ].join('\n');
  assert.deepEqual(summaryOf(pane).lines, ['Resume failed when the folder of a parked session was gone.', 'Merged and live.']);
});

test('spokenSummaryOf: the lines as sentences, nothing without lines', () => {
  assert.equal(spokenSummaryOf(['It works', 'Try it now.']), 'It works. Try it now.');
  assert.equal(spokenSummaryOf(null), '');
  assert.equal(spokenSummaryOf([]), '');
});

test('closingKind: the marker lines the reader frames, and only those (owner 2026-12-05)', () => {
  assert.equal(closingKind('Summary:'), 'summary');
  assert.equal(closingKind('**Summary:**'), 'summary');
  assert.equal(closingKind('Summary: this turn shipped the fix'), 'summary');   // an inline summary still opens the frame (owner 2026-12-05)
  assert.equal(closingKind('Verification:'), 'verification');
  assert.equal(closingKind('Verification: 3 of 3 pass'), 'verification');
  assert.equal(closingKind('STATUS: done — merged'), 'status');
  assert.equal(closingKind('⏺ Summary:'), 'summary');            // a pane row still carries Claude's glyph
  assert.equal(closingKind('⏺ STATUS: waiting: integration int-1'), 'status');
  assert.equal(closingKind('The summary: it is long'), null);
  assert.equal(closingKind(''), null);
  assert.equal(closingKind(null), null);
});

test('summaryOf: a bare `Summary` header and an inline `Summary: text` count (owner 2026-12-05: agents looped on a missing colon)', () => {
  assert.deepEqual(summaryOf('Summary\nfixed it\n\nSTATUS: done — x').lines, ['fixed it']);
  assert.deepEqual(summaryOf('Summary: fixed it\nand shipped\nSTATUS: done — x').lines, ['fixed it', 'and shipped']);
  assert.equal(summaryOf('The summary is long\nSTATUS: done — x'), null);
  assert.equal(summaryWhy(summaryOf('Summary:\nok\n')), '');
  assert.match(summaryWhy(summaryOf('Summary:\n' + 'a\n'.repeat(11))), /it has 11 lines, the most is 10/);
});
