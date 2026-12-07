// Who wrote a prompt (owner 2026-11-22): the owner's own messages and the ones the AI side typed (manager agent, checks, the
// integration lane) look the same in the pane and in the session file. The server records each send with its actor; a prompt is
// matched to a send by the start of its text. Shared by the server (prompt-senders.js) and the dashboard (reader and terminal).
export const SIG_CHARS = 48;
export function promptSig(text) {
  // a long prompt is stored in the session file as <pasted_content id="…">text</pasted_content id="…">: match on the text inside
  return String(text || '').replace(/\x1b\[[0-9;:]*[A-Za-z]/g, '').replace(/^\s*[❯>]\s?/, '').replace(/^\s*<pasted_content\b[^>]*>\s*/, '').replace(/\s+/g, ' ').trim().slice(0, SIG_CHARS).toLowerCase();
}
// Short label for an AI actor, shown on its prompt in the reader.
const LABELS = { 'manager-agent': 'manager', manager: 'manager', 'stop-answer': 'manager', harness: 'check', auto: 'automatic', brief: 'start brief', compaction: 'context summary', integration: 'integration lane', 'found-bugs': 'bug intake', 'lease-nudge': 'lease', 'quota-resume': 'quota', 'claude-accounts': 'accounts' };
export const senderLabel = (by) => LABELS[by] || String(by || 'AI');
// ai: [{ sig, by }] from /api/senders (by 'owner': the owner's own dashboard send, a proof). -> the AI actor of the prompt, or null (the owner's,
// or not recorded and untagged: shown as the owner's).
// The dashboard's own checks open with a fixed phrase: recognised even when the send was never logged (before 2026-11-22).
const CHECK_RE = /^(?:goal check|done check|status check):/;
// Claude Code's own summary after a context compaction is typed as a user prompt: it is not the owner's (owner 2026-11-23)
// The manager's own messages ("Manager: approved ...") and the lane's results ("Integration int-1a2...: merged ...") are never the owner's, also when the
// send was not logged (owner 2026-11-23: they showed owner-blue)
const MANAGER_RE = /^manager:/, LANE_RE = /^integration int-[0-9a-f]{6,}/;
const COMPACT_RE = /^this session is being continued from a previous\b/;   // the signature keeps 48 chars
// Fixed openings of other texts a program types (owner 2026-11-30: "we are still mixing owner and manager response"): the go-ahead on a
// minor choice reached a session with no send on record, showed as the owner's and was kept as something the owner said. The new-session
// brief and the lane hand-off line are not the owner's words either.
const AUTO_RE = /^(?:the owner's rule \(\d{4}-\d{2}-\d{2}\): |merges are not yours or the owner's: )/, BRIEF_RE = /^(?:ship rule \(owner \d{4}-\d{2}-\d{2}\): |you are picking up work in a fresh session\b)/;   // cbsession's two openings
// A prompt that opens with a sender tag ("[harness-audit-2026] Thanks ...", "[note from tester-close] ...", "[app-269, fyi] ...") was typed
// by a program or another session, whatever route it came by (owner 2026-11-30, the third report: a session typed into the manager with raw
// tmux, nothing recorded a sender, the reader showed it as the owner's). Claude Code's own placeholders ("[Image #1]", "[Pasted text #2 ...]")
// are not tags. Only a send the owner made from the dashboard with that text (by 'owner' in `ai`) keeps it the owner's.
const TAG_RE = /^\[(?!image #|pasted text|request interrupted)([a-z][^\]\n]{1,60})\]/i;
// Ghosty's own harness texts open with a bracket too ("[mycodebox: shared-ui-vpt (you started it) needs you: ...", "[mycodebox] Your queued
// message ..."). A starter's ask runs to many hundreds of characters, so its "] " sits far past TAG_RE's short-tag limit and the reader took
// it for the owner's (owner 2026-12-07: the harness text showed owner-blue). Recognised by the opening alone; the owner's own dashboard send
// with that text still wins (the by:'owner' proof is checked before this in aiSenderOf).
const HARNESS_RE = /^\[(mycodebox|ghosty)\b/i;
export function taggedSender(text) {
  const t = String(text || '').replace(/\x1b\[[0-9;:]*[A-Za-z]/g, '').replace(/^\s*[❯>]\s?/, '').replace(/^\s*<pasted_content\b[^>]*>\s*/, '').trimStart();
  const m = TAG_RE.exec(t);
  if (!m) { const h = HARNESS_RE.exec(t); return h ? h[1].toLowerCase() : null; }   // a long harness text: its "]" is past the short tag's limit
  const name = m[1].replace(/^(?:a\s+)?(?:note|message|reply)?\s*from\s+/i, '').split(',')[0].trim().slice(0, 40);
  return name.length >= 2 ? name : null;
}
export function aiSenderOf(text, ai = []) {
  const s = promptSig(text);
  if (s.length < 8) return null;
  // proof the owner sent it: their own dashboard send with this text (prompt-senders.js shown())
  for (const x of ai) if (x.by === 'owner' && x.sig && (s.startsWith(x.sig) || x.sig.startsWith(s))) return null;
  if (CHECK_RE.test(s)) return 'harness';
  if (COMPACT_RE.test(s)) return 'compaction';
  if (MANAGER_RE.test(s)) return 'manager';
  if (LANE_RE.test(s)) return 'integration';
  if (AUTO_RE.test(s)) return 'auto';
  if (BRIEF_RE.test(s)) return 'brief';
  const tag = taggedSender(text);
  if (tag) return tag;
  for (const x of ai) if (x.by !== 'owner' && x.sig && (s.startsWith(x.sig) || x.sig.startsWith(s))) return x.by;
  return null;
}
// An AI prompt this long starts folded in the reader to its first line (owner 2026-11-23: a summary or brief is not the
// conversation); a short one (a goal check, the lane's merge line) stays open.
export const FOLD_LINES = 4, FOLD_CHARS = 400;
export const foldsPrompt = (lines) => lines.length > FOLD_LINES || lines.join(' ').length > FOLD_CHARS;
