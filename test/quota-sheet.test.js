import test from 'node:test';
import assert from 'node:assert/strict';
import { quotaSheetHtml, esc, usd, when, rel } from '../public/quota-sheet.js';

const NOW = Date.UTC(2026, 11, 3, 3, 0, 0);
const quota = { plans: [
  { plan: 'claude', price: '200 EUR/month', accounts: [
    { id: 'max', label: 'Claude Max', active: true, windows: [{ name: '5h', usedPercent: 42, resetsAt: (NOW + 4 * 3600000) / 1000 }, { name: 'week', usedPercent: 71, resetsAt: (NOW + 4 * 86400000) / 1000 }] },
    { id: 'team1', label: 'Claude Team 1', active: true, windows: [{ name: '5h', usedPercent: 18, resetsAt: (NOW + 2 * 3600000) / 1000 }] },
    { id: 'team2', label: 'Claude Team 2', active: false, windows: [{ name: 'week', usedPercent: 93, resetsAt: (NOW + 4 * 86400000) / 1000 }] },
  ] },
  { plan: 'codex', label: 'ChatGPT Plus', windows: [{ name: 'week', usedPercent: 16 }] },
] };
const credits = { ok: true, balance: 1.8, endpoints: [{ key: { usage: 8.2 } }] };
const runpod = { ok: true, balance: 18.6, spendPerHr: 0.75, hoursLeft: 24 };

test('renders one semantic table with one shared set of columns', () => {
  const html = quotaSheetHtml({ quota, credits, runpod, now: NOW });
  assert.equal((html.match(/<table/g) || []).length, 1);
  assert.match(html, /<th scope="col">Account<\/th><th scope="col">5h<\/th><th scope="col">week<\/th><th scope="col">month<\/th>/);
  assert.match(html, /Claude Max/);
  assert.match(html, /Claude Team 1/);
  assert.match(html, /Claude Team 2/);
});

test('keeps percentage and bar together with reset beneath', () => {
  const html = quotaSheetHtml({ quota, now: NOW });
  assert.match(html, /<div class="qst-metric"><strong>42%<\/strong><span class="qst-bar"><i style="width:42%"><\/i><\/span><\/div><span class="qst-reset"[^>]*>used per window, reset/);
  assert.match(html, /class="qst-quota na">—<\/td>/);
});

test('RunPod shows only balance and OpenRouter shows balance plus spent', () => {
  const html = quotaSheetHtml({ quota: { plans: [] }, credits, runpod, now: NOW });
  assert.match(html, /RunPod/);
  assert.match(html, /\$18\.60 left/);
  assert.doesNotMatch(html, /burn|empty in/);
  assert.match(html, /OpenRouter/);
  assert.match(html, /\$1\.80 left/);
  assert.match(html, /\$8\.20 spent/);
});

test('escapes account labels and preserves unknown windows', () => {
  const q = { plans: [{ plan: 'x', accounts: [{ label: '<img>', windows: [{ name: 'custom', usedPercent: 10 }] }] }] };
  const html = quotaSheetHtml({ quota: q, now: NOW });
  assert.match(html, /&lt;img&gt;/);
  assert.match(html, /custom/);
});

test('helpers remain stable', () => {
  assert.equal(esc('<a "x">'), '&lt;a &quot;x&quot;&gt;');
  assert.equal(usd(2.43), '$2.43');
  assert.match(when(NOW), /^Thu 3 Dec 03:00$/);
  assert.equal(rel(NOW + 2 * 86400000 + 21 * 3600000, NOW), '2d 21h');
});
