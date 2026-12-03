// A manager or automatic send never lands in a box holding a person's text (approved 2026-11-30): typed there, it would submit their words with
// ours. Text is parked in the send queue and typed alone once the box is empty; a key that would edit or submit the draft is refused, as is an
// empty send whose only effect is the Enter. The owner's sends are untouched. A sender that names no one counts as automatic.
const OWNER = 'owner';
const ANON = 'automatic';
// keys that submit the box or change its text; the others (Escape, arrows, C-c) never send a draft
const SUBMITS_OR_TYPES = (key) => ['Enter', 'Space', 'BSpace'].includes(key) || String(key).length === 1;

// The same hold covers what only a person answers (suggestion 4 of T-261130-560255, person-only.js): at a live permission prompt every key is
// refused (arrows move the cursor, Escape dismisses the menu, Enter picks the row) and text is parked until the prompt is gone; a send that
// would answer a person-only confirm is refused outright. /api/send refuses agents earlier; this is every other automatic sender.
const refuse = (what, reason = 'draft') => Object.assign(new Error(reason === 'draft' ? `a person's unsent text is in the input box: ${what}` : `the session is at ${reason}, which only the owner answers: ${what}`), { status: 409, reason });
const CONFIRM = 'a person-only confirm';

// deps: hasDraft(session) -> true only when a draft was positively read, queue (send-queue.js), log(event),
// personOnly(session, { key } | { keys, enter }) -> 'a permission prompt' | 'a person-only confirm' | null
export function createDraftHold({ hasDraft, queue, log = () => {}, personOnly = async () => null }) {
  const held = new Set();   // sends just parked: their caller's "sent" record must not be written, the queue delivery writes it
  const mark = (session, keys) => `${session}\0${keys}`;
  return {
    // null = type it now; otherwise the reply to give instead of typing
    async text(session, { by = null, keys = '', enter = true, queueId = null } = {}) {
      held.delete(mark(session, keys));
      if (by === OWNER) return null;
      const only = await personOnly(session, { keys, enter });
      if (only === CONFIRM) {
        log({ type: 'send-refused', session, by: by || ANON, reason: only, text: keys.slice(0, 200) });
        throw refuse('not typed', only);
      }
      const why = only ? 'permission' : 'draft';
      if (!only && !(await hasDraft(session))) return null;
      if (queueId) throw refuse('the queued message waits', only || 'draft');   // the queue keeps its entry
      if (!keys) {
        if (!enter) return null;
        throw refuse('an empty send would press Enter on it', only || 'draft');
      }
      const who = by || ANON;
      const same = queue.list(session).find((e) => e.keys === keys && e.enter === enter);
      const entry = same || queue.enqueue({ session, keys, enter, by: who });
      held.add(mark(session, keys));
      if (!same) log({ type: 'send-queued', session, by: who, id: entry.id, why, text: keys.slice(0, 200) });
      return { ok: true, queued: true, held: why, id: entry.id, session, pending: queue.pending(session) };
    },
    async key(session, key, by = null) {
      if (by === OWNER) return;
      // At a permission prompt every key answers it: arrows move the cursor, Escape dismisses it, Enter picks the row under the cursor.
      const only = await personOnly(session, { key });
      if (only) {
        log({ type: 'send-key-refused', session, by: by || ANON, key: String(key), why: only });
        throw refuse(`${key} not pressed`, only);
      }
      if (!SUBMITS_OR_TYPES(key)) return;   // a draft is not sent by Escape, arrows or C-c
      if (!(await hasDraft(session))) return;
      log({ type: 'send-key-refused', session, by: by || ANON, key: String(key), why: 'draft' });
      throw refuse(`${key} not pressed`);
    },
    // true once for a send that was parked instead of typed
    wasHeld: (session, keys) => held.delete(mark(session, String(keys ?? ''))),
  };
}
