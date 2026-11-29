// Work handed to another session, from facts the harness records, never from a session's words (2026-11-29): a bug that another live session
// holds the `found-bug --claim` of is that session's work. No check tells anyone else to fix it, and it does not hold their done line.
// A claim by a session that is not a live pane here (closed, dead, or a Mac session) proves nothing: the bug stays undecided.
// Pure. claims: Map id -> { by, until } (found-bugs.js claimsNow), live: session names, name: the session being checked -> Set of ids.
export function claimedElsewhere(claims, live, name) {
  const up = new Set(live || []), out = new Set();
  for (const [id, c] of claims || []) if (c.by !== name && up.has(c.by)) out.add(String(id).toLowerCase());
  return out;
}
