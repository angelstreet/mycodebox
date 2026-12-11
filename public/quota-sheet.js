// The quota sheet (owner 2026-12-02: "this is very hard to read ... section per provider, subscription distinguished
// from api"; owner 2026-12-03: "quota by provider is hard to read ... a table representation would be better").
//
// One section per provider, and inside a provider two groups that read differently on purpose:
//   Subscription  a flat monthly fee. What it gives you is time: a window (5 h, week) and how full it is, in %.
//   API           pay per token. What it costs you is money: spent against a budget, in $.
// Each group is a real table with a header row, so a number is read under its own name and the eye compares a column
// instead of scanning loose lines. The value is the label itself -- a percentage for a subscription, a dollar amount
// for an API spend -- and there is no bar (owner 2026-12-03: "no need for the bar visualization percentage label is
// better"), so the sheet stays short and the number is what the eye compares.
//
// Pure HTML over the same payloads the sheet reads (/api/quota, /api/api-credit, /api/credits, /api/runpod-credit),
// so it is unit tested in node like usage-view.js. No DOM, no fetch.
import { isFull, qLevel, usdLevel, OPENROUTER_LOW_USD, RUNPOD_LOW_USD } from './quota-level.js';
import { USAGE_NAMES, PAY_AS_YOU_GO } from './account-names.js';
import { esc } from './escape.js';
import { signedUsd as usd } from './format.js';
export { usd };
export { esc };


// The providers the plans belong to, in the order they are read. claude/codex/minimax are the three the quota poll
// reads; an unknown plan still gets its own section (labelled by its own label) rather than being dropped.
export const PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic', dot: 'claude' },
  { id: 'openai', label: 'OpenAI', dot: 'codex' },
  { id: 'minimax', label: 'MiniMax', dot: 'minimax' },
  { id: 'opencode', label: 'OpenCode', dot: 'opencode' },
];
const PROVIDER_OF = { claude: 'anthropic', codex: 'openai', minimax: 'minimax', opencode: 'opencode' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// A rate of money over time: $1.25/h, $0.003/h -- cents are not enough when the burn is slow.
export const usdRate = (v) => (v == null ? '?' : `${v < 0 ? '-' : ''}$${Math.abs(Number(v)) < 1 ? Number(v).toFixed(3) : Number(v).toFixed(2)}`);
// How long a balance lasts at the current rate: "51 days" or "6 h".
export const hoursText = (h) => (h == null ? '?' : h >= 48 ? `${Math.round(h / 24)} days` : h >= 1 ? `${Math.floor(h)} h` : `${Math.max(1, Math.round(h * 60))} min`);

// "Thu 3 Dec 15:00" -- fixed format, so the sheet reads the same everywhere.
export const when = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).replace(/,\s*/g, ' ');
// "2d 21h" / "22h 37m" / "12m" -- how long is left, for the tooltip.
export const rel = (ms, now = Date.now()) => {
  const mins = Math.max(0, Math.floor((ms - now) / 60000));
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
export const monthName = (m) => (/^\d{4}-\d{2}$/.test(String(m || '')) ? MONTHS[Number(String(m).slice(5, 7)) - 1] : '');
// A date that parses, or '' -- a broken timestamp must not print "Invalid Date".
export const dayText = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? '' : when(t); };
// The "read at" of a payload: the seconds epoch (the OpenRouter credit report), the milliseconds epoch or an ISO
// string (RunPod) -- all three are read the same way, and anything unparsable prints nothing.
export const atText = (at) => {
  if (at == null || at === '') return '';
  const n = typeof at === 'number' ? at : (/^\d+$/.test(String(at)) ? Number(at) : NaN);
  const ms = Number.isNaN(n) ? Date.parse(at) : (n < 1e11 ? n * 1000 : n);
  return Number.isNaN(ms) ? '' : when(ms);
};

// Same-day resets show the time; later resets show the date. Full timestamps stay in the tooltip.
export const compactReset = (ms, now) => {
  const date = new Date(ms), today = new Date(now);
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
    : date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
};
const compactPrice = (price) => String(price || '').replace(/\s*\([^)]*\)\s*$/, '')
  .replace(/(\d+)\s*EUR\/month/i, '€$1/mo');

