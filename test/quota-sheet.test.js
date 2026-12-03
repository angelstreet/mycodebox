import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quotaSheetHtml, usd, when, rel, monthName, dayText, esc, PROVIDERS } from '../public/quota-sheet.js';
import { qLevel } from '../public/quota-level.js';

// The quota sheet (owner 2026-12-02): one section per provider, subscription apart from API.
// It renders pure HTML over the same payloads the sheet reads, so every assertion here is on a string.

const NOW = Date.UTC(2026, 11, 3, 3, 0, 0);   // Thu 3 Dec 2026, 03:00 UTC
const HOUR = 3600000;

const win = (o = {}) => ({ name: '5h', usedPercent: 10, resetsAt: Math.floor((NOW + 4 * HOUR) / 1000), ...o });

const quota = (o = {}) => ({
  plans: [
    { plan: 'claude', label: 'Claude (Team joachim)', price: '200 EUR/month', source: 'status-line hook', at: NOW,
      accounts: [
        { id: 'team1', label: 'Team joachim', active: true, at: NOW, windows: [win({ name: '5h', usedPercent: 0 }), win({ name: 'week', usedPercent: 100 })] },
        { id: 'team2', label: 'Team contact', active: false, at: NOW, windows: [win({ name: 'week', usedPercent: 12 })] },
      ] },
    { plan: 'codex', label: 'Codex', price: '20 EUR/month (ChatGPT Plus)', source: 'codex app-server', at: NOW, windows: [win({ name: 'week', usedPercent: 16 })] },
    { plan: 'minimax', label: 'MiniMax', price: '40 EUR/month (Token Plan)', source: 'minimax coding_plan/remains', at: NOW, windows: [win({ name: 'week', usedPercent: 61 })] },
  ],
  ...o,
});

// Obvious placeholders, not the live orgs and not the real spend: this repo is public.
const apiCredit = (o = {}) => ({
  ok: true, month: '2026-12',
  orgs: [
    { org: 'org_1', label: 'Example API org one', budgetUsd: 900, spentUsd: 12.34, leftUsd: 887.66, usedPercent: 1.37, creditLeftUsd: 900.5, creditUsd: 100, creditAt: new Date(NOW).toISOString(), source: 'Example cost analytics', refreshedAt: new Date(NOW).toISOString() },
    { org: 'org_2', label: 'Example API org two', budgetUsd: 200, spentUsd: 10, leftUsd: 190, usedPercent: 5, creditLeftUsd: -1, creditUsd: 0, creditAt: new Date(NOW).toISOString(), source: 'Example cost analytics', refreshedAt: new Date(NOW).toISOString() },
  ],
  ...o,
});

const sheet = (o = {}) => quotaSheetHtml({ quota: quota(o.quota), apiCredit: apiCredit(o.apiCredit), now: NOW });

test('one section per provider, in the known order', () => {
  const html = sheet();
  const order = [...html.matchAll(/<b>(Anthropic|OpenAI|MiniMax)<\/b>/g)].map((m) => m[1]);
  assert.deepEqual(order, ['Anthropic', 'OpenAI', 'MiniMax']);
  assert.equal((html.match(/<section class="qsprov"/g) || []).length, 3);
});

test('the provider list is the one the sheet knows', () => {
  assert.deepEqual(PROVIDERS.map((p) => p.id), ['anthropic', 'openai', 'minimax']);
});

