// Mockup generator (owner 2026-12-02): renders the NEW quota sheet from the real module, so the mockup is what the code
// produces, not a drawing of it. Run from the worktree:
//   node scripts/mockup-quota-sheet.mjs <out.html> --fake   the committed record and the published page (placeholders)
//   node scripts/mockup-quota-sheet.mjs <out.html>          live data from the running dashboard
// The page inlines style.css, so it looks exactly like the dashboard and opens on any host.
//
// The published page is a public deliverable and the UI review scans it for operator names, so what is committed and
// published is the --fake one: the same code, the same layout, obvious placeholders and no real org or seat names.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quotaSheetHtml } from '../public/quota-sheet.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const FAKE = args.includes('--fake');
const OUT = args.find((a) => !a.startsWith('--')) || join(ROOT, 'design', 'quota-sheet-mockup.html');
const LIVE = process.env.LIVE_URL || 'http://127.0.0.1:7777';

const get = async (path) => {
  const r = await fetch(`${LIVE}${path}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${path}: http ${r.status}`);
  return r.json();
};

// Obvious placeholders, shaped like the real payloads.
const FAKE_QUOTA = {
  plans: [
    { plan: 'claude', label: 'Example Claude seat', price: '200 EUR/month', source: 'example source', at: Date.now(),
      accounts: [
        { id: 'a1', label: 'Example seat one', active: true, at: Date.now(), windows: [
          { name: '5h', usedPercent: 0, resetsAt: Math.floor((Date.now() + 4 * 3600000) / 1000) },
          { name: 'week', usedPercent: 100, resetsAt: Math.floor((Date.now() + 11 * 3600000) / 1000) }] },
        { id: 'a2', label: 'Example seat two', active: false, at: Date.now(), windows: [
          { name: '5h', usedPercent: 0, resetsAt: Math.floor((Date.now() + 3 * 3600000) / 1000) },
          { name: 'week', usedPercent: 42, resetsAt: Math.floor((Date.now() + 4 * 86400000) / 1000) }] },
      ] },
    { plan: 'codex', label: 'Example Codex plan', price: '20 EUR/month (Example Plus)', source: 'example codex source', at: Date.now(), windows: [
      { name: '5h', usedPercent: 10, resetsAt: Math.floor((Date.now() + 5 * 3600000) / 1000) },
      { name: 'week', usedPercent: 16, resetsAt: Math.floor((Date.now() + 6 * 86400000) / 1000) }] },
    { plan: 'minimax', label: 'Example MiniMax plan', price: '40 EUR/month (Example Plan)', source: 'example minimax source', at: Date.now(), windows: [
      { name: '5h', usedPercent: 61, resetsAt: Math.floor((Date.now() + 1 * 3600000) / 1000) },
      { name: 'week', usedPercent: null, unlimited: true }] },
  ],
};
const FAKE_API = {
  ok: true, month: '2026-12',
  orgs: [
    { org: 'example1', label: 'Example API org one', budgetUsd: 1000, spentUsd: 12.34, leftUsd: 987.66, usedPercent: 1.2, creditLeftUsd: 900.5, creditUsd: 100, creditAt: new Date().toISOString(), source: 'Example cost analytics', refreshedAt: new Date().toISOString() },
    { org: 'example2', label: 'Example API org two', budgetUsd: 200, spentUsd: 10, leftUsd: 190, usedPercent: 5, creditLeftUsd: -1, creditUsd: 0, creditAt: new Date().toISOString(), source: 'Example cost analytics', refreshedAt: new Date().toISOString() },
  ],
};
// The other API spend, in the shape the dashboard reads it (the OpenRouter credit report, the RunPod prepaid balance).
const FAKE_CREDITS = {
  ok: true, at: Math.floor(Date.now() / 1000), balance: 7.5,
  endpoints: [{ endpoint: 'openrouter', balance: 7.5, key: { limit: 20, usage: 12.5, usage_daily: 0.42, usage_monthly: 8.2 } }],
};
const FAKE_RUNPOD = { ok: true, at: new Date().toISOString(), balance: 12.34, spendPerHr: 0.75, hoursLeft: 16.45 };

const quota = FAKE ? FAKE_QUOTA : await get('/api/quota');
const apiCredit = FAKE ? FAKE_API : await get('/api/api-credit').catch(() => null);
const credits = FAKE ? FAKE_CREDITS : await get('/api/credits').catch(() => null);
const runpod = FAKE ? FAKE_RUNPOD : await get('/api/runpod-credit').catch(() => null);

const css = readFileSync(join(ROOT, 'public', 'style.css'), 'utf8');
const body = quotaSheetHtml({ quota, apiCredit, credits, runpod });

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quota by provider</title>
<style>
${css}
body{ overflow:auto; height:auto; }
.wrap{ padding:20px 12px 40px; display:flex; justify-content:center; }
.sheet-back{ position:static; background:none; padding:0; display:block; min-width:0; }
.sheet{ max-width:560px; width:100%; transform:none; opacity:1; }
/* the page is a record of the whole sheet, not a dialog: it shows every section at once */
.sheet.quota-sheet{ max-height:none; }
.sheet.quota-sheet .sheet-body{ overflow:visible; }
</style>
</head>
<body>
<div class="wrap"><div class="sheet-back"><div class="sheet quota-sheet">
  <div class="sheet-title">Quota by provider</div>
  <div class="sheet-body">${body}</div>
  <div class="sheet-foot"><button class="sbtn">refresh</button><span class="grow"></span><button class="sbtn">close</button></div>
</div></div></div>
<script>
// the provider header folds its section, exactly as the dashboard does (public/app.js): the page is static, but it must
// show the behaviour, not only the picture of it
document.querySelector('.sheet-body').addEventListener('click', (e) => {
  const head = e.target.closest('.qsprov-h');
  if (!head) return;
  const sec = head.closest('.qsprov');
  const folded = sec.classList.toggle('collapsed');
  head.querySelector('.qsprov-t')?.setAttribute('aria-expanded', String(!folded));
});
</script>
</body>
</html>
`;

writeFileSync(OUT, html);
console.log(`mockup written: ${OUT}${FAKE ? ' (fake data)' : ' (live data)'}`);