// ---------- the tables ----------
// A table is a header row and a body. The column names are the point: every number is read under its own name.
// The column widths are fixed (a <colgroup>), so the headers sit over their own column and do not run into each other.
// The widths are classes, not inline styles, so a phone can give the columns other room (public/style.css).
const table = (cls, head, body) => `<table class="qst ${cls}">
  <colgroup>${head.map((h, i) => `<col class="c${i + 1}">`).join('')}</colgroup>
  <thead><tr>${head.map((h) => `<th scope="col"${h.num ? ' class="num"' : ''}>${esc(h.t)}</th>`).join('')}</tr></thead>
  <tbody>${body}</tbody>
</table>`;

// The head of a group, one line: what it is (Subscription / API), where the reading came from, and the product or the
// month -- so the source no longer takes a line of its own under every table (owner 2026-12-03: less wasted space).
const groupHead = (kind, src, right) => `<div class="qsg-h"><span class="qstag${kind === 'api' ? ' api' : ''}">${kind === 'api' ? 'API' : 'Subscription'}</span>${src ? `<span class="qsg-src">${src}</span>` : ''}<span class="grow"></span><span class="dim">${right}</span></div>`;

// Accounts are horizontal rows; each distinct window gets its own percentage/reset column.
const API_HEAD = [{ t: 'Item' }, { t: 'Value', num: true }, { t: 'Detail' }];
// A plan or account is full when one of its windows is at 100% (or the payload says so). Codex and MiniMax report a
// single plan with no per-account flag, so their dot was the default grey while the 5-hour window was used up
// (owner 2026-12-04: "the small dot on the left is grey for a full account instead of red").
const statusDot = (a, label = '') => {
  const state = a.active ? label || 'active' : isFull(a) ? 'full' : label;
  return `<i class="qsdot${a.active ? ' on' : isFull(a) ? ' out' : ''}"${state ? ` role="img" aria-label="${esc(state)}" title="${esc(state)}"` : ' aria-hidden="true"'}></i>`;
};
const quotaCell = (w, now, missing = '') => {
  if (!w) return `<td class="qst-quota na" title="${esc(missing)}">—</td>`;
  const value = w.usedPercent == null ? (w.unlimited ? '∞' : '?') : `${Math.round(w.usedPercent)}%`;
  const reset = w.expired ? 'reset' : w.resetsAt ? compactReset(w.resetsAt * 1000, now) : w.unlimited ? 'unlimited' : 'unknown';
  const tip = w.resetsAt ? `resets ${when(w.resetsAt * 1000)} (${rel(w.resetsAt * 1000, now)})` : '';
  return `<td class="qst-quota"><strong class="${qLevel(w.usedPercent)}">${value}</strong> <span class="dim" title="${esc(tip)}">${esc(reset)}</span></td>`;
};
const subscriptionGroup = (p, now) => {
  const accounts = p.accounts?.length ? p.accounts : [{ label: 'Default', windows: p.windows }];
  // Every seat gets the same columns, so two seats are read side by side: a seat whose reading left a window out
  // still gets that column, and the cell says why (owner, 2026-12-03: "the two team accounts should both show 5h and
  // the weekly limit" -- they do, and the one that is not reporting is at its limit).
  const names = [...new Set(accounts.flatMap((a) => [...(a.expected || []), ...(a.windows || []).map((w) => w.name)]))].sort((a, b) => {
    const order = { '5h': 0, week: 1, month: 2 };
    return (order[a] ?? 3) - (order[b] ?? 3);
  });
  if (!names.length) names.push('Usage');
  const head = [{ t: 'Account' }, { t: 'Plan' }, ...names.map((name) => ({ t: `${name} / reset` }))];
  const rows = accounts.map((a) => {
    const personal = a.id === 'default';
    const product = a.planLabel || (p.accounts?.length ? (personal ? 'Max' : 'Team') : USAGE_NAMES[p.plan]?.plan || p.label || p.plan);
    // Never attribute the personal Max fee to a team seat.
    const price = a.price || (p.accounts?.length ? (personal ? p.price : '') : p.price);
    const plan = `${product}${price ? ` · ${compactPrice(price)}` : ''}`;
    const tip = a.at ? `read ${when(a.at)}` : '';
    // A seat with a full window (or a confirmed limit mark) is used up; the others stand by until a session picks them.
    const status = p.accounts?.length ? (a.active ? 'active' : a.exhausted ? 'used up' : 'standby') : '';
    // Why a window is missing: the 5-hour window opens with the seat's usage and lives five hours, so a seat that is
    // not in use (idle, or refused) reports the weekly window alone. That is the reason, not another plan.
    const missingWhy = (name) => (name === '5h' ? 'not reported: no open 5-hour window' : 'not reported');
    const cells = names.map((name) => { const w = a.windows?.find((x) => x.name === name); return quotaCell(w, now, w ? '' : missingWhy(name)); }).join('');
    const error = !a.windows?.length ? (p.error || 'no reading yet') : '';
    return `<tr><th scope="row" class="qst-account" title="${esc(tip)}"><span class="qst-identity">${status ? statusDot(a, status) : ''}<b data-ui-data>${esc(a.label)}</b>${a.email ? `<span class="dim" data-ui-data>${esc(a.email)}</span>` : ''}</span></th><td class="qst-plan">${esc(plan)}</td>${error ? `<td colspan="${names.length}" class="dim">${esc(error)}</td>` : cells}</tr>`;
  }).join('');
  const source = `${p.source || ""}${p.at ? `, read ${when(p.at)}` : ""}${p.stale ? " (not live)" : ""}`;
  // A window the seat did not report: the 5-hour window opens with the seat's use and lives five hours, so a seat that
  // is idle, or that the server refuses, reports the weekly window alone. The compact cell keeps only the dash (the
  // reason is its tooltip), so the reason also stands as one line under the table -- it is what the owner reads on a phone.
  const missingWindow = names.some((name) => accounts.some((a) => a.windows?.length && !a.windows.some((w) => w.name === name)));
  const foot = `${p.expires ? `<div class="qsfoot">plan expires ${esc(new Date(p.expires).toLocaleDateString('en-GB'))}</div>` : ''}${p.note ? `<div class="qsfoot">${esc(p.note)}</div>` : ''}${p.error && accounts.some((a) => a.windows?.length) ? `<div class="qsfoot warn">${esc(p.error)}</div>` : ''}${missingWindow ? '<div class="qsfoot">— = not reported: the 5-hour window opens with the seat&#39;s use and lasts five hours.</div>' : ''}`;
  return `<div class="qsg"><div class="qst-scroll" tabindex="0" role="region" aria-label="Subscription usage" title="${esc(source)}">${table('qst-sub', head, rows)}</div>${foot}</div>`;
};

