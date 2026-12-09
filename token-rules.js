// The token-discipline rules, once (owner 2026-12-08): the same eight rules for a session and for a bot, because the
// cost is the same in both: every model call re-reads the whole conversation, so round trips and context both cost.
// They came from two audits of the same day: the stb-orchtnet-ui-link session (131 calls, 12.4M tokens) and the VPT and
// Voicebox bots (152 and 394 calls at 120k to 220k each).
//
// Who reads which text:
//   a session   `session`  scripts/cbsession writes sessionRules() into the prompt (the gist when the repo's AGENTS.md
//                          carries the rules); AGENTS.md and opencode-instructions.md are hand-written sheets that must
//                          hold each rule's `sheet` / `opencode` words
//   a bot       `bot`      bots-shared.js builds the cost block of every SOUL.md from botRules(); null = the rule has
//                          no meaning for a bot (Hermes loads tools on demand and compacts by itself: TURN_LIMITS)
// The skills rule says when a subagent is worth it instead of requiring one (harness unhobbling review 2026-12-09: a mandated
// delegation costs more than one offered; docs/HARNESS-UNHOBBLING-2026-12-09.md).
// test/token-rules.test.js fails when a copy drifts from this list, so a rule is changed here and nowhere else first.
export const TOKEN_RULES_HEAD = 'Token discipline (owner 2026-12-08, stb-orchtnet-ui-link audit)';
export const TOKEN_RULES = [
  { id: 'batch', gist: 'batch reads and edits', sheet: 'Batch reads and edits', opencode: 'Batch several reads or greps',
    session: 'Batch: several reads or greps in one message, one patch or write per logical edit, one script for lint + test + typecheck.',
    bot: 'Batch. Calls that do not depend on each other go out together in one step: several entries in the calls list of tool_call, or several tool calls in one message. Three files to read or three searches is one step, not three. Shell steps that belong together are one run_command joined with && (lint, test and build in one), and one edit per file, not five.' },
  { id: 'lean', gist: 'grep first', sheet: 'grep first', opencode: 'Start lean: grep or rg first',
    session: 'Start lean: grep or rg first; read with offset and limit or a line range, never a whole large file for one section.',
    bot: 'Start lean: search first, then read_file with offset and limit around the hit, never a whole large file for one section.' },
  { id: 'cap', gist: 'cap output', sheet: 'cap output at the source', opencode: 'Cap output at the source',
    session: 'Cap output at the source: head -c, grep -m, sed -n, git --stat; summarize instead of printing.',
    bot: 'Cap output at the source: head -c, grep -m, sed -n, git --stat; ask a command for its last lines or a count, not its full output.' },
  { id: 'skills', gist: 'a subagent for a long verification', sheet: 'hand a long verification to a subagent when its output would fill your context', opencode: 'Hand a long verification to a subagent',
    session: 'Hand a long verification to a subagent when its output would fill your context; it returns only the assertions and the artefact path.',
    bot: 'Skills are long: view a skill once, only when the task needs it, and never list all skills to look around.' },
  { id: 'tools', gist: 'skip unused tools', sheet: 'only the tools the task needs', opencode: 'Do not use tools the task does not need',
    session: 'Do not use tools this task does not need.', bot: null },
  { id: 'compact', gist: 'compact before the verification tail', sheet: 'compact or hand over before a long verification tail', opencode: 'Compact or hand over before a long',
    session: 'Compact or hand over before a long verification tail, not after it.', bot: null },
  { id: 'close', gist: 'close out in one pass', sheet: 'first done message', opencode: 'first done message',
    session: 'Put Summary, Verification and STATUS in the first done message so later status, goal and stop hooks do not force a rewrite at a large context.',
    bot: 'Close out in one pass: the answer and its STATUS line in one reply, no second reply to add to it.' },
  { id: 'retry', gist: 'never blind-retry', sheet: 'never blind-retry', opencode: 'Do not blind-retry',
    session: 'Do not blind-retry a request that timed out; check the cause first.',
    bot: 'Do not blind-retry a call that failed or timed out; read the error and check the cause first.' },
];
// What only a bot needs: its turn has a cap on model calls (TURN_LIMITS in bots-shared.js) and no background wait.
export const BOT_ONLY_RULES = [
  { id: 'poll', bot: 'Never poll. To wait for a job, use one run_command that blocks until it ends (timeout_s up to 240), for example: until [ -f done.flag ]; do sleep 5; done. Not finished after two such waits: stop, and end with "STATUS: running: <what runs, and the one command that checks it>". The owner will ask again.' },
  { id: 'session', bot: 'Work that needs more than about 40 tool calls is a visible session (start_session), not this reply.' },
];

const WHY = 'every turn re-reads the whole conversation, so round trips and context both cost.';
// -> the paragraph a session's prompt carries: the full list, or the one-line gist for a repo whose sheet has the detail.
export function sessionRules({ gist = false } = {}) {
  if (gist) return `${TOKEN_RULES_HEAD}: ${TOKEN_RULES.map((r) => r.gist).join(', ')}.`;
  return `${TOKEN_RULES_HEAD}: ${WHY} ${TOKEN_RULES.map((r, i) => `(${i + 1}) ${r.session}`).join(' ')}`;
}
// -> the lines of a bot's cost block, the bot-only waiting rule first (it was the largest waste measured).
export function botRules() {
  return [BOT_ONLY_RULES[0], ...TOKEN_RULES, ...BOT_ONLY_RULES.slice(1)].filter((r) => r.bot).map((r) => r.bot);
}
