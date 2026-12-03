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
// The lane states a claim can be stale about. A queued or running request is no news: the claim is right.
export const laneIsFinal = (st) => !!(st?.waitLane?.state && FINAL_STATES.has(st.waitLane.state));
// The suffix for a row that names an integration: " · merged at 14:03 UTC". '' when the claim is still true.
export function laneNote(st) {
  const l = st?.waitLane;
  if (!l || !l.state || !FINAL_STATES.has(l.state)) return '';
  return ` · ${WORDS[l.state] || l.state}${at(l)}`;
}
// The same truth as a labelled line for the Needs you detail.
export function laneDetail(st) {
  const l = st?.waitLane;
  if (!l || !l.state || !FINAL_STATES.has(l.state)) return null;
  const branch = l.branch ? ` (${l.branch})` : '';
  return { label: 'Its integration', text: `${l.id}: ${WORDS[l.state] || l.state}${at(l)}${branch}` };
}
// The integration id a claim names.
export const WAIT_INT_ID = /\bint-[0-9a-z]{6,40}\b/i;
// Pure: the lane state of the first integration named in the given texts. `brief(id)` looks the request up (the lane, in memory).
export function waitLaneOf(texts, brief) {
  const list = Array.isArray(texts) ? texts : [texts];
  for (const t of list) {
    const m = WAIT_INT_ID.exec(String(t || ''));
    if (!m) continue;
    const b = brief(m[0]);
    if (b) return b;
  }
  return null;
}
