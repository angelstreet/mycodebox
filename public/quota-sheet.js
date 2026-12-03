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
import { qLevel, usdLevel, OPENROUTER_LOW_USD, RUNPOD_LOW_USD } from './quota-level.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The providers the plans belong to, in the order they are read. claude/codex/minimax are the three the quota poll
// reads; an unknown plan still gets its own section (labelled by its own label) rather than being dropped.
export const PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic', dot: 'claude' },
  { id: 'openai', label: 'OpenAI', dot: 'codex' },
  { id: 'minimax', label: 'MiniMax', dot: 'minimax' },
  { id: 'opencode', label: 'OpenCode', dot: 'opencode' },
];
const PROVIDER_OF = { claude: 'anthropic', codex: 'openai', minimax: 'minimax', opencode: 'opencode' };
// What the subscription is called, next to its price. The poll reports the price; the name is the product behind it.
const PRODUCT = { claude: 'Claude Max', codex: 'ChatGPT Plus', minimax: 'MiniMax Token Plan', opencode: 'OpenCode Go' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const usd = (v) => (v == null ? '?' : `${v < 0 ? '-' : ''}$${Math.abs(Number(v)).toFixed(2)}`);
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

// The header of a subscription table: a seat, a window, how full it is, when it opens again.
const SUB_HEAD = [{ t: 'Seat' }, { t: 'Window' }, { t: 'Used', num: true }, { t: 'Resets' }];
// The header of an API table: what the row is, what it is worth, and what is left of it.
const API_HEAD = [{ t: 'Item' }, { t: 'Value', num: true }, { t: 'Detail' }];

// One window row of a subscription table: the window, how full it is, when it resets.
// The value is the label itself -- a percentage -- and there is no bar (owner 2026-12-03).
const winCells = (w, now) => {
  if (w.usedPercent == null) {
    return `<td class="qst-win">${esc(w.name)}</td><td class="qst-val na">${w.unlimited ? '&infin;' : '?'}</td><td class="qst-when">${w.unlimited ? 'unlimited' : 'unknown'}</td>`;
  }
  const lvl = qLevel(w.usedPercent);
  const until = w.resetsAt ? `${when(w.resetsAt * 1000)} <span class="qrel dim">(${rel(w.resetsAt * 1000, now)})</span>` : '';
  const tip = w.resetsAt ? `resets in ${rel(w.resetsAt * 1000, now)}` : '';
  return `<td class="qst-win">${esc(w.name)}</td><td class="qst-val ${lvl}">${Math.round(w.usedPercent)}%</td>`
    + `<td class="qst-when"${tip ? ` title="${esc(tip)}"` : ''}>${w.expired ? 'reset' : until}</td>`;
};

// The seat cell: which seat it is, and whether it is the one in use. The seat name is a value read from the account
// config (a name, not a word of the interface): data-ui-data says so.
const seatCell = (a, now, span) => {
  const mark = a.mark && a.mark.until > now ? a.mark : null;
  const tip = a.at ? `read ${when(a.at)}` : '';
  return `<td class="qst-seat" role="rowheader"${span > 1 ? ` rowspan="${span}"` : ''}${tip ? ` title="${esc(tip)}"` : ''}>`
    + `<span class="qst-name"><i class="qsdot${a.active ? ' on' : ''}"></i><b data-ui-data>${esc(a.label)}</b></span>`
    + `<span class="qst-state">${a.active ? 'active' : 'standby'}</span></td>`;
};

// The rows of one seat: a row per window, and the block notice under them when the seat is stopped.
const acctRows = (a, now) => {
  const wins = a.windows || [];
  const mark = a.mark && a.mark.until > now ? a.mark : null;
  const markRow = mark ? `<tr class="qst-mark"><td colspan="4" title="${esc(mark.reason || '')}">blocked until ${esc(when(mark.until))}</td></tr>` : '';
  if (!wins.length) {
    return `<tr>${seatCell(a, now, 1)}<td class="qst-win">-</td><td class="qst-val na">?</td><td class="qst-when">no reading yet</td></tr>${markRow}`;
  }
  const rows = wins.map((w, i) => `<tr>${i === 0 ? seatCell(a, now, wins.length) : ''}${winCells(w, now)}</tr>`).join('');
  return rows + markRow;
};

// A plan without accounts of its own (Codex, MiniMax): its windows, straight under the subscription group.
const planRows = (p, now) => {
  const wins = p.windows || [];
  const seat = `<td class="qst-seat" role="rowheader"${wins.length > 1 ? ` rowspan="${wins.length}"` : ''}>${esc(p.label || p.plan || '')}</td>`;
  if (!wins.length) {
    const why = /login|expired/i.test(p.error || '') ? 'login expired, open the tool once' : (p.error || 'no reading yet');
    return `<tr>${seat}<td class="qst-win">-</td><td class="qst-val na">?</td><td class="qst-when">${esc(why)}</td></tr>`;
  }
  return wins.map((w, i) => `<tr>${i === 0 ? seat : ''}${winCells(w, now)}</tr>`).join('');
};

// The subscription group of one plan: its accounts (Claude) or its own windows (Codex, MiniMax).
const subscriptionGroup = (p, now) => {
  const price = String(p.price || '').replace(/\s*\([^)]*\)\s*$/, '');
  const accounts = p.accounts?.length ? p.accounts : null;
  const body = accounts ? accounts.map((a) => acctRows(a, now)).join('') : planRows(p, now);
  // the plan's own reading source rides the group head now, not a line of its own under the table
  const src = accounts ? '' : `${esc(p.source || '')}${p.at ? `, read ${esc(when(p.at))}` : ''}${p.stale && p.windows?.length ? ' (not live)' : ''}`;
  const foot = accounts
    ? ''
    : `${p.expires ? `<div class="qsfoot">plan expires ${esc(new Date(p.expires).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))}</div>` : ''}${p.note ? `<div class="qsfoot">${esc(p.note)}</div>` : ''}${p.error ? `<div class="qsfoot warn">${esc(p.error)}</div>` : ''}`;
  const right = `${esc(PRODUCT[p.plan] || p.label || p.plan)}${price ? ` · ${esc(price)}` : ''}`;
  return `<div class="qsg">
    ${groupHead('sub', src, right)}
    ${table('qst-sub', SUB_HEAD, body)}
    ${foot}
  </div>`;
};

