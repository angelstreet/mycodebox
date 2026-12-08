// GENERATED FILE: a copy of public/status-line.js (the server's STATUS parser and vocabulary).
// Claude Code loads a plugin only from its own folder, so the plugin cannot import the server's file; this copy is that
// same file, and test/stop-hook-status.test.js fails when it drifts from the source.
// Refresh: node scripts/sync-plugin-status.js
// The last STATUS line of an agent's text and its claim part. Pure, no DOM: status-honesty.js re-exports both (one parser). The reader's
// play button reads the agent's Summary: lines only (public/reader-summary.js), never the STATUS line.
export const unmark = (s) => String(s || '').replace(/[*`]+|(?<!\w)_+|_+(?!\w)/g, '');   // markdown marks out, snake_case ids kept

// ---- the STATUS vocabulary: one list for the whole codebase ----
// The words of the owner's table (and `needs-manager`, retired 2026-12-08 but still read) (docs/STATUS-TABLE.md), the two the server tolerates on a finished turn (`handoff`,
// `acknowledged`), the done aliases it reads instead of `done` (`ack`, `ok`, `shipped`, ...) and the words that are no end state
// (`not fully confirmed`, `partial`). The done-check (status-honesty.js), the stall classifier (stall.js) and the reporter plugin
// (claude-plugin/ghosty-reporter) all read the words from here: the plugin once kept its own list, so its Stop hook sent a valid
// `STATUS: running` back to the session (session conflictharness, 2026-12-06).
export const STATUS_WORDS = ['done', 'running', 'waiting', 'needs-manager', 'needs-starter', 'needs-owner', 'blocked', 'failed', 'handoff', 'acknowledged'];
export const STATUS_ALIASES = ['ack', 'noted', 'ok', 'shipped', 'complete', 'completed', 'finished'];
export const STATUS_NOT_ENDS = ['not fully confirmed', 'partial', 'not'];
export const STATUS_WORD_SET = new Set([...STATUS_WORDS, ...STATUS_ALIASES, ...STATUS_NOT_ENDS]);
// The words of the owner's table alone (no handoff, no alias): the table in AGENTS.md and docs/STATUS-TABLE.md.
export const TABLE_WORDS = STATUS_WORDS.filter((w) => w !== 'needs-manager' && w !== 'handoff' && w !== 'acknowledged');
// Pure. Is this word a STATUS word the server knows?
export const isStatusWord = (word) => STATUS_WORD_SET.has(String(word || '').trim().toLowerCase());

// pane-wrapped continuation rows joined -> { kind, text, line } or null
export function lastStatus(text) {
  const lines = String(text || '').split('\n');
  let at = -1;
  lines.forEach((l, i) => { if (/^\W*STATUS:/i.test(l.trim())) at = i; });
  if (at < 0) return null;
  let line = lines[at].trim();
  for (let j = at + 1; j < lines.length && /^\s{2,}\S/.test(lines[j]) && !/^\W*STATUS:/i.test(lines[j].trim()); j++) line += ' ' + lines[j].trim();
  const m = /^\W*STATUS:[*_`]*\s*([a-z][\w-]*(?: fully confirmed)?)\b[*_`]*\s*[:.—–-]*\s*(.*)$/i.exec(line);
  return m ? { kind: m[1].toLowerCase(), text: m[2].trim(), line } : null;
}
// The claim part of a done line: before the closing review / bugs / unverified segments (those list what was filed or not checked, by design).
export function headlineOf(statusText) {
  return unmark(statusText).split(/\s[·|;]\s*(?=closing[ -]review|bugs?\s*[:=]|unverified|leftovers?\b)|\bclosing[ -]review\s*[:=]|\bbugs?\s*[:=]/i)[0].trim();
}
// Short closing (owner 2026-12-05, "make agents write shorter closings"): a reply that is nothing but a done STATUS line answers a follow-up
// (a harness notice, a check after the done) and owes no new Summary / closing block: the one above it in the reader still stands.
// The closing guard hook and the done-check summary push both accept it (one rule, one parser).
export function isBareStatus(text) {
  const rows = String(text || '').split('\n').filter((l) => l.trim());
  const st = lastStatus(text);
  return !!st && st.kind === 'done' && rows.length > 0 && rows.every((l, i) => i === 0 ? /^\W*STATUS:/i.test(l.trim()) : /^\s{2,}\S/.test(l));
}
