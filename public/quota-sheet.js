// The quota sheet (owner 2026-12-02: "this is very hard to read ... section per provider, subscription distinguished
// from api"). The sheet used to be one flat list -- API orgs first, then the Claude accounts, then the other plans --
// so a line said nothing about which provider it belonged to, and a fixed monthly fee sat next to pay-per-token money
// with nothing to tell them apart.
//
// Now: one section per provider, and inside a provider two groups that read differently on purpose.
//   Subscription  a flat monthly fee. What it gives you is time: a window (5 h, week) and how full it is, in %.
//   API           pay per token. What it costs you is money: spent against a budget, in $.
// One row grammar for both (name | bar | value | when), so a % and a $ are read the same way and a dollar amount never
// hides behind a percentage.
//
// Pure HTML over the same payloads the sheet reads (/api/quota, /api/api-credit), so it is unit tested in node like
// usage-view.js. No DOM, no fetch.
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

export const qLevel = (p) => (p == null ? 'na' : p >= 95 ? 'crit' : p >= 80 ? 'warn' : 'ok');
export const usd = (v) => (v == null ? '?' : `${v < 0 ? '-' : ''}$${Math.abs(Number(v)).toFixed(2)}`);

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

// One window row: name | value | when. The value is the label itself -- a percentage for a subscription, a dollar
// amount for an API spend -- and there is no bar: the number is what the reader compares, not a shape.
const winRow = (w, now) => {
  const name = `<span class="qsrow-n">${esc(w.name)}</span>`;
  if (w.usedPercent == null) {
    return `<div class="qsrow na">${name}<span class="qsrow-p">${w.unlimited ? '&infin;' : '?'}</span><span class="qsrow-t dim">${w.unlimited ? 'unlimited' : 'unknown'}</span></div>`;
  }
  const lvl = qLevel(w.usedPercent);
  const until = w.resetsAt ? `${when(w.resetsAt * 1000)} <span class="qrel dim">(${rel(w.resetsAt * 1000, now)})</span>` : '';
  const tip = w.resetsAt ? `resets in ${rel(w.resetsAt * 1000, now)}` : '';
  return `<div class="qsrow ${lvl}">${name}<span class="qsrow-p">${Math.round(w.usedPercent)}%</span><span class="qsrow-t dim"${tip ? ` title="${esc(tip)}"` : ''}>${w.expired ? 'reset' : until}</span></div>`;
};

// A Claude account: which seat it is, and each of its windows.
// The seat label is a value read from the account config (a name, not a word of the interface): data-ui-data says so.
const acctBlock = (a, now) => {
  const mark = a.mark && a.mark.until > now ? a.mark : null;
  const tip = a.at ? `read ${when(a.at)}` : '';
  return `<div class="qsent${a.active ? ' on' : ''}">
    <div class="qsent-h"${tip ? ` title="${esc(tip)}"` : ''}><i class="qsdot${a.active ? ' on' : ''}"></i><b data-ui-data>${esc(a.label)}</b><span class="grow"></span><span class="dim">${a.active ? 'active' : 'standby'}</span></div>
    ${(a.windows || []).length ? a.windows.map((w) => winRow(w, now)).join('') : `<div class="qsrow na"><span class="qsrow-n">-</span><span class="qbar"></span><span class="qsrow-p">?</span><span class="qsrow-t dim">no reading yet</span></div>`}
    ${mark ? `<div class="qsmark" title="${esc(mark.reason || '')}">blocked until ${esc(when(mark.until))}</div>` : ''}
  </div>`;
};

// One API org: money, against its monthly budget.
const orgBlock = (o) => {
  const has = o.spentUsd != null;
  // An unknown share of the budget is not a warning: the amount stays plain, not greyed.
  const lvl = o.usedPercent == null ? 'ok' : qLevel(o.usedPercent);
  const spentRow = has ? `<div class="qsrow ${lvl}">
      <span class="qsrow-n">spent</span><span class="qsrow-p">${usd(o.spentUsd)}</span>
      <span class="qsrow-t dim">${o.leftUsd != null ? (o.leftUsd < 0 ? `${usd(-o.leftUsd)} over` : `${usd(o.leftUsd)} left`) : ''}</span>
    </div>` : '';
  const creditRow = o.creditLeftUsd != null ? `<div class="qsrow ${o.creditLeftUsd <= 0 ? 'crit' : 'ok'}">
      <span class="qsrow-n">credit</span><span class="qsrow-p">${usd(o.creditLeftUsd)}</span>
      <span class="qsrow-t dim"${o.creditUsd != null && o.creditAt ? ` title="console showed ${esc(usd(o.creditUsd))} on ${esc(dayText(o.creditAt))}"` : ''}>${o.creditLeftUsd <= 0 ? 'prepaid used up' : 'prepaid left'}</span>
    </div>` : '';
  return `<div class="qsent">
    <div class="qsent-h"><b data-ui-data>${esc(o.label)}</b><span class="grow"></span><span class="dim">${o.budgetUsd ? `${usd(o.budgetUsd)} / month` : 'no limit set'}</span></div>
    ${spentRow}${creditRow}
    ${o.note ? `<div class="qsfoot">${esc(o.note)}</div>` : ''}
    ${o.error ? `<div class="qsfoot${o.noKey ? '' : ' warn'}">${esc(o.error)}</div>` : ''}
  </div>`;
};

