// Mockup generator: a MORE COMPACT quota sheet that never prints the same thing twice.
// The owner looked at the live sheet (2026-12-03) and said the blocked seat prints its time twice -- once in the
// Resets column and again on the "blocked until <time>" line right under it. This renders three sheets on one page so
// they can be compared in the same place:
//   Current   the sheet as it ships today (public/quota-sheet.js, shown for reference)
//   Compact A one row per window, the "blocked until" row gone, a small `blocked` pill on the seat instead
//   Compact B one row per seat, its windows on one line (the tightest)
// Fake, obvious placeholders only (the page is committed / published and the UI review scans it for real names).
//
//   node scripts/mockup-quota-compact.mjs <out.html>
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quotaSheetHtml, when, rel, usd, esc } from '../public/quota-sheet.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] || join(ROOT, 'design', 'quota-sheet-compact-mockup.html');

// A fixed "now" so the relative times read like the screenshot the owner sent (Thu 3 Dec 2026, 13:56).
const NOW = Date.parse('2026-12-03T13:56:00');
const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

const QUOTA = {
  plans: [
    {
      plan: 'claude', label: 'Anthropic', price: '200 EUR/month', source: 'example account source', at: NOW,
      accounts: [
        { id: 'a1', label: 'Example seat one', active: false, at: NOW,
          windows: [{ name: 'week', usedPercent: 100, resetsAt: sec('2026-12-05T15:00:00') }],
          mark: { until: Date.parse('2026-12-05T15:00:00'), reason: 'example usage-limit stop in manager' } },
        { id: 'a2', label: 'Example seat two', active: true, at: NOW,
          windows: [
            { name: '5h', usedPercent: 0, resetsAt: sec('2026-12-03T16:20:00') },
            { name: 'week', usedPercent: 100, resetsAt: sec('2026-12-03T16:00:00') }],
          mark: { until: Date.parse('2026-12-03T16:00:00'), reason: 'example usage-limit stop in manager' } },
        { id: 'a3', label: 'Example seat three', active: false, at: NOW,
          windows: [
            { name: '5h', usedPercent: 0, resetsAt: sec('2026-12-03T10:00:00'), expired: true },
            { name: 'week', usedPercent: 100, resetsAt: sec('2026-12-07T13:00:00') }],
          mark: { until: Date.parse('2026-12-07T13:00:00'), reason: 'example usage-limit stop in manager' } },
      ],
    },
    {
      plan: 'codex', label: 'OpenAI', price: '20 EUR/month (Example Plus)', source: 'example codex source', at: NOW,
      windows: [
        { name: '5h', usedPercent: 10, resetsAt: sec('2026-12-03T18:00:00') },
        { name: 'week', usedPercent: 16, resetsAt: sec('2026-12-09T10:00:00') }],
    },
    {
      plan: 'minimax', label: 'MiniMax', price: '40 EUR/month (Example Plan)', source: 'example minimax source', at: NOW,
      windows: [
        { name: '5h', usedPercent: 61, resetsAt: sec('2026-12-03T15:00:00') },
        { name: 'week', usedPercent: null, unlimited: true }],
    },
  ],
};
const API = {
  ok: true, month: '2026-12',
  orgs: [
    { org: 'example1', label: 'Example API org one', budgetUsd: 1000, spentUsd: 2.5, leftUsd: 997.5, usedPercent: 0.25,
      creditLeftUsd: 940.82, creditUsd: 100, creditAt: '2026-12-01T00:00:00Z', source: 'Example cost analytics', refreshedAt: '2026-12-03T12:00:00Z' },
    { org: 'example2', label: 'Example API org two', budgetUsd: 200, spentUsd: 10, leftUsd: 190, usedPercent: 5,
      creditLeftUsd: -1, creditUsd: 0, creditAt: '2026-12-01T00:00:00Z', source: 'Example cost analytics', refreshedAt: '2026-12-03T12:00:00Z' },
  ],
};
const CREDITS = { ok: true, at: Math.floor(NOW / 1000), balance: 7.5, endpoints: [{ key: { limit: 20, usage: 12.5, usage_daily: 0.42, usage_monthly: 8.2 } }] };
const RUNPOD = { ok: true, at: '2026-12-03T12:00:00Z', balance: 12.34, spendPerHr: 0.75, hoursLeft: 16.45 };