// One organization per row, keeping money separate from quota percentages.
const orgRows = (o) => {
  const notes = `${o.note ? `<div class="qsfoot">${esc(o.note)}</div>` : ''}${o.error ? `<div class="qsfoot${o.noKey ? '' : ' warn'}">${esc(o.error)}</div>` : ''}`;
  const rows = `<tr><th scope="row"><b data-ui-data>${esc(o.label)}</b></th><td>${o.budgetUsd != null ? usd(o.budgetUsd) : 'no limit set'}</td><td class="qst-val ${o.usedPercent == null ? 'ok' : qLevel(o.usedPercent)}" title="${esc(o.leftUsd != null ? `${usd(o.leftUsd)} left` : '')}">${usd(o.spentUsd)}</td><td class="qst-val ${o.creditLeftUsd != null && o.creditLeftUsd <= 0 ? 'crit' : 'ok'}" title="${o.creditLeftUsd != null && o.creditLeftUsd <= 0 ? 'prepaid used up' : 'prepaid left'}">${usd(o.creditLeftUsd)}</td></tr>`;
  return { rows, notes };
};

// The API group: what the pay-per-token side of this provider cost this month.
const apiGroup = (apiCredit) => {
  const orgs = apiCredit?.orgs?.length ? apiCredit.orgs : null;
  const month = monthName(apiCredit?.month);
  const right = month ? `pay per token · ${esc(month)}` : 'pay per token';
  if (!orgs) {
    // Not read yet and not read badly are different things, and say different things.
    const why = apiCredit == null ? 'reading the Admin API cost report…' : (apiCredit.error ? `API credit not read: ${apiCredit.error}` : 'no API credit reading');
    return `<div class="qsg">${groupHead('api', '', right)}<div class="qsfoot">${esc(why)}</div></div>`;
  }
  const total = orgs.reduce((s, o) => s + (o.spentUsd || 0), 0);
  // The reading source is the same for every org of the provider, so it rides the group head once, not a line under the table.
  const src = orgs.find((o) => o.source);
  const srcTxt = src ? `${esc(src.source)}${src.refreshedAt ? `, to ${esc(dayText(src.refreshedAt))}` : ''}${src.stale ? ' (not live)' : ''}` : '';
  const built = orgs.map(orgRows);
  const notes = built.map((b) => b.notes).join('');
  return `<div class="qsg">${groupHead('api', srcTxt, right)}${table('qst-orgs', [{ t: 'Organization' }, { t: 'Budget' }, { t: 'Spent' }, { t: 'Credit left' }], built.map((b) => b.rows).join(''))}`
    + `${notes}${orgs.length > 1 ? `<div class="qsfoot">${usd(total)} spent this month</div>` : ''}</div>`;
};

