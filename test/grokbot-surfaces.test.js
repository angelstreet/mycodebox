// Grok Bot on the three surfaces: the top-bar chip, the quota sheet row and filter chip, and the usage page (provider card, Per Quota).
// Placeholders only (public repo). The figure is a share of the included weekly usage, never tokens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { grokbotChip } from '../public/quota-chips.js';
import { quotaSheetHtml } from '../public/quota-sheet.js';
import { providerCardsHtml, quotaHtml } from '../public/usage-view.js';

const NOW = Date.parse('2026-12-11T10:00:00Z');
const snap = (o = {}) => ({ plan: 'Premium', weeklyLimitUsedPct: 4.9, sharedWithOtherApps: true, resetsAt: '2026-12-18T07:44:00Z',
  additionalCreditsUsd: 0, onDemandNote: 'none', pageUrl: 'https://example.invalid/page', ...o });

test('top bar chip: rounded weekly share, level colour, nothing without a snapshot, dimmed after the reset', () => {
  assert.equal(grokbotChip(null, NOW), '');
  assert.equal(grokbotChip({ plan: 'Premium' }, NOW), '');
  const h = grokbotChip(snap(), NOW);
  assert.match(h, /<b>grokbot<\/b>/);
  assert.match(h, /qi ok">5%<small>wk<\/small>/);
  assert.match(h, /not tokens/);
  assert.match(grokbotChip(snap({ weeklyLimitUsedPct: 96 }), NOW), /qi crit">96%/);
  assert.match(grokbotChip(snap({ resetsAt: '2026-12-10T00:00:00Z' }), NOW), /qi ok old/);
});

test('quota sheet: Grok Bot filter chip and a Subscriptions row with plan, week share, reset and note; dashes elsewhere', () => {
  const html = quotaSheetHtml({ grokbot: snap(), now: NOW });
  assert.match(html, /data-f="grokbot"[^>]*>Grok Bot</);
  assert.match(html, /qsdot[^>]*><\/i><span data-ui-data>Grok Bot<\/span><span class="qst-plan"[^>]*>Premium</);
  assert.match(html, /<strong>5%<\/strong>/);
  assert.match(html, /resets Fri,? 18 Dec/);
  assert.match(html, /shared with other apps/);
  assert.equal((html.match(/<td class="qst-quota na">—<\/td>/g) || []).length, 2);   // 5h and month
  const only = quotaSheetHtml({ grokbot: snap(), now: NOW, provider: 'grokbot' });
  assert.match(only, /Grok Bot/);
  assert.doesNotMatch(only, /Claude|Codex/);
  assert.equal(quotaSheetHtml({ now: NOW }).includes('Grok Bot'), false);
});

test('usage page: provider card and a Per Quota plan, labelled as a share of included usage', () => {
  const cards = providerCardsHtml(null, 'week', [], {}, snap());
  assert.match(cards, /Grok Bot/);
  assert.match(cards, /5%<span class="dim"> wk/);
  assert.match(cards, /not tokens/);
  assert.equal(providerCardsHtml(null, 'week', [], {}, null), '');
  assert.equal(providerCardsHtml(null, 'week', [], { f: { agent: 'claude' } }, snap()), '');
  const q = quotaHtml(null, null, {}, snap());
  assert.match(q, /Grok Bot/);
  assert.match(q, /share of included usage, shared with other apps/);
  assert.match(q, /Premium/);
  assert.doesNotMatch(quotaHtml(null, null, { f: { agent: 'claude' } }, snap()), /Grok Bot/);
  assert.match(quotaHtml(null, null, {}, null), /no quota reading yet/);
});