// A plan without accounts of its own (Codex, MiniMax): its windows, straight under the subscription group.
const planRows = (p, now) => (p.windows || []).map((w) => winRow(w, now)).join('')
  || `<div class="qsrow na"><span class="qsrow-n">-</span><span class="qbar"></span><span class="qsrow-p">?</span><span class="qsrow-t dim">${esc(/login|expired/i.test(p.error || '') ? 'login expired, open the tool once' : (p.error || 'no reading yet'))}</span></div>`;

// The subscription group of one plan: its accounts (Claude) or its own windows (Codex, MiniMax).
const subscriptionGroup = (p, now) => {
  const price = String(p.price || '').replace(/\s*\([^)]*\)\s*$/, '');
  const accounts = p.accounts?.length ? p.accounts : null;
  const body = accounts
    ? accounts.map((a) => acctBlock(a, now)).join('')
    : `<div class="qsent">${planRows(p, now)}${p.expires ? `<div class="qsfoot">plan expires ${esc(new Date(p.expires).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))}</div>` : ''}${p.note ? `<div class="qsfoot">${esc(p.note)}</div>` : ''}${p.error ? `<div class="qsfoot warn">${esc(p.error)}</div>` : ''}<div class="qsfoot">${esc(p.source || '')}${p.at ? `, read ${esc(when(p.at))}` : ''}${p.stale && p.windows?.length ? ' (not live)' : ''}</div></div>`;
  return `<div class="qsg">
    <div class="qsg-h"><span class="qstag">Subscription</span><span class="grow"></span><span class="dim">${esc(PRODUCT[p.plan] || p.label || p.plan)}${price ? ` · ${esc(price)}` : ''}</span></div>
    ${body}
  </div>`;
};

// The API group: what the pay-per-token side of this provider cost this month.
const apiGroup = (apiCredit) => {
  const orgs = apiCredit?.orgs?.length ? apiCredit.orgs : null;
  const month = monthName(apiCredit?.month);
  const head = `<div class="qsg-h"><span class="qstag api">API</span><span class="grow"></span><span class="dim">${month ? `pay per token · ${esc(month)}` : 'pay per token'}</span></div>`;
  if (!orgs) {
    // Not read yet and not read badly are different things, and say different things.
    const why = apiCredit == null ? 'reading the Admin API cost report…' : (apiCredit.error ? `API credit not read: ${apiCredit.error}` : 'no API credit reading');
    return `<div class="qsg">${head}<div class="qsfoot">${esc(why)}</div></div>`;
  }
  const total = orgs.reduce((s, o) => s + (o.spentUsd || 0), 0);
  // The source line is the same for every org of the provider, so it goes once, at the end of the group.
  const src = orgs.find((o) => o.source);
  const srcLine = src ? `<div class="qsfoot">${esc(src.source)}${src.refreshedAt ? `, to ${esc(dayText(src.refreshedAt))}` : ''}${src.stale ? ' (not live)' : ''}</div>` : '';
  return `<div class="qsg">${head}${orgs.map(orgBlock).join('')}${orgs.length > 1 ? `<div class="qsfoot">${usd(total)} spent this month</div>` : ''}${srcLine}</div>`;
};

// One provider: its subscription, then its API side. The header folds the section (owner 2026-12-03: "each provider
// collapsible"), so the chip alone answers "how full is this one" without opening it.
const providerSection = (g, apiCredit, now, folded) => {
  const sub = g.plans.map((p) => subscriptionGroup(p, now)).join('');
  const api = g.id === 'anthropic' ? apiGroup(apiCredit) : '';   // the API credit the sheet reads is Anthropic's
  const worst = g.plans.flatMap((p) => (p.accounts?.length ? p.accounts : [{ windows: p.windows }])).flatMap((a) => a.windows || [])
    .reduce((w, x) => Math.max(w, x.usedPercent ?? 0), 0);
  const chip = worst > 0 ? `<span class="qschip ${qLevel(worst)}">${worst >= 100 ? 'full' : `${Math.round(worst)}% used`}</span>` : '';
  return `<section class="qsprov${folded ? ' collapsed' : ''}" data-p="${esc(g.id)}">
    <div class="qsprov-h">
      <button class="qsprov-t" aria-expanded="${folded ? 'false' : 'true'}"><i class="adot ${esc(g.dot)}"></i><b>${esc(g.label)}</b></button>
      <span class="grow"></span>${chip}<span class="qschev" aria-hidden="true">▾</span>
    </div>
    <div class="qsb">${sub}${api}</div>
  </section>`;
};

// The whole sheet body: one section per provider, each with a Subscription group and (where there is one) an API group.
// `collapsed` is the set of provider ids the reader has folded away; the sheet redraws with them still folded.
export const quotaSheetHtml = ({ quota, apiCredit, now = Date.now(), collapsed = [] } = {}) => {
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
  if (!groups.size) return '<div class="qsempty">no quota reading yet</div>';
  const known = PROVIDERS.map((x) => groups.get(x.id)).filter(Boolean);
  const rest = [...groups.values()].filter((g) => !PROVIDERS.some((x) => x.id === g.id));
  return [...known, ...rest].map((g) => providerSection(g, apiCredit, now, folded.has(g.id))).join('');
};
