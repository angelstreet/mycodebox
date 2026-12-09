// A clipboard button on every code block (the fenced blocks of a conversation in the
// reader, of a task document, of the ask popup and of the other .mdbody surfaces).
// One tap copies the block's exact text; the icon swaps to a check and a small bubble
// says "Copied" (or "Copy failed"), the same way the .copy-prompt button does.
//
// The text is read back from the block's own <pre> (codeTextOf), so a long block is
// never stored twice in the DOM. The button is a sibling of the <pre> inside the
// .mdcode wrapper, so the copied text is the code and nothing else.
//
// The click handler is one delegated listener on the document (wireCodeCopy()), so it
// catches every current and future block without per-render wiring. The modern
// Invoker-Command markup (command + commandfor) is not used here: the dashboard is read
// on phones whose Safari has no CommandEvent yet, and this codebase already copies with
// a delegated click listener (public/copy-prompt.js), so one path serves every browser.

import { icon } from './icons.js';
import { copyText } from './copy-prompt.js';
import { esc } from './escape.js';
import { sendJson, readJson } from './http.js';


// The button markup. The label is what the owner reads on the button (aria + tooltip);
// the icon inside is decorative (the aria-hidden svg of public/icons.js).
export function codeCopyButtonHtml({ label = 'Copy code' } = {}) {
  return `<button type="button" class="code-copy" aria-label="${esc(label)}" title="${esc(label)}"><span class="code-copy-ico">${icon('clipboard', 14)}</span></button>`;
}

// The review button next to the copy one: it sends the block to a model that lists real defects.
export function codeReviewButtonHtml({ label = 'Review code' } = {}) {
  return `<button type="button" class="code-review" aria-label="${esc(label)}" title="${esc(label)}"><span class="code-review-ico">${icon('search', 14)}</span></button>`;
}

// A block taller than this starts collapsed, with a footer that shows it all (owner 2026-12-09: "code block … is
// often big"). Twenty lines is about a card's height in the reader; a few very long wrapped lines count too.
export const COLLAPSE_LINES = 20;
const COLLAPSE_CHARS = 1800;
// The footer's words for a state (pure, so the toggle is tested without a DOM).
export const moreLabel = (lines, collapsed) => (collapsed ? `Show all ${lines} lines` : 'Show fewer lines');

// A code block with its copy button, its bubble and (for a long block) the Show all footer:
//   <div class="mdcode"><button/><span class="code-copy-tip" role="status"/><pre>…</pre><button class="code-more"/></div>
// The bubble lives outside the button (a button's children are presentational, so a live
// region inside one is not reliably announced) and stays empty until a copy. The footer
// follows the <pre> instead of sitting inside it, and the copy/review buttons still read
// the whole <pre>, so collapsing never changes what is copied or reviewed.
export function codeBlockHtml(code, { label = 'Copy code' } = {}) {
  const lines = String(code).split('\n').length;
  const big = lines > COLLAPSE_LINES || String(code).length > COLLAPSE_CHARS;
  const more = big
    ? `<button type="button" class="code-more" aria-expanded="false" data-lines="${lines}" title="Show all ${lines} lines">${moreLabel(lines, true)}</button>`
    : '';
  return `<div class="mdcode${big ? ' has-more collapsed' : ''}">${codeCopyButtonHtml({ label })}${codeReviewButtonHtml()}<span class="code-copy-tip" role="status"></span><pre>${esc(code)}</pre>${more}<div class="code-review-out" role="status" hidden></div></div>`;
}

// The text a block copies: the <pre>'s own text (no button text, no markup).
export function codeTextOf(btn) {
  const pre = btn?.closest?.('.mdcode')?.querySelector?.('pre');
  return pre?.textContent ?? '';
}

// One Show all / Show fewer click on a block's footer (pure DOM calls, tested with fakes).
// -> true when the block is now expanded.
export function toggleMore(more) {
  const box = more?.closest?.('.mdcode');
  if (!box) return false;
  const collapsed = box.classList.toggle('collapsed');
  const words = moreLabel(Number(more.dataset?.lines) || 0, collapsed);
  more.textContent = words;
  more.title = words;
  more.setAttribute?.('aria-expanded', String(!collapsed));
  return !collapsed;
}

