// A `STATUS: needs-manager` stop is a request, and a request stays open until the session sees an answer (owner 2026-12-02: sessions sat on their own
// "needs-manager" line with nothing under it; the manager had accepted it silently, decided "nothing to send", or never heard of it at all, as for a cloud
// session). The answer is a line typed to the session by the manager, or an accepted final (which now types one, final-accept.js). A request with no
// answer after SILENT_MS reaches the owner's NEEDS YOU with the reason "manager has not answered". Pure: no clock, no files.
export const SILENT_MS = 5 * 60e3;

// -> { kind, text } of the last STATUS line in a reply, or null
export function statusOfText(text) {
  let last = null;
  for (const l of String(text || '').split('\n')) {
    const m = /^\s*(?:[●⏺•-]\s*)?STATUS:\s*([A-Za-z][A-Za-z-]*)(?![A-Za-z-])[:\s—–-]*(.*)$/.exec(l);
    if (m) last = { kind: m[1].toLowerCase(), text: String(m[2] || '').trim() };
  }
  return last;
}
export const needsManagerText = (text) => { const s = statusOfText(text); return s && s.kind === 'needs-manager' ? s.text : null; };

// Has the manager answered a stop that began at `stopAt` (ms)? An answer is a message from the manager sent after it, or an accepted final.
export const managerAnswered = ({ stopAt, answeredAt = 0, accepted = false } = {}) => !!accepted || (Number.isFinite(answeredAt) && answeredAt > 0 && Number.isFinite(stopAt) && answeredAt >= stopAt);

// Is this open needs-manager stop past its window with no answer?
export function managerSilent({ stopAt, now, answeredAt = 0, accepted = false, windowMs = SILENT_MS } = {}) {
  if (!Number.isFinite(stopAt) || !Number.isFinite(now)) return false;
  return now - stopAt >= windowMs && !managerAnswered({ stopAt, answeredAt, accepted });
}
export const silentReason = (question, ms = SILENT_MS) => `manager has not answered (${Math.round(ms / 6e4)} min): ${String(question || '').trim()}`.slice(0, 400);
