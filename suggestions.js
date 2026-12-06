// Suggestions the owner has not answered (owner, 2026-11-26): "if a user say done i ll archive and miss the fact that he suggest improvements, we should
// not say done until i say yes or no for the improvements". Every suggestion a session lists, in the reflection reply or anywhere else in a hand-over
// turn, is an item here until the OWNER says yes or no to it (for a session the manager started: the MANAGER, owner 2026-11-26, manager-owned.js). While one is open, or the reflection question is not answered, the session is not done:
// the dashboard does not show it as done (public/state.js), no "is done" push goes out, and nothing answers for the owner (manager.js, server.js).
// Items leave only by the owner's answer: a session that drops the list, or writes `no suggestions` later, clears nothing.
// State: <state>/suggestions.json, journal suggestions.jsonl.
import { plainGaps } from './suggestion-plain.js';
import { readFileSync, writeFileSync, renameSync, appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { lastStatus, markCut, CUT_MARK, verificationRowsOf } from './status-honesty.js';
import { aiSenderOf, promptSig } from './public/prompt-sig.js';

const unmark = (s) => String(s || '').replace(/[*`]+/g, '');
const HANDOVER = new Set(['done', 'ok', 'complete', 'completed', 'finished', 'shipped', 'needs-owner', 'needs-manager']);
export const DONE_WORDS = new Set(['done', 'ok', 'complete', 'completed', 'finished', 'shipped']);

const PLAIN_TRIES = 3;   // a text the writer cannot make plain keeps its own words
// every try used and no everyday text: the list says why the technical words show
const unsimplifiedOf = (i) => (!i.plain && i.plainTries >= PLAIN_TRIES ? { unsimplified: true } : {});

// ---- reading a list ----
// A heading that opens a list of suggestions: its own words, or any "... improvements / suggestions ...:" line ("Improvements raised by the audit
// that no worker has taken on:", mcp-server-audit 2026-11-26). A heading about improvements already made is not one.
const HEAD_OWN = /^(?:(?:improvement |further |other |some |my )?suggestions?|suggested (?:improvements?|follow-?ups?|next steps?)|(?:possible |potential |further |optional )?improvements?(?: ideas)?|improvement ideas|ideas|(?:worth doing|smaller)(?:\s+(?:suggestions?|improvements?|ideas|ones|findings))?(?=\s*(?:\(|:|$)))\b[^:.!?]{0,80}(?::\s*(.*))?$/i;
const HEAD_ANY = /^[^.!?:]{0,100}\b(?:improvements?|suggestions?)\b[^.!?:]{0,100}:\s*$/i;
const MADE = /\b(?:shipped|built|made|applied|implemented|merged|delivered|deployed|released|done|fixed|added|release notes?|approved|answered|declined|not decided yet by)\b/i;
const NOT_YET = /\b(?:no (?:worker|one|body)|not (?:yet )?(?:built|done|taken|applied|implemented|made|fixed|started)|none (?:built|done|filed))\b/i;
// an item's text becomes a "Done when" line once approved (goal-check.js roundLineOf), so it is kept far longer than any list row shows it
export const ITEM_MAX = 1500;
export const CLOSE_WHY_MAX = 300;   // the "why" of a closed approved item: longer is refused, never cut
const BULLET = /^\s*(?:[-*•○]|\(?\d{1,2}[.)])\s+(.+)$/;
const NUMBER = /^\s*\(?(\d{1,2})[.)]\s/;
const NOTHING = /^(?:none|nothing|n\/a|-|no suggestions?)\b[.\s]*$/i;
// "Suggestion 1: built and live." and "Suggestion 1 is now live: ..." report on approved items: no list opens there (2026-11-30: a done report's
// lines became five new items; 2026-12-01: the second wording became one). Only an outcome word right after the number counts, so
// "Suggestion 1: fix the flaky test" and "Suggestion 2 is not built yet: ..." are still read. "live" counts only after is / was, as
// "Suggestion 1: live reload ..." is a suggestion.
const REPORTED = /^suggestion\s+\d{1,2}\s*:\s*(?:no (?:second )?(?:fix|build|copy)\b|(?:already |not )?(?:built|fixed|done|merged|deployed|shipped|covered|dropped)\b)|^suggestions?\s+\d{1,2}(?:(?:\s*,|\s+and)\s*\d{1,2})*\s+(?:is|are|was|were|has been|have been)\s+(?:(?:now|already)\s+)?(?:built|fixed|done|merged|deployed|shipped|covered|dropped|live)\b/i;
const END_HEAD = /^\s*(?:recommendation|should i\b|leftovers?\b|verification\b|status:|closing review)/i;

// Pure. `no suggestions` on a line of its own (the only answer that leaves a session done).
export const saysNoSuggestions = (text) => unmark(text).split('\n').some((l) => /^\s*(?:[-•>⏺●]\s*)?(?:\(b\)\s*|suggestions?\s*:\s*)?no suggestions\s*\.?\s*$/i.test(l));

// A pane's closing text can still hold tool calls and their output (a command that printed a list was read as the agent's own, 2026-11-26): only what
// follows the last one is the agent speaking. Same rule as stall.js agentTextStart; a collapsed call shows its mark in the middle of a line.
const TOOL_CALL = /^\s*(?:[⏺●•]\s+)?(?:Bash|Read|Edit|Write|MultiEdit|Update|Grep|Glob|Search|List|Task|Agent|WebFetch|WebSearch|TodoWrite|NotebookEdit|Skill|Monitor|mcp__[\w-]+)\(/;
export function agentWords(text) {
  const lines = String(text || '').split('\n');
  let k = -1;
  lines.forEach((l, i) => { if (TOOL_CALL.test(l) || l.includes('⎿')) k = i; });
  if (k < 0) return lines.join('\n');
  let i = k + 1;
  if (lines[k].includes('⎿')) while (i < lines.length && /^\s{4,}\S/.test(lines[i])) i++;
  return lines.slice(i).join('\n');
}

// Pure. text: a closing text -> [{ num, tier, text }] for every suggestion listed in it.
export function suggestionsIn(text) { return scanList(text).items; }

// The same scan, with the lines the list takes: the closing text without its list is what the triage reads about the session's work (the items
// themselves are already in its prompt).
// Pure. text -> { items: [{ num, tier, text }], lines: string[], list: Set of the line numbers the list takes }.
function scanList(text) {
  const lines = unmark(agentWords(text)).split('\n');
  const out = [], list = new Set();
  let open = null;   // { tier, blank, base }
  const push = (num, t) => { const s = t.replace(/\s+/g, ' ').trim(); if (s && !NOTHING.test(s)) out.push({ num, tier: open.tier, text: s }); };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i], l = raw.trim().replace(/^[#>⏺●]+\s*/, '');
    const bullet = BULLET.exec(raw.replace(/^\s*[⏺●]\s+/, ''));
    if (!bullet) {
      if (REPORTED.test(l)) { open = null; continue; }
      const own = HEAD_OWN.exec(l), any = !own && HEAD_ANY.test(l);
      // a bare word ("Smaller") is a heading only when a list follows it
      if ((own && (l.includes(':') || /^(?:worth doing|smaller)\b/i.test(l))) || any) {
        if (MADE.test(l.split(':')[0]) && !NOT_YET.test(l)) { open = null; continue; }
        open = { tier: /^smaller\b/i.test(l) ? 'smaller' : /^worth/i.test(l) ? 'worth' : null, blank: false };
        list.add(i);
        const rest = own?.[1]?.trim();
        if (rest && !NOTHING.test(rest)) { if (BULLET.test(rest)) push(Number(NUMBER.exec(rest)?.[1]) || null, BULLET.exec(rest)[1]); else if (!/^[\d\s,and-]+\.?$/.test(rest)) push(null, rest); }
        continue;
      }
    }
    if (!open) continue;
    if (END_HEAD.test(l)) { open = null; continue; }
    if (bullet) { push(Number(NUMBER.exec(raw)?.[1]) || null, bullet[1]); open.blank = false; list.add(i); continue; }
    if (!l) { open.blank = true; continue; }
    if (!open.blank && /^\s{2,}\S/.test(raw) && out.length) { const last = out[out.length - 1]; last.text = `${last.text} ${l}`; list.add(i); continue; }   // a wrapped row
    open = null;
  }
  return { items: out.map((x) => ({ ...x, text: markCut(x.text, ITEM_MAX) })), lines, list };   // after the wrapped rows are joined
}

// The closing text without its suggestions list (owner 2026-12-04: an idea the session does not recommend is not even mentioned, and it costs no
// token: it is not in the triage prompt, not in the plain-words rewrite and not in the owner's rows).
// Pure. text -> the text with the list lines gone.
export function contextOf(text) {
  const { lines, list } = scanList(text);
  return lines.filter((_, i) => !list.has(i)).join('\n');
}

// The recommendation the session makes of its own list (owner 2026-12-04: only the suggestions the agent recommends are proposed and shown; an
// idea it does not recommend is not even mentioned). Its `Recommendation:` line names the numbers it stands behind.
// Pure. text -> the numbers the recommendation names ([] when it recommends none), or null when it names none we can read (no line at all,
// or a sentence without numbers): the list then stands, because a mis-read must never lose a suggestion.
export function recommendedIn(text) {
  for (const raw of unmark(agentWords(text)).split('\n')) {
    const l = raw.trim().replace(/^[#>⏺●]+\s*/, '');
    const m = /^recommendation\b\s*:?\s*(.*)$/i.exec(l);
    if (!m) continue;
    const rest = m[1].replace(/^[\s:—–-]+/, '');   // "Recommendation — 1 and 2" reads like "Recommendation: 1 and 2"
    const head = rest.split(/[.?!()—–:]/)[0];   // the numbers it names, before the sentence goes on ("1 and 2. Should I do them?")
    const nums = [...head.matchAll(/\b(\d{1,2})\b/g)].map((x) => Number(x[1]));
    if (!nums.length) return /\b(?:none|nothing)\b/i.test(head) ? [] : null;   // "none" rejects the list; a sentence we cannot read does not
    return [...new Set(nums)];
  }
  return null;
}

// The recommendation is the authority (owner 2026-12-04): a listed item the session does not recommend is never proposed, never shown and never
// asked about. It recommends none ("Recommendation: none"): none of them is an item. It names numbers that are not in the list (a numbering
// mix-up), or names none we can read: the list stands as written, the session's numbering and the ledger's can differ.
// Pure. listed + recommended -> the numbers of the list to keep, or null for all of them.
function recommendedKeep(listed, recommended) {
  if (recommended === null) return null;
  if (!recommended.length) return new Set();
  const named = listed.filter((it) => recommended.includes(it.num)).map((it) => it.num);
  return named.length ? new Set(named) : null;
}

// The answer the session carries in its own closing turn (owner 2026-12-05): the harness asks the reflection only when the session did not
// answer it itself. A list of suggestions it recommends is the answer ('listed'), the single line `no suggestions` is the answer ('none'), and
// a list it recommends none of is no suggestion at all ('none': the ledger keeps none of it either, owner 2026-12-04).
// Pure. text -> 'listed' | 'none' | null.
export function declaredAnswer(text) {
  const words = agentWords(text);
  const listed = suggestionsIn(words);
  if (listed.length) {
    const keep = recommendedKeep(listed, recommendedIn(words));
    const kept = keep ? listed.filter((it) => keep.has(it.num)) : listed;
    return kept.length ? 'listed' : 'none';
  }
  if (saysNoSuggestions(words)) return 'none';
  return null;
}

// ---- reading the owner's answer ----
const YES = new Set(['yes', 'y', 'do', 'build', 'implement', 'go', 'approve', 'approved', 'accept']);
const NO = new Set(['no', 'n', 'skip', 'drop', 'not', 'reject', 'rejected', 'dont', 'never']);
const ALL = new Set(['all', 'everything', 'both']);
const REST = new Set(['rest', 'others', 'other', 'remaining']);
const FILLER = new Set(['and', 'to', 'the', 'only', 'please', 'pls', 'it', 'of', 'item', 'items', 'suggestion', 'suggestions', 'number', 'numbers', 'but', 'for', 'ahead', 'them', 'those', 'these', 'also', 'thanks', 'then', 'a', 'with', 'is', 'ok', 'okay']);
// Pure. text: a message; open: the open item numbers -> { <n>: 'yes' | 'no' } or null when the message is not purely an answer (a new task, a question).
// "yes 1 3, no 2" · "1 yes, 2: no" · "do 1 and 3" · "no 4-5" · "yes all" · "no all" / "none" · "do 1, no to the rest" · "only 1"
// bare: a reply of numbers only ("1", "1 3") reads as "only those" (yes to them, no to the rest). Off by default: a bare "2" is a menu key when the
// closing question offers a numbered menu ("[1 yes / 2 no]"); the caller turns it on only when it does not (bareNumbersOk).
export function answersOf(text, open = [], { bare = false } = {}) {
  const t = String(text || '').trim().toLowerCase().replace(/don['’]t/g, 'dont').replace(/(\d)\s*(?:-|–)\s*(?=\d)/g, '$1..').replace(/(?<!\.)\.(?!\.)/g, ' ');
  if (!t || t.length > 200 || /\?/.test(t) || !open.length) return null;
  const tok = t.split(/[\s,;:=+&/()#]+/).map((x) => x.replace(/!+$/, '')).filter(Boolean);
  if (!tok.length) return null;
  const numberFirst = /^\d/.test(tok[0]);   // "1 yes, 2 no"
  const only = tok.includes('only');   // "only 1": yes to those, no to the others
  const out = {};
  let polarity = only && !tok.some((w) => YES.has(w) || NO.has(w)) ? 'yes' : null, pending = [], restOf = null, all = null, sawNum = false;
  for (const w of tok) {
    const range = /^(\d{1,2})(?:\.\.(\d{1,2}))?$/.exec(w);
    if (range) {
      const a = Number(range[1]), b = Number(range[2] || range[1]);
      if (b < a || b - a > 30) return null;
      for (let n = a; n <= b; n++) { if (!open.includes(n)) return null; sawNum = true; if (numberFirst || !polarity) pending.push(n); else out[n] = polarity; }
    } else if (YES.has(w) || NO.has(w) || w === 'none') {
      const p = YES.has(w) ? 'yes' : 'no';
      if (w === 'none' && !polarity) all = 'no';
      if (pending.length) { for (const n of pending) out[n] = p; pending = []; if (!numberFirst) polarity = p; }
      else if (!(polarity === 'no' && w === 'do')) polarity = p;   // "do not" / "no, do not do 2"
    } else if (ALL.has(w)) all = polarity || 'yes';
    else if (REST.has(w)) restOf = polarity || 'no';
    else if (!FILLER.has(w)) return null;
  }
  if (pending.length && bare && !polarity && !restOf && !all && Object.keys(out).length === 0 && tok.every((w) => /^\d/.test(w))) {
    // "1" to "should I do 1 and 2?": yes to 1, no to the rest (2026-11-26: the session built 1, the ledger kept all three open and the done read as needs-you)
    for (const n of open) out[n] = pending.includes(n) ? 'yes' : 'no';
    return out;
  }
  if (pending.length) return null;   // a number with no yes or no
  if (restOf) { for (const n of open) out[n] ||= restOf; }
  else if (all && !sawNum) { for (const n of open) out[n] = all; }
  else if (!sawNum && polarity && tok.every((w) => YES.has(w) || NO.has(w) || FILLER.has(w))) { for (const n of open) out[n] = polarity; }   // a bare "yes" / "no" answers "should I do them?"
  if (only && sawNum && Object.values(out).includes('yes')) for (const n of open) out[n] ||= 'no';
  return Object.keys(out).length ? out : null;
}

// Pure. text: a message; open: the open item numbers -> the number N when the reply is "do the N" / "do N" / "build N" / "approve N" and N is also how many items are listed
// (at least two): "do the 4" of a list of 4 reads as "all four" to a person and as "item 4 only" to answersOf, so nothing is recorded and the owner is asked back
// (2026-11-26: "do the 4" recorded item 4, the session built all four, three items stayed open and the session read as needing the owner for an hour). Else null.
// bare: a bare "4" counts too (the caller's bareNumbersOk: not a menu key).
export function ambiguousAnswer(text, open = [], { bare = false } = {}) {
  const t = unpasted(text).toLowerCase().replace(/[.!\s]+$/, '');
  if (!bare && /^\d+$/.test(t)) return null;
  const m = /^(?:(?:ok|okay|yes|so|please|pls)[\s,]+)*(?:do|build|approve|implement)\s+(?:the\s+|item\s+|number\s+)?(\d{1,2})$/.exec(t) || /^(\d{1,2})$/.exec(t);   // a bare "4" too
  const n = m ? Number(m[1]) : 0;
  return n >= 2 && open.length === n && open.includes(n) ? n : null;
}

// Pure. question: the session's closing question -> false when it offers a numbered menu ("[1 yes / 2 no]", "(1) ... (2) ...", "1. ..." lines),
// where a bare number is a menu key, not an item number.
export const bareNumbersOk = (question) => !/\[\s*1\b[^\]]*\/|\(1\)|(?:^|\n)\s*1[.)]\s/.test(String(question || ''));

// A prompt that is not a person typing: another session, a hook, a task notification, an attachment marker.
const NOT_TYPED = /^(?:<(?!pasted_content)|another claude session\b|stop hook feedback\b|\[(?:system|request|image|rules-watch)|caveat:|this session is being continued\b)/i;
// Pure. text: a prompt the session received; typed: [{ sig, by }] of everything this server typed into it -> true when a person typed it.
export const isOwnerTyped = (text, typed = []) => {
  const t = unpasted(text), sig = promptSig(t);
  // a short typed line matches only exactly: by prefix, a typed "no" would swallow the owner's "no all"
  return !!t && !NOT_TYPED.test(t) && !typed.some((x) => x.sig === sig) && !aiSenderOf(t, typed.filter((x) => String(x.sig).length >= 8));
};
// Pure. A reporter prompt event: may its text count as the owner's words? Not from a headless run, and Claude Code's own `origin` must be
// the keyboard (composer) or Remote Control (bridge): never sdk, a scheduled trigger, a peer, a task notice or a plugin. An older plugin
// sends neither field and counts as before.
export const fromPerson = (ev) => ev?.headless !== true && (ev?.origin === undefined || ev.origin === 'composer' || ev.origin === 'bridge');
const unpasted = (text) => String(text || '').replace(/<\/?pasted_content\b[^>]*>/g, ' ').trim();
// What this server typed into each session, however short (prompt-senders.js skips lines under 8 characters: a two-letter "no" must count here).
export function createTypedLog({ max = 200 } = {}) {
  const by = new Map();
  return {
    note(session, text) { if (typeof text !== 'string' || !text.trim()) return; const l = by.get(session) || []; l.push({ sig: promptSig(text), by: 'server' }); if (l.length > max) l.splice(0, l.length - max); by.set(session, l); },
    of: (session) => by.get(session) || [],
  };
}

const keyOf = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60);
// The item's first clause (up to ". ", " — ", " - ", " (" or ":"): a list repeated with a note ("... owner — built and merged (int-...)") is the same
// item, not a new one (2026-11-27: two such copies made "yes 1 2 3, no 4" read two ways and nothing was recorded). At least 4 words.
// A line that points at another item instead of suggesting one ("none left except 1", "the same item as 3", "duplicate of 2"): never a new item
// (2026-11-27, coc-daily: three such lines reached the owner as items). -> the item number it points at, or null.
const REF = /\b(?:none (?:left|open|remaining) (?:except|but)|(?:the )?same (?:item )?as|duplicate of|repeat of|a repeat of)\s+(?:item\s+|#)?(\d{1,2})\b/i;
export const refOf = (t) => { const m = REF.exec(String(t || '').replace(/[*`"]+/g, '')); return m ? Number(m[1]) : null; };
// The session says the item is already done ("Built and merged", "already built"): never open, never the owner's. "Not built" is not.
const BUILT = /\b(?:built and merged|built, (?:tested and )?merged|(?:already|now) (?:built|merged|shipped|done)|(?:was|is|got) (?:built|merged|shipped)(?: and merged)?)\b/i;
// "Nothing is built", "until it is built": a negation or a condition earlier in the same clause makes it no report (2026-11-30: a yes was refused).
// A relative word ("work that's already done", "parts which are merged") describes other work, not this item (bug-06847111). In doubt the item stays open.
const BUILT_NEGATED = /\b(?:nothing|not|never|no|none|nor|neither|without|until|unless|before|after|once|when|whether|if|that|which|what|whatever)\b|n['’]t\b/i;
const CLAUSE_END = /[.!?;:,()\n—–]|\s-\s/;
export function saysBuilt(t) {
  const s = String(t || '').replace(/[*`]+/g, '');
  return [...s.matchAll(new RegExp(BUILT.source, 'gi'))].some((m) => !BUILT_NEGATED.test(s.slice(0, m.index).split(CLAUSE_END).pop()));
}
// Two wordings of one item (the session's second list rewords the first): most of the content words are shared.
const words = (t) => new Set(keyOf(String(t)).split(' ').concat(String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(10, 40)).filter((w) => w.length > 3));
// the opening clause, word stems ("judges" / "judged", "refuses" / "refused" are one word)
const stems = (t) => new Set(keyOf(String(t).replace(/[*`"]+/g, '').split(/\.\s|\s[—–-]\s|\s\(|:\s/)[0]).split(' ').filter((w) => w.length > 2).map((w) => w.replace(/(?:es|ed|s|d|ing)$/, '')));
export function sameItem(a, b) {
  const overlap = (A, B) => { let n = 0; for (const w of A) if (B.has(w)) n++; return n; };
  const SA = stems(a), SB = stems(b), s = overlap(SA, SB);
  if (s >= 4 && s / Math.max(SA.size, SB.size) >= 0.75) return true;
  const A = words(a), B = words(b), both = overlap(A, B);
  return both >= 5 && both / Math.min(A.size, B.size) >= 0.6;
}
const headOf = (t) => { const h = keyOf(String(t).split(/\.\s|\s[—–-]\s|\s\(|:\s/)[0]); return h.split(' ').length >= 4 ? h : null; };
const textSig = (t) => createHash('sha1').update(String(t || '').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);
const openOf = (r) => (r?.items || []).filter((i) => !i.answer);
// parked with the owner by the Opus triage (suggestion-triage.js): the session does not wait on them; only the owner answers them later
// An owner-parked item whose proposed answer Opus gave as 'no' is not shown: 'no clear answer' (no verdict line) stays visible.
// (an approval taken back for the owner stays visible whatever the proposed answer: it was a yes, hiding it would revoke it in silence)
const hiddenNo = (i) => !i.reopened && i.proposed === 'no' && !i.unclear && i.why !== 'Opus gave no verdict for this item' && i.why !== 'no verdict';
// The items the owner is still being asked about (owner 2026-12-04): nobody answered them yet, or the triage parked them with the owner.
// The ones Opus judged (yes / no) and the ones parked with the manager are not the owner's, and a hidden parked one is not shown either.
const pendingRec = (r) => (r?.items || []).filter((i) => !i.answer || (i.answer === 'owner' && !hiddenNo(i)));
// the owner rule every parked item is judged under once (suggestion-triage.js SYSTEM, owner 2026-11-30)
const RULE = '2026-11-30';
// when that rule went live: a model's approval before it was made under the old one
const RULE_SINCE = Date.parse('2026-11-30T09:09:33Z');
// RECHECK marks a finished recheck. The first one showed the model a task written from its own approval, so those items are checked once more.
const RECHECK = 2;
const oldRuleYes = (i) => (i.by === 'opus' || i.by === 'fable') && i.recheck !== RECHECK && (i.answeredAt || 0) < RULE_SINCE;
// The session's last done line after an approval (task ledger rows). An approval can have arrived and be built with nobody confirming it.
export const doneSince = (events, session, at) => events.filter((e) => e.kind === 'done' && e.session === session && Date.parse(e.at) > (at || 0)).at(-1) || null;
// A withdrawn approval may have arrived and been acted on: its session reported done since (approved suggestion, 2026-11-30). Worked out at
// each look, as that done can come after the recall. events() is read only when a row needs it. -> the rows, doneSince: true where it did
export function markDone(rows, events) {
  let all;
  const since = (x) => !!x.approvedAt && !!doneSince(all ||= events(), x.session, x.approvedAt);
  return rows.map((row) => ([row, ...(row.also || [])].some(since) ? { ...row, doneSince: true } : row));   // a merged row: any of its sessions
}
// What the manager reads when an approval is withdrawn. done: that session's last done line since the approval, or null
export function recallNotice(session, item, done) {
  const state = done ? 'no delivery confirmed, but it reported done since: check what it built' : 'never delivered';
  return { title: `${session}: do NOT pass on suggestion ${item.n}, its approval is withdrawn: the owner answers it now${done ? ' (it reported done since)' : ''}`,
    body: `Approved by ${item.approvedBy} before the 30 Nov rule, ${state}. Today's rule gives it to the owner: ${item.text}`.slice(0, 300) };
}
const ownerOf = (r) => (r?.items || []).filter((i) => i.answer === 'owner');
// parked with the manager: a purely technical Fable doubt (suggestion-triage.js technicalDoubt, owner / manager 2026-11-29); the manager answers it
const managerOf = (r) => (r?.items || []).filter((i) => i.answer === 'manager');
// approved, not built, not dropped
const unbuiltYes = (i) => i.answer === 'yes' && !i.built && !i.dropped;
// A Mac session has no pane to type into: an approval reaches it only by hand (the manager's SendMessage), so it is undelivered until that is
// confirmed (approved suggestion, 2026-11-30: one was passed to a peer session and held, and nothing showed it never arrived).
const isMacSession = (session) => String(session).startsWith('mac:');
// ----- The claim on an approved item (2026-12-06) -----
// A builder takes the item before it starts, so the sweep cannot hand the same item to a second builder: map2's item 1 was built twice
// (map2-sug4812 and map2-sug9450), because a second triage (a deploy restarted the dashboard between the builder start and the approval)
// started a second builder for the item the first one had taken. One file per item under <state>/suggestion-claims/, created with
// O_EXCL: the first writer wins, even when two dashboard processes overlap. The claim is released when the builder does not start, when
// the item is closed, or when its builder is gone: the item goes back to the backlog and the manager hears of it once more.
const CLAIM_DIR = 'suggestion-claims';
// A builder that just took the item is still starting: its tmux session does not exist yet, so the claim would read as stale and a
// second triage (15 s later, the map2 case) would take the item over. A claim younger than this counts as live whatever the session list says.
export const CLAIM_GRACE_MS = 15 * 60000;
const claimPath = (stateDir, session, n) => join(stateDir, CLAIM_DIR,
  `${String(session).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40)}__${n}__${createHash('sha1').update(`${session}:${n}`).digest('hex').slice(0, 8)}.json`);
// The claim of an item: { by, at, ms } or null (no claim).
export function claimOf(stateDir, session, n) {
  try { const e = JSON.parse(readFileSync(claimPath(stateDir, session, n), 'utf8')); return e?.by ? { by: String(e.by), at: e.at, ms: Number(e.ms) } : null; } catch { return null; }
}
// Is the claim still held? live: the sessions that run (a Set of names, or a predicate) or null (unknown: every claim counts as live).
// A claim younger than the grace counts as live: its builder is still starting (its tmux session does not exist yet).
export function claimAlive(claim, live, now = Date.now) {
  if (!claim) return false;
  const runs = (name) => !live ? true : typeof live === 'function' ? !!live(name) : typeof live.has === 'function' ? live.has(name) : true;
  if (!runs(claim.by)) {
    const ms = Number.isFinite(Number(claim.ms)) ? Number(claim.ms) : Date.parse(claim.at || '');
    return Number.isFinite(ms) && now() - ms < CLAIM_GRACE_MS;
  }
  return true;
}
// Take an item for a builder. -> { ok: true, claim } | { ok: false, by } (somebody else holds it).
// live: the sessions that run (a Set): a claim whose builder is gone is stale and may be taken over. Without it every claim counts as live.
export function claimItem(stateDir, session, n, { by, live = null, now = Date.now } = {}) {
  const held = claimOf(stateDir, session, n);
  if (held && held.by !== by && claimAlive(held, live, now)) return { ok: false, by: held.by, at: held.at };
  const ms = now();
  const claim = { session, n, by: String(by || ''), at: new Date(ms).toISOString(), ms };
  try { mkdirSync(join(stateDir, CLAIM_DIR), { recursive: true }); writeFileSync(claimPath(stateDir, session, n), JSON.stringify(claim), { flag: 'wx' }); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const again = claimOf(stateDir, session, n);   // somebody wrote it between the two reads
    if (again && again.by !== by && claimAlive(again, live, now)) return { ok: false, by: again.by, at: again.at };
    try { writeFileSync(claimPath(stateDir, session, n), JSON.stringify(claim)); } catch { /* the claim stays as it is */ }
  }
  return { ok: true, claim };
}
// The claim is off: the builder did not start, or the item is closed.
export function releaseItem(stateDir, session, n) { try { rmSync(claimPath(stateDir, session, n), { force: true }); } catch { /* already gone */ } }
// the Done-when line an approved item gets in its round (goal-check.js approvedRound)
// one line: a line break in an item's text cut a three-item list to one (2026-11-30)
export const roundLineOf = (i) => `suggestion ${i.n} - ${String(i.text || '').replace(/\s+/g, ' ').replace(/:/g, ' -')}`;
const bare = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Pure. The evidence that approved work is done: the item was a line of the accepted done's goal (parts) and that line's Verification row passes.
// -> Map item n -> line number. An accepted done alone says nothing: app-269-mac item 8, approved mid-round and never a line, was marked built (2026-11-29).
export function provenItems(text, parts = [], items = []) {
  const passed = new Set((verificationRowsOf(text) || []).filter((r) => r.verdict === 'pass').map((r) => r.n));
  const out = new Map();
  parts.forEach((p, k) => {
    const label = bare(p).slice(0, 60);   // the stored label is cut at 120 characters
    const i = label.startsWith('suggestion') && passed.has(k + 1) && items.find((x) => p.startsWith(`suggestion ${x.n} - `) && bare(roundLineOf(x)).startsWith(label));
    if (i) out.set(i.n, k + 1);
  });
  return out;
}

// ---- the record ----
// <state>/suggestions.json { since, s: { "<session>": { asked?: { at, sig }, clear?: { at, how }, items: [{ n, tier, text, at, answer?, by?, answeredAt?, via? }], missing? } } }
// active(): false when the reflection is switched off (nothing is held "not asked yet"; open items still are).
export function createSuggestions({ stateDir, now = Date.now, active = () => true, onResolved = () => {}, log = console } = {}) {
  const file = join(stateDir, 'suggestions.json');
  const journal = join(stateDir, 'suggestions.jsonl');
  let st;
  try { st = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') log.error?.('[suggestions] read', e.message); st = null; }
  const fresh = !st;
  st ||= {};
  st.s ||= {};
  st.since ||= now();   // a done turn from before the rule is not held
  // once: an item exactly as long as the old 300 limit was cut there and does not say so; its lost words are gone, so it is marked
  if (!st.cutMarked) {
    for (const i of [...Object.values(st.s).flatMap((r) => r.items || []), ...(st.backlog || [])]) if (i.text?.length === 300) i.text += CUT_MARK;
    st.cutMarked = now();   // written with the next save; until then the same pass runs again on the same unmarked file
  }
  function save() {
    try { mkdirSync(stateDir, { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(st)); renameSync(`${file}.tmp`, file); }
    catch (e) { log.error?.('[suggestions] save', e.message); }
    tellPlainWanted();
  }
  // Every way a row joins the owner's list ends in save(), so that is where a new one that needs everyday words is noticed. A row already
  // known (also one whose try failed) is not told again: setPlain() cannot start another model call.
  let plainListener = null, plainKnown = new Set();
  const plainKeys = () => toPlain().flatMap(({ session, items }) => items.map((i) => ({ session, key: JSON.stringify([session, i.n, i.text]) })));
  function tellPlainWanted() {
    if (!plainListener) return;
    try {
      const rows = plainKeys(), fresh = rows.filter((r) => !plainKnown.has(r.key));
      plainKnown = new Set(rows.map((r) => r.key));
      if (fresh.length) plainListener([...new Set(fresh.map((r) => r.session))]);
    } catch (e) { log.error?.('[suggestions] plain listener', e.message); }
  }
  // fn(sessions): called with the sessions that have a new such row; rows already there are left to the start run and the sweep
  function onPlainWanted(fn) { plainKnown = new Set(plainKeys().map((r) => r.key)); plainListener = fn; }
  if (fresh) save();
  // once: the one record this session's own "Nothing is built" marked built, which refused the manager's yes. Only it: others are reported, not changed.
  {
    const r = st.s['owner-yes-mycodebox-20261130'];
    const i = r?.items?.find((x) => x.n === 1 && x.answer === 'built' && x.via === 'listed' && x.text?.includes('Nothing is built into the live records'));
    if (i) {
      Object.assign(i, { answer: 'yes', by: 'manager', via: 'correction', why: 'recorded as built from the words "Nothing is built"; the manager said yes' });
      delete i.built;
      delete r.clear;
      save();
    }
  }
  // once: bar-alert's item 1 stayed recorded as built from "even if no new design is built". It was never answered: it is open again.
  {
    const r = st.s['bar-alert'];
    const i = r?.items?.find((x) => x.n === 1 && x.answer === 'built' && x.via === 'listed' && x.text?.includes('would help even if no new design is built'));
    if (i) {
      for (const k of ['answer', 'by', 'via', 'built', 'answeredAt']) delete i[k];
      delete r.clear;
      save();
    }
  }
  // once: tester-0bcef1fce7's item 1 stayed recorded as built from "work that's already done" (bug-06847111). It was never answered: it is open again.
  {
    const r = st.s['tester-0bcef1fce7'];
    const i = r?.items?.find((x) => x.n === 1 && x.answer === 'built' && x.via === 'listed' && x.text?.includes("answer about work that's already done"));
    if (i) {
      for (const k of ['answer', 'by', 'via', 'built', 'answeredAt']) delete i[k];
      delete r.clear;
      save();
    }
  }
  // once: tester-c1efc8aa2b's item 1 was recorded built by the same misread ("has reported done since the approval", bug-06847111). It is the same
  // idea as tester-0bcef1fce7 item 1, reopened above: recorded as its duplicate, so one build, never two.
  {
    const r = st.s['tester-c1efc8aa2b'];
    const i = r?.items?.find((x) => x.n === 1 && x.answer === 'built' && x.via === 'listed' && x.text?.includes('has reported done since the approval'));
    if (i) {
      for (const k of ['built']) delete i[k];
      Object.assign(i, { answer: 'duplicate', by: 'session', via: 'reconcile', answeredAt: now(), why: 'the same item as tester-0bcef1fce7 item 1 (reopened, bug-06847111); not built' });
      if (r.clear?.how === 'built') delete r.clear;
      save();
    }
  }
  // once: close reasons the old code cut at 300 (bug-761c92fc) are put back from the journal, which kept them whole. Only a stored 300 with a
  // longer journal text that starts with it changes: a whole reason of exactly 300 stays.
  if (!st.cutWhys) {
    const cut = [...Object.entries(st.s).flatMap(([session, r]) => (r.items || []).map((i) => [session, i])), ...(st.backlog || []).map((i) => [i.session, i])]
      .filter(([, i]) => i.closeWhy?.length === 300);
    let rows = [], restored = 0;
    if (cut.length) try { rows = readFileSync(journal, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch {}
    for (const [session, i] of cut) {
      const full = rows.findLast((e) => e.session === session && e.n === i.n && e.closed && String(e.why).length > 300 && String(e.why).startsWith(i.closeWhy))?.why;
      if (full) { i.closeWhy = full; restored++; }
    }
    st.cutWhys = now();   // written with the next save; until then the same pass finds the same file
    if (restored) { save(); log.log?.(`[suggestions] restored ${restored} close reason(s) cut at 300`); }
  }
  // Items recorded before the reference / built rules (2026-11-27): a line pointing at an earlier item is a duplicate, an item the session reported
  // built (itself, or a later line naming it) is built. Only open or owner-parked items change; idempotent, run at start. -> number of items changed
  function reconcile() {
    let changed = 0;
    for (const [name, r] of Object.entries(st.s)) {
      const items = r.items || [];
      const set = (i, answer, why) => { Object.assign(i, { answer, by: 'session', via: 'reconcile', ...(answer === 'built' ? { built: true } : {}), answeredAt: now(), why }); changed++; note({ session: name, reconciled: i.n, answer }); };
      const openish = (i) => !i.answer || i.answer === 'owner' || i.answer === 'manager';
      items.forEach((it, k) => {
        const earlier = items.slice(0, k);
        const ref = refOf(it.text);
        const target = (ref != null && earlier.find((i) => i.n === (r.shown?.[ref] ?? ref) || i.n === ref)) || earlier.find((i) => sameItem(i.text, it.text));
        if (target && saysBuilt(it.text) && openish(target)) set(target, 'built', `reported built by item ${it.n}`);
        if (!openish(it)) return;
        if (saysBuilt(it.text)) set(it, 'built', 'the session reported it built');
        else if (target || ref != null) set(it, 'duplicate', `the same item as ${target ? target.n : ref}`);
      });
      // after the built / duplicate pass: parked with the owner but Opus proposed 'no' (owner 2026-11-27: "i dont want to see the ones Opus said no"): answered no, the record stays
      for (const it of items) if (it.answer === 'owner' && hiddenNo(it)) { Object.assign(it, { answer: 'no', by: 'opus', via: 'hide-no', answeredAt: now() }); changed++; note({ session: name, reconciled: it.n, answer: 'no', via: 'hide-no' }); }
      if (changed && !items.some((i) => !i.answer) && !r.clear && r.asked && !items.some(unbuiltYes)) r.clear = { at: now(), how: 'reconciled' };
    }
    if (changed) save();
    return changed;
  }
  const note = (e) => { try { appendFileSync(journal, JSON.stringify({ at: new Date(now()).toISOString(), ...e }) + '\n'); } catch {} };
  const rec = (name) => (Object.hasOwn(st.s, name) ? st.s[name] : null);
  const ensure = (name) => rec(name) || (st.s[name] = { items: [] });
  // The claim of an item (2026-12-06): a builder takes it before it starts, so the sweep hands it to nobody else.
  const claimOfItem = (session, n) => claimOf(stateDir, session, n);
  const takeClaim = (session, n, opts = {}) => claimItem(stateDir, session, n, { ...opts, now });
  const dropClaim = (session, n) => releaseItem(stateDir, session, n);
  const resolved = (name, how, info) => { try { onResolved(name, how, info); } catch (e) { log.error?.('[suggestions] resolved', e.message); } };
  const seen = new Map();   // session -> sig of the last text read (the poll reads the same turn over and over)
  try { const n = reconcile(); if (n) log.log?.(`[suggestions] reconciled ${n} item(s): references and reported-built items`); } catch (e) { log.error?.('[suggestions] reconcile', e.message); }

  // The duplicate-work check's matches (dup-approved.js): item n of `name` looks like item m of another session, approved at `since`.
  function linkSame(name, matches) {
    let added = false;
    for (const { n, session, m, since } of matches || []) {
      const i = rec(name)?.items.find((x) => x.n === n);
      if (!i || i.sameAs?.some((s) => s.session === session && s.n === m)) continue;
      (i.sameAs ||= []).push({ session, n: m, since });
      added = true;
    }
    if (added) save();
  }
  // A turn the session ended. text: its closing text; at: when it ended. -> { added: [items] }
  function observe(name, text, { at = null } = {}) {
    const ls = lastStatus(text);
    if (!ls || !HANDOVER.has(ls.kind) || (at && at < st.since)) return { added: [] };
    const sig = textSig(text);
    // later: this turn ended after the question was asked (a reply may repeat the asked text word for word)
    const q = rec(name)?.asked, later = q && at ? at > q.at : null;
    // fresh: this turn answers the question. It ended after the ask, or it is a different text than the asked one: a reply written before
    // the ask reached the pane still counts (the harness asked a question the session had already answered, owner 2026-12-05).
    const fresh = (asked) => sig !== asked.sig || later === true;
    const key = `${sig}:${later}`;
    if (seen.get(name) === key) return { added: [] };
    seen.set(name, key);
    const listed = suggestionsIn(text);
    const keep = recommendedKeep(listed, recommendedIn(text));   // the list numbers to keep; null: the whole list stands
    const prev = rec(name);
    const known = new Map((prev?.items || []).map((i) => [keyOf(i.text), i.n]));
    const heads = new Map((prev?.items || []).map((i) => [headOf(i.text), i.n]).filter(([h]) => h));
    const added = [], shown = {};
    let marked = false;
    // the session says an item is done: it leaves the open list and the owner's list (it was never theirs to answer)
    const markBuilt = (n) => {
      const i = rec(name)?.items.find((x) => x.n === n);
      if (!i || (i.answer && i.answer !== 'owner' && i.answer !== 'manager')) return;
      Object.assign(i, { answer: 'built', by: 'session', via: 'listed', built: true, answeredAt: now() });
      note({ session: name, built: n }); marked = true;
    };
    for (const it of listed) {
      const k = keyOf(it.text), ref = refOf(it.text);
      const items = rec(name)?.items || [];
      const refN = ref == null ? null : (shown[ref] ?? rec(name)?.shown?.[ref] ?? ref);   // "the same item as 3": 3 of this list first
      const same = (known.has(k) ? known.get(k) : headOf(it.text) && heads.get(headOf(it.text)))
        || (refN != null && items.some((i) => i.n === refN) ? refN : null)
        || items.find((i) => sameItem(i.text, it.text))?.n;
      if (same) { if (it.num) shown[it.num] = same; if (saysBuilt(it.text)) markBuilt(same); continue; }
      if (ref != null) continue;   // points at an item this ledger does not hold: not a suggestion either
      // the session does not recommend it: never proposed, never shown, never asked about (owner 2026-12-04)
      if (keep && !keep.has(it.num)) continue;
      const r = ensure(name), used = new Set(r.items.map((i) => i.n));
      let n = it.num && !used.has(it.num) ? it.num : 1;
      while (used.has(n)) n++;
      known.set(k, n);
      if (it.num) shown[it.num] = n;
      const item = { n, tier: it.tier, text: it.text, at: now() };
      r.items.push(item);
      if (saysBuilt(it.text)) { Object.assign(item, { answer: 'built', by: 'session', via: 'listed', built: true, answeredAt: now() }); marked = true; continue; }   // reported done, not suggested
      added.push(item);
      delete r.clear;
    }
    // the turn the items came from, for the Opus triage (suggestion-triage.js): what the session did and why it suggests them
    if (added.length) rec(name).context = contextOf(text).replace(/\n{3,}/g, '\n\n').trim().slice(-2000);
    // the numbers the session showed in its latest list -> item numbers: a second round's "1. 2." are items 5 and 6 here (2026-11-26: "do 1 and 2" recorded nothing)
    if (Object.keys(shown).length) { const r = ensure(name); if (JSON.stringify(r.shown) !== JSON.stringify(shown)) { r.shown = shown; if (!added.length) save(); } }
    const r = rec(name);
    if (r?.asked && listed.length && fresh(r.asked) && !r.replied) { r.replied = { at: now(), how: 'listed' }; save(); }
    // the last open items were reported built: nothing is left to answer
    if (marked && r && !added.length && !openOf(r).length && !r.clear && !r.items.some(unbuiltYes)) {
      r.clear = { at: now(), how: 'built' }; save(); resolved(name, 'built', { done: DONE_WORDS.has(ls.kind) });
    } else if (marked && !added.length) save();
    if (added.length) delete r.closeTold;   // a new list: not ready to close again until it is answered
    if (added.length) { note({ session: name, listed: added.map((i) => ({ n: i.n, tier: i.tier, text: i.text.slice(0, 120) })), status: ls.kind }); save(); return { added }; }
    // The answer: `no suggestions`, written in the session's own closing turn (owner 2026-12-05; optional and unasked since
    // 2026-12-06, approved suggestion 3). There is no question to answer first, so a record is created for it when none exists yet:
    // the session is done and nothing waits for a question the harness will never ask.
    if (!r?.clear && !listed.length && !openOf(r).length && DONE_WORDS.has(ls.kind) && saysNoSuggestions(text)) {
      const rec0 = ensure(name);
      rec0.clear = { at: now(), how: 'none' }; note({ session: name, reply: 'none', status: ls.kind }); save(); resolved(name, 'none', { done: true });
    }
    return { added };
  }
  // The approved items the done proves: a proven one is built, one it does not prove is `missed` (it stays open and goes to the backlog,
  // where the manager hears of it once). The record of the session.
  const proveItems = (name, text, parts, doneAt) => {
    const r = ensure(name);
    const waiting = r.items.filter(unbuiltYes), proven = provenItems(text, parts, waiting), missed = [];
    for (const i of waiting) {
      if (proven.has(i.n)) { Object.assign(i, { built: true, proof: { at: now(), line: proven.get(i.n), done: textSig(text) } }); delete i.missed; }
      else if (!(doneAt && i.answeredAt > doneAt)) { i.missed ||= now(); missed.push(i.n); }
    }
    if (missed.length) note({ session: name, missed, why: 'the accepted done has no passing Verification row for them' });
    return r;
  };
  // An accepted done proves the approved items it carries (approved suggestion 3, 2026-12-06): the proof is not tied to a reflection
  // question, so it runs on every accepted done. A proven item becomes built; one approved before that done and not proven by it is
  // `missed`: it stays open and goes to the backlog, where the manager hears of it once.
  function proved(name, text, { parts = [], doneAt = null } = {}) {
    const r = rec(name);
    if (!parts.length || !r?.items?.some(unbuiltYes)) return null;
    const out = proveItems(name, text, parts, doneAt);
    save();
    return out;
  }
  // The harness sent (or relayed) the reflection question after an accepted done; sig: the text of that done turn.
  // Only a proven item becomes built (provenItems). One approved before that done and not proven by it is `missed`: it stays open and
  // goes to the backlog, where the manager hears of it once.
  function asked(name, text, { parts = [], doneAt = null } = {}) {
    const r = proveItems(name, text, parts, doneAt);
    r.asked = { at: now(), sig: textSig(text) };
    delete r.replied;
    delete r.clear;
    seen.delete(name);
    note({ session: name, asked: true }); save();
  }
  // The session answered the reflection in its own closing turn (owner 2026-12-05): the harness asks no question and the round is settled.
  // The same bookkeeping as asked(), but the answer stays: asked() wipes it, and the answer is the whole point here.
  // kind: 'none' (no suggestions) or 'listed' (suggestions it recommends: they are items of their own).
  function declared(name, text, { parts = [], doneAt = null, kind = 'none' } = {}) {
    const r = proveItems(name, text, parts, doneAt);
    r.asked = { at: now(), sig: textSig(text) };
    if (kind === 'none') r.clear = { at: now(), how: 'declared' };
    else r.replied = { at: now(), how: 'declared' };
    delete r.missing;
    seen.delete(name);
    note({ session: name, declared: kind }); save();
    const ls = lastStatus(text);
    if (kind === 'none' && !openOf(r).length) resolved(name, 'none', { done: DONE_WORDS.has(ls?.kind) });
    return { kind };
  }
  // The yes / no. answers: { n: 'yes'|'no' }; by: 'owner', or 'manager' for a session the manager started. Callers are the only judges of who is who.
  // -> { answered: [items], open: n, approved: [items] }
  function answer(name, answers, { via = 'dashboard', by = 'owner' } = {}) {
    const r = rec(name);
    const answered = [];
    for (const i of [...openOf(r), ...(by === 'owner' ? [...ownerOf(r), ...managerOf(r)] : by === 'manager' ? managerOf(r) : [])]) {
      const a = answers?.[i.n];
      if (a !== 'yes' && a !== 'no') continue;
      Object.assign(i, { answer: a, by, via, answeredAt: now() });
      // via 'mac': typed in the Mac session itself (its Stop hook's last prompt), so it has the answer
      if (a === 'yes' && via === 'mac' && isMacSession(name)) i.delivered = { at: now(), by, how: 'typed in the session' };
      answered.push(i);
    }
    if (!answered.length) return { answered, open: openOf(r).length, approved: [] };
    note({ session: name, answered: answered.map((i) => ({ n: i.n, answer: i.answer })), by, via });
    // a new yes starts its work at once, together with the approved items not finished yet (so none drops out of the Done-when list)
    const unbuilt = r.items.filter(unbuiltYes);
    const approved = answered.some((i) => i.answer === 'yes') ? unbuilt : [];
    if (!openOf(r).length) { if (unbuilt.length) delete r.clear; else r.clear = { at: now(), how: 'answered' }; }
    save();
    if (r.clear) resolved(name, 'answered', { done: true });
    return { answered, open: openOf(r).length, approved };
  }
  // The Opus triage's verdicts (suggestion-triage.js, owner 2026-11-27): yes / no recorded as Opus's, 'owner' parks the item with the owner
  // (the session does not wait on it, it is never asked again). decisions: [{ n, decision, proposed, why, floor? }] -> as answer()
  function triaged(name, decisions = [], { delegated = false } = {}) {
    const r = rec(name);
    const open = new Map(openOf(r).map((i) => [i.n, i]));
    const answered = [];
    for (const d of decisions) {
      const i = open.get(d.n);
      if (!i || !['yes', 'no', 'owner', 'manager'].includes(d.decision)) continue;
      const parked = d.decision === 'owner' || d.decision === 'manager';
      Object.assign(i, { answer: d.decision, by: d.fable && !parked ? 'fable' : d.decision === 'manager' ? 'fable' : 'opus', via: 'triage', answeredAt: now(), ...(d.fable ? { fable: d.fable } : {}), ...(d.who ? { who: d.who } : {}), ...(parked ? { proposed: d.proposed, why: d.why, ...(d.unclear ? { unclear: true } : {}), ...(d.floor ? { floor: d.floor } : {}), ...(d.ownerKind ? { ownerKind: d.ownerKind, rule: RULE } : {}) } : { why: d.why }) });
      answered.push(i);
    }
    if (!answered.length) return { answered, open: openOf(r).length, approved: [] };
    note({ session: name, answered: answered.map((i) => ({ n: i.n, answer: i.answer })), by: 'opus', via: 'triage' });
    const unbuilt = r.items.filter(unbuiltYes);
    const approved = answered.some((i) => i.answer === 'yes') ? unbuilt : [];
    if (!openOf(r).length) { if (unbuilt.length && !delegated) delete r.clear; else r.clear = { at: now(), how: delegated ? 'delegated' : 'triaged' }; }
    save();
    if (r.clear) resolved(name, 'triaged', { done: true });
    return { answered, open: openOf(r).length, approved };
  }
  // Items parked with the owner before the Fable step (2026-11-29): Fable's YES / NO answers them; a doubt is marked so it is asked once only.
  // decisions: [{ n, decision: 'yes'|'no'|'owner', why, fable }] -> { answered: [items] } (only items still parked, never a floor item)
  function reconsidered(name, decisions = []) {
    const r = rec(name);
    const parked = new Map(ownerOf(r).filter((i) => !i.floor).map((i) => [i.n, i]));
    const answered = [], toManager = [];
    for (const d of decisions) {
      const i = parked.get(d.n);
      if (!i) continue;
      if (d.decision === 'yes' || d.decision === 'no') { Object.assign(i, { answer: d.decision, by: 'fable', via: 'second-opinion', answeredAt: now(), fable: d.decision, opusWhy: i.why, why: d.why || i.why }); answered.push(i); }
      else if (d.decision === 'manager') { Object.assign(i, { answer: 'manager', by: 'fable', via: 'second-opinion', answeredAt: now(), fable: 'doubt', who: 'manager', proposed: d.proposed || i.proposed, opusWhy: i.why, why: d.why || i.why }); toManager.push(i); }
      else { i.fable = d.fable || 'doubt'; if (i.fable === 'doubt') i.who = d.who || 'owner'; }   // read once: an untagged doubt stays the owner's, never asked again
    }
    note({ session: name, reconsidered: decisions.map((d) => `${d.n}:${d.decision}`), by: 'fable' });
    save();
    return { answered, toManager };
  }
  // Owner rule 2026-11-30 (suggestion-triage.js SYSTEM): the items parked with the owner or the manager before it are judged once more.
  // decisions: [{ n, decision: 'yes'|'no'|'owner', ownerKind?, why }] -> { answered: [items] }; an item kept for the owner is marked, never judged again
  function rejudged(name, decisions = []) {
    const r = rec(name);
    const parked = new Map([...ownerOf(r), ...managerOf(r)].filter((i) => i.rule !== RULE).map((i) => [i.n, i]));
    const answered = [];
    for (const d of decisions) {
      const i = parked.get(d.n);
      if (!i) continue;
      if (d.decision === 'yes' || d.decision === 'no') { Object.assign(i, { answer: d.decision, by: d.fable === 'yes' || d.fable === 'no' ? 'fable' : 'opus', via: 'rejudge', answeredAt: now(), rule: RULE, earlierWhy: i.why, why: d.why || i.why }); answered.push(i); }
      else Object.assign(i, { answer: 'owner', rule: RULE, ownerKind: d.ownerKind || 'floor', proposed: d.proposed || i.proposed, why: d.why || i.why, ...(d.floor ? { floor: d.floor } : {}) });
    }
    note({ session: name, rejudged: decisions.map((d) => `${d.n}:${d.decision}`), rule: RULE });
    save();
    return { answered };
  }
  const toRejudge = () => Object.entries(st.s).map(([session, r]) => ({ session, items: [...ownerOf(r), ...managerOf(r)].filter((i) => i.rule !== RULE && !hiddenNo(i)).map((i) => ({ n: i.n, text: i.text, tier: i.tier })) })).filter((x) => x.items.length);
  // The owner's items with no everyday-words text yet, or a saved one the word check now refuses (it got stricter), each tried at most
  // PLAIN_TRIES times (suggestion-plain.js): [{ session, items: [{ n, text }] }]
  // Both groups of the owner's list: parked with the owner, and approved for a Mac session with no delivery confirmed (also one whose session is gone).
  const wantsPlain = (i) => (!i.plain || !!plainGaps(i.plain)) && (i.plainTries || 0) < PLAIN_TRIES;
  function toPlain() {
    const rows = Object.entries(st.s).flatMap(([session, r]) => ownerOf(r).filter((i) => !hiddenNo(i)).map((i) => ({ session, i })))
      .concat(waiting()).filter(({ i }) => wantsPlain(i));
    const out = new Map();
    for (const { session, i } of rows) {
      const list = out.get(session) || out.set(session, []).get(session);
      if (!list.some((x) => x.n === i.n)) list.push({ n: i.n, text: i.text });   // a number can repeat in the backlog of a reused name: the next pass takes it
    }
    return [...out].map(([session, items]) => ({ session, items }));
  }
  // texts: { n: text that passed the word check }; an item asked about and given none counts one try (until then its own words show)
  function setPlain(session, asked, texts = {}) {
    const shown = [...ownerOf(rec(session)), ...waiting().filter((w) => w.session === session).map((w) => w.i)];
    for (const n of asked) {
      const i = shown.find((x) => x.n === n && wantsPlain(x));
      if (!i) continue;
      // a saved text now refused stays on the row while tries remain (closer to everyday words than the original), then goes
      if (texts[i.n]) { i.plain = texts[i.n]; delete i.plainTries; continue; }
      i.plainTries = (i.plainTries || 0) + 1;
      if (i.plainTries >= PLAIN_TRIES) delete i.plain;
    }
    note({ session, plain: Object.keys(texts).map(Number), asked });
    save();
  }
  // the parked items Fable has not read yet (no floor), and its doubts read before the "for manager" tag (2026-11-29, read once more): [{ session, items }]
  const toReconsider = () => Object.entries(st.s).map(([session, r]) => ({ session, items: ownerOf(r).filter((i) => !i.floor && (!i.fable || (i.fable === 'doubt' && !i.who))) })).filter((x) => x.items.length);
  // A message that reached the session and was typed by the owner: records it when it reads as an answer. -> answer() result or null
  // opts.question: the session's closing question; bare numbers count as an answer only when it is not a numbered menu
  // The numbers can be the item numbers (the dashboard lists those) or the ones the session showed in its latest list: a reply that reads only one way
  // takes that one; one that reads both ways, differently, records nothing and comes back as { numbering: { items, shown } } so the owner is asked.
  function ownerMessage(name, text, opts = {}) {
    const r = rec(name), t = unpasted(text), bare = bareNumbersOk(opts.question);
    // a parked item is never asked again, so a plain "yes" typed later answers some other question: it takes numbers, "all" or "none"
    // (2026-11-29: a "yes" to one file deletion was recorded as the owner's yes to four parked items)
    const names = /\d|\b(all|everything|none)\b/i.test(t);
    const open = [...openOf(r), ...((opts.by || 'owner') === 'owner' && names ? ownerOf(r) : [])].map((i) => i.n);
    // a reply that also names items already closed ("yes 1 2 3, no 4" when 1-3 were reported built) answers the open ones; the closed are ignored
    const onlyOpen = (m) => { if (!m) return null; const o = Object.fromEntries(Object.entries(m).filter(([n]) => open.includes(Number(n)))); return Object.keys(o).length ? o : null; };
    const a = answersOf(t, open, { bare });
    const map = r?.shown || {}, back = Object.fromEntries(Object.entries(map).map(([k, v]) => [v, Number(k)]));
    const shownOpen = open.filter((n) => back[n] != null).map((n) => back[n]);
    const sa = shownOpen.length ? answersOf(t, shownOpen, { bare }) : null;
    const b = sa && Object.fromEntries(Object.entries(sa).map(([k, v]) => [map[k], v]));
    const same = (x, y) => JSON.stringify(Object.entries(x).sort()) === JSON.stringify(Object.entries(y).sort());
    if (a && b && !same(a, b) && /\d/.test(t)) return { answered: [], open: open.length, approved: [], numbering: { items: a, shown: b } };
    const pick = a || b || onlyOpen(answersOf(t, (r?.items || []).map((i) => i.n), { bare }));   // last: a reply that also names closed items
    return pick ? answer(name, pick, opts) : null;
  }
  // -> null (nothing holds it) | { state: 'open', open: n, items } | { state: 'parked', open: 0, items } | { state: 'pending' } for a session whose latest turn is `text`
  function hold(name, text, { at = null } = {}) {
    const r = rec(name), open = openOf(r);
    if (open.length) return { state: 'open', open: open.length, items: open.map((i) => ({ n: i.n, tier: i.tier, text: i.text })) };
    const ls = lastStatus(text);
    // The offer is still the owner's: the items the triage parked with the owner wait for their yes / no (owner 2026-12-04).
    // The items travel with the offer, so the owner reads them where the offer is shown, not above in the closing text.
    const parked = pendingRec(r).filter((i) => i.answer === 'owner');
    if (parked.length && active() && ls && !r?.clear && !(at && at < st.since) && /^improvement suggestions\b/i.test(ls.text || '')) return { state: 'parked', open: 0, items: parked.map((i) => ({ n: i.n, tier: i.tier, text: i.text })) };
    if (!active() || !ls || !DONE_WORDS.has(ls.kind) || r?.clear || (at && at < st.since)) return null;
    // no 'pending' hold any more (approved suggestion 3, 2026-12-06): there is no reflection question coming, so a plain done is done.
    return null;
  }
  // true once items were listed and none waits for its first answer (a parked one is the Suggestions tile's, not a needs-you stop)
  const allAnswered = (name) => { const r = rec(name); return !!r?.items?.length && !openOf(r).length; };
  // a new round of work (approved suggestions): its done is asked again
  // lines: the item numbers that are Done-when lines of the new round: no longer missed
  function newRound(name, lines = []) { const r = rec(name); if (r) { for (const i of r.items || []) if (lines.includes(i.n)) { delete i.missed; delete i.backlogTold; } delete r.clear; delete r.asked; delete r.replied; delete r.missing; delete r.closeTold; seen.delete(name); save(); } }
  // true once per round: the done was accepted (the question was asked) and nothing is left to answer or build -> the session is really done
  function claimReadyToClose(name) { const r = rec(name); if (!r?.asked || !r.clear || r.closeTold) return false; r.closeTold = now(); save(); return true; }
  // a new session took the name: its predecessor's record is journalled and dropped
  // the approved work it never built moves to the backlog (owner 2026-11-29: approved items were lost with their session)
  function drop(name) {
    const r = rec(name); seen.delete(name); if (!r) return;
    const unbuilt = (r.items || []).filter(unbuiltYes);
    note({ session: name, dropped: true, open: openOf(r).map((i) => i.text.slice(0, 120)), backlog: unbuilt.map((i) => i.n) });
    (st.backlog ||= []).push(...unbuilt.map((i) => ({ session: name, n: i.n, text: i.text, tier: i.tier, by: i.by, answeredAt: i.answeredAt, ...(i.backlogTold ? { told: i.backlogTold } : {}), ...(i.delivered ? { delivered: i.delivered } : {}) })));
    delete st.s[name]; save();
  }
  // ----- Backlog (owner 2026-11-29: "we create tons of suggestions but we don't do the ones that make sense") -----
  // An approved item nobody builds: its session is gone (closed, or the name was taken again), or a done was accepted without proof of it
  // (`missed`, the session may still run). Each gets a builder (the manager starts one,
  // then closes it 'built') or a recorded reason ('dropped'). live(name) -> true while the session runs. -> [{ session, n, text, at, told? }]
  // An item a builder holds (its claim, 2026-12-06) is not in the backlog: the sweep must not hand it to a second builder. builderLive
  // is the Set of the builders that run (null: unknown, so every claim counts as held); a claim whose builder is gone is free again, so
  // the item comes back.
  function backlog(live = () => true, builderLive = null) {
    const held = (session, n) => { const c = claimOfItem(session, n); if (!c) return false;
      if (claimAlive(c, builderLive, now)) return true;
      dropClaim(session, n);   // stale (its builder is gone): the file goes, the item is free again
      return false; };
    const fromLedger = Object.entries(st.s).flatMap(([session, r]) => { const gone = !live(session); return (r.items || []).filter((i) => unbuiltYes(i) && (gone || i.missed) && !held(session, i.n))
      .map((i) => ({ session, n: i.n, text: i.text, by: i.by, at: i.answeredAt, told: i.backlogTold || null, ...(gone ? {} : { missed: true }) })); });
    return fromLedger.concat((st.backlog || []).filter((b) => !b.closed && !held(b.session, b.n)).map((b) => ({ session: b.session, n: b.n, text: b.text, by: b.by, at: b.answeredAt, told: b.told || null, gone: true })));
  }
  // The claims of a session's items that still hold: [{ n, by, at }] (a builder that holds them). live: the builders that run.
  function claimsOf(session, live = null) {
    const out = [];
    for (const i of rec(session)?.items || []) { const c = claimOfItem(session, i.n); if (c && claimAlive(c, live, now)) out.push({ n: i.n, by: c.by, at: c.at }); }
    for (const b of st.backlog || []) if (b.session === session) { const c = claimOfItem(session, b.n); if (c && claimAlive(c, live, now)) out.push({ n: b.n, by: c.by, at: c.at }); }
    return out;
  }
  // marks the listed items as told to the manager (once each)
  function backlogTold(items) {
    for (const x of items) {
      const i = rec(x.session)?.items?.find((y) => y.n === x.n);
      if (i && !x.gone) i.backlogTold = now();
      const b = (st.backlog || []).find((y) => y.session === x.session && y.n === x.n && !y.closed);
      if (b && x.gone) b.told = now();
    }
    save();
  }
  // close an approved item: outcome 'built' (a builder finished it) or 'dropped' (why required). -> the item or null
  // A why over CLOSE_WHY_MAX closes nothing: a silent cut lost the test evidence at the end of one (2026-11-30).
  function closeItem(session, n, { outcome, why = '', by = 'manager' } = {}) {
    if (!['built', 'dropped'].includes(outcome) || (outcome === 'dropped' && !String(why).trim()) || String(why).length > CLOSE_WHY_MAX) return null;
    const stamp = { closedAt: now(), closedBy: by, outcome, ...(why ? { closeWhy: String(why) } : {}) };
    const i = rec(session)?.items?.find((y) => y.n === Number(n) && unbuiltYes(y));
    if (i) { Object.assign(i, stamp, outcome === 'built' ? { built: true } : { dropped: true }); dropClaim(session, i.n); note({ session, n: i.n, closed: outcome, by, why }); save(); return i; }
    const b = (st.backlog || []).find((y) => y.session === session && y.n === Number(n) && !y.closed);
    if (b) { Object.assign(b, stamp, { closed: true }); dropClaim(session, b.n); note({ session, n: b.n, closed: outcome, by, why, gone: true }); save(); return b; }
    return null;
  }
  // ----- Approvals for a Mac session -----
  // Every approved item of a Mac session with no confirmation that it arrived, whoever approved it and whether or not the row still shows.
  // Read from the answers themselves, so no approval path can leave one out. Only markDelivered() or closing the item removes it.
  const waiting = () => Object.entries(st.s).filter(([session]) => isMacSession(session)).flatMap(([session, r]) => (r.items || []).filter((i) => unbuiltYes(i) && !i.delivered).map((i) => ({ session, i })))
    .concat((st.backlog || []).filter((b) => isMacSession(b.session) && !b.closed && !b.delivered).map((b) => ({ session: b.session, i: b, gone: true })));
  const rowOf = ({ session, i }) => ({ session, n: i.n, text: i.text, by: i.by, at: i.answeredAt, ...(i.plain ? { plain: i.plain } : {}), ...unsimplifiedOf(i) });
  const undelivered = () => waiting().map(rowOf);
  // Undelivered approvals a model made before today's rule: judged once under it (approved suggestion, 2026-11-30). -> [{ session, items }]
  function toRecheck() {
    const out = new Map();
    for (const { session, i } of waiting()) if (oldRuleYes(i)) (out.get(session) || out.set(session, []).get(session)).push({ n: i.n, text: i.text, tier: i.tier });
    return [...out].map(([session, items]) => ({ session, items }));
  }
  // Only an 'owner' verdict changes anything: the approval is withdrawn and the item waits for the owner's yes / no. Any other verdict leaves
  // the approval, marked as judged. decisions: [{ n, decision, ownerKind?, proposed?, why, floor? }] -> { recalled: [items] }
  function rechecked(session, decisions = []) {
    const recalled = [];
    for (const d of decisions) {
      const w = waiting().find((x) => x.session === session && x.i.n === d.n && oldRuleYes(x.i));
      if (!w) continue;
      if (d.decision !== 'owner') { Object.assign(w.i, { rule: RULE, recheck: RECHECK }); continue; }
      let i = w.i;
      if (w.gone) {   // the owner's list is read from the session's record, not from the backlog
        const r = ensure(session);
        if (r.items.some((y) => y.n === d.n)) continue;
        r.items.push(i = { n: d.n, text: w.i.text, tier: w.i.tier });
        st.backlog.splice(st.backlog.indexOf(w.i), 1);
      }
      Object.assign(i, { approvedBy: w.i.by, approvedAt: w.i.answeredAt, answer: 'owner', by: 'opus', via: 'recheck', answeredAt: now(), rule: RULE, recheck: RECHECK, reopened: true,
        ownerKind: d.ownerKind || 'floor', proposed: d.proposed, why: d.why, ...(d.floor ? { floor: d.floor } : {}) });
      delete i.remindedAt; delete i.missed; delete i.backlogTold;
      recalled.push(i);
    }
    note({ session, rechecked: decisions.map((d) => `${d.n}:${d.decision}`), recalled: recalled.map((i) => i.n), rule: RULE });
    save();
    return { recalled };
  }
  // Approvals undelivered for `after` ms that the manager has not been reminded of (once each, marked by reminded()). skipOldRule: one still to
  // be rechecked is not one to pass on yet. -> [{ session, n, text, by, at }]
  const toRemind = (after, { skipOldRule = false } = {}) => waiting().filter(({ i }) => !i.remindedAt && now() - (i.answeredAt || 0) >= after && !(skipOldRule && oldRuleYes(i))).map(rowOf);
  function reminded(rows) {
    for (const w of waiting()) if (rows.some((x) => x.session === w.session && x.n === w.i.n)) w.i.remindedAt = now();
    save();
  }
  // The owner's yes / no on an approval that is not theirs and has not arrived (owner 2026-11-30). yes: it is now the owner's; no: dropped.
  // -> the item, or null (delivered, closed, already the owner's)
  function ownerReview(session, n, a) {
    const i = rec(session)?.items?.find((y) => y.n === Number(n) && unbuiltYes(y))
      || (st.backlog || []).find((y) => y.session === session && y.n === Number(n) && !y.closed);
    if (!isMacSession(session) || !i || i.delivered || i.by === 'owner' || (a !== 'yes' && a !== 'no')) return null;
    const approvedBy = i.by;
    if (a === 'no') return closeItem(session, n, { outcome: 'dropped', why: `the owner said no on the dashboard (approved by ${approvedBy})`, by: 'owner' });
    Object.assign(i, { by: 'owner', approvedBy, answeredAt: now() }); delete i.remindedAt;
    note({ session, n: i.n, ownerKept: true, approvedBy, by: 'owner' }); save();
    return i;
  }
  // The recorded confirmation that the approval reached that session. how: what shows it (required). -> the item, or null (nothing undelivered there)
  function markDelivered(session, n, { how = '', by = 'manager' } = {}) {
    if (!isMacSession(session) || !String(how).trim() || String(how).length > CLOSE_WHY_MAX) return null;
    const i = rec(session)?.items?.find((y) => y.n === Number(n) && unbuiltYes(y) && !y.delivered)
      || (st.backlog || []).find((y) => y.session === session && y.n === Number(n) && !y.closed && !y.delivered);
    if (!i) return null;
    i.delivered = { at: now(), by, how: String(how) };
    note({ session, n: i.n, delivered: true, by, how: String(how) }); save();
    return i;
  }

  // the one nudge for a reply that answers neither way
  function claimMissing(name, text) { const r = rec(name); if (!r?.asked || r.clear || r.replied || openOf(r).length || r.missing || textSig(text) === r.asked.sig) return false; r.missing = now(); save(); return true; }
  // the claimed reminder was not typed (a draft, a message that just arrived): a later check may claim it again
  function releaseMissing(name) { const r = rec(name); if (r?.missing) { delete r.missing; save(); } }

  // A stopped or archived session's suggestions are removed (owner 2026-11-30): every unanswered one (not triaged, or parked with the owner or the
  // manager) is closed, nothing approved. Approved work it never built stays in the backlog. -> the closed items
  function closeStopped(name, how = 'stopped') {
    const r = rec(name), left = [...openOf(r), ...ownerOf(r), ...managerOf(r)];
    if (!left.length) return [];
    for (const i of left) Object.assign(i, { answer: 'closed', by: 'server', via: `session-${how}`, answeredAt: now() });
    note({ session: name, closed: left.map((i) => i.n), how }); save();
    return left;
  }
  // The lists below take live(session): a session that no longer runs shows nothing, also when no stop was recorded (/exit, an older close).
  // Nothing is written, so a session lost in a crash shows its items again once it runs.
  const entriesOf = (live) => Object.entries(st.s).filter(([session]) => live(session));
  // every item parked with the owner, across sessions: [{ session, n, text, proposed, why, floor?, at }]
  // (a withdrawn approval shows whether or not its Mac session is listed, as it did while undelivered; only an answer or a stop removes it)
  const ownerItems = (live = () => true) => Object.entries(st.s).flatMap(([session, r]) => ownerOf(r).filter((i) => !hiddenNo(i) && (i.reopened || live(session))).map((i) => ({ session, n: i.n, text: i.text, ...(i.plain ? { plain: i.plain } : {}), ...unsimplifiedOf(i), proposed: i.proposed, why: i.why, ...(i.floor ? { floor: i.floor } : {}), ...(i.ownerKind ? { ownerKind: i.ownerKind } : {}), ...(i.reopened ? { approvedAt: i.approvedAt } : {}), at: i.answeredAt })));
  // the quiet chip lists the parked items and the ones Opus has not answered yet; built, duplicate and answered items never show
  // Two sessions that ask the owner for the same action are asked once (owner / manager 2026-11-29): the later one rides on the first row as `also`,
  // both names visible, and one answer answers both. Only parked items with the same floor (or none) and sameItem() merge; in doubt they stay apart.
  const mergeTwins = (items) => {
    const kept = [];
    for (const it of items) {
      const twin = kept.find((k) => k.session !== it.session && (k.floor || null) === (it.floor || null) && !(k.also || []).some((a) => a.session === it.session) && sameItem(k.text, it.text));
      if (twin) (twin.also ||= []).push({ session: it.session, n: it.n, text: it.text, ...(it.approvedAt ? { approvedAt: it.approvedAt } : {}) });
      else kept.push({ ...it });
    }
    return kept;
  };
  const chipItems = (live = () => true) => entriesOf(live).flatMap(([session, r]) => openOf(r).map((i) => ({ session, n: i.n, text: i.text, open: true, at: i.at })))
    .concat(mergeTwins(ownerItems(live)));
  // every item parked with the manager: [{ session, n, text, proposed, why, at }]
  // twins merge here too, so the manager never answers the same action twice (it said yes to one copy and no to the other, 2026-11-29)
  const managerItems = (live = () => true) => mergeTwins(entriesOf(live).flatMap(([session, r]) => managerOf(r).map((i) => ({ session, n: i.n, text: i.text, proposed: i.proposed, why: i.why, at: i.answeredAt }))));
  return { file, linkSame, allAnswered, chipItems, managerItems, closeStopped, reconcile, observe, asked, declared, proved, answer, triaged, reconsidered, toReconsider, rejudged, toRejudge, toPlain, setPlain, onPlainWanted, backlog, backlogTold, closeItem, undelivered, toRecheck, rechecked, toRemind, reminded, ownerReview, markDelivered, ownerItems, ownerMessage, hold, newRound, drop, claimMissing, releaseMissing, claimReadyToClose, claimItem: takeClaim, releaseItem: dropClaim, claimOf: claimOfItem, claimsOf, get: rec, openOf: (n) => openOf(rec(n)), pendingOf: (n) => pendingRec(rec(n)).map((i) => ({ n: i.n, tier: i.tier, text: i.text })), awaiting: (n) => { const r = rec(n); return !!r && (openOf(r).length > 0 || (!!r.asked && !r.clear)); }, list: () => ({ since: st.since, sessions: st.s }) };
}

// The owner reads "should I do 8, 9?" on a phone, without the list above it (owner 2026-11-29): the question names each open item in
// its own words. items: the session's open suggestion items ({ n, text }). Pure; unchanged when nothing is open.
export function plainSuggestionAsk(question, items) {
  const open = (items || []).filter((i) => i && i.text);
  if (!open.length) return question;
  const clip = (t) => { const s = String(t).replace(/\s+/g, ' ').trim(); return s.length > 110 ? `${s.slice(0, 109)}…` : s; };
  return [`Improvement suggestions, nothing built: yes or no for each?`, ...open.map((i) => `${i.n}. ${clip(i.text)}`)].join('\n');
}