// A row of money: what it is, what it is worth, and what it means.
const moneyRow = (name, value, note, lvl = 'ok') =>
  `<tr><td class="qst-item">${esc(name)}</td><td class="qst-val ${lvl}">${value}</td><td class="qst-when">${esc(note)}</td></tr>`;

// The header chip of a provider that has no flat fee: the money left, so a folded section still answers the question.
const moneyChip = (v, low) => (v == null ? '' : `<span class="qschip ${usdLevel(v, low)}">${v < 0 ? 'over' : `${usd(v)} left`}</span>`);

// OpenRouter: a prepaid balance on the AI router, and what the key spent today and this month.
const openrouterGroup = (credits) => {
  if (!credits.ok) return `<div class="qsg">${groupHead('api', '', 'pay per token')}<div class="qsfoot warn">credit not read: ${esc(credits.error || 'no answer')}</div></div>`;
  const rows = [];
  const bal = credits.balance;
  if (bal != null) rows.push(moneyRow('credit', usd(bal), bal < 0 ? 'over the limit' : 'left', usdLevel(bal, OPENROUTER_LOW_USD)));
  const keys = (credits.endpoints || []).map((e) => e.key).filter(Boolean);
  const sum = (pick) => { const v = keys.map(pick).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const used = sum((k) => k.usage), limit = sum((k) => k.limit);
  // A key that is nearly used up is worth saying so: the same amber/red the windows use.
  if (used != null) rows.push(moneyRow('spent', usd(used), limit != null ? `of ${usd(limit)}` : 'on the key', qLevel(limit > 0 ? (used / limit) * 100 : null)));
  const daily = sum((k) => k.usage_daily), monthly = sum((k) => k.usage_monthly);
  if (daily != null) rows.push(moneyRow('today', usd(daily), 'spent'));
  if (monthly != null) rows.push(moneyRow('month', usd(monthly), 'spent'));
  const src = `OpenRouter credit${credits.at ? `, read ${esc(atText(credits.at))}` : ''}${credits.stale ? ' (not live)' : ''}`;
  return `<div class="qsg">${groupHead('api', src, 'pay per token')}${table('qst-api', API_HEAD, rows.join(''))}</div>`;
};

// RunPod: a prepaid balance that drains by the hour while a machine runs.
const runpodGroup = (runpod) => {
  if (runpod.noKey) return `<div class="qsg">${groupHead('api', '', 'pay per hour')}<div class="qsfoot">no API key yet: put RUNPOD_API_KEY on the box</div></div>`;
  if (!runpod.ok) return `<div class="qsg">${groupHead('api', '', 'pay per hour')}<div class="qsfoot warn">credit not read: ${esc(runpod.error || 'no answer')}</div></div>`;
  const rows = [];
  if (runpod.balance != null) rows.push(moneyRow('credit', usd(runpod.balance), 'prepaid left', usdLevel(runpod.balance, RUNPOD_LOW_USD)));
  const rate = runpod.spendPerHr > 0;
  const burnNote = runpod.spendPerHr == null ? 'not read' : (rate ? 'right now' : 'nothing running');
  rows.push(moneyRow('burn', runpod.spendPerHr == null ? '?' : `${usdRate(runpod.spendPerHr)}/h`, burnNote));
  if (rate && runpod.hoursLeft != null) rows.push(moneyRow('empty in', hoursText(runpod.hoursLeft), 'at this rate'));
  const src = `RunPod prepaid balance${runpod.at ? `, read ${esc(atText(runpod.at))}` : ''}${runpod.stale ? ' (not live)' : ''}`;
  return `<div class="qsg">${groupHead('api', src, 'pay per hour')}${table('qst-api', API_HEAD, rows.join(''))}</div>`;
};

// One provider section: the header folds it (owner 2026-12-03: "each provider collapsible"), so the chip alone answers
// "how full is this one" without opening it.
const section = (id, label, dot, body, chip, folded, subscription = false) => `<section class="qsprov${folded ? ' collapsed' : ''}" data-p="${esc(id)}">
    <div class="qsprov-h">
      <button class="qsprov-t" aria-expanded="${folded ? 'false' : 'true'}"><i class="adot ${esc(dot)}"></i><b>${esc(label)}</b></button>
      ${subscription ? '<span class="qstag">Subscription</span>' : ''}<span class="grow"></span>${chip}<span class="qschev" aria-hidden="true">▾</span>
    </div>
    <div class="qsb">${body}</div>
  </section>`;

// The filter bar at the top (owner 2026-12-03: "need badge at the top to filter per provider"): one badge per provider
// section that is drawn, plus "All". The active one is pressed (aria-pressed), so a screen reader reads the same state
// the eye sees. A section keeps its own id here as data-f, so a click never has to guess from the label.
export const filterBar = (sections, active) => {
  const badge = (id, label, on) => `<button class="qsfb${on ? ' on' : ''}" data-f="${esc(id)}" aria-pressed="${on}">${esc(label)}</button>`;
  return `<div class="qsfilter" role="group" aria-label="Filter by provider">`
    + badge('', 'All', !active)
    + sections.map((s) => badge(s.id, s.label, active === s.id)).join('')
    + '</div>';
};

// One provider: its subscription, then its API side.
const providerSection = (g, apiCredit, now, folded) => {
  const sub = g.plans.map((p) => subscriptionGroup(p, now)).join('');
  const api = g.id === 'anthropic' ? apiGroup(apiCredit) : '';   // the API credit the sheet reads is Anthropic's
  const worst = g.plans.flatMap((p) => (p.accounts?.length ? p.accounts : [{ windows: p.windows }])).flatMap((a) => a.windows || [])
    .reduce((w, x) => Math.max(w, x.usedPercent ?? 0), 0);
  const chip = worst > 0 ? `<span class="qschip ${qLevel(worst)}">${worst >= 100 ? 'full' : `${Math.round(worst)}% used`}</span>` : '';
  return section(g.id, g.label, g.dot, `${sub}${api}`, chip, folded, g.plans.length > 0);
};

// The whole sheet body: one section per provider, each with a Subscription group and (where there is one) an API group.
// `collapsed` is the set of provider ids the reader has folded away; the sheet redraws with them still folded.
// `provider` is the filter: null (or '') shows every section, an id shows only that one; the filter bar is always drawn
// with every provider, so the reader can switch back without losing the way out.
// OpenRouter and RunPod come last: they have no flat monthly fee, only money that drains with use, so they are API only.
// A bare count, no unit: 38.9M, 5.8B, 950. The unit is in the label around it ("fresh 38.9M", "807 calls").
// A round number keeps its round shape (3M, not 3.0M): the cell is read at a glance.
export const numText = (n) => {
  if (!Number.isFinite(n) || n < 0) return '';
  const trim = (v, unit) => `${v.toFixed(1).replace(/\.0$/, '')}${unit}`;
  if (n >= 1e9) return n >= 1e10 ? `${Math.round(n / 1e9)}B` : trim(n / 1e9, 'B');
  if (n >= 1e6) return n >= 1e8 ? `${Math.round(n / 1e6)}M` : trim(n / 1e6, 'M');
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return `${Math.round(n)}`;
};

// What each plan's share counts, so the number under it is of the same nature (owner 2026-12-04). The providers measure
// different things: Claude and Codex count tokens (with their own weighting of the cache), MiniMax counts calls, and
// OpenCode Go counts money -- there is no token count that can be compared with that share, so the cell says so.
const MEASURE = {
  claude: { kind: 'split', note: 'Anthropic counts cache reads lightly in its own limits, so this total is not the same measure as the share above' },
  codex: { kind: 'split', note: 'Codex weights the tokens it counts (cached ones count for less), so this total is not the same measure as the share above' },
  minimax: { kind: 'calls', note: "MiniMax's share counts calls, not tokens: these are the calls the ledger recorded in this window" },
  opencode: { kind: 'spend', note: "OpenCode Go's limit counts money, not tokens, so no token count can be read against this share" },
};
const MEASURE_DEFAULT = { kind: 'tokens', note: '' };

// What the number under the percentage is, in words: the counts, then what the plan measures, then why the marker is
// there. The share above is the provider's own; nothing here claims to know the cap.
const tokTip = (m, tok) => {
  const since = tok?.since ? `, counted from ${when(tok.since)}` : '';
  const parts = [];
  if (m.kind === 'calls') parts.push(`${(tok?.calls || 0).toLocaleString('en-GB')} calls recorded in this window${since}`);
  else if (m.kind === 'split') parts.push(`fresh ${(tok?.fresh || 0).toLocaleString('en-GB')} tokens (input and output) and cache ${(tok?.cache || 0).toLocaleString('en-GB')} tokens (read or written) recorded in this window${since}`);
  else if (m.kind !== 'spend') parts.push(`${(tok?.tokens || 0).toLocaleString('en-GB')} tokens recorded in this window${since} (input, output and cache)`);
  if (m.note) parts.push(m.note);
  // why the marker is there: the gaps that make the count a floor, and the seat switch that makes it approximate
  const gaps = [];
  if (tok?.partial) gaps.push(`the window opened before the ledger's ${tok.retentionDays || 14}-day range`);
  if (tok?.unattributed) gaps.push(`${tok.unattributed.toLocaleString('en-GB')} tokens in this window could not be attributed to a seat`);
  if (gaps.length) parts.push(gaps.join('; '));
  if (tok?.approx) parts.push(`a session changed seat inside this window: up to ${(tok.approxTokens || 0).toLocaleString('en-GB')} tokens may sit on another seat`);
  // A seat switch breaks the floor claim (the tokens may sit on the other seat), so the marker is then ≈, not ≥.
  if (tok?.approx) parts.push('so the split between the seats is not exact');
  else if (gaps.length) parts.push('so this is at least what was recorded');
  parts.push('The plan reports a share, not a token cap');
  return `${parts.map((p, i) => (i ? p.charAt(0).toUpperCase() + p.slice(1) : p)).join('. ')}.`;
};

// The line under a percentage: a number of the same nature as the share above it, or the one line that says why there
// is none. Never a cap -- the providers publish a share only.
// The marker says how exact the number is: "≥" a floor (the window opened before the ledger's range, or rows could
// not be attributed to a seat), "≈" a seat switched inside the window, so up to that many tokens may sit on the
// neighbouring seat.
const measureLine = (measure, tok) => {
  const m = measure || MEASURE_DEFAULT;
  if (m.kind === 'spend') return `<span class="qst-tok qst-why" title="${esc(tokTip(m, tok))}">limit counts spend</span>`;
  if (!tok || !Number.isFinite(tok.tokens)) return '';
  const mark = tok.approx ? '≈' : (tok.partial || tok.unattributed) ? '≥' : '';
  const value = m.kind === 'calls'
    ? `${(tok.calls || 0).toLocaleString('en-GB')} calls`   // calls are counted one by one: the exact number is the point
    : m.kind === 'split'
      ? `fresh ${numText(tok.fresh)} · cache ${numText(tok.cache)}`
      : `${numText(tok.tokens)} tok`;
  return `<span class="qst-tok" title="${esc(tokTip(m, tok))}">${mark}${value}</span>`;
};

// One window's cell: the provider's percentage and its reset, and under them what our ledger recorded inside that
// window (owner 2026-12-04).
const usageMetric = (w, now, tok = null, measure = null) => {
  if (!w) return '<td class="qst-quota na">—</td>';
  if (w.usedPercent == null) return `<td class="qst-quota"><strong>—</strong><span class="qst-reset">${w.unlimited ? 'unlimited' : 'unknown'}</span></td>`;
  const pct = Math.max(0, Math.min(100, Number(w.usedPercent)));
  const level = qLevel(pct);
  const reset = w.expired ? 'reset' : w.resetsAt ? compactReset(w.resetsAt * 1000, now) : 'unknown';
  const tip = w.resetsAt ? `resets ${when(w.resetsAt * 1000)} (${rel(w.resetsAt * 1000, now)})` : '';
  const tokLine = measureLine(measure, tok);
  return `<td class="qst-quota ${level}"><div class="qst-metric"><strong>${Math.round(pct)}%</strong><span class="qst-meta"><span class="qst-reset" title="${esc(tip)}">resets ${esc(reset)}</span>${tokLine}</span></div></td>`;
};

const usageMoney = (name, left, spent = null, provider = '') => ({ provider, html: `<tr><th scope="row" class="qst-account"><span>${esc(name)}</span></th><td class="qst-money">${left == null ? '—' : usd(left)}</td><td class="qst-money">${spent == null ? '—' : usd(spent)}</td></tr>` });

// Grok Bot's row in the Subscriptions table: its plan, and in the week column the share of the included weekly usage with the reset
// date and what the number is (a share, not tokens). It has no 5h or month window: those cells are dashes.
const grokbotRow = (snap, windows, now) => {
  const p = Math.max(0, Math.min(100, Number(snap.weeklyLimitUsedPct)));
  const reset = Date.parse(snap.resetsAt);
  const old = Number.isFinite(reset) && reset <= now;
  const week = `<td class="qst-quota ${old ? 'na' : qLevel(p)}"><div class="qst-metric"><strong>${Math.round(p)}%</strong><span class="qst-meta"><span class="qst-reset" title="${esc(Number.isFinite(reset) ? `resets ${when(reset)} (${rel(reset, now)})` : '')}">${old ? 'reset' : `resets ${esc(Number.isFinite(reset) ? compactReset(reset, now) : 'unknown')}`}</span><span class="qst-tok qst-why" title="Share of the Grok Bot included weekly usage, not tokens">${snap.sharedWithOtherApps ? 'shared with other apps' : 'included usage'}</span></span></div></td>`;
  const cells = windows.map((name) => (name === 'week' ? week : '<td class="qst-quota na">—</td>')).join('');
  return { provider: 'grokbot', html: `<tr><th scope="row" class="qst-account"><span class="qst-identity">${statusDot({})}<span data-ui-data>Grok Bot</span><span class="qst-plan" data-ui-data>${esc(snap.plan || 'included usage')}</span></span></th>${cells}</tr>` };
};

export const quotaSheetHtml = ({ quota, apiCredit, credits, runpod, grokbot = null, now = Date.now(), provider = null, collapsed = new Set() } = {}) => {
  const plans = quota?.plans || [];
  const names = new Set(['5h', 'week', 'month']);
  for (const p of plans) for (const w of p.windows || []) names.add(w.name);
  for (const p of plans) for (const a of p.accounts || []) for (const w of a.windows || []) names.add(w.name);
  const order = ['5h', 'week', 'month'];
  const windows = [...names].sort((a, b) => (order.indexOf(a) < 0 ? 9 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 9 : order.indexOf(b)));
  const rows = [];
  const moneyRows = [];
  const available = [];
  const addProvider = (id, label) => { if (!available.some((x) => x.id === id)) available.push({ id, label }); };
  // The tokens burned in one window, from the usage summary (`quota.tokens`, see usage/window-tokens.js): per account
  // for a Claude plan (the seats are separate limits), per plan for the others. null when that window has no count.
  const tokenOf = (plan, accountId, name) => {
    const t = quota?.tokens?.plans?.[plan];
    if (!t) return null;
    const e = (accountId != null ? t.accounts?.[accountId]?.windows : t.windows)?.[name];
    return e && Number.isFinite(e.tokens) ? e : null;
  };
  for (const p of plans) {
    const providerId = PROVIDER_OF[p.plan] || `plan:${p.plan}`;
    addProvider(providerId, PROVIDERS.find((x) => x.id === providerId)?.label || p.label || p.plan);
    const accounts = p.accounts?.length ? p.accounts : [{ label: p.label || p.plan, windows: p.windows || [] }];
    const measure = MEASURE[p.plan] || null;
    for (const a of accounts) {
      const product = a.planLabel || (p.accounts?.length ? ((a.id === 'default' || a.id === 'max') ? 'Max' : 'Claude Team') : USAGE_NAMES[p.plan]?.plan || p.label || p.plan);
      const detail = p.plan === 'claude' ? a.email : product;
      const cells = windows.map((name) => usageMetric((a.windows || []).find((w) => w.name === name), now, tokenOf(p.plan, p.accounts?.length ? a.id : null, name), measure)).join('');
      rows.push({ provider: providerId, html: `<tr><th scope="row" class="qst-account"><span class="qst-identity">${statusDot(a)}<span data-ui-data>${esc(a.label || product)}</span>${detail ? `<span class="qst-plan" data-ui-data>${esc(detail)}</span>` : ''}</span></th>${cells}</tr>` });
    }
  }
  if (grokbot && Number.isFinite(grokbot.weeklyLimitUsedPct)) { addProvider('grokbot', 'Grok Bot'); rows.push(grokbotRow(grokbot, windows, now)); }
  if (runpod?.ok && runpod.balance != null) { addProvider('runpod', 'RunPod'); moneyRows.push(usageMoney('RunPod', runpod.balance, null, 'runpod')); }
  if (credits?.ok && credits.balance != null) {
    const keys = (credits.endpoints || []).map((e) => e.key).filter(Boolean);
    const spent = keys.reduce((sum, k) => sum + (k.usage || 0), 0);
    addProvider('openrouter', 'OpenRouter'); moneyRows.push(usageMoney('OpenRouter', credits.balance, spent || null, 'openrouter'));
  }
  if (apiCredit?.ok) { addProvider('anthropic', 'Anthropic'); for (const o of apiCredit.orgs || []) moneyRows.push(usageMoney(o.label || o.org, o.creditLeftUsd, o.spentUsd, 'anthropic')); }
  if (!rows.length && !moneyRows.length) return '<div class="qsempty">no quota reading yet</div>';
  const active = provider && available.some((x) => x.id === provider) ? provider : null;
  const shownSub = active ? rows.filter((r) => r.provider === active) : rows;
  const shownMoney = active ? moneyRows.filter((r) => r.provider === active) : moneyRows;
  const sub = shownSub.length ? `<div class="qsprov-h"><button class="qsprov-t qsmock-heading" aria-expanded="${!collapsed.has('subscriptions')}">Subscriptions</button><span class="grow"></span><span class="qschev" aria-hidden="true">▾</span></div><div class="qst-scroll qst-mock-panel" tabindex="0" role="region" aria-label="Subscription usage">${table('qst-sub qst-mock-sub', [{ t: 'Subscription' }, ...windows.map((w) => ({ t: w }))], shownSub.map((r) => r.html).join(''))}</div>` : '';
  const pay = shownMoney.length ? `<div class="qsprov-h"><button class="qsprov-t qsmock-heading" aria-expanded="${!collapsed.has('pay')}">${PAY_AS_YOU_GO}</button><span class="grow"></span><span class="qschev" aria-hidden="true">▾</span></div><div class="qst-scroll qst-mock-panel" tabindex="0" role="region" aria-label="${PAY_AS_YOU_GO} usage">${table('qst-api qst-mock-pay', [{ t: 'Account' }, { t: 'Left' }, { t: 'Used this month' }], shownMoney.map((r) => r.html).join(''))}</div>` : '';
  const expandable = (id, html) => html ? `<section class="qsprov qsusage${collapsed.has(id) ? ' collapsed' : ''}" data-p="${id}">${html.replace('<div class="qst-scroll', '<div class="qsb"><div class="qst-scroll')}</div></section>` : '';
  return filterBar(available, active) + expandable('subscriptions', sub) + expandable('pay', pay);
};
