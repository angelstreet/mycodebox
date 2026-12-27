// open-list.js: a done is held while the reply or a page the session published lists items as not done (owner 2026-12-27).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openListOf, htmlToLines, sessionPagesOpen, openListFinding, openListMessage } from '../open-list.js';
import { markdownPage } from '../pages.js';
import { closingGap } from '../scripts/closing-guard-hook.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const T332 = '# Status\n\n## Where we are\n\n- 6 built\n\n## Not done yet\n\n1. A table of time per test.\n2. The 18 tests of the next batch.\n\nNothing is needed from you.\n';

test('openListOf: items under a not-done heading, bold label, inline label, and unchecked boxes', () => {
  assert.deepEqual(openListOf(T332), ['A table of time per test.', 'The 18 tests of the next batch.']);
  assert.deepEqual(openListOf('**Still open:**\n- wire the hook\n- docs\n\nDone.'), ['wire the hook', 'docs']);
  assert.deepEqual(openListOf('Remaining: the stbv1+ re-run'), ['the stbv1+ re-run']);
  assert.deepEqual(openListOf('Plan:\n- [x] step one\n- [ ] step two'), ['step two']);
});

test('openListOf: nothing open, other headings, and lists that are not open work', () => {
  assert.deepEqual(openListOf('## Not done yet\n\n- none\n'), []);
  assert.deepEqual(openListOf('Still open: nothing.'), []);
  assert.deepEqual(openListOf('## Done\n- a\n- b\n\nSuggestions:\n1. add x'), []);
  assert.deepEqual(openListOf('## Not done yet\n- a\n\n## Done\n- b'), ['a']);   // the next heading ends the list
  assert.deepEqual(openListOf('Remaining risk: low'), []);                       // a label must be the whole open-work phrase
});

test('htmlToLines: a published Markdown page reads the same as its source', () => {
  assert.deepEqual(openListOf(htmlToLines(markdownPage(T332))), ['A table of time per test.', 'The 18 tests of the next batch.']);
});

test('sessionPagesOpen: only this session\'s pages, and not a page the accept_final record postdates', () => {
  const dir = makeTmp('open-list-');
  const page = (slug, session, updatedAt, md) => {
    mkdirSync(join(dir, 'pages', slug, 'site'), { recursive: true });
    writeFileSync(join(dir, 'pages', slug, 'meta.json'), JSON.stringify({ slug, title: slug, session, updatedAt }));
    writeFileSync(join(dir, 'pages', slug, 'site', 'index.html'), markdownPage(md));
  };
  page('t332', 's1', Date.parse('2026-12-24T17:45:00Z'), T332);
  page('other', 's2', Date.parse('2026-12-24T17:45:00Z'), T332);
  page('clean', 's1', Date.parse('2026-12-24T17:45:00Z'), '# Report\n\nAll done.');
  assert.deepEqual(sessionPagesOpen(dir, 's1').map((p) => [p.slug, p.items.length]), [['t332', 2]]);
  writeFileSync(join(dir, 'accepted-final.json'), JSON.stringify({ s1: { at: '2026-12-24T18:00:00Z', by: 'owner' } }));
  assert.deepEqual(sessionPagesOpen(dir, 's1'), []);   // accepted after the page: its items were accepted
  writeFileSync(join(dir, 'accepted-final.json'), JSON.stringify({ s1: { at: '2026-12-24T17:00:00Z', by: 'owner' } }));
  assert.equal(sessionPagesOpen(dir, 's1').length, 1);   // the page changed after the accept: read again
  assert.deepEqual(sessionPagesOpen(join(dir, 'missing'), 's1'), []);
});

test('closingGap: a done line, bare or answering a question, is held by an open page list; other words are not', () => {
  const pages = [{ slug: 't332', title: 'x', items: ['The 18 tests of the next batch.'] }];
  const done = 'I fixed the page.\n\nSummary:\n- Fixed.\n\nVerification:\n1. pass — page\n\nSTATUS: done — page fixed · closing review: leftovers none · unverified none';
  const r = closingGap(done, { goal: 'make a plan' }, 'ask fable to review', 's1', undefined, '', pages);
  assert.match(r, /^Closing check: done means every goal/);
  assert.match(r, /\/p\/t332\/ lists as not done: The 18 tests/);
  assert.doesNotMatch(r, /One push only/);
  assert.match(closingGap('STATUS: done', { goal: 'x' }, 'thanks', 's1', undefined, 'STATUS: done — x', pages), /done means every goal/);
  assert.equal(closingGap('Working on it.\n\nSTATUS: running: worker w1 — next batch', { goal: 'x' }, 'go', 's1', undefined, '', pages), null);
  assert.equal(closingGap(done, { goal: 'x' }, 'go', 's1', { summary: true, review: true, openItems: false, verification: true }, '', pages), null);
  assert.equal(closingGap(done, null, 'go', 'tester-x', undefined, '', pages), null);
  assert.match(closingGap(done.replace('I fixed the page.', 'I fixed the page.\n\nNot done yet:\n- the next batch'), null, 'go', 's1'), /your reply lists as not done: the next batch/);
});

test('openListFinding / openListMessage: the done-check shape and wording', () => {
  assert.equal(openListFinding([], []), null);
  const f = openListFinding(['a'], [{ slug: 'p', items: ['b'] }]);
  assert.deepEqual(f, { open: ['your reply lists as not done: a', 'your page /p/p/ lists as not done: b'], ids: 0, list: true });
  assert.match(openListMessage(f), /^Status check: done means every goal.*One push only\.$/s);
});
