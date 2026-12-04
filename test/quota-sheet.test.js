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

test('renders the mockup subscriptions and pay-as-you-go tables', () => {
  const html = quotaSheetHtml({ quota, credits, runpod, now: NOW });
  assert.equal((html.match(/<table/g) || []).length, 2);
  assert.match(html, />Subscriptions<\/button>/);
  assert.match(html, /<th scope="col">Subscription<\/th><th scope="col">5h<\/th><th scope="col">week<\/th><th scope="col">month<\/th>/);
  assert.match(html, />Pay as you go<\/button>/);
  assert.match(html, /<th scope="col">Account<\/th><th scope="col">Left<\/th><th scope="col">Used this month<\/th>/);
  assert.match(html, /Claude Max/);
  assert.match(html, /Claude Team 1/);
  assert.match(html, /Claude Team 2/);
});

test('renders provider filter badges and filters the unified rows', () => {
  const all = quotaSheetHtml({ quota, credits, runpod, now: NOW });
  assert.match(all, /class="qsfilter" role="group" aria-label="Filter by provider"/);
  assert.match(all, /data-f="" aria-pressed="true">All/);
  assert.match(all, /data-f="anthropic" aria-pressed="false">Anthropic/);
  const filtered = quotaSheetHtml({ quota, credits, runpod, now: NOW, provider: 'openrouter' });
  assert.match(filtered, /data-f="openrouter" aria-pressed="true">OpenRouter/);
  assert.match(filtered, /OpenRouter/);
  assert.doesNotMatch(filtered, /Claude Max/);
});

test('keeps table data and provider names regular weight', () => {
  const html = quotaSheetHtml({ quota, credits, runpod, now: NOW });
  assert.doesNotMatch(html, /<b[^>]*>Claude Max/);
  assert.doesNotMatch(html, /<th[^>]*class="qst-account"[^>]*>\s*<b[^>]*>RunPod/);
});

test('keeps percentage and reset together without a visualization bar', () => {
  const html = quotaSheetHtml({ quota, now: NOW });
  assert.match(html, /<div class="qst-metric"><strong>42%<\/strong><span class="qst-meta"><span class="qst-reset"[^>]*>resets [^<]+<\/span><\/span><\/div>/);
  assert.doesNotMatch(html, /class="qst-bar"/);
  assert.match(html, /class="qst-quota na">—<\/td>/);
});

test('shows what our ledger recorded in each window, per plan and per Claude seat', () => {
  const q = { ...quota, tokens: { plans: {
    codex: { windows: { week: { tokens: 316_591_586, fresh: 15_780_769, cache: 628_804_608, calls: 4463 } } },
    claude: { accounts: {
      max: { windows: { '5h': { tokens: 63_900_000, fresh: 1_200_000, cache: 62_700_000, calls: 810, since: NOW - 3600000 } } },
      team2: { windows: { week: { tokens: 1_200_000_000, fresh: 3_000_000, cache: 1_197_000_000, calls: 900, partial: true } } },
    } },
  } } };
  const html = quotaSheetHtml({ quota: q, now: NOW });
  const body = html.split('<tbody>')[1] || '';
  const row = (name) => body.split('<tr>').find((s) => s.includes(`>${name}<`)) || '';
  assert.match(row('ChatGPT Plus'), /class="qst-tok"[^>]*>fresh 15\.8M · cache 629M<\/span>/);
  assert.match(row('Claude Max'), /class="qst-tok"[^>]*>fresh 1\.2M · cache 62\.7M<\/span>/);
  assert.match(row('Claude Max'), /title="fresh 1,200,000 tokens \(input and output\) and cache 62,700,000 tokens \(read or written\) recorded in this window, counted from [^"]+"/);
  assert.match(row('Claude Team 2'), /class="qst-tok"[^>]*>≥fresh 3M · cache 1\.2B<\/span>/);
  assert.doesNotMatch(row('Claude Team 1'), /qst-tok/);   // no count for that seat's window
});

