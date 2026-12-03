// A dashboard send types the text into the agent's prompt (tmux paste) and presses Enter. Claude Code handles a paste asynchronously: a path
// to an image file (every uploaded screenshot) is turned into an `[Image #n]` attachment, a long paste becomes `[Pasted text ...]`, and an
// Enter that arrives meanwhile is swallowed: the text just sits in the prompt and the owner presses send a second time. Reproduced with a
// Haiku probe session: 3 of 6 messages naming a .png stayed as drafts, 0 of 12 without. So after the Enter, look at the prompt; if our text
// (or a paste placeholder) is still there, press Enter again, a few times, never blocking the HTTP reply.

// Is `draft` (what the prompt holds now) what we just typed? The start of our text, or one of the agent's paste placeholders.
export function isOurDraft(draft, text) {
  const d = String(draft || '').replace(/\s+/g, ' ').trim();
  if (!d) return false;
  if (/\[(?:Image #\d+|Pasted text)/.test(d)) return true;
  const sig = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 18);
  return sig.length > 0 && d.includes(sig);
}

// Does the box hold all of our text AND more? Then somebody added to it: no further Enter, it would submit their words.
export function addedTo(draft, text) {
  const squash = (s) => String(s || '').replace(/\s+/g, '');
  const d = squash(draft), t = squash(text);
  return t.length > 0 && d.length > t.length && d.includes(t);
}

// deps: draftNow() -> the prompt's current draft (string|null), pressEnter() -> Promise, sleep(ms) -> Promise, onRetry(n)
// -> the number of extra Enters pressed. foreign(draft): the box holds a pasted block that is not this send's, so no Enter.
export async function verifyDelivered({ text, draftNow, pressEnter, sleep, onRetry = () => {}, retries = 3, waitMs = 650, foreign = () => false }) {
  let pressed = 0;
  for (let i = 0; i < retries; i++) {
    await sleep(waitMs);
    const d = await draftNow();
    if (!isOurDraft(d, text) || addedTo(d, text) || foreign(d)) return pressed;
    pressed++; onRetry(pressed);
    await pressEnter();
  }
  return pressed;
}

// Chunked-paste race (2026-10-27): tmux feeds a long paste to the TUI in ~165-char chunks, and an Enter right after the last chunk can land
// while the TUI is still flushing it, so the text stays in the composer. Before the Enter, wait until the pane has stopped changing.
export const pasteChunks = (text) => Math.max(1, Math.ceil(String(text || '').length / 165));
export const settleBudgetMs = (text) => Math.min(8000, 400 + pasteChunks(text) * 300);

// deps: capture() -> pane text, sleep(ms), now() -> ms. Resolves true when the pane was unchanged for quietMs, false at the budget.
export async function waitSettled({ capture, sleep, now = Date.now, budgetMs, quietMs = 250, pollMs = 100 }) {
  const t0 = now();
  let last = null, since = t0;
  for (;;) {
    let cur; try { cur = await capture(); } catch { return false; }
    const t = now();
    if (cur !== last) { last = cur; since = t; }
    else if (t - since >= quietMs) return true;
    if (t - t0 >= budgetMs) return false;
    await sleep(pollMs);
  }
}

// Like verifyDelivered, but awaited and honest: { pressed, submitted }. submitted is false when our text is still in the prompt after
// the last retry; null when the prompt could not be read, or is empty although it was never seen holding our text (`seen` false: a screen
// that has not caught up looks just as empty), or holds somebody else's pasted block (`foreign`): that says nothing about ours.
export async function confirmDelivered({ text, draftNow, pressEnter, sleep, onRetry = () => {}, retries = 1, waitMs = 650, seen = true, foreign = () => false }) {
  let pressed = 0;
  for (let i = 0; i <= retries; i++) {
    await sleep(waitMs);
    const d = await draftNow();
    if (d === null || (!seen && !String(d).trim())) return { pressed, submitted: null };
    if (!isOurDraft(d, text)) return { pressed, submitted: true };
    if (!addedTo(d, text) && foreign(d)) return { pressed, submitted: null };
    if (i === retries || addedTo(d, text)) break;
    pressed++; onRetry(pressed);
    await pressEnter();
  }
  return { pressed, submitted: false };
}

// A message ending in `@<path>` (every uploaded screenshot) opens Claude Code's @-file suggestion list, and the Enter then only accepts the
// suggestion: the text stays in the prompt. A trailing space closes the list, so one Enter submits (probe on Claude Code 2.1.330, 2026-11-22).
export function pasteTextOf(text) {
  const t = String(text || '');
  return /(?:^|\s)@\S+$/.test(t) ? `${t} ` : t;
}

// OpenCode reads "@" as a file-mention trigger, not as a path: its picker searches the project folder only, so a mention of an
// upload outside it ("@/home/u/.ghosty/uploads/x.png") matches nothing ("No matching items"), the message is never sent and the
// session sits empty (owner, 2026-12-03: a DeepSeek session showed "No matching items" and never answered). An OpenCode
// session gets the path written plainly; its Read tool opens the file wherever it is. Only a path-like mention is rewritten:
// an "@" inside a word (a@b.c) is text.
export function mentionAsPath(text) {
  return String(text || '').replace(/(^|\s)@(?=(?:\/|\.{1,2}\/|~\/))/g, '$1');
}