// ---------- Compact A: one row per window, the blocked line folded onto its reset ----------
const blockPill = (title) => `<span class="qmock-pill block" title="${esc(title)}">blocked</span>`;
const seatCell = (a, span, now, fallback) => `<td class="qst-seat" role="rowheader"${span > 1 ? ` rowspan="${span}"` : ''}>`
  + `<span class="qst-name"><i class="qsdot${a.active ? ' on' : ''}"></i><b data-ui-data>${esc(a.label)}</b>`
  + `<span class="qmock-state">${a.active ? 'active' : 'standby'}</span>${fallback ? blockPill(fallback) : ''}</span></td>`;
// The block, when it lands on a window's reset (the usual case), rides on that window's Resets cell: the time is
// printed once and the badge explains it. It only falls back to the seat when no window matches.
const winRow = (w, now, seat, blk) => {
  const lvl = w.usedPercent == null ? 'na' : (w.usedPercent >= 100 ? 'crit' : w.usedPercent >= 80 ? 'warn' : '');
  const used = w.usedPercent == null ? (w.unlimited ? '&infin;' : '?') : `${Math.round(w.usedPercent)}%`;
  const until = w.usedPercent == null ? (w.unlimited ? 'unlimited' : 'unknown')
    : w.expired ? 'reset'
    : w.resetsAt ? `${when(w.resetsAt * 1000)} <span class="qrel dim">(${rel(w.resetsAt * 1000, now)})</span>` : '';
  return `<tr>${seat || ''}<td class="qst-win">${esc(w.name)}</td><td class="qst-val ${lvl}">${used}</td>`
    + `<td class="qst-when">${until}${blk ? ` ${blockPill(blk)}` : ''}</td></tr>`;
};
const subTableA = (accounts, now) => {
  const body = accounts.map((a) => {
    const wins = (a.windows || []).length ? a.windows : [{ name: '-', usedPercent: null }];
    const mark = a.mark && a.mark.until > now ? a.mark : null;
    const untilMs = mark ? mark.until : 0;
    // the window whose reset is the block time; else the fullest window; else none (badge falls back to the seat)
    const hit = mark ? (wins.find((w) => w.resetsAt && Math.abs(w.resetsAt * 1000 - untilMs) < 60000)
      || wins.filter((w) => w.usedPercent != null).sort((x, y) => y.usedPercent - x.usedPercent)[0]) : null;
    const blk = mark ? `until ${when(mark.until)}${mark.reason ? ` — ${mark.reason}` : ''}` : '';
    const seat = seatCell(a, wins.length, now, hit ? '' : blk);
    return wins.map((w, i) => winRow(w, now, i === 0 ? seat : '', w === hit ? blk : '')).join('');
  }).join('');
  return `<table class="qst qst-sub"><colgroup><col class="c1"><col class="c2"><col class="c3"><col class="c4"></colgroup>`
    + `<thead><tr><th scope="col">Seat</th><th scope="col">Window</th><th scope="col" class="num">Used</th><th scope="col">Resets</th></tr></thead>`
    + `<tbody>${body}</tbody></table>`;
};

// ---------- Compact B: one row per seat, its windows on one line ----------
const subTableB = (accounts, now) => {
  const body = accounts.map((a) => {
    const wins = a.windows || [];
    const chips = wins.map((w) => {
      const lvl = w.usedPercent == null ? 'na' : (w.usedPercent >= 100 ? 'crit' : w.usedPercent >= 80 ? 'warn' : '');
      const used = w.usedPercent == null ? (w.unlimited ? '&infin;' : '?') : `${Math.round(w.usedPercent)}%`;
      const tip = w.resetsAt ? `resets ${when(w.resetsAt * 1000)}` : '';
      return `<span class="qmock-win ${lvl}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(w.name)}</span> <b class="${lvl}">${used}</b>`;
    }).join(wins.length ? ' <span class="qmock-sep">·</span> ' : '');
    const next = wins.filter((w) => w.resetsAt && !w.expired).sort((x, y) => x.resetsAt - y.resetsAt)[0];
    const resets = next ? `${when(next.resetsAt * 1000)} <span class="qrel dim">(${rel(next.resetsAt * 1000, now)})</span>` : (wins.length ? 'reset' : 'no reading');
    const mark = a.mark && a.mark.until > now ? a.mark : null;
    const blk = mark ? `until ${when(mark.until)}${mark.reason ? ` — ${mark.reason}` : ''}` : '';
    return `<tr>${seatCell(a, 1, now, '')}<td class="qmock-wins">${chips || '<span class="dim">no reading yet</span>'}</td>`
      + `<td class="qst-when">${resets}${blk ? ` ${blockPill(blk)}` : ''}</td></tr>`;
  }).join('');
  return `<table class="qst qst-sub qst-sB"><colgroup><col class="c1"><col class="c2"><col class="c3"></colgroup>`
    + `<thead><tr><th scope="col">Seat</th><th scope="col">Windows</th><th scope="col">Next reset</th></tr></thead>`
    + `<tbody>${body}</tbody></table>`;
};

