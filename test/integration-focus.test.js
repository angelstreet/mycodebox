// Integration detail hierarchy: one decision row, readable review feedback, expandable diagnostics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { focusHtml, viewHtml } from '../public/integration-view.js';

const held = {
  id: 'int-ui-held', repo: 'example', branch: 'fix/deployment-launcher', state: 'returned',
  outcome: 'needs_approval', branchSha: 'a'.repeat(40), needsOwner: true, session: 'example-session',
  reason: 'no reviewer passed it: flags: runs-downloaded-code', tail: 'full diagnostic output <script>',
  aiReview: { steps: [
    { name: 'reviewer-a', pass: false, ran: true, why: 'flags: runs-downloaded-code', summary: 'Executes downloaded code without pinning a commit.' },
    { name: 'reviewer-b', pass: false, ran: false, why: 'no answer from the reviewer: usage limit reached' },
  ] },
};

// Export synthetic data for isolated browser checks; no captured session content belongs in this fixture.
export const focusFixture = held;

test('approve and decline share one group in both list and detail, including confirmation states', () => {
  for (const armed of [null, held.id, `approve:${held.id}`]) {
    for (const focus of [null, held.id]) {
      const html = viewHtml({ requests: [held] }, { focus, armed });
      const group = html.match(/<div class="lv-acts iv-actions"[^>]*>([\s\S]*?)<\/div>/)?.[1];
      assert.ok(group);
      assert.equal((group.match(/<button /g) || []).length, 2);
      assert.doesNotMatch(group, /<span class="lv-acts"/);
      assert.match(group, /data-iv-approve="int-ui-held" data-iv-sha="a{40}"/);
      assert.match(group, /data-iv-cancel="int-ui-held"/);
      if (armed === held.id) assert.match(group, /tap again to decline/);
      if (armed === `approve:${held.id}`) assert.match(group, /tap again to approve a{12}/);
    }
  }
});

test('detail leads with the decision, separates reviewer feedback, and folds technical output by default', () => {
  const html = focusHtml(held);
  assert.ok(html.indexOf('iv-actions') < html.indexOf('Reviewer feedback'));
  assert.ok(html.indexOf('Reviewer feedback') < html.indexOf('Technical details'));
  assert.match(html, /A change from the session example-session waits for your approval before it can merge\./);
  assert.match(html, /reviewer-a[\s\S]*Changes requested[\s\S]*Executes downloaded code\./);
  assert.match(html, /reviewer-b[\s\S]*Unavailable[\s\S]*Usage limit reached/);
  assert.doesNotMatch(html, /class="iv-why/);
  assert.match(html, /data-iv-fold="focus:int-ui-held:reviews" open/);
  assert.match(html, /data-iv-fold="focus:int-ui-held:steps">/);
  assert.match(html, /data-iv-fold="focus:int-ui-held:technical">/);
  assert.match(html, /full diagnostic output &lt;script&gt;/);
  assert.match(html, /<dt>Commit<\/dt><dd><code>a{12}/);
});

test('fold toggles survive repaints and running checks stay visible', () => {
  const collapsed = new Set(['focus:int-ui-held:technical', 'focus:int-ui-held:reviews']);
  for (let i = 0; i < 2; i++) {
    const html = focusHtml(held, Date.now(), collapsed);
    assert.match(html, /data-iv-fold="focus:int-ui-held:technical" open/);
    assert.match(html, /data-iv-fold="focus:int-ui-held:reviews">/);
  }
  const running = focusHtml({ ...held, state: 'running', needsOwner: false, ownerApprovable: false, step: 'ai-review' });
  assert.match(running, /data-iv-fold="focus:int-ui-held:steps" open/);
  assert.match(running, /review the change/);
  assert.doesNotMatch(running, /data-iv-approve|data-iv-cancel/);
});

test('feedback falls back safely, escapes content, and keeps special approval warnings', () => {
  const html = focusHtml({ ...held, aiReview: null, aiRefused: [{ name: '<img>', why: '<script>unsafe</script>' }] });
  assert.match(html, /&lt;img&gt;/);
  assert.match(html, /&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img>|<script>/);
  const noReviews = focusHtml({ ...held, aiReview: null });
  assert.match(noReviews, /class="iv-why lv-over"/);
  assert.doesNotMatch(noReviews, /Reviewer feedback/);
  assert.match(focusHtml({ ...held, aiReading: true }), /is reading it now/);
  assert.match(focusHtml({ ...held, destructiveMigrations: ['example_table'] }), /removes or rewrites database data/);
});

test('page controls retain keyboard ownership and confirmation restores button focus', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /if \(sheetEl \|\| els\.main\.classList\.contains\('page-open'\)\) return/);
  assert.match(app, /CSS\.escape\(approve \|\| b\.dataset\.ivCancel\)[\s\S]*?\.focus\(\{ preventScroll: true \}\)/);
});

