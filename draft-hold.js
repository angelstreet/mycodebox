// A manager or automatic send never lands in a box holding a person's text (approved 2026-11-30): typed there, it would submit their words with
// ours. Text is parked in the send queue and typed alone once the box is empty; a key that would edit or submit the draft is refused, as is an
// empty send whose only effect is the Enter. The owner's sends are untouched. A sender that names no one counts as automatic.
const OWNER = 'owner';
const ANON = 'automatic';
// keys that submit the box or change its text; the others (Escape, arrows, C-c) never send a draft
const SUBMITS_OR_TYPES = (key) => ['Enter', 'Space', 'BSpace'].includes(key) || String(key).length === 1;

const refuse = (what) => Object.assign(new Error(`a person's unsent text is in the input box: ${what}`), { status: 409, reason: 'draft' });

// deps: hasDraft(session) -> true only when a draft was positively read, queue (send-queue.js), log(event)
export function createDraftHold({ hasDraft, queue, log = () => {} }) {
  const held = new Set();   // sends just parked: their caller's "sent" record must not be written, the queue delivery writes it
  const mark = (session, keys) => `${session}\0${keys}`;
  return {
    // null = type it now; otherwise the reply to give instead of typing
    async text(session, { by = null, keys = '', enter = true, queueId = null } = {}) {
      held.delete(mark(session, keys));
      if (by === OWNER || !(await hasDraft(session))) return null;
      if (queueId) throw refuse('the queued message waits');   // the queue keeps its entry
      if (!keys) {
        if (!enter) return null;
        throw refuse('an empty send would press Enter on it');
      }
      const who = by || ANON;
      const same = queue.list(session).find((e) => e.keys === keys && e.enter === enter);
      const entry = same || queue.enqueue({ session, keys, enter, by: who });
      held.add(mark(session, keys));
      if (!same) log({ type: 'send-queued', session, by: who, id: entry.id, why: 'draft', text: keys.slice(0, 200) });
      return { ok: true, queued: true, held: 'draft', id: entry.id, session, pending: queue.pending(session) };
    },
    async key(session, key, by = null) {
      if (by === OWNER || !SUBMITS_OR_TYPES(key) || !(await hasDraft(session))) return;
      log({ type: 'send-key-refused', session, by: by || ANON, key: String(key), why: 'draft' });
      throw refuse(`${key} not pressed`);
    },
    // true once for a send that was parked instead of typed
    wasHeld: (session, keys) => held.delete(mark(session, String(keys ?? ''))),
  };
}