const group = (head, tableHtml, foot = '') =>
  `<div class="qsg"><div class="qsg-h"><span class="qstag">Subscription</span><span class="grow"></span><span class="dim">${head}</span></div>${tableHtml}${foot}</div>`;

const subFoot = (p) => `${p.source ? `<div class="qsfoot">${esc(p.source)}${p.at ? `, read ${esc(when(p.at))}` : ''}</div>` : ''}`;

const sheetA = (folded = true) => {
  const p = QUOTA.plans[0];
  const others = QUOTA.plans.slice(1).map((q) =>
    `<section class="qsprov collapsed" data-p="${esc(q.plan)}"><div class="qsprov-h"><button class="qsprov-t" aria-expanded="false"><i class="adot ${esc(q.plan === 'codex' ? 'codex' : q.plan)}"></i><b>${esc(q.label)}</b></button><span class="grow"></span><span class="qschev" aria-hidden="true">▾</span></div><div class="qsb"></div></section>`).join('');
  return `<section class="qsprov" data-p="anthropic">
      <div class="qsprov-h"><button class="qsprov-t" aria-expanded="true"><i class="adot claude"></i><b>Anthropic</b></button><span class="grow"></span><span class="qschip crit">full</span><span class="qschev" aria-hidden="true">▾</span></div>
      <div class="qsb">${group(esc(`Claude Max · ${p.price}`), subTableA(p.accounts, NOW), subFoot(p))}${apiGroup()}</div>
    </section>${others}`;
};

const sheetB = () => {
  const p = QUOTA.plans[0];
  const others = QUOTA.plans.slice(1).map((q) =>
    `<section class="qsprov collapsed" data-p="${esc(q.plan)}"><div class="qsprov-h"><button class="qsprov-t" aria-expanded="false"><i class="adot ${esc(q.plan === 'codex' ? 'codex' : q.plan)}"></i><b>${esc(q.label)}</b></button><span class="grow"></span><span class="qschev" aria-hidden="true">▾</span></div><div class="qsb"></div></section>`).join('');
  return `<section class="qsprov" data-p="anthropic">
      <div class="qsprov-h"><button class="qsprov-t" aria-expanded="true"><i class="adot claude"></i><b>Anthropic</b></button><span class="grow"></span><span class="qschip crit">full</span><span class="qschev" aria-hidden="true">▾</span></div>
      <div class="qsb">${group(esc(`Claude Max · ${p.price}`), subTableB(p.accounts, NOW), subFoot(p))}${apiGroup()}</div>
    </section>${others}`;
};

// The API group is the same in every sheet: a per-org strip, then spent / credit. One row per org stays; it is not the
// repetition the owner flagged. It is tightened with the rest of the sheet.
const apiGroup = () => {
  const orgs = API.orgs.map((o) => {
    const spend = o.spentUsd == null ? '' : `<tr><td class="qst-item">spent</td><td class="qst-val">${usd(o.spentUsd)}</td><td class="qst-when">${o.leftUsd < 0 ? `${usd(-o.leftUsd)} over` : `${usd(o.leftUsd)} left`}</td></tr>`;
    const credit = o.creditLeftUsd == null ? '' : `<tr><td class="qst-item">credit</td><td class="qst-val ${o.creditLeftUsd <= 0 ? 'crit' : 'ok'}">${usd(o.creditLeftUsd)}</td><td class="qst-when">${o.creditLeftUsd <= 0 ? 'prepaid used up' : 'prepaid left'}</td></tr>`;
    return `<tr class="qst-grp"><td colspan="3"><b data-ui-data>${esc(o.label)}</b><span class="dim">${usd(o.budgetUsd)} / month</span></td></tr>${spend}${credit}`;
  }).join('');
  return `<div class="qsg"><div class="qsg-h"><span class="qstag api">API</span><span class="grow"></span><span class="dim">pay per token · December</span></div>`
    + `<table class="qst qst-api"><colgroup><col class="c1"><col class="c2"><col class="c3"></colgroup>`
    + `<thead><tr><th scope="col">Item</th><th scope="col" class="num">Value</th><th scope="col">Detail</th></tr></thead>`
    + `<tbody>${orgs}</tbody></table><div class="qsfoot">${esc(API.orgs[0].source)}, to ${esc(when(Date.parse(API.orgs[0].refreshedAt)))}</div></div>`;
};

