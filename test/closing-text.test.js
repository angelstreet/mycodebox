import test from 'node:test';
import assert from 'node:assert/strict';
import { paneClosingIsCut, closingTextFrom } from '../closing-text.js';

const RULE = '─'.repeat(48);
const FULL_REPLY = [
  'Working on it.',
  '',
  'Summary:',
  'What happened: the reader now works when the pane is small.',
  'You decide: keep this view?',
  'Choice 1: keep it - nothing changes for you',
  'Choice 2: drop it - the old view comes back',
  'I recommend: choice 1, because the small screen needed it',
  'If you do nothing: it stays as it is',
  '',
  'Verification:',
  '1. pass - the tests are green',
  '',
  'STATUS: needs-owner: keep this view?',
].join('\n');

// A 64x24 alternate-screen capture: one screenful with no scrollback, the closing block taller than it, so the Summary
// rows above are gone while the STATUS line and Claude Code's input box are still on screen (the reported 2026-12-05 bug).
const CUT_CAPTURE = [
  'the owner reads only the summary on the phone.',
  'It keeps the last answer on one screen.',
  'No row was lost below.',
  '',
  'Choice 1: keep it - nothing changes for you',
  'Choice 2: drop it - the old view comes back',
  'I recommend: choice 1, because the small screen needed it',
  'If you do nothing: it stays as it is',
  '',
  'Verification:',
  '1. pass - the tests are green',
  '',
  'STATUS: needs-owner: keep this view?',
  RULE,
  '❯ ',
  RULE,
  '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents',
  '',
  '  /rc',
  '',
  '  ? for shortcuts',
  '',
  '',
  '',
].join('\n');

test('a 24-row alternate-screen capture loses Summary: the transcript supplies the whole closing block', () => {
  assert.equal(CUT_CAPTURE.split('\n').length, 24);
  assert.equal(paneClosingIsCut({ paneText: CUT_CAPTURE, alt: true }), true);
  const text = closingTextFrom({ paneText: CUT_CAPTURE, replyText: FULL_REPLY, alt: true, agent: 'claude' });
  assert.match(text, /^Summary:$/m);
  assert.match(text, /^What happened: /m);
  assert.match(text, /^STATUS: needs-owner: keep this view\?$/m);
  assert.doesNotMatch(text, /bypass permissions/);   // the input box is not the agent's words
});

test('a capture with scrollback that still misses the owed Summary is cut too', () => {
  assert.equal(paneClosingIsCut({ paneText: CUT_CAPTURE, alt: false }), true);
  const text = closingTextFrom({ paneText: CUT_CAPTURE, replyText: FULL_REPLY, agent: 'claude' });
  assert.match(text, /^Summary:$/m);
});

test('a complete capture keeps the pane text, even when a transcript is passed', () => {
  const complete = ['Summary:', 'What happened: from the pane.', '', 'STATUS: needs-owner: keep it?'].join('\n');
  assert.equal(paneClosingIsCut({ paneText: complete, alt: false }), false);
  const text = closingTextFrom({ paneText: complete, replyText: FULL_REPLY, agent: 'claude' });
  assert.match(text, /^What happened: from the pane\.$/m);
  assert.doesNotMatch(text, /the reader now works/);
});

test('another agent, or no transcript, keeps the pane text', () => {
  assert.equal(closingTextFrom({ paneText: CUT_CAPTURE, replyText: FULL_REPLY, alt: true, agent: 'codex' }), closingTextFrom({ paneText: CUT_CAPTURE }));
  assert.equal(closingTextFrom({ paneText: CUT_CAPTURE, replyText: '', alt: true, agent: 'claude' }), closingTextFrom({ paneText: CUT_CAPTURE }));
});

test('a lagging transcript (no STATUS yet) does not replace the pane verdict', () => {
  const text = closingTextFrom({ paneText: CUT_CAPTURE, replyText: 'Working on it.', alt: true, agent: 'claude' });
  assert.equal(text, closingTextFrom({ paneText: CUT_CAPTURE }));
  assert.match(text, /^STATUS: needs-owner: keep this view\?$/m);
});

test('a transcript whose STATUS kind differs keeps the pane text', () => {
  const other = FULL_REPLY.replace('STATUS: needs-owner: keep this view?', 'STATUS: done — pushed');
  const text = closingTextFrom({ paneText: CUT_CAPTURE, replyText: other, alt: true, agent: 'claude' });
  assert.match(text, /^STATUS: needs-owner: keep this view\?$/m);
});

test('a bare done STATUS owes no Summary and keeps the pane text', () => {
  const bare = 'STATUS: done — the branch is pushed';
  assert.equal(paneClosingIsCut({ paneText: bare, alt: false }), false);
  assert.equal(closingTextFrom({ paneText: bare, replyText: FULL_REPLY, agent: 'claude' }), bare);
});

test('a waiting STATUS owes no Summary: no transcript read', () => {
  const wait = 'some prose\n\nSTATUS: waiting: integration int-1a248513d95b086cc';
  assert.equal(paneClosingIsCut({ paneText: wait, alt: false }), false);
});