// One API org: its name and its monthly limit on a strip of its own, then the money it has spent and the credit it
// has left. The notes are returned apart: a <div> does not belong inside a <tbody>.
const orgRows = (o) => {
  const has = o.spentUsd != null;
  // An unknown share of the budget is not a warning: the amount stays plain, not greyed.
  const lvl = o.usedPercent == null ? 'ok' : qLevel(o.usedPercent);
  const grp = `<tr class="qst-grp"><td colspan="3"><b data-ui-data>${esc(o.label)}</b>${o.budgetUsd ? `<span class="dim">${usd(o.budgetUsd)} / month</span>` : '<span class="dim">no limit set</span>'}</td></tr>`;
  const spentRow = has ? `<tr><td class="qst-item">spent</td><td class="qst-val ${lvl}">${usd(o.spentUsd)}</td>`
    + `<td class="qst-when">${o.leftUsd != null ? (o.leftUsd < 0 ? `${usd(-o.leftUsd)} over` : `${usd(o.leftUsd)} left`) : ''}</td></tr>` : '';
  const creditRow = o.creditLeftUsd != null ? `<tr><td class="qst-item">credit</td><td class="qst-val ${o.creditLeftUsd <= 0 ? 'crit' : 'ok'}">${usd(o.creditLeftUsd)}</td>`
    + `<td class="qst-when"${o.creditUsd != null && o.creditAt ? ` title="console showed ${esc(usd(o.creditUsd))} on ${esc(dayText(o.creditAt))}"` : ''}>${o.creditLeftUsd <= 0 ? 'prepaid used up' : 'prepaid left'}</td></tr>` : '';
  const notes = `${o.note ? `<div class="qsfoot">${esc(o.note)}</div>` : ''}${o.error ? `<div class="qsfoot${o.noKey ? '' : ' warn'}">${esc(o.error)}</div>` : ''}`;
  return { rows: grp + spentRow + creditRow, notes };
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
  return `<div class="qsg">${groupHead('api', srcTxt, right)}${table('qst-api', API_HEAD, built.map((b) => b.rows).join(''))}`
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
const section = (id, label, dot, body, chip, folded) => `<section class="qsprov${folded ? ' collapsed' : ''}" data-p="${esc(id)}">
    <div class="qsprov-h">
      <button class="qsprov-t" aria-expanded="${folded ? 'false' : 'true'}"><i class="adot ${esc(dot)}"></i><b>${esc(label)}</b></button>
      <span class="grow"></span>${chip}<span class="qschev" aria-hidden="true">▾</span>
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
  return section(g.id, g.label, g.dot, `${sub}${api}`, chip, folded);
};

// The whole sheet body: one section per provider, each with a Subscription group and (where there is one) an API group.
// `collapsed` is the set of provider ids the reader has folded away; the sheet redraws with them still folded.
// `provider` is the filter: null (or '') shows every section, an id shows only that one; the filter bar is always drawn
// with every provider, so the reader can switch back without losing the way out.
// OpenRouter and RunPod come last: they have no flat monthly fee, only money that drains with use, so they are API only.
export const quotaSheetHtml = ({ quota, apiCredit, credits, runpod, now = Date.now(), collapsed = [], provider = null } = {}) => {
  const folded = new Set(collapsed || []);
  const plans = quota?.plans || [];
  const groups = new Map();
  const group = (id, label, dot) => {
    if (!groups.has(id)) groups.set(id, { id, label, dot, plans: [] });
    return groups.get(id);
  };
  for (const p of plans) {
    const known = PROVIDERS.find((x) => x.id === PROVIDER_OF[p.plan]);
    const g = known ? group(known.id, known.label, known.dot) : group(`plan:${p.plan}`, p.label || p.plan, 'multi');
    g.plans.push(p);
  }
  // The API credit belongs to Anthropic, so that provider is there even when no Claude plan was read.
  if (apiCredit?.ok && apiCredit.orgs?.length && !groups.has('anthropic')) group('anthropic', 'Anthropic', 'claude');
  const known = PROVIDERS.map((x) => groups.get(x.id)).filter(Boolean);
  const rest = [...groups.values()].filter((g) => !PROVIDERS.some((x) => x.id === g.id));
  const sections = [...known, ...rest].map((g) => ({ id: g.id, label: g.label, html: providerSection(g, apiCredit, now, folded.has(g.id)) }));
  if (credits) sections.push({ id: 'openrouter', label: 'OpenRouter', html: section('openrouter', 'OpenRouter', 'api', openrouterGroup(credits), moneyChip(credits.balance, OPENROUTER_LOW_USD), folded.has('openrouter')) });
  if (runpod) sections.push({ id: 'runpod', label: 'RunPod', html: section('runpod', 'RunPod', 'api', runpodGroup(runpod), moneyChip(runpod.balance, RUNPOD_LOW_USD), folded.has('runpod')) });
  if (!sections.length) return '<div class="qsempty">no quota reading yet</div>';
  // a filter that no longer matches a section (its reading went away) falls back to All, so a badge is always pressed
  const active = provider && sections.some((s) => s.id === provider) ? provider : null;
  const shown = active ? sections.filter((s) => s.id === active) : sections;
  return filterBar(sections, active) + shown.map((s) => s.html).join('');
};