const current = `<div class="sheet-body">${quotaSheetHtml({ quota: QUOTA, apiCredit: API, credits: CREDITS, runpod: RUNPOD, now: NOW })}</div>`;
const compactA = `<div class="sheet-body">${sheetA()}</div>`;
const compactB = `<div class="sheet-body">${sheetB()}</div>`;

const css = readFileSync(join(ROOT, 'public', 'style.css'), 'utf8');
const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quota by provider — compact mockup</title>
<style>
${css}
body{ overflow:auto; height:auto; }
.wrap{ padding:24px 12px 60px; display:flex; flex-direction:column; align-items:center; gap:14px; }
.mockh{ font-size:13px; color:var(--ink-2); margin:24px 0 2px; text-align:left; width:100%; max-width:620px; }
.mockh b{ color:var(--ink); }
.mockh .sub{ display:block; font-size:11.5px; color:var(--ink-3); margin-top:3px; }
.sheet-back{ position:static; background:none; padding:0; display:block; }
.sheet{ max-width:620px; width:100%; transform:none; opacity:1; }
.sheet.quota-sheet{ max-height:none; }
.sheet.quota-sheet .sheet-body{ overflow:visible; }
.qmock .sheet-body, .sheet-body{ }
/* ---- Compact overrides (the two options) ---- */
.qmock .qst td{ padding-top:2px; padding-bottom:2px; }
.qmock .qst-state, .qmock-state{ display:inline; padding-left:0; margin-left:7px; font-size:10.5px; color:var(--ink-3); }
.qmock-pill{ display:inline-block; margin-left:6px; font-size:9.5px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; padding:1px 7px; border-radius:999px; vertical-align:1px; }
.qmock-pill.block{ background:rgba(255,95,95,.16); color:var(--waiting); }
.qmock-sep{ color:var(--ink-3); margin:0 6px; }
.qmock-win{ color:var(--ink-2); margin-right:5px; }
.qmock .qst-sub .c1{ width:39%; } .qmock .qst-sub .c2{ width:10%; } .qmock .qst-sub .c3{ width:12%; } .qmock .qst-sub .c4{ width:39%; }
.qmock .qst-sB .c1{ width:38%; } .qmock .qst-sB .c2{ width:24%; } .qmock .qst-sB .c3{ width:38%; }
.qmock-wins{ white-space:normal; }
.grow{ flex:1; }
@media (max-width:420px){
  /* the phone keeps the sheet's own column widths and drops the badge to its own line so nothing is clipped */
  .qmock .qst-sub .c1{ width:30%; } .qmock .qst-sub .c2{ width:17%; } .qmock .qst-sub .c3{ width:15%; } .qmock .qst-sub .c4{ width:38%; }
  .qmock .qst-sB .c1{ width:36%; } .qmock .qst-sB .c2{ width:30%; } .qmock .qst-sB .c3{ width:34%; }
  .qmock-pill{ display:block; width:max-content; margin:2px 0 0 auto; }
  .qmock-state{ display:none; }
}
</style>
</head>
<body>
<div class="wrap">
  <h2 class="mockh"><b>Current</b> — what ships today, for reference.<span class="sub">The "blocked until …" line under each seat repeats the time already in the Resets column.</span></h2>
  <div class="sheet-back"><div class="sheet quota-sheet">${current}</div></div>

  <h2 class="mockh"><b>Compact A (recommended)</b> — the duplicate line is gone.<span class="sub">One row per window kept; a small <em>blocked</em> pill rides on that window's reset, so the time prints once. Standby/active moved onto the name line.</span></h2>
  <div class="sheet-back qmock"><div class="sheet quota-sheet">${compactA}</div></div>

  <h2 class="mockh"><b>Compact B (tightest)</b> — one row per seat.<span class="sub">Each seat's windows on one line; the soonest reset shown once (every window's reset is in its tooltip; hover the window name).</span></h2>
  <div class="sheet-back qmock"><div class="sheet quota-sheet">${compactB}</div></div>
</div>
<script>
document.querySelectorAll('.sheet-body').forEach((b) => b.addEventListener('click', (e) => {
  const head = e.target.closest('.qsprov-h');
  if (!head) return;
  const sec = head.closest('.qsprov');
  const folded = sec.classList.toggle('collapsed');
  head.querySelector('.qsprov-t')?.setAttribute('aria-expanded', String(!folded));
}));
</script>
</body>
</html>
`;

writeFileSync(OUT, page);
console.log(`mockup written: ${OUT}`);