const timers = new WeakMap();
let lastMessage = '';

// The feedback of one copy: the icon (check on success), the bubble text (both
// outcomes) and the data attribute the stylesheet paints. The message repeats with a
// no-break space so VoiceOver announces it again (it skips an identical message).
function report(btn, ok) {
  const tip = btn.parentElement?.querySelector?.('.code-copy-tip');
  let message = ok ? 'Copied' : 'Copy failed';
  if (message === lastMessage) message += '\u00a0';
  lastMessage = message;
  clearTimeout(timers.get(btn));     // a second tap restarts the feedback, it does not stack it
  btn.removeAttribute('data-copied');
  btn.removeAttribute('data-failed');
  if (tip) tip.textContent = '';
  btn.setAttribute(ok ? 'data-copied' : 'data-failed', '');
  if (tip) {
    const write = () => { if (tip.isConnected) tip.textContent = message; };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(write); else write();
  }
  const ico = btn.querySelector('.code-copy-ico');
  if (ico) ico.innerHTML = ok ? icon('check', 14) : icon('clipboard', 14);
  timers.set(btn, setTimeout(() => {
    btn.removeAttribute('data-copied');
    btn.removeAttribute('data-failed');
    if (tip?.isConnected) tip.textContent = '';
    const back = btn.querySelector('.code-copy-ico');
    if (back?.isConnected) back.innerHTML = icon('clipboard', 14);
  }, 2000));
}

// The findings as plain rows (pure, so it is tested without a DOM).
export function reviewHtml(r) {
  if (!r?.ok) return `<p class="cr-err">Review failed: ${esc(r?.error || 'no answer')}</p>`;
  const rows = (r.findings || []).map((f) => `<li class="cr-${esc(f.sev)}"><b>${esc(f.sev)}</b>${f.file && f.file !== '-' ? ` line ${esc(f.file)}` : ''}: ${esc(f.text)}</li>`).join('');
  return (rows ? `<ul>${rows}</ul>` : '<p class="cr-ok">No defects found.</p>') + (r.cut ? '<p class="cr-note">Only the start of the block was read.</p>' : '');
}

async function reviewBlock(btn) {
  const out = btn.closest('.mdcode')?.querySelector('.code-review-out');
  const code = codeTextOf(btn);
  if (!out || !code || btn.disabled) return;
  btn.disabled = true;
  out.hidden = false;
  out.innerHTML = '<p class="cr-note">Reviewing…</p>';
  try {
    const res = await sendJson('/api/code-review/block', { code });
    out.innerHTML = reviewHtml(await readJson(res, { ok: false, error: `HTTP ${res.status}` }));
  } catch (err) { out.innerHTML = reviewHtml({ ok: false, error: err.message }); }
  btn.disabled = false;
}

let wired = false;
// Idempotent: safe to call from every render path. One document-level delegated
// listener, so blocks created later are picked up without a re-wire. No-op outside
// the browser (the module is also imported from node tests, which run without a DOM).
export function wireCodeCopy() {
  if (wired) return;
  wired = true;
  if (typeof document === 'undefined') return;
  document.addEventListener('click', async (e) => {
    if (e.defaultPrevented) return;      // another handler already took the click
    const more = e.target?.closest?.('.code-more');
    if (more) {
      e.preventDefault();
      e.stopPropagation();
      toggleMore(more);
      return;
    }
    const rv = e.target?.closest?.('.code-review');
    if (rv) { e.preventDefault(); e.stopPropagation(); reviewBlock(rv); return; }
    const btn = e.target?.closest?.('.code-copy');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();   // the button must not bubble into the reader's own click handlers
    const text = codeTextOf(btn);
    if (!text) return;
    const ok = await copyText(text);
    report(btn, ok);
  });
}
