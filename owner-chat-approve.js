// The owner's approval typed in a session's chat on the dashboard counts like the Approve tap (owner 2026-12-04: "if i approve
// in chat it should be approved"). Only a send that fromOwnerUi() proves is the owner's reaches this (server.js ownerSpoke):
// never an agent, a script or a headless browser. It approves the one request held for approval that belongs to that session
// or to a session it started; with none or more than one it approves nothing and says why.

// A short message that is an approval and nothing else: "I approve", "approve", "approved, do it", "yes go ahead", "i aprove do it".
// A question, a condition or a negation is not one ("if i approve ...", "do not approve", "approve?").
export function isApproval(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t || t.length > 60 || /\?|\b(if|not|don'?t|do not|no|never|wait|later|why|when|should)\b/.test(t)) return false;
  return /^(yes[,.!]*\s*)?(i\s+)?(ap+rove[ds]?|ap+roved|go ahead)\b/.test(t);
}

// requests: lane views (integrationLane.list); starterOf(name) -> the session that started `name`, or null.
// -> { request } when exactly one held request is linked to `session`, else { reason }.
export function pickHeld(requests, session, starterOf = () => null) {
  const held = (requests || []).filter((r) => r && r.ownerApprovable && r.branchSha);
  const linked = held.filter((r) => r.session === session || r.forSession === session || (r.session && safe(() => starterOf(r.session)) === session));
  if (linked.length === 1) return { request: linked[0] };
  return { reason: linked.length ? `${linked.length} requests wait for an approval here (${linked.map((r) => r.id).join(', ')}): approve each on the dashboard` : 'no request of this session or of a session it started waits for an approval' };
}

function safe(fn) { try { return fn(); } catch { return null; } }

// lane: { list, ownerApprove }. -> { approved: id, queued } | { reason } | null (not an approval).
// notify(item): the owner's one-line notice (feed), sent on every outcome so a chat approval is never silent (owner 2026-12-04).
export async function approveFromChat({ text, session, lane, starterOf, log = console, notify = null }) {
  if (!isApproval(text)) return null;
  const pick = pickHeld(lane.list({ limit: 500 }), session, starterOf);
  const tell = (title, body) => { try { notify?.({ session, title, body, url: `/?s=${encodeURIComponent(session)}`, tag: `chat-approve-${session}` }); } catch (e) { log.error?.('[owner-chat-approve] notice', e.message); } };
  if (!pick.request) { log.log?.(`[owner-chat-approve] ${session}: ${pick.reason}`); tell(`Approval not applied: ${session}`, pick.reason); return { reason: pick.reason }; }
  const r = pick.request;
  let out;
  try { out = await lane.ownerApprove(r.id, { sha: r.branchSha, identity: `dashboard-chat:${session}` }); } catch (e) { tell(`Approval failed: ${session}`, `${r.id} (${r.branch}): ${String(e.message).slice(0, 160)}`); throw e; }
  log.log?.(`[owner-chat-approve] ${session}: the owner approved ${r.id} (${r.branch} at ${r.branchSha.slice(0, 12)}) in chat; queued ${out.id}`);
  tell(`Approved in chat: ${session}`, `${r.id} (${r.branch}) approved and queued as ${out.id}`);
  return { approved: r.id, queued: out.id };
}
