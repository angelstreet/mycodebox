// A stop that only needs the owner because a token is missing must not interrupt (owner 2026-12-04:
// "the needs-you dialogue should not pop up when the session has no token ... it should be silent").
//
// Two cases, both silent:
//   - the ask names a credential the owner alone holds (a GitHub token, a key, a password, a secret):
//     there is nothing to answer on the phone, the session waits for the token.
//   - the session has no tokens left (a usage / quota limit): nothing to answer either, the harness
//     resumes the session itself.
//
// Only the interruption stops: no phone push, no answer popup, no voice reading. The stop stays visible
// on the dashboard (the card is red, the NEEDS YOU strip lists it, the manager still gets the event),
// so the ask is never lost.
//
// Pure: the text in, the answer out. The caller passes the ask itself (the STATUS claim, the stall's
// question or the error line), not the whole closing text.

import { forbiddenTopics, CREDENTIAL_RE } from './stall.js';
import { isLimitText } from './claude-accounts.js';

// The ask names nothing but credentials: every restricted topic of the text is one the owner holds.
// A mixed ask (a deploy and a token) keeps its topics, so it is not silent: only a pure token ask is.
export function credentialAsk(text) {
  const topics = forbiddenTopics(String(text || ''));
  if (!topics.length) return false;
  return topics.every((t) => CREDENTIAL_RE.test(t));
}

// The session has no tokens left: a usage, quota or rate limit. Not a money ask ("add credit" is money,
// the owner decides it).
//
// The Claude forms are read with the harness's own detector (claude-accounts.js isLimitText), not with a
// second list here: it knows the wording Claude Code prints ("Claude usage limit reached", "5-hour limit
// reached", "You've hit your weekly limit", "You're out of extra usage credits") and the harness already
// treats such a stop as automatic (park, another account), never as an owner answer. One list, no drift.
const NO_TOKENS_RE = /\busage limit\b|\b(?:usage|token|api|rate)\s*quota\b|\binsufficient[_ ]?quota\b|\bexceeded (?:your |the )?(?:current |usage )?quota\b|\bquota (?:exceeded|reached)\b|\bquota (?:is |was )?(?:exhausted|used up)\b|\bno tokens? left\b|\bout of tokens\b|\brate[ _-]?limit\b|\bcredit balance is too low\b|\bcredits? (?:are |is )?(?:exhausted|used up)\b/i;
export function noTokensLeft(text) {
  const t = String(text || '');
  return NO_TOKENS_RE.test(t) || isLimitText(t);
}

// The rule: the stop is silent.
export function silentStop(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  return credentialAsk(t) || noTokensLeft(t);
}