test('detail styles constrain prose and keep the two actions on one row with touch targets', () => {
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.iv-actions\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.iv-actions \.sbtn\{[^}]*min-height:var\(--iv-touch\)/);
  assert.match(css, /\.iv-focus\{[^}]*max-width:var\(--measure\)/);
  assert.match(css, /\.iv-review p\{[^}]*max-width:var\(--iv-prose\)/);
  assert.doesNotMatch(css, /prefers-color-scheme:light/, "the dashboard is dark only: the opened request must not follow the OS theme (owner 2026-12-27)");
});

test('list held rows use the same decision-first, folded diagnostics treatment', () => {
  const html = viewHtml({ requests: [held] });
  assert.ok(html.indexOf('iv-actions') < html.indexOf('Technical details'));
  assert.match(html, /A change from the session example-session waits for your approval before it can merge\./);
  assert.match(html, /data-iv-fold="row:int-ui-held:reviews" open/);
  assert.match(html, /data-iv-fold="row:int-ui-held:technical">/);
  assert.match(html, /reviewer-a[\s\S]*Changes requested[\s\S]*Executes downloaded code\./);
  assert.match(html, /reviewer-b[\s\S]*Unavailable[\s\S]*Usage limit reached/);
  assert.ok(html.indexOf('full diagnostic output') > html.indexOf('Technical details'));
  assert.match(html, /<dt>Commit<\/dt>|<span class="lv-c"><span class="lv-k">commit<\/span> <code>a{12}/);
  const expanded = viewHtml({ requests: [held] }, { collapsed: new Set(['row:int-ui-held:technical']) });
  assert.match(expanded, /data-iv-fold="row:int-ui-held:technical" open/);
  const folded = viewHtml({ requests: [held] }, { collapsed: new Set(['row:int-ui-held:reviews']) });
  assert.match(folded, /data-iv-fold="row:int-ui-held:reviews">/);
  const noReviews = viewHtml({ requests: [held.reason ? { ...held, aiReview: null } : held] });
  assert.match(noReviews, /class="lv-c lv-over iv-why"/);
  assert.doesNotMatch(noReviews, /Reviewer feedback/);
});

test('detail and list rows stay compact: one line for heading and story, shared button font, full feedback when expanded', () => {
  const list = viewHtml({ requests: [held] });
  const detail = focusHtml(held);
  assert.match(detail, /<header class="iv-heading">[\s\S]*<p class="iv-story">A change from the session example-session waits for your approval/);
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.lv-row\.iv-held \.iv-story\{[^}]*white-space:nowrap/);
  assert.match(css, /\.iv-heading\{[^}]*display:flex[^}]*align-items:baseline/);
  assert.match(css, /\.iv-review\{[^}]*display:flex[^}]*align-items:baseline/);
  assert.match(css, /\.iv-review p\{[^}]*white-space:normal[^}]*overflow-wrap:anywhere/);
  assert.doesNotMatch(css, /\.iv-review p\{[^}]*text-overflow:ellipsis/);
  assert.match(css, /\.iv-actions \.sbtn\{[^}]*font-family:var\(--iv-font\)[^}]*font-size:var\(--iv-body\)/);
  assert.match(list, /iv-review/);
});

test('expanded reviewer feedback shows the full explanation without truncation', () => {
  const long = 'Adds a lane step that commits a patch bump of the package.json/package-lock.json files on every merge, '
    + 'which rewrites the dependency manifest without a matching change to the source code and can overwrite a manual bump in flight.';
  const full = focusHtml({ ...held, aiReview: { steps: [{ name: 'opus', pass: false, ran: true, why: 'the reviewer returned it', summary: long }] } });
  assert.ok(full.includes(long));
  assert.doesNotMatch(full, /…/);
  const row = viewHtml({ requests: [{ ...held, aiReview: { steps: [{ name: 'opus', pass: false, ran: true, why: 'the reviewer returned it', summary: long }] } }] });
  assert.ok(row.includes(long));
});
