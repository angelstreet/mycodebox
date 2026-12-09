// code-copy tests. Covers:
//   - codeBlockHtml() renders a .mdcode wrapper with a copy button and the escaped code
//   - the code is HTML-escaped (a block is owner text: it must not inject markup)
//   - the button carries the aria-label / title and the clipboard icon
//   - codeTextOf() reads the text of the block's <pre> (the code, nothing else)
//   - renderMd() gives a fenced block the same copy button
//   - wireCodeCopy() is idempotent and does not throw without a DOM
//
// The click handler itself is exercised in the browser (one delegated listener on the
// document); the unit tests here cover the pure parts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { codeBlockHtml, codeCopyButtonHtml, codeTextOf, moreLabel, toggleMore, wireCodeCopy } from '../public/code-copy.js';
import { renderMd } from '../public/md.js';

test('codeBlockHtml: a code block gets a .mdcode wrapper, a <pre> and a copy button', () => {
  const html = codeBlockHtml('line 1\nline 2');
  assert.match(html, /<div class="mdcode">/);
  assert.match(html, /<pre>line 1\nline 2<\/pre>/);
  assert.match(html, /class="code-copy"/);
  // the button and the live-region bubble are siblings of the <pre>, so the copied
  // text is the code alone and the message is announced (a live region inside a button
  // is not reliably announced)
  assert.match(html, /<div class="mdcode"><button[\s\S]*<\/button><span class="code-copy-tip" role="status"><\/span><pre>/);
});

test('codeBlockHtml: the code is HTML-escaped (no markup can leak out of a block)', () => {
  const html = codeBlockHtml('<script>alert("x")</script> & \'q\'');
  assert.ok(!html.includes('<script>'), html);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &#39;q&#39;/);
});

test('codeCopyButtonHtml: the label, the tooltip and the clipboard icon', () => {
  const html = codeCopyButtonHtml();
  assert.match(html, /aria-label="Copy code"/);
  assert.match(html, /title="Copy code"/);
  assert.match(html, /<span class="code-copy-ico">/);
  assert.match(html, /<svg class="ico"[^>]*viewBox="0 0 24 24"/);
  const custom = codeCopyButtonHtml({ label: 'Copy the recipe' });
  assert.match(custom, /aria-label="Copy the recipe"/);
  assert.match(custom, /title="Copy the recipe"/);
});

test('codeTextOf: the copied text is the <pre> text, without the button', () => {
  const btn = { closest: () => ({ querySelector: () => ({ textContent: 'the code\nsecond line' }) }) };
  assert.equal(codeTextOf(btn), 'the code\nsecond line');
  // no block / no <pre>: nothing to copy
  const noPre = { closest: () => ({ querySelector: () => null }) };
  assert.equal(codeTextOf(noPre), '');
  assert.equal(codeTextOf(null), '');
});

test('renderMd: a fenced block gets the copy button', () => {
  const html = renderMd('before\n\n```\nconst a = 1;\n```\n');
  assert.match(html, /<div class="mdcode">/);
  assert.match(html, /<pre>const a = 1;<\/pre>/);
  assert.match(html, /class="code-copy"/);
});

test('wireCodeCopy: idempotent and safe without a DOM', () => {
  assert.doesNotThrow(() => { wireCodeCopy(); wireCodeCopy(); wireCodeCopy(); });
});

import { reviewHtml } from '../public/code-copy.js';
import { createCodeReviewTrial } from '../code-review-trial.js';

test('codeBlockHtml: a review button and an output area sit inside the block', () => {
  const html = codeBlockHtml('x');
  assert.match(html, /class="code-review"/);
  assert.match(html, /<pre>x<\/pre><div class="code-review-out"[^>]* hidden>/);
});

test('reviewHtml: findings, no defects, an error; all escaped', () => {
  assert.match(reviewHtml({ ok: true, findings: [{ sev: 'high', file: '3', text: '<b>x</b>' }] }), /high<\/b> line 3: &lt;b&gt;x/);
  assert.match(reviewHtml({ ok: true, findings: [] }), /No defects found/);
  assert.match(reviewHtml({ ok: false, error: 'no reply' }), /Review failed: no reply/);
});

test('reviewBlock: parses the reply, rejects empty code, caps per day, reports a model error', async () => {
  let reply = { ok: true, text: 'FINDING high 3 null deref when x is empty' };
  const t = createCodeReviewTrial({ stateDir: '/tmp/crb-none', cfg: () => ({ maxBlocksPerDay: 2 }), ask: async () => reply });
  assert.equal((await t.reviewBlock('  ')).status, 400);
  const r = await t.reviewBlock('code');
  assert.deepEqual(r.findings, [{ sev: 'high', file: '3', text: 'null deref when x is empty' }]);
  reply = { ok: false, error: 'down' };
  assert.equal((await t.reviewBlock('code')).status, 502);
  assert.equal((await t.reviewBlock('code')).status, 429);
});

test('a long code block starts collapsed with a Show all footer; a short one keeps the old markup', () => {
  assert.ok(!codeBlockHtml('a\nb').includes('code-more'), 'a short block needs no footer');
  const code = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  const html = codeBlockHtml(code);
  assert.match(html, /class="mdcode has-more collapsed"/);
  // the footer follows the <pre> (outside it), so the copied/reviewed text stays the code alone
  assert.match(html, /<\/pre><button type="button" class="code-more" aria-expanded="false" data-lines="30" title="Show all 30 lines">Show all 30 lines<\/button><div class="code-review-out"/);
  assert.match(html, /line 29/, 'the whole block stays in the DOM: copy and review read it');
});

test('moreLabel: the footer says what the click will do', () => {
  assert.equal(moreLabel(42, true), 'Show all 42 lines');
  assert.equal(moreLabel(42, false), 'Show fewer lines');
});

test('toggleMore: a click expands the block and a second click collapses it again', () => {
  const classes = new Set(['has-more', 'collapsed']);
  const more = {
    dataset: { lines: '30' },
    textContent: 'Show all 30 lines',
    title: 'Show all 30 lines',
    attrs: {},
    closest: () => ({
      classList: { toggle: (c) => (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) },
    }),
    setAttribute(k, v) { this.attrs[k] = v; },
  };
  assert.equal(toggleMore(more), true);          // expanded
  assert.ok(!classes.has('collapsed'));
  assert.equal(more.textContent, 'Show fewer lines');
  assert.equal(more.attrs['aria-expanded'], 'true');
  assert.equal(toggleMore(more), false);         // collapsed again
  assert.ok(classes.has('collapsed'));
  assert.equal(more.textContent, 'Show all 30 lines');
  assert.equal(more.attrs['aria-expanded'], 'false');
  assert.equal(toggleMore(null), false);         // no block: nothing to do
});
