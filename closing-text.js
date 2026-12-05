// The closing text a finished turn's checks read: the pane, unless the pane cannot hold the closing block.
// A tmux pane in the alternate screen (Claude Code fullscreen, or a phone client that resized it) has no scrollback, so
// `capture-pane` returns one screenful: a closing block taller than the screen loses its `Summary:` row at the top, and
// the plain-words check then sends the session back for a Summary it did write (a 64x24 pane did, three times, 2026-12-05).
// For a Claude session the conversation file holds the whole last reply, so it is used when the pane has no scrollback
// or lost the Summary a closing STATUS owes. Pure: the caller reads the transcript and passes it in.
import { closingLines } from './stall.js';
import { lastStatus, isBareStatus } from './public/status-line.js';
import { summaryOf } from './public/reader-summary.js';

// A closing STATUS that owes the owner a `Summary:` block (docs/READER-SUMMARY.md). waiting / running owe none.
export const SUMMARY_OWED = new Set(['done', 'failed', 'blocked', 'needs-manager', 'needs-starter', 'needs-owner']);

// Does the captured pane text miss the block the turn owes? alt: the pane is in the alternate screen with no scrollback
// (server.js listPanes -> altScrollApplies), i.e. the capture is one screenful and the top may be cut.
export function paneClosingIsCut({ paneText = '', alt = false } = {}) {
  if (alt) return true;
  const text = String(paneText || '');
  if (isBareStatus(text)) return false;   // a bare done line answers a follow-up and owes no Summary (short closing, owner 2026-12-05)
  const st = lastStatus(text);
  if (!st || !SUMMARY_OWED.has(st.kind)) return false;
  return !summaryOf(text);   // the same parser the plain-words check uses: no block on screen means it was cut off above
}

// closingLines takes an array of pane lines; a transcript reply arrives as one block of text.
const linesOf = (text) => Array.isArray(text) ? text : String(text || '').split('\n');

// The closing text the checks should read. paneText is the captured pane; replyText is the Claude conversation file's last
// reply ('' when the session has none or is another agent). A cut pane only swaps in the transcript when there is one, and
// never when the transcript's STATUS would change the verdict: the pane's STATUS sits at the bottom, where the screen never
// cuts, while the transcript can lag a tick behind (an intermediate reply with no STATUS yet).
export function closingTextFrom({ paneText = '', replyText = '', alt = false, agent = null, n = 90 } = {}) {
  const pane = closingLines(linesOf(paneText), n).join('\n');
  const reply = String(replyText || '').trim();
  if (agent !== 'claude' || !reply) return pane;
  if (!paneClosingIsCut({ paneText: pane, alt })) return pane;
  const fromReply = closingLines(linesOf(reply), n).join('\n');
  if (!fromReply) return pane;
  const paneStatus = lastStatus(pane), replyStatus = lastStatus(fromReply);
  if (!replyStatus || (paneStatus && replyStatus.kind !== paneStatus.kind)) return pane;
  return fromReply;
}
