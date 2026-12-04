import test from 'node:test';
import assert from 'node:assert/strict';
import { endsHandedOver, closingLines, noticeEnd, statusLine } from '../stall.js';

// A resumed Claude session: its needs-owner turn, then Claude Code's own notices (owner 2026-11-28: the stop showed idle and grey).
const pane = [
  '● Publish these 2 items to production.',
  '',
  '  STATUS: needs-owner: reply with example-tree to confirm publishing the',
  '  node example_node to production.',
  '',
  '✻ Cooked for 7m 7s · done 7:01 AM',
  '',
  '● Artifact comment monitor for',
  '  https://claude.ai/artifact/AAAA didn\'t resume: it',
  '  couldn\'t restart in this session. Publish the Artifact again to turn',
  '  automatic replies back on.',
  '',
  '● Artifact comment monitor for',
  '  https://claude.ai/artifact/BBBB didn\'t resume: it',
  '  couldn\'t restart in this session.',
  '',
  '  /remote-control is active · Continue here, on your phone, or at',
  '  https://claude.ai/code/session_FAKE',
  '',
  '──────────────────────────────────────── demo ─',
  '❯ ',
  '────────────────────────────────────────────────',
  '  Opus 5.5                                   /rc',
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
];

test('trailing Claude Code notices do not hide the hand-over STATUS line', () => {
  assert.equal(endsHandedOver(pane), true);
  assert.equal(statusLine(closingLines(pane, 16))?.kind, 'needs-owner');
  assert.ok(!closingLines(pane, 16).some((l) => /Artifact comment monitor|remote-control/.test(l)));
});

test('noticeEnd stops at the first paragraph that is not a notice', () => {
  const end = noticeEnd(pane, 19);
  assert.equal(pane[end - 1], '✻ Cooked for 7m 7s · done 7:01 AM');
  const plain = ['● Done.', '', '  STATUS: done — x'];
  assert.equal(noticeEnd(plain), plain.length);
  // the agent's own words about the monitor (not at the paragraph start) are kept
  const quoted = ['● The Artifact comment monitor for X failed; I republished it.'];
  assert.equal(noticeEnd(quoted), 1);
});

// An MCP server's input form (elicitation): the question is the form field, not the key hint under it (owner 2026-11-28).
test('an MCP input form asks its field, not the menu footer', async () => {
  const { classifyStall } = await import('../stall.js');
  const form = [
    '● Calling example… (ctrl+o to expand)',
    '──────────────────────────────────────── demo ─',
    '',
    '────────────────────────────────────────────────',
    '  MCP server “example” requests your input',
    '',
    '  publish copies the dev version to prod.',
    '',
    "  ❯ * Type the name 'example-tree' to confirm: Type something…",
    '',
    '    Accept    Decline',
    '',
    '  Esc to cancel · ↑/↓ to navigate · Backspace to unset',
  ];
  const r = classifyStall({ plain: form, state: 'waiting' });
  assert.equal(r.case, 'owner_decision');
  assert.equal(r.question, "Type the name 'example-tree' to confirm:");
});

test('a notice wording Claude adds later is cut by position, under the finished-turn marker', () => {
  const p = [
    '● Ready.',
    '',
    '  STATUS: needs-manager: pick A or B.',
    '',
    '✻ Baked for 2m 3s',
    '',
    '● Some brand-new Claude Code notice about a plugin that did not load,',
    '  printed after the turn.',
    '',
    '  Another unknown banner line',
  ];
  assert.equal(noticeEnd(p), 5);
  assert.equal(statusLine(closingLines(p, 16))?.kind, 'needs-manager');
});

test('a new turn after the marker is never cut: prompt, tool call, spinner', () => {
  const base = ['● Old.', '', '✻ Baked for 2m 3s', ''];
  for (const tail of [['❯ do the next thing', '', '● Sure, on it.'], ['● Bash(ls)', '  ⎿  a'], ['● Working text', '', '✻ Cooking… (12s · esc to interrupt)']]) {
    const p = [...base, ...tail];
    assert.equal(noticeEnd(p), p.length, tail[0]);
  }
});

// A prompt the terminal wrapped over several rows is the prompt's own text, never the agent's words (owner 2026-12-04: the
// harness's reflection question was read as the agent's suggestion list, its "Worth doing: ..." line became an item and the
// session was sent to the Opus triage after it had answered "no suggestions").
test('a prompt\'s wrapped rows are not the agent\'s closing text', () => {
  const pane = [
    '❯ Reflection (your done is accepted, goal met; asked once): any leftover, any suggestion of',
    '  improvement? Answer both, kept apart. (b) Improvement suggestions: build NONE of them and',
    '  file none. Write Suggestions: then a short ranked list, best first:',
    '  Worth doing: with numbered items, Smaller: numbered on from there, one line each',
    '',
    '  Thought for 9s (ctrl+o to expand)',
    '',
    '● Leftovers: none',
    '  no suggestions',
    '',
    '  STATUS: done — plan merged · closing review: docs TASK-309 · leftovers none · unverified none ·',
    '  bugs: none',
  ];
  const close = closingLines(pane, 90);
  assert.ok(!close.some((l) => /Worth doing|Smaller:|Reflection \(/.test(l)), `the prompt is not the agent's words: ${JSON.stringify(close)}`);
  assert.ok(close.some((l) => l.trim() === 'no suggestions'), 'the agent\'s own answer is still read');
  assert.equal(statusLine(close)?.kind, 'done');
  // the agent's reply after the prompt is kept, the prompt's rows are not
  const withReply = [...pane, '', '✻ Cogitated for 9s · done 3:48 PM'];
  assert.ok(!closingLines(withReply, 90).some((l) => /Worth doing/.test(l)));
});
