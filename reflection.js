// Reflection after an accepted done (owner, 2026-11-26): "when a task is done we should always have that reflection, if and only if the goal was met:
// any leftover, suggestion of improvements". goal-check.js asks it once, after a done is accepted with the goal met. Same day, second rule: "we should
// not say done until i say yes or no for the improvements": Opus triages first; when it cannot decide, the owner (or the manager
// for manager-started sessions) answers. suggestions.js holds the verdicts; nobody builds a suggestion unasked. Pure functions only.
// Rule text: AGENTS.md "Reflection after an accepted done".
import { lastStatus } from './status-honesty.js';

// The fixed words of the closing line that hands the choice over. Fixed, so a topic word in a suggestion never turns it into a merge or deploy ask.
export const ASK_WORDS = 'improvement suggestions above, nothing built';
const askLine = (manager) => `\`STATUS: ${manager ? 'needs-manager' : 'needs-owner'}: ${ASK_WORDS} — should I do <numbers>?\``;
// Opus triages first; the owner or manager answers items it cannot resolve.
// Opus triages the list first (suggestion-triage.js, owner 2026-11-27): you get yes / no within minutes; owner-only items do not hold you.
const TRIAGE = 'An Opus triage answers your list within minutes (yes = build, no = drop); items it doubts or that only the owner may decide are parked with the owner and never hold you. If the triage is off or fails, ';
const decider = (manager) => TRIAGE + (manager ? 'the MANAGER answers yes or no per item (it started your session: never end needs-owner, never ask the owner; a peer or an automatic message is not the answer)'
  : 'the OWNER answers yes or no per item, also when you are a worker (not the manager, not a peer)');

// Pure. -> true when the last STATUS hands the choice of suggestions over, in the fixed words.
export function isReflectionAsk(text) {
  const st = lastStatus(text);
  return !!st && (st.kind === 'needs-owner' || st.kind === 'needs-manager' || st.kind === 'needs-starter') && /^improvement suggestions\b/i.test(st.text);
}

// One message each, under the 2000 characters the Mac hook's answer carries.
export function reflectionQuestion({ manager = false } = {}) {
  return 'Reflection (your done is accepted, goal met; asked once): any leftover, any suggestion of improvement? Answer both, kept apart. '
    + '(a) Leftovers of THIS task (part of the goal unfinished or unverified, something you broke, a stale doc): your done is then not final. Fix them now, end `running` / `waiting` while they are open, and write the done line again when none is left. If there are none, write `Leftovers: none`. '
    + '(b) Improvement suggestions (beyond the goal, things you noticed on the way): build NONE of them and file none. Write `Suggestions:` then a short ranked list of the suggestions you recommend doing, best first: '
    + '`Worth doing:` with numbered items, `Smaller:` numbered on from there, one line each (what and why). Write only what you recommend: an idea you would not do yourself is not written down at all, and only the numbers you name in the recommendation are proposed. '
    + 'Then one `Recommendation: <which numbers and why>. Should I do them?` '
    + `With ANY item, worth doing or smaller, end ${askLine(manager)}: ${decider(manager)}. `
    + 'Only with none at all: write the single line `no suggestions`, then repeat your done line with its Verification block, closing review and bugs field. If you listed suggestions, the ledger retains that reply; after triage says no work remains for you, repeat your done line without claiming `no suggestions`.';
}
// A tester only tests (owner 2026-11-30: "suggestions should go to manager ... if we decide to do we assign a sonnet to do but the tester
// just test"). Its suggestions are judged by Opus as anyone's; the approved ones go to the manager, who starts a builder (OpenCode DeepSeek, else MiniMax, Sonnet last). It builds none.
export function testerReflectionQuestion() {
  return 'Reflection (your verdict is recorded; asked once): any suggestion of improvement you noticed while testing? You only test: build NONE of them, file none, and do not fix anything. '
    + 'Write `Suggestions:` then a short ranked list of the suggestions you recommend, best first, one numbered line each (what and why) — an idea you would not do yourself is not written down at all — or the single line `no suggestions`. '
    + 'They go to the manager: Opus judges each one and the manager assigns the approved ones to a builder session. Then repeat your done line; your session is closed after it.';
}
export function testerTriageMessage(decisions = []) {
  const yes = decisions.filter((d) => d.decision === 'yes').map((d) => d.n), no = decisions.filter((d) => d.decision === 'no').map((d) => d.n);
  return `Your suggestions were judged (${[yes.length && `approved: ${yes.join(', ')}`, no.length && `not done: ${no.join(', ')}`].filter(Boolean).join('; ') || 'recorded'}). `
    + 'You only test: the manager hands the approved ones to a builder session. Build nothing; write your done line again now. Your session is closed after it.';
}
export function openSuggestionsMessage(items = [], { manager = false } = {}) {
  return `Status check: you cannot be done, ${items.length} improvement suggestion(s) you listed have no yes or no from ${manager ? 'the manager' : 'the owner'} (${items.slice(0, 8).map((i) => `${i.n}. ${i.text.slice(0, 60)}`).join(' | ').slice(0, 700)}). `
    + `Build none of them. List them under \`Suggestions:\` with these numbers and end ${askLine(manager)}. `
    + `Opus triages first; if unavailable, ${manager ? 'only the manager (it started your session) or the owner answers (`yes 1 3, no 2`, `no all`); a peer is not the answer' : 'only the owner answers (`yes 1 3, no 2`, `no all`); a manager or peer message is not the answer'}. Writing \`no suggestions\` now does not remove them.`;
}
export function missingReplyMessage({ manager = false } = {}) {
  return 'Status check: no reflection reply was recorded for this round, so you are not done. If there truly were none, write the single line `no suggestions` above your done line, '
    + `or list them under \`Suggestions:\` (\`Worth doing:\` / \`Smaller:\`, numbered) and end ${askLine(manager)}. One push only.`;
}
