// One closing checklist for every check (triage 2026-12-05, session too-ping-pong-duplicated suggestion 1): the goal check, the closing
// check and the status check read a closing message and each used to name only its own missing piece. A session then fixed one piece,
// was sent back for the next, and repeated its closing five times in a row (too-ping-pong-duplicated, 2026-12-05). Every send-back now
// carries this same list and says that ONE rewrite answers all of them, so the first message a session reads is the whole checklist.
// The reflection answer is one of the items (owner 2026-12-05): the session writes its own suggestions in its first closing turn, so a
// rewrite after any push carries it and the harness never opens a separate reflection round.
// Dependency-free on purpose: done-check.js, goal-check.js and status-honesty.js all import it, and it imports none of them.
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
    'Closing checklist (the goal, closing and status checks all read this same list; missing one item is not a separate round trip, so fix every item still missing in ONE rewrite of your closing block):',
    ...items.map((i, k) => `  ${k + 1}. ${i.text}`),
  ].join('\n');
}

// Pure. A check's own message plus the shared checklist, separated by one blank line.
export function withChecklist(message, opts = {}) {
  const block = closingChecklist(opts);
  return `${String(message || '').trimEnd()}${block ? `\n\n${block}` : ''}`;
}