// The number under a percentage must be of the same nature as that percentage: MiniMax counts calls, OpenCode Go
// counts money, so a token count cannot be read against it (owner 2026-12-04).
test('each cell shows the measure its own share counts', () => {
  const q = { plans: [
    { plan: 'minimax', label: 'MiniMax', windows: [{ name: '5h', usedPercent: 38 }] },
    { plan: 'opencode', label: 'OpenCode', windows: [{ name: 'week', usedPercent: 81 }] },
  ], tokens: { plans: {
    minimax: { windows: { '5h': { tokens: 76_705_968, fresh: 3_594_892, cache: 73_111_076, calls: 807 } } },
    opencode: { windows: { week: { tokens: 581_816_264, fresh: 7_260_847, cache: 121_664_896, calls: 1893 } } },
  } } };
  const html = quotaSheetHtml({ quota: q, now: NOW });
  assert.match(html, /class="qst-tok"[^>]*>807 calls<\/span>/);
  assert.match(html, /MiniMax&#39;s share counts calls, not tokens/);
  assert.match(html, /class="qst-tok qst-why"[^>]*>limit counts spend<\/span>/);
  assert.match(html, /OpenCode Go&#39;s limit counts money, not tokens/);
  assert.doesNotMatch(html, /581\.8M/);   // the token total is not read against a spend limit
});

// A seat switched inside the window: the split is not exact, and the cell says so instead of showing a near-correct
// number (owner 2026-12-04).
test('a seat switched inside the window: the number is marked approximate and the bound is in the tooltip', () => {
  const week = { tokens: 662_100_432, fresh: 3_118_583, cache: 658_981_849, calls: 6181, approx: true, approxTokens: 147_050_859 };
  const q = {
    plans: [{ plan: 'claude', accounts: [{ id: 'team2', label: 'Claude Team 2', windows: [{ name: 'week', usedPercent: 100, resetsAt: (NOW + 4 * 86400000) / 1000 }] }] }],
    tokens: { plans: { claude: { accounts: { team2: { windows: { week } } } } } },
  };
  const html = quotaSheetHtml({ quota: q, now: NOW });
  assert.match(html, /class="qst-tok"[^>]*>≈fresh 3\.1M · cache 659M<\/span>/);
  assert.match(html, /up to 147,050,859 tokens may sit on another seat/);
});

test('a window that opened before the ledger range, or rows with no seat, are floors', () => {
  const week = { tokens: 431_694_068, fresh: 2_347_811, cache: 429_710_274, calls: 4501, partial: true, unattributed: 370_644 };
  const q = {
    plans: [{ plan: 'claude', accounts: [{ id: 'team1', label: 'Claude Team 1', windows: [{ name: 'week', usedPercent: 74, resetsAt: (NOW + 4 * 86400000) / 1000 }] }] }],
    tokens: { plans: { claude: { accounts: { team1: { windows: { week } } } } } },
  };
  const html = quotaSheetHtml({ quota: q, now: NOW });
  assert.match(html, /class="qst-tok"[^>]*>≥fresh 2\.3M · cache 430M<\/span>/);
  assert.match(html, /window opened before the ledger&#39;s 14-day range/);
  assert.match(html, /370,644 tokens in this window could not be attributed to a seat/);
});

test('a token count alone never invents a plan cap', () => {
  const html = quotaSheetHtml({ quota: { ...quota, tokens: { plans: { codex: { windows: { week: { tokens: 42_000_000, fresh: 4_000_000, cache: 38_000_000, calls: 10 } } } } } }, now: NOW });
  assert.match(html, /fresh 4M · cache 38M/);
  assert.match(html, /The plan reports a share, not a token cap/);
  assert.doesNotMatch(html, /cap of 42M|max 42M/i);
});

test('RunPod shows only balance and OpenRouter shows balance plus spent', () => {
  const html = quotaSheetHtml({ quota: { plans: [] }, credits, runpod, now: NOW });
  assert.match(html, /RunPod/);
  assert.match(html, /\$18\.60/);
  assert.doesNotMatch(html, /burn|empty in/);
  assert.match(html, /OpenRouter/);
  assert.match(html, /\$1\.80/);
  assert.match(html, /\$8\.20/);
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
  assert.equal(when(NOW), `Thu 3 Dec ${String(new Date(NOW).getHours()).padStart(2, '0')}:00`);   // when() reads the host's timezone
  assert.equal(rel(NOW + 2 * 86400000 + 21 * 3600000, NOW), '2d 21h');
});

test('keeps both tables expandable and omits helpers', () => {
  const html = quotaSheetHtml({ quota, credits, collapsed: new Set(['subscriptions']) });
  assert.match(html, /class="qsprov qsusage collapsed" data-p="subscriptions"/);
  assert.match(html, /aria-expanded="false">Subscriptions/);
  assert.match(html, /aria-expanded="true">Pay as you go/);
  assert.doesNotMatch(html, /used per window|One table|means the plan/);
});

// Codex and MiniMax report a single plan with no per-account flag: a full window must turn their dot red, not leave
// it grey (owner 2026-12-04: "the small dot on the left is grey for a full account instead of red").
test('a full plan or account has the red status dot, a seat with headroom stays grey', () => {
  const q = { plans: [
    { plan: 'codex', label: 'Codex', windows: [{ name: '5h', usedPercent: 100 }, { name: 'week', usedPercent: 60 }] },
    { plan: 'minimax', label: 'MiniMax', windows: [{ name: '5h', usedPercent: 100 }] },
    { plan: 'opencode', label: 'OpenCode', windows: [{ name: '5h', usedPercent: 0 }, { name: 'week', usedPercent: 80 }] },
    { plan: 'claude', accounts: [{ id: 'team2', label: 'Claude Team 2', active: false, windows: [{ name: 'week', usedPercent: 100 }] }] },
  ] };
  const html = quotaSheetHtml({ quota: q, now: NOW });
  const body = html.split('<tbody>')[1] || '';   // the filter badges sit before it, so a provider name never matches them
  const row = (name) => body.split('<tr>').find((s) => s.includes(`>${name}<`)) || '';
  assert.match(row('Codex'), /class="qsdot out"[^>]*title="full"/);
  assert.match(row('MiniMax'), /class="qsdot out"[^>]*title="full"/);
  assert.doesNotMatch(row('OpenCode'), /qsdot (on|out)/);
  assert.match(row('Claude Team 2'), /class="qsdot out"[^>]*title="full"/);
});

 test('shows Claude account emails beneath subscription names', () => {
  const html = quotaSheetHtml({ quota: { plans: [{ plan: 'claude', accounts: [
    { id: 'team1', label: 'Claude Team1', email: 'member@example.com', planLabel: 'Team', windows: [] },
    { id: 'default', label: 'Claude Max', email: '<member>@example.com', windows: [] },
  ] }] }, now: NOW });
  assert.match(html, /Claude Team1<\/span><span class="qst-plan" data-ui-data>member@example.com<\/span>/);
  assert.match(html, /&lt;member&gt;@example.com/);
  assert.doesNotMatch(html, />Team<\/span>/);
});
