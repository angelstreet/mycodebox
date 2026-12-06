// One closing checklist for the closing check (triage 2026-12-05, session too-ping-pong-duplicated suggestion 1; narrowed 2026-12-06,
// owner-approved suggestion 1 of session harness): the closing review, the Summary and the leftovers push read a closing message that
// may be missing several items, so they append this same list and say that ONE rewrite answers all of them.
// The status, bugs and goal checks name only their own missing field instead: on 2026-12-06 a turn went through three of them in a row
// (bug record, then goal restatement), each pasting the whole list again, and the repeated block was the noise, not the help.
// The reflection answer is one of the items (owner 2026-12-05): the session writes its own suggestions in its first closing turn, so a
// rewrite after a closing check push carries it and the harness never opens a separate reflection round.
// Dependency-free on purpose: done-check.js imports it, and it imports none of them.
export const CLOSING_ITEMS = [
  { key: 'status', text: 'one final `STATUS:` line with one of the eight STATUS words, the true one (done only when every Done-when line passes)' },
  { key: 'summary', text: 'a `Summary:` block just before `Verification:`: 1 to 10 short plain lines, bullet points fine, each under 160 characters (what happened, what it means, what the owner must do)' },
  { key: 'verification', text: 'a `Verification:` block with one `pass | fail | not checked` row per Done-when line, same numbers, each with its evidence; for done every row is `pass`' },
  { key: 'suggestions', text: 'your reflection answer between the `Verification:` rows and the STATUS line: a `Suggestions:` block with the improvements you recommend (a verification you did not do, a bug worth fixing, a follow-up session idea), numbered, `Worth doing:` / `Smaller:`, one `Recommendation:` line, then `STATUS: needs-owner: improvement suggestions above, nothing built — should I do <numbers>?`; or the single line `no suggestions` when you have none' },
  { key: 'review', text: '`closing review: docs <updated list|none needed> · leftovers none · unverified none` (bare none, or `none (checked: <what>)`)' },
  { key: 'bugs', text: '`bugs: none | fixed <what> | reported <id>` on the STATUS line' },
  { key: 'goal', text: 'a restatement of the goal in your own words, with the evidence for each part (the goal check reads this)' },
];

// Pure. The shared block, appended to every send-back that reads a closing message. `skip`: keys the message already knows are right
// (the closing-review push does not ask for a bugs field the done line already carries), so the list stays true without repeating it.
export function closingChecklist({ skip = [] } = {}) {
  const out = new Set(skip);
  const items = CLOSING_ITEMS.filter((i) => !out.has(i.key));
  if (!items.length) return '';
  return [
    'Closing checklist (the closing check appends this list; missing one item is not a separate round trip, so fix every item still missing in ONE rewrite of your closing block):',
    ...items.map((i, k) => `  ${k + 1}. ${i.text}`),
  ].join('\n');
}

// Pure. A check's own message plus the shared checklist, separated by one blank line.
export function withChecklist(message, opts = {}) {
  const block = closingChecklist(opts);
  return `${String(message || '').trimEnd()}${block ? `\n\n${block}` : ''}`;
}