test('subscription and API are two separate groups', () => {
  const html = sheet();
  assert.equal((html.match(/<span class="qstag">Subscription<\/span>/g) || []).length, 3);
  // The API group belongs to Anthropic only: the sheet reads Anthropic's Admin API.
  assert.equal((html.match(/<span class="qstag api">API<\/span>/g) || []).length, 1);
  assert.match(html, /qstag api">API<\/span>.*pay per token · December/s);
});

test('a subscription shows a flat fee and percentage windows', () => {
  const html = sheet();
  assert.match(html, /Claude Max · 200 EUR\/month/);
  assert.match(html, /ChatGPT Plus · 20 EUR\/month/);
  assert.match(html, /MiniMax Token Plan · 40 EUR\/month/);
  assert.match(html, /100%/);        // the weekly window is full
  assert.match(html, /16%/);         // codex week
});

test('the row is the value itself, with no bar (owner 2026-12-03)', () => {
  const html = sheet();
  assert.doesNotMatch(html, /qbar/);                 // no bar anywhere in the sheet
  // one row: name | value | when
  assert.match(html, /<span class="qsrow-n">week<\/span><span class="qsrow-p">100%<\/span><span class="qsrow-t dim"/);
  assert.match(html, /<span class="qsrow-n">spent<\/span><span class="qsrow-p">\$12\.34<\/span>/);
});

test('an API row shows dollars, never a percentage', () => {
  const html = sheet();
  assert.match(html, /\$900\.00 \/ month/);
  assert.match(html, /\$12\.34/);
  assert.match(html, /\$887\.66 left/);
  assert.match(html, /\$900\.50/);
  assert.match(html, /prepaid left/);
  // The month total adds the two orgs.
  assert.match(html, /\$22\.34 spent this month/);
});

test('negative prepaid credit is shown as a loss', () => {
  const html = sheet();
  assert.match(html, /-\$1\.00/);
  assert.match(html, /prepaid used up/);
});

test('the source line is written once for the API group', () => {
  const html = sheet();
  assert.equal((html.match(/Example cost analytics/g) || []).length, 1);
});

test('a blocked account says until when, and keeps the reason in the tooltip', () => {
  const q = quota();
  q.plans[0].accounts[0].mark = { until: NOW + 2 * HOUR, reason: 'usage limit stop in manager' };
  const html = quotaSheetHtml({ quota: q, apiCredit: apiCredit(), now: NOW });
  assert.match(html, /blocked until/);
  assert.match(html, /title="usage limit stop in manager"/);
});

test('an expired mark is not shown', () => {
  const q = quota();
  q.plans[0].accounts[0].mark = { until: NOW - HOUR, reason: 'old stop' };
  const html = quotaSheetHtml({ quota: q, apiCredit: apiCredit(), now: NOW });
  assert.doesNotMatch(html, /blocked until/);
});

test('the provider chip reads the worst window of that provider', () => {
  const html = sheet();
  assert.match(html, /<span class="qschip crit">full<\/span>/);       // claude week is 100%
  assert.match(html, /<span class="qschip ok">16% used<\/span>/);      // codex week
  assert.match(html, /<span class="qschip ok">61% used<\/span>/);      // minimax week
});

test('a plan with no reading yet says so instead of an empty row', () => {
  const html = quotaSheetHtml({ quota: { plans: [{ plan: 'codex', label: 'Codex', price: '20 EUR/month', windows: [], error: 'login expired, open the tool once' }] }, apiCredit: null, now: NOW });
  assert.match(html, /login expired, open the tool once/);
  assert.match(html, /qsrow na/);
});

test('an unread API report says it is reading, a failed one says it failed', () => {
  const reading = quotaSheetHtml({ quota: quota(), apiCredit: null, now: NOW });
  assert.match(reading, /reading the Admin API cost report/);
  const failed = quotaSheetHtml({ quota: quota(), apiCredit: { ok: false, error: 'http 401' }, now: NOW });
  assert.match(failed, /API credit not read: http 401/);
  assert.doesNotMatch(failed, /reading the Admin API/);
});

test('no quota at all is an empty sheet, not an error', () => {
  const html = quotaSheetHtml({ quota: { plans: [] }, apiCredit: null, now: NOW });
  assert.match(html, /qsempty/);
});

test('an unknown plan still gets its own section', () => {
  const html = quotaSheetHtml({ quota: { plans: [{ plan: 'other', label: 'Other plan', price: '9 EUR/month', windows: [win()] }] }, apiCredit: null, now: NOW });
  assert.match(html, /Other plan/);
  assert.match(html, /<section class="qsprov"/);
});

test('the HTML escapes what the payloads carry', () => {
  const q = quota();
  q.plans[0].accounts[0].label = '<img src=x onerror=1>';
  const html = quotaSheetHtml({ quota: q, apiCredit: apiCredit(), now: NOW });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('the names read from the config are marked as values, not as words of the interface', () => {
  // The UI review judges every bold label as a word of the interface; a seat name and an org name are values, so they
  // carry data-ui-data and are not judged (and a public page must not carry an operator name at all).
  const html = sheet();
  assert.equal((html.match(/data-ui-data/g) || []).length, 4);   // two seats and two orgs
  assert.match(html, /<b data-ui-data>Team joachim<\/b>/);
  assert.match(html, /<b data-ui-data>Example API org one<\/b>/);
});

test('each provider folds away (owner 2026-12-03)', () => {
  const html = sheet();
  // the provider name is the fold control, so it is a button that says whether it is open
  assert.match(html, /<button class="qsprov-t" aria-expanded="true"><i class="adot claude"><\/i><b>Anthropic<\/b><\/button>/);
  assert.equal((html.match(/class="qsprov-t"/g) || []).length, 3);
  assert.equal((html.match(/class="qsb"/g) || []).length, 3);       // the foldable part of each section
  assert.match(html, /<span class="qschev" aria-hidden="true">▾<\/span>/);
  // a folded provider is drawn folded, so a refresh keeps it folded
  const folded = quotaSheetHtml({ quota: quota(), apiCredit: apiCredit(), now: NOW, collapsed: ['openai'] });
  assert.match(folded, /<section class="qsprov collapsed" data-p="openai">/);
  assert.match(folded, /<button class="qsprov-t" aria-expanded="false"><i class="adot codex"><\/i><b>OpenAI<\/b><\/button>/);
  assert.match(folded, /<section class="qsprov" data-p="anthropic">/);   // the others stay open
});

test('helpers', () => {
  assert.equal(esc('<a "x">'), '&lt;a &quot;x&quot;&gt;');
  assert.equal(qLevel(null), 'na');
  assert.equal(qLevel(79), 'ok');
  assert.equal(qLevel(85), 'warn');
  assert.equal(qLevel(100), 'crit');
  assert.equal(usd(2.43), '$2.43');
  assert.equal(usd(-0.11), '-$0.11');
  assert.equal(usd(null), '?');
  assert.equal(monthName('2026-12'), 'December');
  assert.equal(monthName('nope'), '');
  assert.equal(rel(NOW + 2 * 86400000 + 21 * HOUR, NOW), '2d 21h');
  assert.equal(rel(NOW + 37 * 60000, NOW), '37m');
  assert.match(when(NOW), /^Thu 3 Dec 03:00$/);
});

test('a broken timestamp never prints "Invalid Date"', () => {
  assert.equal(dayText('nonsense'), '');
  assert.equal(dayText(undefined), '');
  assert.match(dayText('2026-12-03T02:54:23Z'), /^Thu 3 Dec 02:54$/);
});

test('an org with a known spend but no percentage is not greyed out', () => {
  const c = apiCredit();
  delete c.orgs[0].usedPercent;
  const html = quotaSheetHtml({ quota: quota(), apiCredit: c, now: NOW });
  assert.match(html, /qsrow ok">\s*<span class="qsrow-n">spent/);
  assert.doesNotMatch(html, /qsrow na">\s*<span class="qsrow-n">spent/);
});

// ---------- suggestion 3: the thresholds live once (public/quota-level.js) ----------

test('the thresholds live in one file, not in the bar and the sheet', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const sheetSrc = readFileSync(new URL('../public/quota-sheet.js', import.meta.url), 'utf8');
  // neither file defines a level of its own any more
  assert.doesNotMatch(app, /const qLevel\s*=/);
  assert.doesNotMatch(sheetSrc, /const qLevel\s*=/);
  // and both read the same one
  assert.match(app, /import \{ qLevel[^}]*\} from '\/quota-level\.js'/);
  assert.match(sheetSrc, /import \{ qLevel[^}]*\} from '\.\/quota-level\.js'/);
});
