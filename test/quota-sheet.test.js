import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quotaSheetHtml, usd, when, rel, monthName, dayText, esc, PROVIDERS, usdRate, hoursText, atText, compactReset } from '../public/quota-sheet.js';
import { qLevel, usdLevel, OPENROUTER_LOW_USD, RUNPOD_LOW_USD } from '../public/quota-level.js';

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
    { plan: 'opencode', label: 'OpenCode', price: '20 EUR/month (OpenCode Go)', source: 'status-line hook', at: NOW, windows: [win({ name: 'week', usedPercent: 33 }), win({ name: 'month', usedPercent: 8 })] },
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
  const order = [...html.matchAll(/<b>(Anthropic|OpenAI|MiniMax|OpenCode)<\/b>/g)].map((m) => m[1]);
  assert.deepEqual(order, ['Anthropic', 'OpenAI', 'MiniMax', 'OpenCode']);
  assert.equal((html.match(/<section class="qsprov"/g) || []).length, 4);
});

test('the provider list is the one the sheet knows', () => {
  assert.deepEqual(PROVIDERS.map((p) => p.id), ['anthropic', 'openai', 'minimax', 'opencode']);
});

test('subscription and API are two separate groups', () => {
  const html = sheet();
  assert.equal((html.match(/<span class="qstag">Subscription<\/span>/g) || []).length, 4);
  // The API group belongs to Anthropic only: the sheet reads Anthropic's Admin API.
  assert.equal((html.match(/<span class="qstag api">API<\/span>/g) || []).length, 1);
  assert.match(html, /qstag api">API<\/span>.*pay per token · December/s);
});

test('horizontal accounts keep plans, status and each window in separate columns', () => {
  const q = quota();
  q.plans[0].accounts.unshift({ id: 'default', label: 'Default', email: 'personal@example.test', windows: [win()] });
  q.plans[0].accounts[1].email = 'team@example.test';
  const html = quotaSheetHtml({ quota: q, now: NOW });
  const sub = html.match(/<table class="qst qst-sub">[\s\S]*?<\/table>/)[0];
  assert.equal((sub.match(/<tr>/g) || []).length, 4); // header + one row per account
  assert.match(sub, /<th scope="col">Account<\/th><th scope="col">Plan<\/th>/);
  assert.match(sub, /5h \/ reset/);
  assert.match(sub, /week \/ reset/);
  assert.match(sub, /personal@example.test.*Max · €200\/mo/s);
  assert.match(sub, /team@example.test.*qst-plan">Team<\/td>/s);
  assert.equal((sub.match(/€200/g) || []).length, 1);
  assert.match(sub, /<strong class="crit">100%<\/strong>/);
  assert.doesNotMatch(html, /qbar|rowspan|blocked until/);
  assert.match(html, /ChatGPT Plus · €20\/mo/);
  assert.match(html, /Token Plan · €40\/mo/);
});

test('every seat shows the same windows, and a window the reading left out says why', () => {
  // Owner, 2026-12-03: "the two team accounts should both show 5h and the weekly limit". They do: the seat whose
  // reading reported the weekly window alone gets the 5-hour column too, and the cell says why.
  const q = quota();
  for (const a of q.plans[0].accounts) a.expected = ['5h', 'week'];
  const html = quotaSheetHtml({ quota: q, now: NOW });
  const sub = html.match(/<table class="qst qst-sub">[\s\S]*?<\/table>/)[0];
  // the same two columns for every seat, so the two seats are read side by side
  assert.match(sub, /<th scope="col">5h \/ reset<\/th><th scope="col">week \/ reset<\/th>/);
  // the missing window carries the reason
  assert.match(sub, /title="not reported: no open 5-hour window">—<\/td>/);
  // and the reason stands under the table as well: the compact cell keeps only the dash, and the owner reads on a phone
  assert.match(html, /— = not reported: the 5-hour window opens with the seat&#39;s use and lasts five hours\./);
  // the seat that reports both windows has no missing cell
  assert.equal((sub.match(/not reported/g) || []).length, 1);
});

test('a seat with no reading yet says so, and is not called used up', () => {
  const q = quota();
  q.plans[0].accounts = [
    { id: 'team1', label: 'Team joachim', active: true, at: NOW, expected: ['5h', 'week'], windows: [win({ name: '5h' }), win({ name: 'week' })] },
    { id: 'team2', label: 'Team contact', active: false, expected: ['5h', 'week'], windows: [] },
  ];
  const html = quotaSheetHtml({ quota: q, now: NOW });
  const sub = html.match(/<table class="qst qst-sub">[\s\S]*?<\/table>/)[0];
  assert.match(sub, /no reading yet/);
  assert.doesNotMatch(sub, /not reported/);
  assert.doesNotMatch(html, /not reported: the 5-hour window/);
  assert.doesNotMatch(sub, /used up/);
});

test('an API row shows dollars, never a percentage', () => {
  const html = sheet();
  assert.match(html, /\$900\.00/);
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

test('reading sources remain available as table tooltips', () => {
  assert.match(sheet(), /title="codex app-server, read /);
});

test('blocked accounts do not repeat reset times under the row', () => {
  const q = quota();
  q.plans[0].accounts[0].mark = { until: NOW + 2 * HOUR, reason: 'usage limit stop' };
  const html = quotaSheetHtml({ quota: q, now: NOW });
  assert.doesNotMatch(html, /blocked until|qst-mark/);
  assert.match(html, /100%/);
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
  assert.match(html, /no reading yet|login expired/);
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
  assert.equal((html.match(/data-ui-data/g) || []).length, 7);   // five account rows and two orgs
  assert.match(html, /<b data-ui-data>Team joachim<\/b>/);
  assert.match(html, /<b data-ui-data>Example API org one<\/b>/);
});

test('each provider folds away (owner 2026-12-03)', () => {
  const html = sheet();
  // the provider name is the fold control, so it is a button that says whether it is open
  assert.match(html, /<button class="qsprov-t" aria-expanded="true"><i class="adot claude"><\/i><b>Anthropic<\/b><\/button>/);
  assert.equal((html.match(/class="qsprov-t"/g) || []).length, 4);
  assert.equal((html.match(/class="qsb"/g) || []).length, 4);       // the foldable part of each section
  assert.match(html, /<span class="qschev" aria-hidden="true">▾<\/span>/);
  // a folded provider is drawn folded, so a refresh keeps it folded
  const folded = quotaSheetHtml({ quota: quota(), apiCredit: apiCredit(), now: NOW, collapsed: ['openai'] });
  assert.match(folded, /<section class="qsprov collapsed" data-p="openai">/);
  assert.match(folded, /<button class="qsprov-t" aria-expanded="false"><i class="adot codex"><\/i><b>OpenAI<\/b><\/button>/);
  assert.match(folded, /<section class="qsprov" data-p="anthropic">/);   // the others stay open
});

test('a badge row at the top filters per provider (owner 2026-12-03)', () => {
  const html = sheet();
  // one badge per provider section, plus "All" first; each carries the section id as data-f
  assert.match(html, /<div class="qsfilter" role="group" aria-label="Filter by provider">/);
  assert.match(html, /<button class="qsfb on" data-f="" aria-pressed="true">All<\/button>/);
  assert.match(html, /<button class="qsfb" data-f="anthropic" aria-pressed="false">Anthropic<\/button>/);
  assert.match(html, /<button class="qsfb" data-f="openai" aria-pressed="false">OpenAI<\/button>/);
  assert.equal((html.match(/class="qsfb/g) || []).length, 5);   // All + the four providers
});

test('selecting a provider shows only its section, and the way back stays', () => {
  const html = quotaSheetHtml({ quota: quota(), apiCredit: apiCredit(), now: NOW, provider: 'openai' });
  assert.equal((html.match(/<section class="qsprov"/g) || []).length, 1);
  assert.match(html, /<section class="qsprov" data-p="openai">/);
  assert.doesNotMatch(html, /data-p="anthropic"/);
  // the active badge is the one pressed, and "All" is still there to clear the filter
  assert.match(html, /<button class="qsfb on" data-f="openai" aria-pressed="true">OpenAI<\/button>/);
  assert.match(html, /<button class="qsfb" data-f="" aria-pressed="false">All<\/button>/);
});

test('the filter covers OpenRouter and RunPod too, and an id that no longer matches falls back to All', () => {
  const all = { quota: quota(), credits: credits(), runpod: runpod(), now: NOW };
  assert.match(quotaSheetHtml({ ...all, provider: 'runpod' }), /data-p="runpod"/);
  assert.doesNotMatch(quotaSheetHtml({ ...all, provider: 'runpod' }), /data-p="openrouter"/);
  // a provider whose reading went away must not leave the bar with no badge pressed: it shows every section again
  const stale = quotaSheetHtml({ ...all, provider: 'nope' });
  assert.match(stale, /<button class="qsfb on" data-f="" aria-pressed="true">All<\/button>/);
  assert.match(stale, /data-p="anthropic"/);
  assert.match(stale, /data-p="runpod"/);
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
  assert.match(html, /qst-val ok"[^>]*>\$12\.34/);
  assert.doesNotMatch(html, /qst-val na">\$12\.34/);
});

// ---------- suggestion 3: the thresholds live once (public/quota-level.js) ----------

test('the thresholds live in one file, not in the bar and the sheet', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const sheetSrc = readFileSync(new URL('../public/quota-sheet.js', import.meta.url), 'utf8');
  // neither file defines a level of its own any more
  assert.doesNotMatch(app, /const qLevel\s*=/);
  assert.doesNotMatch(sheetSrc, /const qLevel\s*=/);
  assert.doesNotMatch(app, /balance <= 2\b/);
  assert.doesNotMatch(readFileSync(new URL('../public/jev-view.js', import.meta.url), 'utf8'), /balance <= 2\b/);
  // and both read the same one
  assert.match(app, /import \{ qLevel[^}]*\} from '\/quota-level\.js'/);
  assert.match(sheetSrc, /import \{ qLevel[^}]*\} from '\.\/quota-level\.js'/);
});

test('the shared levels', () => {
  assert.equal(qLevel(null), 'na');
  assert.equal(qLevel(79), 'ok');
  assert.equal(qLevel(80), 'warn');
  assert.equal(qLevel(95), 'crit');
  assert.equal(usdLevel(null, 2), 'na');
  assert.equal(usdLevel(5, 2), 'ok');
  assert.equal(usdLevel(2, 2), 'warn');
  assert.equal(usdLevel(0, 2), 'crit');
  assert.equal(usdLevel(-0.2, 2), 'crit');
  assert.equal(OPENROUTER_LOW_USD, 2);
  assert.equal(RUNPOD_LOW_USD, 5);
});

// ---------- suggestion 2: the other API spend is in the sheet ----------

// Obvious placeholders, not the live balances: this repo is public.
const credits = (o = {}) => ({
  ok: true, at: Math.floor(NOW / 1000),
  endpoints: [{ endpoint: 'openrouter', balance: 7.5, key: { limit: 20, usage: 12.5, usage_daily: 0.42, usage_monthly: 8.2 } }],
  balance: 7.5,
  ...o,
});
const runpod = (o = {}) => ({ ok: true, at: new Date(NOW).toISOString(), balance: 12.34, spendPerHr: 0.75, hoursLeft: 16.45, ...o });

test('OpenRouter and RunPod get their own provider section', () => {
  const html = quotaSheetHtml({ quota: quota(), apiCredit: apiCredit(), credits: credits(), runpod: runpod(), now: NOW });
  assert.match(html, /<section class="qsprov" data-p="openrouter">/);
  assert.match(html, /<section class="qsprov" data-p="runpod">/);
  // they come after the three subscription providers
  const order = [...html.matchAll(/<b>(Anthropic|OpenAI|MiniMax|OpenRouter|RunPod)<\/b>/g)].map((m) => m[1]);
  assert.deepEqual(order, ['Anthropic', 'OpenAI', 'MiniMax', 'OpenRouter', 'RunPod']);
  // a provider with no flat fee has no subscription group
  const or = html.slice(html.indexOf('data-p="openrouter"'), html.indexOf('data-p="runpod"'));
  assert.doesNotMatch(or, /qstag">Subscription/);
  assert.match(or, /qstag api">API<\/span>/);
});

test('OpenRouter shows the credit left and what was spent', () => {
  const html = quotaSheetHtml({ quota: quota(), credits: credits(), now: NOW });
  assert.match(html, /<td class="qst-item">credit<\/td><td class="qst-val ok">\$7\.50<\/td>/);
  assert.match(html, /<td class="qst-item">spent<\/td><td class="qst-val ok">\$12\.50<\/td><td class="qst-when">of \$20\.00<\/td>/);
  assert.match(html, /<td class="qst-item">today<\/td><td class="qst-val ok">\$0\.42<\/td>/);
  assert.match(html, /<td class="qst-item">month<\/td><td class="qst-val ok">\$8\.20<\/td>/);
  // the header chip is the money left, so a folded section still answers the question
  assert.match(html, /<span class="qschip ok">\$7\.50 left<\/span>/);
});

test('a credit that is spent over is red and says so', () => {
  const html = quotaSheetHtml({ quota: quota(), credits: credits({ balance: -0.2, endpoints: [] }), now: NOW });
  assert.match(html, /<td class="qst-item">credit<\/td><td class="qst-val crit">-\$0\.20<\/td><td class="qst-when">over the limit<\/td>/);
  assert.match(html, /<span class="qschip crit">over<\/span>/);
});

test('a low credit is amber, a full one is not', () => {
  const low = quotaSheetHtml({ quota: quota(), credits: credits({ balance: 1 }), now: NOW });
  assert.match(low, /qst-val warn">\$1\.00/);
  assert.match(low, /<span class="qschip warn">\$1\.00 left<\/span>/);
});

test('RunPod shows the balance, the burn and when it is empty', () => {
  const html = quotaSheetHtml({ quota: quota(), runpod: runpod(), now: NOW });
  assert.match(html, /<td class="qst-item">credit<\/td><td class="qst-val ok">\$12\.34<\/td><td class="qst-when">prepaid left<\/td>/);
  assert.match(html, /<td class="qst-item">burn<\/td><td class="qst-val ok">\$0\.750\/h<\/td>/);
  assert.match(html, /<td class="qst-item">empty in<\/td><td class="qst-val ok">16 h<\/td><td class="qst-when">at this rate<\/td>/);
});

test('a RunPod without a key says so, and nothing is invented', () => {
  const html = quotaSheetHtml({ quota: quota(), runpod: { ok: false, noKey: true, error: 'no RunPod key' }, now: NOW });
  assert.match(html, /data-p="runpod"/);
  assert.match(html, /no API key yet/);
  assert.doesNotMatch(html, /qst-val[^>]*">\$/);      // no number without a reading
});

test('a failed reading says what failed', () => {
  const html = quotaSheetHtml({ quota: quota(), credits: { ok: false, error: 'server not configured' }, runpod: { ok: false, error: 'http 500' }, now: NOW });
  assert.match(html, /credit not read: server not configured/);
  assert.match(html, /credit not read: http 500/);
});

test('the new providers fold away like the others', () => {
  const folded = quotaSheetHtml({ quota: quota(), credits: credits(), runpod: runpod(), now: NOW, collapsed: ['openrouter', 'runpod'] });
  assert.match(folded, /<section class="qsprov collapsed" data-p="openrouter">/);
  assert.match(folded, /<button class="qsprov-t" aria-expanded="false"><i class="adot api"><\/i><b>OpenRouter<\/b><\/button>/);
  assert.match(folded, /<section class="qsprov collapsed" data-p="runpod">/);
});

test('no reading at all still shows the sheet frame', () => {
  assert.match(quotaSheetHtml({ now: NOW }), /no quota reading yet/);
  // the API spend alone is a reading: the sheet is not empty
  const html = quotaSheetHtml({ credits: credits(), now: NOW });
  assert.match(html, /data-p="openrouter"/);
});

test('the money helpers', () => {
  assert.equal(usdRate(1.5), '$1.50');
  assert.equal(usdRate(0.003), '$0.003');
  assert.equal(usdRate(null), '?');
  assert.equal(hoursText(16.45), '16 h');
  assert.equal(hoursText(1222), '51 days');
  assert.equal(hoursText(0.5), '30 min');
  assert.equal(hoursText(null), '?');
  // the "read at" of a payload: seconds epoch, ISO string, or nothing
  assert.match(atText(Math.floor(NOW / 1000)), /^Thu 3 Dec 03:00$/);
  assert.match(atText(new Date(NOW).toISOString()), /^Thu 3 Dec 03:00$/);
  assert.equal(atText(null), '');
  assert.equal(atText('nonsense'), '');
});

// ---------- suggestion 1: the sheet opens on a phone ----------

test('the More menu is the way in when the quota chip is hidden', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="quotaBtn"[^>]*aria-label="Quota by provider"/);
  assert.match(html, /id="quotaBtn"[\s\S]{0,300}data-icon="scale"/);
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /els\.quotaBtn\.onclick = openQuota;/);
  // the chip is hidden on a narrow screen, which is why the menu entry exists
  assert.match(readFileSync(new URL('../public/style.css', import.meta.url), 'utf8'), /@media \(max-width: 1320px\)\{ \.quota\.inbar\{ display:none; \}/);
});

test('a plan without a reading shows no bar either', () => {
  // the leftover empty bar stub of the old layout: the row is the value, even when there is none
  const html = quotaSheetHtml({ quota: { plans: [{ plan: 'codex', label: 'Codex', error: 'no reading yet', windows: [] }] }, now: NOW });
  assert.doesNotMatch(html, /qbar/);
  assert.match(html, /no reading yet/);
});


test('account metadata is escaped and unknown windows remain visible', () => {
  const q = quota();
  q.plans[0].accounts[0].email = '<img src=x>';
  q.plans[0].accounts[0].planLabel = '<script>bad</script>';
  q.plans[0].accounts[0].windows.push(win({ name: 'custom', usedPercent: null }));
  const html = quotaSheetHtml({ quota: q, now: NOW });
  assert.doesNotMatch(html, /<img|<script>/);
  assert.match(html, /&lt;img/);
  assert.match(html, /custom \/ reset/);
  assert.match(html, /<strong class="na">\?<\/strong>/);
});


test('compact resets distinguish same-day times from later dates', () => {
  assert.equal(compactReset(NOW + HOUR, NOW), '04:00');
  assert.equal(compactReset(NOW + 24 * HOUR, NOW), 'Fri 4 Dec');
  assert.equal(compactReset(Date.UTC(2027, 0, 3), NOW), 'Sun 3 Jan');
});

test('compact account rows expose status accessibly without a separate status column', () => {
  const q = quota();
  q.plans[0].accounts[1].exhausted = true;
  const html = quotaSheetHtml({ quota: q, now: NOW });
  assert.doesNotMatch(html, /scope="col">Status/);
  assert.match(html, /class="qsdot on" role="img" aria-label="active"/);
  assert.match(html, /class="qsdot out" role="img" aria-label="used up"/);
  assert.match(html, /title="resets Thu 3 Dec 07:00/);
});
