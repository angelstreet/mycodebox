// The lane truth beside a claim that names an integration (2026-12-03, suggestion 1).
// A session that ended on "STATUS: waiting: integration int-…" keeps that sentence, and the board showed it forever: the claim is
// the session's own last sentence, the lane's state was never asked. These helpers put the truth next to the claim, so a card that
// waits on a request which merged an hour ago says so.
const FINAL_STATES = new Set(['merged', 'deployed', 'returned', 'returned_after_deploy', 'merged_ci_red', 'merged_ci_superseded', 'deploy_failed', 'cancelled']);
const WORDS = {
  merged: 'merged', deployed: 'deployed', returned: 'came back', returned_after_deploy: 'came back after the deploy',
  merged_ci_red: 'merged, CI red', merged_ci_superseded: 'merged, superseded', deploy_failed: 'deploy failed', cancelled: 'cancelled',
};
const at = (l) => (l.at ? ` at ${String(l.at).slice(11, 16)} UTC` : '');
// The integration id a claim names.
export const WAIT_INT_ID = /\bint-[0-9a-z]{6,40}\b/i;
// The lane states a claim can be stale about. A queued or running request is no news: the claim is right.
export const laneIsFinal = (st) => !!(st?.waitLane?.state && FINAL_STATES.has(st.waitLane.state));
// The suffix for a row that names an integration: " · merged at 14:03 UTC". '' when the claim is still true.
// The claim matters: a card shows the session's last sentence, which often names no request at all (then the note says what it is
// about: "its integration merged"), and a card that names another request gets no note (this one is not about that request).
export function laneNote(st, claim = '') {
  const l = st?.waitLane;
  if (!l || !l.state || !FINAL_STATES.has(l.state)) return '';
  const named = WAIT_INT_ID.exec(String(claim || ''));
  if (named && named[0].toLowerCase() !== String(l.id || '').toLowerCase()) return '';
  const word = WORDS[l.state] || l.state;
  return named ? ` · ${word}${at(l)}` : ` · its integration ${word}${at(l)}`;
}
// The claim a card shows and the lane truth beside it, as two pieces: the card cuts the claim with an ellipsis, the truth must
// not be cut away with it (2026-12-03: the note sat at the end of the line and disappeared on a long one).
export function claimAndNote(claim, st) {
  const text = String(claim ?? '').trim();
  return { claim: text, note: laneNote(st, text) };
}
// The same truth as a labelled line for the Needs you detail.
export function laneDetail(st) {
  const l = st?.waitLane;
  if (!l || !l.state || !FINAL_STATES.has(l.state)) return null;
  const branch = l.branch ? ` (${l.branch})` : '';
  return { label: 'Its integration', text: `${l.id}: ${WORDS[l.state] || l.state}${at(l)}${branch}` };
}
// Pure: the lane state of the first integration named in the given texts. `brief(id)` looks the request up (the lane, in memory).
// Every id in a text is tried, not only the first: a text may name a colleague's request before its own.
export function waitLaneOf(texts, brief) {
  const list = Array.isArray(texts) ? texts : [texts];
  for (const t of list) {
    const text = String(t || '');
    if (!text) continue;
    const re = new RegExp(WAIT_INT_ID.source, 'gi');
    let m;
    while ((m = re.exec(text)) !== null) {
      const b = brief(m[0]);
      if (b) return b;
    }
  }
  return null;
}
// The lane state of the request this session owns. A request of another session is not this card's business: an id pasted in the
// pane (the owner's own request, a colleague's) names no request of ours. Pure: `brief(id)` looks the request up.
export function ownLaneOf(texts, brief, name) {
  return waitLaneOf(texts, (id) => {
    const b = brief(id);
    if (!b) return null;
    if (b.session && b.session !== name && b.forSession !== name) return null;
    return b;
  });
}
