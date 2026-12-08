// One closing checklist for the closing check (triage 2026-12-05, session too-ping-pong-duplicated suggestion 1; narrowed 2026-12-06,
// owner-approved suggestion 1 of session harness): the closing review, the Summary and the leftovers push read a closing message that
// may be missing several items, so they append this same list and say that ONE rewrite answers all of them.
// The status, bugs and goal checks name only their own missing field instead: on 2026-12-06 a turn went through three of them in a row
// (bug record, then goal restatement), each pasting the whole list again, and the repeated block was the noise, not the help.
// The reflection answer is optional (owner 2026-12-06, approved suggestion 3): a session that recommends something lists it in its
// closing turn; one that recommends nothing writes nothing and is not held.
// Dependency-free on purpose: done-check.js imports it, and it imports none of them.
export const CLOSING_ITEMS = [
  { key: 'status', text: 'one final `STATUS:` line with one of the seven STATUS words, the true one (done only when every Done-when line passes)' },
  { key: 'summary', text: 'a `Summary:` block just before `Verification:`: 1 to 10 short plain lines, bullet points fine, each under 160 characters (what happened, what it means, what the owner must do)' },
  { key: 'verification', text: 'a `Verification:` block with one `pass | fail | not checked` row per Done-when line, same numbers, each with its evidence; for done every row is `pass`' },
  { key: 'suggestions', text: 'if you recommend an improvement, a `Suggestions:` block between the `Verification:` rows and the STATUS line (numbered, `Worth doing:` / `Smaller:`, one `Recommendation:` line naming only what you recommend); optional, write nothing when you have none' },
  { key: 'review', text: '`closing review: leftovers none · unverified none` (bare none, or `none (checked: <what>)`); there is no `docs` segment' },
  { key: 'bugs', text: '`bugs: fixed <what> | reported <id>` on the STATUS line only when a bug was fixed or filed; leave it out otherwise' },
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
