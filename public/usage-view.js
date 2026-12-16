// Usage & cost page (owner request 2026-10-21): the usage sheet moved into a full-width tab so the numbers are readable in order.
//
// Why a new file instead of a wider sheet: the sheet was doing four jobs at once (range tabs, view tabs, three filters and every
// section at once) inside a modal, which is why "usage and cost is too small". This file is pure HTML builders over the SAME
// payloads the sheet reads (/api/usage, /api/jev-ai, /api/manager/scorecard) and reuses the helpers in usage.js. No DOM, no fetch,
// so it is unit tested like leases-view.js. The sheet stays untouched: /?usage-page=1 (or /?usage=1) opens the page, as does the More menu.
//
// Cost is always API-equivalent (list prices), never money spent, and never 0 for an unpriced model (— instead).
import { icon } from './icons.js';
import { planFull } from './quota-level.js';
import { fmtTok, fmtUsd, costOrNull, summaryFresh, speedRows, speedByDay, providerOfModel, providerLabel, SUBSCRIPTION, OTHER_C, OTHERS, lastDays, modelAgent, byTok, tokLine, sumCost, groupRows, dimData, niceMax, sparkSvg, modelTrend, lastHours } from './usage.js';
export { lastDays, modelAgent, OTHERS };
import { esc } from './escape.js';
export { esc };
import { displayModelName } from './model-names.js';



// The chart palette: five slots checked for colour-blind separation on the dark surface (the two warm hues
// of the old palette were hard to tell apart once the bars sat side by side), plus a grey for the rest.
const PAL = ['#c678dd', '#00a888', '#d28e05', '#338ced', '#eb6263'];
// The providers in a fixed order, so a provider keeps its color when the range or the split changes. A provider is
// the API that served the call (usage.js `providerOfModel`), not the CLI that ran it: one Claude Code seat serves
// Anthropic, MiniMax, OpenRouter and OpenAI models at once.
const PROVIDER_KEYS = ['claude', 'codex', 'minimax', 'opencode', 'openrouter', 'other'];
// the sidebar badge colours (style.css --a-claude, --a-codex, --a-minimax, --a-opencode), so a provider reads the same
// everywhere (owner 2026-12-10); OpenRouter has no badge and keeps a red of its own
const GROKBOT_COLOR = '#c9d1d9';
const PROVIDER_COLOR = { claude: '#d97757', codex: '#7aa7ff', minimax: '#c08cf0', opencode: '#5ec4b6', openrouter: '#eb6263', other: OTHER_C };
// the n-th shade of a colour: 0 = itself, then lighter and darker in turn, so two models of one provider stay apart
const shade = (hex, n) => {
  if (!n) return hex;
  const f = [0.35, -0.3, 0.6, -0.5, 0.8][(n - 1) % 5], c = (i) => parseInt(hex.slice(i, i + 2), 16);
  const m = (v) => Math.round(f > 0 ? v + (255 - v) * f : v * (1 + f)).toString(16).padStart(2, '0');
  return `#${m(c(1))}${m(c(3))}${m(c(5))}`;
};

// A speed is a rate, not a count: it is never shortened ("2k" would read as a token count).
const fmtSpeed = (n) => (Number.isFinite(n) ? String(Math.round(n)) : '—');

const num = (x) => (Number.isFinite(x) ? x : 0);
// A cost cell: — when the model has no list price (never $0), a "lower bound" marker when only some turns were
// priced, and "~est." when the cost includes a price estimated from another source (an OpenRouter list price).
export const usdCell = (c, partial = false, estimated = false) => (c == null
  ? `<span class="dim" title="unpriced: no list price for this model">&mdash;</span>`
  : `${esc(fmtUsd(c))}${partial ? '<sup class="uvp" title="only some turns had a list price: lower bound">~</sup>' : ''}${estimated ? '<sup class="uvp uvest" title="includes a cost estimated from an OpenRouter list price, not a billed price">~est.</sup>' : ''}`);

const topEntries = (map, n = Infinity) => [...Object.entries(map || {})].map(([name, e]) => ({ name, ...e })).sort(byTok).slice(0, n);

// Is any of the three filters active? When one is, the overview is built from the (already filtered) session rows
// instead of the global payload, so a chosen agent narrows the whole page, not only the session list (owner 2026-12-03).
export const isFiltered = (ui) => !!(ui?.f && (ui.f.agent || ui.f.project || ui.f.q));
// Sum the token split of a set of session rows into the shape the sections read.
const sumRows = (rows) => {
  const t = { total: 0, input: 0, output: 0, cache_read: 0, cache_creation: 0, turns: 0, unpriced: 0, est: 0, cost: 0 };
  for (const r of rows || []) {
    t.total += num(r.tokens); t.input += num(r.in); t.output += num(r.out);
    t.cache_read += num(r.cr); t.cache_creation += num(r.cw); t.turns += num(r.turns);
    t.unpriced += num(r.unpriced); t.est += num(r.est); t.cost += num(r.cost);
  }
  return t;
};

// Collapsible section chrome: a section key tracked in ui.open (persisted to ghosty.usageOpen).
// Default open; clicking the header toggles. sectionEnd closes the .uv-sec-body + </section>.
const sectionStart = (key, title, dim, isOpen) =>
  `<section class="uv-sec${isOpen ? '' : ' collapsed'}"><h2 data-section="${key}" aria-expanded="${isOpen}"><span class="uch${isOpen ? ' on' : ''}"></span>${esc(title)}${dim ? `<span class="dim">${esc(dim)}</span>` : ''}</h2><div class="uv-sec-body">`;
const sectionEnd = () => '</div></section>';

// The provider of a model: the API that served it (the model name says which), not the CLI that ran it.
// A model we cannot place is "Other".
const providerKey = (m) => providerOfModel(m);
// The provider of a session row: the providers of the models it used. One provider, or "Other" when it used several.
const providerOfRow = (r) => {
  const ps = new Set((r.models || []).map(providerOfModel));
  return ps.size === 1 ? [...ps][0] : 'other';
};


// ---------- headline tiles: the four numbers you check first, at full width ----------

// delta vs the previous equal-length window, so "is this normal?" is answerable without opening anything
function deltaPill(cur, prev, what) {
  if (!prev && !cur) return '';
  if (!prev) return `<span class="uv-d">new ${esc(what)}</span>`;
  const d = ((cur - prev) / prev) * 100;
  const cls = d >= 0 ? 'up' : 'dn';
  return `<span class="uv-d ${cls}">${d >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(d))}% <span class="dim">vs prev</span></span>`;
}

export function tilesHtml(u, tab, score, rows = [], ui = {}) {
  const today = tab === 'today';
  const filtered = isFiltered(ui);
  const days = lastDays(14);
  const tk = (d) => num(u.perDay?.[d]?.total);
  const win = today ? [days[13]] : days.slice(7);
  const prevWin = today ? [days[12]] : days.slice(0, 7);
  const cur = win.reduce((s, d) => s + tk(d), 0);
  const prev = prevWin.reduce((s, d) => s + tk(d), 0);

  const src = today ? u.today : u;
  // A filter narrows the whole page: the four tiles sum the filtered session rows, not the global total.
  const total = filtered ? sumRows(rows) : (src?.total || {});
  const tokenVal = filtered ? num(total.total) : cur;
  const cost = filtered ? sumCost(rows) : costOrNull(total);
  const unpriced = num(total.unpriced);

  // `today` carries no perSession (only perAgent/perModel/perProject/total), so the session count comes from the
  // rows the page was given — which also makes the tile follow the active filters instead of ignoring them.
  const sessionCount = new Set((rows || []).map((r) => r.session)).size;

  // cost-per-million-in is the number that makes the flat subscriptions comparable, so it is a tile of its own
  const perM = cost != null && tokenVal > 0 ? (cost / (tokenVal / 1e6)) : null;

  const tile = (label, value, sub, cls = '') =>
    `<div class="uv-t ${cls}"><span class="uv-l">${esc(label)}</span><b class="uv-v">${value}</b>${sub ? `<span class="uv-s">${sub}</span>` : ''}</div>`;

  const tokSub = filtered
    ? `<span class="dim">filtered${ui.f.agent ? ` &middot; ${esc(ui.f.agent)}` : ''}</span>`
    : `${deltaPill(cur, prev, today ? 'today' : 'this week')}<span class="dim">${today ? 'today (UTC)' : 'last 7 days'}</span>`;

  // the headline token speed (owner 2026-12-03): how fast the models write, the median call of the window
  const sp = speedRows(u, tab)?.overall;
  const speedTile = sp
    ? tile('Output speed (tok/s)', esc(fmtTok(sp.median)), `<span class="dim">median call &middot; ${esc(fmtTok(sp.slow))}&ndash;${esc(fmtTok(sp.fast))} &middot; ${esc(fmtTok(sp.calls))} calls</span>`)
    : '';
  return `<div class="uv-tiles">
    ${tile('Tokens', esc(fmtTok(tokenVal)), tokSub)}
    ${tile('API-equivalent cost', usdCell(cost, unpriced > 0 && cost !== 0, num(total.est) > 0), '<span class="dim">list prices, not money spent</span>')}
    ${tile('Cache hit', esc(fmtTok(total.cache_read)), `<span class="dim">read ${esc(fmtTok(total.cache_read))} &middot; write ${esc(fmtTok(total.cache_creation))}</span>`)}
    ${tile('Sessions', esc(String(sessionCount)), `<span class="dim">${num(total.turns)} turns &middot; ${perM == null ? 'cost/M unpriced' : `$${perM.toFixed(2)} per M tokens`}</span>`)}
    ${speedTile}
  </div>`;
}

// ---------- quality: promoted out of the cramped /100 block into its own row ----------

// The API answers { today, days, bugs }; the tiles and the quality row read one scorecard with the days on it.
export const pageScore = (j) => (j?.today ? { ...j.today, days: j.days } : null);

// The usage payload is big (the summary carries the rows of 3000+ sessions), so the page keeps the last one:
// it paints those numbers at once when it opens, and asks the server for a conditional refresh afterwards
// (owner 2026-12-03: "ensure that we cache those info to not reload refresh and fetch all time"). The server
// answers 304 when the summary did not change; the cache then keeps what it has and nothing is downloaded.
let usageCache = null;   // { data, version }
export const NOT_MODIFIED = Symbol('not-modified');
export const cachedUsage = () => usageCache;
export const cacheUsage = (data, version) => { if (data && version) usageCache = { data, version }; return usageCache; };
export const clearUsageCache = () => { usageCache = null; };

// The page's three reads into `v`. The first load paints as soon as the usage summary is here, then again as each optional feed
// lands: /api/jev-ai asks another server and takes about 2 s, and the page sat on "loading…" until it answered (2026-11-30).
// Later loads (poll, refresh) paint once, so a view the owner is reading is not rebuilt three times.
// getJson(url) -> the parsed reply, or null when the server says no ; a throw is the same as null for the optional feeds.
export async function loadFeeds(getJson, v, paint) {
  const first = !v.settled;
  const early = () => { if (first) paint(); };
  const cached = cachedUsage();
  if (cached?.data) { v.usage = cached.data; early(); }   // the numbers the page already has, before any fetch
  try {
    const since = cached?.version ? `?since=${encodeURIComponent(cached.version)}` : '';
    const got = await getJson(`/api/usage${since}`);
    if (got !== NOT_MODIFIED) { v.usage = got || null; cacheUsage(got, got?.version); }
  } catch { if (!v.usage) v.usage = null; }
  v.loaded = true;
  early();
  const feed = (url, put) => getJson(url).then((j) => { if (j && j !== NOT_MODIFIED) put(j); early(); }).catch(() => {});
  await Promise.all([
    feed('/api/manager/scorecard?days=14', (j) => { v.score = pageScore(j); }),
    feed('/api/jev-ai', (j) => { v.jev = j; }),
    feed('/api/grokbot-usage', (j) => { v.grokbot = j?.snapshot || null; }),
  ]);
  v.settled = true;
  if (!first) paint();
}

export function qualityHtml(score) {
  const c = score?.components;
  if (!c) return '';
  const pct = (p) => (p == null ? '&mdash;' : `${Math.round(p * 100)}%`);
  const cell = (label, v, note) => `<div class="uv-q"><span class="dim">${esc(label)}</span><b>${v}</b>${note ? `<span class="uv-s">${note}</span>` : ''}</div>`;
  const n = score.score == null ? '&mdash;' : `${Math.round(score.score)}`;
  const bars = (Array.isArray(score.days) ? score.days : []).slice(-14).map((d, i, arr) => {
    const h = d && Number.isFinite(d.score) ? Math.max(3, Math.round((d.score / 100) * 34)) : 3;
    return `<span class="uv-qb${i === arr.length - 1 ? ' last' : ''}" style="height:${h}px" title="${esc(`${(d?.day || (d?.to || '').slice(0, 10))}: ${d?.score == null ? '—' : Math.round(d.score)}`)}"></span>`;
  }).join('');
  return `<section class="uv-sec"><h2>Quality <span class="dim">manager score, last 14 days</span></h2>
    <div class="uv-quality">
      <div class="uv-qscore"><b>${n}</b><span class="dim">/ 100</span>${bars ? `<div class="uv-qbars" aria-label="last 14 days">${bars}</div>` : ''}</div>
      ${cell('Quality', pct(c.quality))}
      ${cell('Coverage', pct(c.coverage))}
      ${cell('Efficiency', pct(c.efficiency))}
    </div>
    ${planLine(score)}
  </section>`;
}

function planLine(score) {
  const budgetPct = score?.budget?.claudeWeeklyPct ?? 10;
  const w = score?.claude_weekly_pct, t = score?.claude_today_pct;
  if (w == null) return `<div class="uv-note dim">Claude plan: quota unknown &middot; budget ${budgetPct} %</div>`;
  return `<div class="uv-note dim">Claude plan: manager ${w.toFixed(1)} % of the week (${(t || 0).toFixed(1)} % today) &middot; budget ${budgetPct} %</div>`;
}

// ---------- spend by agent: a table with real columns, so in/out/cr/cw stop hiding behind a toggle ----------

export function agentsHtml(u, tab, rows, ui) {
  const isOpen = (ui.open?.has('models') ?? true);
  const src = tab === 'today' ? u.today : u;
  const narrowed = !!(ui.f.project || ui.f.q);
  const agents = (narrowed ? groupRows(rows, 'agent') : topEntries(src?.perAgent).filter((a) => !ui.f.agent || a.name === ui.f.agent)).sort(byTok);
  const modelsOf = (a) => (narrowed
    ? a.models.map((m) => ({ name: m, nocost: true }))
    : topEntries(src?.perModel).filter((m) => (m.agent || modelAgent(m.name)) === a.name).sort(byTok));

  const head = `<div class="uv-th"><span>Agent</span><span class="uv-c">Tokens</span><span class="uv-c">in</span><span class="uv-c">out</span><span class="uv-c">cache r</span><span class="uv-c">cache w</span><span class="uv-c">API-equiv.</span></div>`;
  const body = agents.map((a) => {
    const on = ui.openAgents.has(a.name);
    const cost = costOrNull({ cost: a.cost, unpriced: a.unpriced });
    return `<div class="uv-tr${on ? ' open' : ''}" data-agent="${esc(a.name)}" role="button" tabindex="0">
      <div class="uv-td uv-name"><i class="adot ${esc(a.name)}"></i><b>${esc(a.name)}</b><span class="dim">${esc((SUBSCRIPTION[a.name] || 'subscription ?').replace(/\s*\d+\s*EUR\/month/i, ''))}</span></div>
      <div class="uv-td uv-c" data-l="tokens"><b class="tk">${esc(fmtTok(a.total))}</b></div>
      <div class="uv-td uv-c dim" data-l="in">${esc(fmtTok(a.input))}</div>
      <div class="uv-td uv-c dim" data-l="out">${esc(fmtTok(a.output))}</div>
      <div class="uv-td uv-c dim" data-l="cache r">${esc(fmtTok(a.cache_read))}</div>
      <div class="uv-td uv-c dim" data-l="cache w">${esc(fmtTok(a.cache_creation))}</div>
      <div class="uv-td uv-c" data-l="api-equiv.">${usdCell(cost, a.unpriced > 0 && cost !== 0, num(a.est) > 0)}</div>
      ${on ? `<div class="uv-models">${modelsOf(a).map((m) => `<div class="uv-tr sub"><div class="uv-td uv-name"><b>${esc(displayModelName(m.name, a.name))}</b><span class="dim">${esc(providerLabel(providerOfModel(m.name)))}</span></div><div class="uv-td uv-c">${m.nocost ? '' : `<b class="tk">${esc(fmtTok(m.total))}</b>`}</div><div class="uv-td uv-c dim" data-l="in">${m.nocost ? '' : esc(fmtTok(m.input))}</div><div class="uv-td uv-c dim" data-l="out">${m.nocost ? '' : esc(fmtTok(m.output))}</div><div class="uv-td uv-c dim" data-l="cache r">${m.nocost ? '' : esc(fmtTok(m.cache_read))}</div><div class="uv-td uv-c dim" data-l="cache w">${m.nocost ? '' : esc(fmtTok(m.cache_creation))}</div><div class="uv-td uv-c" data-l="api-equiv.">${m.nocost ? '' : usdCell(costOrNull(m), false, num(m.est) > 0)}</div></div>`).join('') || '<div class="uv-note dim">no models</div>'}</div>` : ''}
    </div>`;
  }).join('') || '<div class="uv-note dim">no agent matches</div>';

  return `${sectionStart('models', 'Per Models', 'by agent, then model', isOpen)}${head}${body}${sectionEnd()}`;
}

// ---------- providers: roll up per-model usage by the provider that served it (Claude / Codex / MiniMax / OpenCode / OpenRouter) ----------

// providers, biggest first: { name (provider key), total, input, output, cache_read, cache_creation, cost, unpriced, est, models }
function providerList(u, tab, rows, ui) {
  const src = tab === 'today' ? u.today : u;
  const byProv = new Map();
  const add = (prov, e, models) => {
    const g = byProv.get(prov) || { name: prov, total: 0, input: 0, output: 0, cache_read: 0, cache_creation: 0, cost: 0, unpriced: 0, est: 0, modelNames: new Set() };
    g.total += e.total; g.input += e.input; g.output += e.output;
    g.cache_read += e.cache_read; g.cache_creation += e.cache_creation;
    g.unpriced += num(e.unpriced); g.est += num(e.est);
    g.cost = g.cost == null || e.cost == null ? null : g.cost + e.cost;
    for (const m of models) g.modelNames.add(m);
    byProv.set(prov, g);
  };
  if (isFiltered(ui)) {
    // a filter narrows the whole page: roll the (already filtered) session rows up by provider
    for (const r of rows || []) add(providerOfRow(r), { total: num(r.tokens), input: num(r.in), output: num(r.out), cache_read: num(r.cr), cache_creation: num(r.cw), cost: r.cost, unpriced: r.unpriced, est: r.est }, r.models || []);
  } else {
    for (const m of topEntries(src?.perModel)) add(providerKey(m.name), m, [m.name]);
  }
  return [...byProv.values()].map((g) => ({ ...g, models: g.modelNames.size })).sort((a, b) => b.total - a.total || ((b.cost ?? -1) - (a.cost ?? -1)));
}

// The providers as cards under the tiles (owner 2026-12-10: the split matters most, so it is up front): each in its badge
// colour, its tokens, share and a bar of that share.
// Grok Bot's card sits with them (owner 2026-12-11): its figure is the share of the platform's included weekly usage, not tokens,
// so it is not part of the token shares above; the bar is that weekly share. Hidden without a snapshot or under a filter.
const grokbotCard = (snap, ui) => {
  if (!snap || isFiltered(ui) || !Number.isFinite(snap.weeklyLimitUsedPct)) return '';
  const p = Math.max(0, Math.min(100, snap.weeklyLimitUsedPct)), c = GROKBOT_COLOR;
  return `<div class="uv-pc" style="--pc:${c}" title="Grok Bot: share of the included weekly usage, not tokens"><span class="uv-l"><i class="adot" style="background:${c}"></i>Grok Bot</span><b>${Math.round(p)}%<span class="dim"> wk</span></b><span class="uv-pbar"><i style="width:${p.toFixed(1)}%"></i></span></div>`;
};
export function providerCardsHtml(u, tab, rows, ui, grokbot = null) {
  const list = providerList(u, tab, rows, ui).filter((p) => p.total > 0);
  const gb = grokbotCard(grokbot, ui);
  if (!list.length) return gb ? `<div class="uv-pcards">${gb}</div>` : '';
  const all = list.reduce((s, p) => s + p.total, 0);
  return `<div class="uv-pcards">${list.map((p) => {
    const pct = all ? (p.total / all) * 100 : 0, c = PROVIDER_COLOR[p.name] || OTHER_C;
    return `<div class="uv-pc" style="--pc:${c}"><span class="uv-l"><i class="adot" style="background:${c}"></i>${esc(providerLabel(p.name))}</span><b>${esc(fmtTok(p.total))}<span class="dim"> ${Math.round(pct)}%</span></b><span class="uv-pbar"><i style="width:${pct.toFixed(1)}%"></i></span></div>`;
  }).join('')}${gb}</div>`;
}

export function providersHtml(u, tab, rows, ui) {
  const isOpen = (ui.open?.has('providers') ?? true);
  const list = providerList(u, tab, rows, ui);
  const head = `<div class="uv-th"><span>Provider</span><span class="uv-c">Tokens</span><span class="uv-c">in</span><span class="uv-c">out</span><span class="uv-c">cache r</span><span class="uv-c">cache w</span><span class="uv-c">API-equiv.</span></div>`;
  const body = list.map((p) => {
    const cost = costOrNull({ cost: p.cost, unpriced: p.unpriced });
    const label = providerLabel(p.name);
    return `<div class="uv-tr"><div class="uv-td uv-name"><b>${esc(label)}</b><span class="dim">${p.models} model${p.models > 1 ? 's' : ''}</span></div>
      <div class="uv-td uv-c" data-l="tokens"><b class="tk">${esc(fmtTok(p.total))}</b></div>
      <div class="uv-td uv-c dim" data-l="in">${esc(fmtTok(p.input))}</div>
      <div class="uv-td uv-c dim" data-l="out">${esc(fmtTok(p.output))}</div>
      <div class="uv-td uv-c dim" data-l="cache r">${esc(fmtTok(p.cache_read))}</div>
      <div class="uv-td uv-c dim" data-l="cache w">${esc(fmtTok(p.cache_creation))}</div>
      <div class="uv-td uv-c" data-l="api-equiv.">${usdCell(cost, p.unpriced > 0 && cost !== 0, p.est > 0)}</div></div>`;
  }).join('') || '<div class="uv-note dim">no provider data</div>';
  return `${sectionStart('providers', 'Per Providers', 'by model provider', isOpen)}${head}${body}${sectionEnd()}`;
}

// ---------- token speed: output tok/s of one API call, per provider and per model (owner 2026-12-03) ----------

// The stored speed numbers (usage/speed.js): output tokens over the call's own generation time (request sent ->
// response ended; no tool run, no idle wait). median = the middle call; slow / fast = the 10th / 90th percentile;
// avg = output tokens over generation time. A missing figure is a dash, never a zero.
export function speedHtml(u, tab, ui) {
  const isOpen = (ui.open?.has('speed') ?? true);
  const r = speedRows(u, tab);
  if (!r) return `${sectionStart('speed', 'Output speed', 'tokens per second', isOpen)}<div class="uv-note dim">needs the updated ghosty-usage tailer (restart the unit)</div>${sectionEnd()}`;
  const sp = (v) => (v == null ? '<span class="dim">&mdash;</span>' : esc(fmtSpeed(v)));
  const row = (e, label, sub) => `<div class="uv-tr uv-tr-sp"><div class="uv-td uv-name"><b>${esc(label)}</b><span class="dim">${esc(sub)}</span></div>
    <div class="uv-td uv-c" data-l="calls">${esc(fmtTok(e.calls))}</div>
    <div class="uv-td uv-c dim" data-l="slow">${sp(e.slow)}</div>
    <div class="uv-td uv-c" data-l="median"><b class="tk">${sp(e.median)}</b></div>
    <div class="uv-td uv-c dim" data-l="avg">${sp(e.avg)}</div>
    <div class="uv-td uv-c dim" data-l="fast">${sp(e.fast)}</div></div>`;
  const head = `<div class="uv-th uv-th-sp"><span>Name</span><span class="uv-c">calls</span><span class="uv-c">slow</span><span class="uv-c">median</span><span class="uv-c">avg</span><span class="uv-c">fast</span></div>`;
  // grouped by the agent (the CLI that ran the session), not the model's maker: a Claude Code session may run MiniMax-M3
  const providers = r.providers.map((e) => row(e, e.name, '')).join('') || '<div class="uv-note dim">no measured call</div>';
  const models = r.models.slice(0, 25).map((e) => row(e, e.name, `via ${e.agents.join(', ')}`)).join('') || '<div class="uv-note dim">no measured call</div>';
  const left = r.models.length - Math.min(25, r.models.length);
  const note = `<div class="uv-note dim">output ${esc(r.unit)} per API call, request to last token &middot; slow / fast = 10th / 90th percentile &middot; calls under ${esc(String(r.minOutput))} output tokens left out${left > 0 ? ` &middot; ${left} more model${left === 1 ? '' : 's'}` : ''}</div>`;
  return `${sectionStart('speed', 'Output speed', 'tokens per second', isOpen)}${note}
    <div class="uv-sub">Agents</div>${head}${providers}
    <div class="uv-sub">Models</div>${head}${models}${sectionEnd()}`;
}

// ---------- charts: token volume and token speed over time (grouped bars, never stacked) ----------

// The series of a split over the window: the keys in the order they are drawn, each with its label and its
// color. Providers keep a fixed order and a fixed color; models are ranked by volume (the top 5, then one
// bucket for the rest).
function seriesOf(u, dim, rows, days) {
  const dm = dimData(u, dim, rows);
  if (!dm) return null;
  const totals = new Map();
  for (const d of days) for (const [k, e] of Object.entries(dm[d] || {})) totals.set(k, (totals.get(k) || 0) + num(e.total));
  if (dim === 'provider') {
    return PROVIDER_KEYS.filter((k) => (totals.get(k) || 0) > 0).map((k) => ({ key: k, label: providerLabel(k), color: PROVIDER_COLOR[k] || OTHER_C }));
  }
  const ranked = [...totals].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const top = ranked.slice(0, 5);
  const out = top.map((k, i) => ({ key: k, label: k, color: PAL[i] }));
  if (ranked.length > top.length) out.push({ key: OTHERS, label: 'others', color: OTHER_C });
  return out;
}

// The tokens of one day for one series (the 'others' bucket is the sum of the models that are not in the top 5).
function volumeValue(dm, series, day, key) {
  const d = dm[day] || {};
  if (key !== OTHERS) return num(d[key]?.total);
  let sum = 0;
  for (const [k, e] of Object.entries(d)) if (!series.some((s) => s.key === k)) sum += num(e.total);
  return sum;
}

// One grouped bar chart: a bar per series per day, every bar from the same baseline (never stacked), so a
// series reads against the other series and against itself on another day.
function groupChart({ days, series, valueOf, fmt, selDay, label = null, pick = true }) {
  const max = niceMax(Math.max(0, ...days.flatMap((d) => series.map((s) => valueOf(d, s.key)))));
  const bars = days.map((d) => {
    const vals = series.map((s) => ({ s, v: valueOf(d, s.key) })).filter((x) => x.v > 0);
    const tip = `${d}: ${vals.map((x) => `${x.s.label} ${fmt(x.v)}`).join(' \u00b7 ') || 'nothing'}`;
    const x = label ? label(d) : days.length > 8 ? d.slice(8) : d.slice(5);
    return `<button class="uv-col${d === selDay ? ' sel' : ''}"${pick ? ` data-cday="${esc(d)}"` : ''} title="${esc(tip)}"><span class="uv-grow">${vals.map((x) => `<i style="height:${Math.max(1, (x.v / max) * 100)}%;background:${x.s.color}"></i>`).join('')}</span><span class="uv-x">${esc(x)}</span></button>`;
  }).join('');
  const grid = [1, 0.5, 0].map((f) => `<span style="bottom:${f * 100}%">${f ? esc(fmt(max * f)) : '0'}</span>`).join('');
  return `<div class="uv-plot"><div class="uv-grid">${grid}</div><div class="uv-bars uv-gbars">${bars}</div></div>`;
}

const dayLabel = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
const chips = (attr, opts, cur) => opts.map(([k, l]) => `<button class="uv-chip${cur === k ? ' on' : ''}" data-${attr}="${k}">${esc(l)}</button>`).join('');

// The colour key of a chart: which colour is which series. The numbers live in the table under both charts
// (owner 2026-12-07: the two legends mixed counts and speeds and read as one blur of numbers).
const chartKey = (series) => `<div class="uv-legend uv-key">${series.map((s) => `<span class="uv-key-i" title="${esc(s.label)}"><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`;

// ---------- token volume over time: one bar per series per day, from the same baseline ----------

export function volumeHtml(u, tab, ui, rows) {
  const today = tab === 'today';
  const days = today ? lastDays(1) : lastDays(ui.range);
  const dim = ui.dim || 'provider';
  const dm = dimData(u, dim, rows);
  const series = seriesOf(u, dim, rows, days);
  if (!dm || !series) return `<section class="uv-sec"><h2>Token volume</h2><div class="uv-note">the split needs the updated ghosty-usage tailer (restart the unit)</div></section>`;
  const valueOf = (d, k) => volumeValue(dm, series, d, k);
  const grand = days.reduce((s, d) => s + [...Object.values(dm[d] || {})].reduce((a, e) => a + num(e.total), 0), 0);
  const sel = ui.selDay && days.includes(ui.selDay) ? ui.selDay : null;
  // every badge on one line (owner 2026-12-03: "badges to select model project agent in same line"): the split chips,
  // then the range chips right after them.
  const ctrl = `<div class="uv-ctrl">${chips('dim', [['provider', 'provider'], ['model', 'model'], ['project', 'project'], ['agent', 'agent']], dim)}${today ? '' : [7, 14].map((n) => `<button class="uv-chip${ui.range === n ? ' on' : ''}" data-range="${n}">${n}d</button>`).join('')}</div>`;
  return `<section class="uv-sec"><h2>Token volume <span class="dim">${esc(fmtTok(grand))} &middot; ${today ? 'today (UTC)' : `last ${days.length} days`}</span></h2>
    ${ctrl}
    ${groupChart({ days, series, valueOf, fmt: fmtTok, selDay: sel })}
    ${chartKey(series)}</section>`;
}

// ---------- token speed over time: the average tok/s of every day, per provider or model ----------

// The five providers of the speed chart (owner 2026-12-04: "i dont want to see other we have 5 provider claude codex
// minimax opencode openrouter and each must show and the models we are using"): the service a call went through, read
// from the model name. opencode/ and opencode-go/ = OpenCode; openrouter/ and any other vendor/model id = OpenRouter.
export const SPEED_PROVIDERS = [['claude', 'Claude'], ['codex', 'Codex'], ['minimax', 'MiniMax'], ['opencode', 'OpenCode'], ['openrouter', 'OpenRouter']];
const SPEED_COLOR = PROVIDER_COLOR;   // the badge colours, like the token chart
export const speedProvider = (m) => {
  const p = providerOfModel(m);
  return p === 'other' ? null : p;   // a name with no provider (unknown) is not drawn in the provider view
};

// A model name without what its provider row already says: "claude-opus-5-5" -> "opus-5-5",
// "opencode/nemotron-3.5-lightning-free" -> "nemotron-3.5-lightning-free", ":free" dropped.
export const shortModel = (m) => displayModelName(m).replace(/^.*\//, '').replace(/^claude-/, '').replace(/:free$/, '');

export function speedTimeHtml(u, tab, ui) {
  const today = tab === 'today';
  const days = today ? lastDays(1) : lastDays(ui.range);
  const perDay = speedByDay(u);
  if (!perDay) return `<section class="uv-sec"><h2>Token speed</h2><div class="uv-note dim">the per-day speed needs the updated ghosty-usage tailer (restart the unit)</div></section>`;
  const dim = ui.dimSpeed === 'model' ? 'model' : 'provider';
  const block = (d) => (perDay[d] || {}).byModel || {};
  const group = (k) => (dim === 'provider' ? speedProvider(k) : k);
  // The numbers of one day, per group: the calls, the tokens and the generation time pooled, so a group that
  // holds several models keeps one honest speed (its tokens over its time), like the tailer's own overall.
  const cache = new Map();
  const dayPool = (d) => {
    if (cache.has(d)) return cache.get(d);
    const m = new Map();
    for (const [k, e] of Object.entries(block(d))) {
      const g = group(k);
      if (!g) continue;
      const c = m.get(g) || { calls: 0, tokens: 0, genMs: 0, avg: null, models: [] };
      c.calls += num(e.calls); c.tokens += num(e.tokens); c.genMs += num(e.genMs);
      if (dim === 'provider') c.models.push({ name: k, calls: num(e.calls), avg: e.genMs ? Math.round(num(e.tokens) / (num(e.genMs) / 1000)) : null });
      m.set(g, c);
    }
    for (const c of m.values()) c.avg = c.genMs ? Math.round(c.tokens / (c.genMs / 1000)) : null;
    cache.set(d, m);
    return m;
  };
  // The series come from the speed data itself, ranked by the tokens they burned: a provider keeps its color
  // whatever the ranking, a model takes the first five (the rest would not fit side by side).
  const totals = new Map();
  for (const d of days) for (const [g, c] of dayPool(d)) totals.set(g, (totals.get(g) || 0) + c.tokens);
  const ranked = [...totals].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const series = dim === 'provider'
    ? SPEED_PROVIDERS.map(([k, label]) => ({ key: k, label, color: SPEED_COLOR[k] }))   // all five, always
    : ranked.slice(0, 5).map(([k], i) => ({ key: k, label: displayModelName(k), color: PAL[i] }));
  const valueOf = (d, k) => num(dayPool(d).get(k)?.avg);
  const sel = ui.selDay && days.includes(ui.selDay) ? ui.selDay : null;
  const ctrl = `<div class="uv-ctrl">${chips('dim-speed', [['provider', 'provider'], ['model', 'model']], dim)}</div>`;
  return `<section class="uv-sec"><h2>Token speed <span class="dim">tok/s &middot; ${today ? 'today (UTC)' : `last ${days.length} days`}</span></h2>
    ${ctrl}
    ${groupChart({ days, series, valueOf, fmt: fmtSpeed, selDay: sel })}
    ${chartKey(series)}</section>`;
}

// ---------- usage and speed in one table: every provider, then its models (owner 2026-12-07) ----------
//
// "we need to see for all our provider model token usage and speed": one row per provider (the API that served the
// call), its models under it by their full name (the classic sheet's model list was the friendlier read), and on
// every row the same three columns: the tokens with their share, the measured calls, the speed in tok/s. A token
// count and a speed never share a column again. The five providers always show, a provider with nothing as one dim
// line. A model logged under two spellings (MiniMax-M3 / minimax-m3) is one model.
// The window: today; on 14 days the whole range, or the day picked on a chart (click it again for the range).
export function usageTableHtml(u, tab, ui = {}) {
  const today = tab === 'today';
  const range = today ? lastDays(1) : lastDays(ui.range || 14);
  const picked = !today && ui.selDay && range.includes(ui.selDay) ? ui.selDay : null;
  const days = picked ? [picked] : range;
  const vol = u?.perDayModel || null, spd = speedByDay(u);
  const title = 'Usage and speed';
  const when = today ? 'today (UTC)' : picked ? `${dayLabel(picked)} \u00b7 click the day again for ${range.length} days` : `last ${range.length} days`;
  if (!vol && !spd) return `<section class="uv-sec"><h2>${title}</h2><div class="uv-note dim">needs the updated ghosty-usage tailer (restart the unit)</div></section>`;
  const models = new Map();
  const get = (m) => {
    const k = String(m).toLowerCase();
    let e = models.get(k);
    if (!e) models.set(k, (e = { names: new Map(), total: 0, calls: 0, out: 0, genMs: 0 }));
    return e;
  };
  for (const d of days) {
    for (const [m, e] of Object.entries(vol?.[d] || {})) {
      if (!num(e.total)) continue;
      const x = get(m); x.total += num(e.total); x.names.set(m, (x.names.get(m) || 0) + num(e.total));
    }
    for (const [m, e] of Object.entries(spd?.[d]?.byModel || {})) {
      const x = get(m); x.calls += num(e.calls); x.out += num(e.tokens); x.genMs += num(e.genMs);
      if (!x.names.has(m)) x.names.set(m, 0);
    }
  }
  const speedOf = (x) => (x.genMs > 0 ? x.out / (x.genMs / 1000) : null);
  const provs = new Map([...SPEED_PROVIDERS, ['other', 'Other']].map(([k, label]) => [k, { key: k, label, color: PROVIDER_COLOR[k], total: 0, calls: 0, out: 0, genMs: 0, models: [] }]));
  for (const x of models.values()) {
    if (!x.total && !x.calls) continue;
    x.name = [...x.names].sort((a, b) => b[1] - a[1])[0][0];
    x.alias = [...x.names.keys()].filter((n) => n !== x.name);
    const p = provs.get(providerOfModel(x.name)) || provs.get('other');
    p.total += x.total; p.calls += x.calls; p.out += x.out; p.genMs += x.genMs;
    p.models.push(x);
  }
  const list = [...provs.values()].filter((p) => p.key !== 'other' || p.models.length)
    .sort((a, b) => (b.total - a.total) || (b.calls - a.calls));
  const grand = list.reduce((a, p) => a + p.total, 0);
  const topSpeed = Math.max(1, ...list.flatMap((p) => [speedOf(p), ...p.models.map(speedOf)]).filter(Number.isFinite));
  const pct = (v) => { const f = grand ? (v / grand) * 100 : 0; return f > 0 && f < 1 ? '&lt;1%' : `${Math.round(f)}%`; };
  const bar = (f, color) => `<span class="ut-bar"><i style="width:${Math.max(f > 0 ? 1.5 : 0, Math.min(100, f * 100)).toFixed(1)}%;background:${color}"></i></span>`;
  const tokCell = (x, color) => (x.total
    ? `${bar(x.total / (grand || 1), color)}<b>${esc(fmtTok(x.total))}</b><span class="ut-pct dim">${pct(x.total)}</span>`
    : '<span class="dim">&mdash;</span>');
  const callsCell = (x) => (x.calls ? esc(x.calls.toLocaleString('en-US')) : '<span class="dim">&mdash;</span>');
  const speedCell = (x, color) => {
    const v = speedOf(x);
    if (v == null) return '<span class="dim" title="no measured call: a call needs 50+ output tokens and a logged start">&mdash;</span>';
    return `<span class="ut-spd-in" title="${esc(`${x.calls} calls \u00b7 ${fmtTok(x.out)} output tokens written in ${Math.round(x.genMs / 1000)} s of generation`)}">${bar(v / topSpeed, color)}<b>${esc(fmtSpeed(v))}</b></span>`;
  };
  const row = (cls, name, x, color) => `<div class="ut-row ${cls}"><div class="ut-name">${name}</div><div class="ut-tok">${tokCell(x, color)}</div><div class="ut-calls">${callsCell(x)}</div><div class="ut-spd">${speedCell(x, color)}</div></div>`;
  const body = list.map((p) => {
    if (!p.models.length) return `<div class="ut-row prov none"><div class="ut-name"><i style="background:${p.color}"></i><b>${esc(p.label)}</b></div><div class="ut-none dim">no usage</div></div>`;
    const n = p.models.length;
    const head = row('prov', `<i style="background:${p.color}"></i><b>${esc(p.label)}</b><span class="dim">${n} model${n === 1 ? '' : 's'}</span>`, p, p.color);
    const subs = p.models.sort((a, b) => (b.total - a.total) || (b.calls - a.calls))
      .map((x) => row('sub', `<span class="ut-model" title="${esc([x.name, ...x.alias].join(' \u00b7 '))}">${esc(displayModelName(x.name))}</span>`, x, p.color)).join('');
    return `<div class="ut-group">${head}${subs}</div>`;
  }).join('');
  return `<section class="uv-sec ut"><h2>${title} <span class="dim">${esc(when)}</span></h2>
    <div class="ut-row ut-head"><div class="ut-name">Provider &middot; model</div><div class="ut-tok">Tokens &middot; share</div><div class="ut-calls">Calls</div><div class="ut-spd">Speed (tok/s)</div></div>
    ${body}
    <div class="ut-row ut-total"><div class="ut-name"><b>Total</b></div><div class="ut-tok"><b>${esc(fmtTok(grand))}</b></div><div class="ut-calls"></div><div class="ut-spd"></div></div>
    <div class="uv-note dim">Tokens: input + output + cache of every call. Speed: output tokens per second while the model writes, over the calls with 50+ output tokens; the bar is against the fastest row.</div></section>`;
}

// The Tokens tab: the table answers "how much and how fast" per provider and model. The two charts over time
// only on the 14-day range: a chart of one day is a single column of bars that says nothing the table does not.
export function tokensHtml(u, tab, ui, rows) {
  const table = usageTableHtml(u, tab, ui);
  if (tab === 'today') return table;
  return `<div class="uv-cols">${volumeHtml(u, tab, ui, rows)}${speedTimeHtml(u, tab, ui)}</div>${table}`;
}

// ---------- trending: each model's tokens over the range (Today = the last 24 hours, 14 days = per day) ----------
// Only the models used in the range are listed. The big chart shows them all; clicking models narrows it to those (a comparison).
// Hours are labelled in the browser's local time (the tailer buckets by UTC hour).
const hourLabel = (k) => String(new Date(`${k}:00:00Z`).getHours()).padStart(2, '0');

// The rows of one split: { k, name, sub, series, total }, biggest first, the unused left out.
function trendRows(u, today, keys, dim) {
  if (dim === 'session') {
    const list = Array.isArray(u.perSession) ? u.perSession : null;
    if (!list || (today && !list.some((s) => s.hours))) return null;
    return list.map((s) => {
      const series = keys.map((k) => Number((today ? s.hours?.[k] : s.days?.[k]?.total) || 0));
      return { k: s.id, name: s.session || s.name || s.id, prov: providerOfModel(s.models?.[0]) !== 'other' ? providerOfModel(s.models[0]) : s.agent, sub: `${s.project || ''} · ${s.agent || ''}`, series, total: series.reduce((x, v) => x + v, 0) };
    }).filter((r) => r.total > 0).sort((x, y) => y.total - x.total);
  }
  const src = today ? u.perHourModel : u.perDayModel;
  if (!src) return null;
  const models = modelTrend(src, keys);
  if (dim === 'model') return models.map((r) => ({ k: r.m, name: displayModelName(r.m), prov: providerOfModel(r.m), sub: providerLabel(providerOfModel(r.m)), series: r.series, total: r.total }));
  const by = new Map();
  for (const r of models) {
    const pk = providerOfModel(r.m), p = providerLabel(pk);
    const g = by.get(p) || { k: p, name: p, prov: pk, n: 0, series: keys.map(() => 0), total: 0 };
    g.n++; g.total += r.total; r.series.forEach((v, i) => { g.series[i] += v; });
    by.set(p, g);
  }
  return [...by.values()].map((g) => ({ ...g, sub: `${g.n} model${g.n > 1 ? 's' : ''}` })).sort((x, y) => y.total - x.total);
}

export function trendHtml(u, tab = '14d', ui = {}) {
  const today = tab === 'today';
  const dim = ['model', 'provider', 'session'].includes(ui.trendDim) ? ui.trendDim : 'model';
  const range = ui.range === 7 ? 7 : 14;
  const keys = today ? lastHours(24) : lastDays(range);
  const ctrl = `<div class="uv-ctrl">${chips('tdim', [['model', 'model'], ['provider', 'provider'], ['session', 'session']], dim)}${today ? '' : [7, 14].map((n) => `<button class="uv-chip${range === n ? ' on' : ''}" data-range="${n}">${n}d</button>`).join('')}</div>`;
  const rows = trendRows(u, today, keys, dim);
  if (!rows) return `<section class="uv-sec">${ctrl}<div class="uv-note">needs the updated ghosty-usage tailer (restart the unit)</div></section>`;
  const grand = rows.reduce((s, r) => s + r.total, 0);
  // the chart shows the top rows by default; the rows clicked in the list narrow it (several = a comparison)
  const picked = ui.trendPick instanceof Set ? ui.trendPick : new Set();
  const shown = picked.size ? rows.filter((r) => picked.has(r.k)) : rows.slice(0, 10);
  const label = today ? hourLabel : (k) => k.slice(8);
  // each row in its provider's badge colour; the 2nd, 3rd... row of one provider a lighter or darker shade of it
  const seen = new Map();
  const color = new Map(rows.map((r) => { const n = seen.get(r.prov) || 0; seen.set(r.prov, n + 1); return [r.k, shade(PROVIDER_COLOR[r.prov] || OTHER_C, n)]; }));
  const byK = new Map(rows.map((r) => [r.k, r]));
  const big = shown.length ? `<div class="uv-tbig">${groupChart({ days: keys, series: shown.map((r) => ({ key: r.k, label: r.name, color: color.get(r.k) })), valueOf: (k, id) => byK.get(id).series[keys.indexOf(k)], fmt: fmtTok, label, pick: false })}</div>` : '';
  const body = rows.map((r) => `<button class="uv-trow${picked.has(r.k) ? ' on' : ''}" data-tpick="${esc(r.k)}" aria-pressed="${picked.has(r.k)}"><i class="adot" style="background:${color.get(r.k)}"></i><span class="uv-tn"><b>${esc(r.name)}</b><span class="dim">${esc(r.sub)}</span></span>${sparkSvg(r.series, color.get(r.k))}<span class="uv-tv"><b>${esc(fmtTok(r.total))}</b><span class="dim">${grand ? Math.round((r.total / grand) * 100) : 0}%</span></span></button>`).join('') || '<div class="uv-note dim">no usage</div>';
  return `<section class="uv-sec">${ctrl}${big}${body}</section>`;
}

// ---------- projects and sessions: one row per thing, expandable, clickable to the live session ----------

// Projects under this many tokens are folded into one "others" row (owner 2026-12-07: "under 10M tokens
// should be other grouped"): the long 0% tail hid the few projects that hold the tokens.
const PROJECT_FOLD = 10e6;
const FOLD_KEYS = [['input', 'in'], ['output', 'out'], ['cache_read', 'cr'], ['cache_creation', 'cw']];
const foldProjects = (list) => {
  const sum = { total: 0 };
  for (const [k] of FOLD_KEYS) sum[k] = 0;
  for (const p of list) {
    sum.total += num(p.total);
    for (const [k, alt] of FOLD_KEYS) sum[k] += num(p[k] ?? p[alt]);
  }
  return { name: `others (${list.length} projects)`, ...sum };
};

export function projectsHtml(u, tab, rows, ui) {
  const isOpen = (ui.open?.has('projects') ?? true);
  const src = tab === 'today' ? u.today : u;
  const ranked = (ui.f.agent || ui.f.q ? groupRows(rows, 'project') : topEntries(src?.perProject)).filter((p) => !ui.f.project || p.name === ui.f.project).sort(byTok);
  // A named project keeps its row (the filter already picked it); below the fold, one fold row only when
  // there is more than one small project to fold.
  const keep = ranked.filter((p) => ui.f.project || num(p.total) >= PROJECT_FOLD).slice(0, 25);
  const tail = ranked.filter((p) => !keep.includes(p));
  const folded = tail.length > 1;
  const list = folded ? [...keep, foldProjects(tail)] : [...keep, ...tail].slice(0, 25);
  const grand = list.reduce((s, p) => s + num(p.total), 0);
  const body = list.map((p) => {
    const pct = grand ? (num(p.total) / grand) * 100 : 0;
    return `<div class="uv-pr"><div class="uv-prl"><b>${esc(p.name)}</b><span class="grow"></span><b class="tk">${esc(fmtTok(p.total))}</b><span class="dim">${Math.round(pct)}%</span></div>
      <div class="uv-bar"><i style="width:${pct.toFixed(1)}%;background:${PAL[Math.min(PAL.length - 1, Math.floor(pct / 20))]}"></i></div>
      <div class="uv-prs">${tokLine(p)}</div></div>`;
  }).join('') || '<div class="uv-note dim">no project matches</div>';
  return `${sectionStart('projects', 'Per Projects', `${esc(fmtTok(grand))} across ${folded ? ranked.length : list.length}`, isOpen)}${body}</section>`;
}

export function sessionsHtml(rows, ui, live) {
  const shown = rows.slice(0, 60);
  // this table has 4 columns, so it gets its own widths (the agent table's 7-column grid squeezes "in / out")
  const head = `<div class="uv-th uv-th-s"><span>Session</span><span class="uv-c">Project</span><span class="uv-c">Tokens</span><span class="uv-c">in / out / cache</span></div>`;
  const body = shown.map((r) => {
    const on = !!live(r.session);
    return `<div class="uv-tr uv-tr-s${on ? ' go' : ''}${r.outlier ? ' out' : ''}" ${on ? `data-open="${esc(r.session)}"` : ''}>
      <div class="uv-td uv-name">${r.outlier ? `<span class="uw" title="outlier">${icon('alert', 12)}</span>` : ''}<i class="adot ${esc(r.agent)}"></i><b>${esc(r.session)}</b></div>
      <div class="uv-td uv-c dim" data-l="project">${esc(r.project || 'project unknown')}</div>
      <div class="uv-td uv-c" data-l="tokens"><b class="tk">${esc(fmtTok(r.tokens))}</b></div>
      <div class="uv-td uv-c dim" data-l="io">${tokLine(r)}</div>
      ${r.outlier ? `<div class="uv-td uv-out">outlier: ${esc(String(r.outlier).split(':')[0])}</div>` : ''}</div>`;
  }).join('') || '<div class="uv-note dim">no session matches</div>';
  return `<section class="uv-sec"><h2>Sessions <span class="dim">${rows.length}${shown.length < rows.length ? ` &middot; showing ${shown.length}` : ''}</span></h2>${head}${body}</section>`;
}

// The four token kinds a session spends on, in a stable order so the bars read the same on every session.
const SESSION_KINDS = [
  ['cache r', 'cr', '#5aa9e6'],
  ['in', 'in', '#6ed1c0'],
  ['out', 'out', '#f5b942'],
  ['cache w', 'cw', '#c678dd'],
];

// One stacked bar per session (top 60 by tokens) on a single chart: each bar is split into the token kinds, so the
// whole page's sessions and their repartition are read at once (owner 2026-12-03: "one graphic for all with repartition").
export function sessionHistHtml(rows = [], ui = {}) {
  const isOpen = (ui.open?.has('sesshist') ?? false);
  const shown = rows.slice(0, 60);
  if (!shown.length) return '';
  const totalOf = (r) => SESSION_KINDS.reduce((s, [, k]) => s + num(r[k]), 0);
  const max = niceMax(Math.max(0, ...shown.map(totalOf)));
  const BAR = 170;
  const legend = SESSION_KINDS.map(([label, , c]) => `<span class="uv-lg"><i style="background:${c}"></i>${esc(label)}</span>`).join('');
  const cols = shown.map((r) => {
    const tot = totalOf(r);
    const segs = SESSION_KINDS.map(([label, k, c]) => ({ v: num(r[k]), c })).filter((s) => s.v > 0);
    const tip = `${r.session}: ${SESSION_KINDS.map(([label, k]) => `${label} ${fmtTok(r[k])}`).join(' · ')}`;
    const h = tot > 0 ? Math.max(1, (tot / max) * BAR) : 0;
    return `<div class="uv-sesscol" title="${esc(tip)}">
      <div class="uv-sessbar"><span class="uv-sessstack" style="height:${h}px">${segs.map((s) => `<i style="height:${(s.v / tot) * 100}%;background:${s.c}"></i>`).join('')}</span></div>
      <div class="uv-sesslab"><span>${esc(r.session)}</span></div>
    </div>`;
  }).join('');
  const axis = [1, 0.5, 0].map((f) => `<span style="bottom:${f * 100}%">${f ? esc(fmtTok(max * f)) : '0'}</span>`).join('');
  return `${sectionStart('sesshist', 'Per Sessions', 'tokens per session, by kind', isOpen)}
    <div class="uv-legend">${legend}</div>
    <div class="uv-sesswrap">
      <div class="uv-sessaxis" style="height:${BAR}px">${axis}</div>
      <div class="uv-sessscroll"><div class="uv-sessinner">${cols}</div></div>
    </div>
    ${rows.length > shown.length ? `<div class="uv-note dim">showing the top ${shown.length} of ${rows.length} sessions</div>` : ''}
    ${sectionEnd()}`;
}

// ---------- quota: kept, but full width instead of a collapsed strip ----------

export function quotaHtml(quota, jev, ui = {}, grokbot = null) {
  const isOpen = (ui.open?.has('quota') ?? true);
  // a chosen agent narrows the quota section to that agent's plan (owner 2026-12-03: the filter applies to the whole page)
  const plans = (quota?.plans || []).filter((p) => !ui?.f?.agent || p.plan === ui.f.agent);
  const plansHtml = plans.map((p) => {
    const head = `<div class="uv-qh"><i class="adot ${esc(p.plan)}${planFull(p) ? ' full' : ''}"${planFull(p) ? ' role="img" aria-label="full" title="full"' : ''}></i><b>${esc(p.label || p.plan)}</b><span class="grow"></span><span class="dim">${esc((SUBSCRIPTION[p.plan] || '').replace(/\s*\d+\s*EUR\/month/i, ''))}</span></div>`;
    if (!p.windows?.length) return `<div class="uv-plan">${head}<div class="uv-note dim">${esc(/login|expired/i.test(p.error || '') ? 'login expired, open mcode once to refresh' : (p.error || 'no reading yet'))}</div></div>`;
    const rows = p.windows.map((w) => {
      if (w.usedPercent == null) return `<div class="uv-qrow"><span class="dim">${esc(w.name)}</span><span class="grow"></span><span class="dim">${w.unlimited ? 'unlimited' : 'unknown'}</span></div>`;
      const lvl = w.usedPercent >= 90 ? 'crit' : w.usedPercent >= 70 ? 'warn' : 'ok';
      const reset = w.resetsAt ? new Date(w.resetsAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
      const left = w.resetsAt ? Math.max(0, (w.resetsAt * 1000 - Date.now()) / 60000) : null;
      return `<div class="uv-qrow"><span>${esc(w.name)}</span><span class="uv-qbar"><i class="${lvl}" style="width:${Math.min(100, w.usedPercent)}%"></i></span><b>${Math.round(w.usedPercent)}%</b><span class="dim">resets ${esc(reset)}${left != null ? ` &middot; ${Math.round(left)}m left` : ''}</span></div>`;
    }).join('');
    return `<div class="uv-plan">${head}${rows}</div>`;
  }).join('');
  // Grok Bot is a plan of its own here: one weekly row, a share of the included usage (not tokens); a filter on an agent hides it
  const gbOk = grokbot && Number.isFinite(grokbot.weeklyLimitUsedPct) && !ui?.f?.agent;
  const gbRow = !gbOk ? '' : `<div class="uv-plan"><div class="uv-qh"><i class="adot" style="background:${GROKBOT_COLOR}"></i><b>Grok Bot</b><span class="grow"></span><span class="dim">${esc(grokbot.plan || '')}</span></div>
    <div class="uv-qrow"><span>week</span><span class="uv-qbar"><i class="${gbLevel(grokbot.weeklyLimitUsedPct)}" style="width:${gbWidth(grokbot.weeklyLimitUsedPct)}%"></i></span><b>${Math.round(grokbot.weeklyLimitUsedPct)}%</b><span class="dim">resets ${localWhen(grokbot.resetsAt)} &middot; share of included usage${grokbot.sharedWithOtherApps ? ', shared with other apps' : ''}</span></div></div>`;
  const body = (plansHtml + gbRow) || '<div class="uv-note dim">no quota reading yet</div>';

  // /api/jev-ai `credits` is credits.js's reading, not a number (it showed as "[object Object]"); no reading = no row.
  // Jev is the manager's OpenRouter budget, not an agent's, so it is hidden when a filter narrows the page.
  const balance = jev?.credits?.ok ? jev.credits.balance : null;
  const creditRow = balance == null || isFiltered(ui) ? '' : `<div class="uv-plan"><div class="uv-qh"><b>Jev credits</b><span class="grow"></span><b>${balance < 0 ? '-' : ''}${esc(fmtUsd(Math.abs(balance)))}</b></div><div class="uv-note dim">OpenRouter budget behind the manager's Jev calls</div></div>`;
  return `${sectionStart('quota', 'Per Quota', null, isOpen)}${body}${creditRow}</section>`;
}


// ---------- Grok Bot (owner 2026-12-11): shares of its included usage, pushed on demand, never polled ----------
// The numbers are % of the platform's included weekly usage, not tokens or dollars. sharePct is a number or the string
// "<1" (Grok Bot reports a tiny share that way). Bars use the same ok/warn/crit levels as the quota rows (70 / 90).
const gbShare = (v) => (v === '<1' ? '&lt;1%' : Number.isFinite(v) ? `${Math.round(v * 10) / 10}%` : '&mdash;');
const gbWidth = (v) => (v === '<1' ? 1 : Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0);
const gbLevel = (v) => (v >= 90 ? 'crit' : v >= 70 ? 'warn' : 'ok');
const agoText = (at, now = Date.now()) => {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return '';
  const min = Math.floor(Math.max(0, now - t) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
};
const GB_WINDOWS = [['thisWeek', 'This week'], ['last7Days', '7 d'], ['last30Days', '30 d']];
const localWhen = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '&mdash;'; };

// snap = GET /api/grokbot-usage `snapshot`; nothing to show (and no empty state) until one was pushed.
export function grokbotHtml(snap, ui = {}) {
  if (!snap || typeof snap !== 'object') return '';
  const isOpen = (ui.open?.has('grokbot') ?? true);
  const pct = snap.weeklyLimitUsedPct, lvl = gbLevel(pct);
  const win = GB_WINDOWS.some(([k]) => k === ui.gbWindow) ? ui.gbWindow : 'last7Days';
  const list = snap.windows?.[win];
  const bots = (Array.isArray(list) ? list : []).slice(0, 5);
  const rows = bots.map((b) => `<div class="urow"><div class="u1"><b>${esc(b.bot)}</b><span class="grow"></span><b>${gbShare(b.sharePct)}</b></div>
    <div class="uv-bar sm"><i style="width:${gbWidth(b.sharePct)}%"></i></div>${b.detail ? `<div class="u2">${esc(b.detail)}</div>` : ''}</div>`).join('');
  const chips = `<div class="uv-tabs" style="margin:6px 0">${GB_WINDOWS.map(([k, l]) => `<button class="uv-tab${win === k ? ' on' : ''}" data-gbwin="${k}">${l}</button>`).join('')}</div>`;
  const link = /^https:\/\//i.test(String(snap.pageUrl || ''))
    ? `<a href="${esc(snap.pageUrl)}" target="_blank" rel="noopener">Grok Bot usage page</a>` : '';
  const updated = agoText(snap.updatedAt);
  return `${sectionStart('grokbot', 'Grok Bot', 'included-usage share, not tokens', isOpen)}
    <div class="uv-plan">
      <div class="uv-qh"><b>${esc(snap.plan)}</b><span class="grow"></span><span class="dim">weekly limit used</span></div>
      <div class="uv-qrow"><span>This week</span><span class="uv-qbar"><i class="${lvl}" style="width:${gbWidth(pct)}%"></i></span><b>${gbShare(pct)}</b><span class="dim">resets ${localWhen(snap.resetsAt)}</span></div>
      ${snap.sharedWithOtherApps ? '<div class="uv-note dim">shared with other apps: this share covers the whole Grok Bot platform</div>' : ''}
      <div class="uv-qrow"><span>additional credits</span><span class="grow"></span><b>${esc(fmtUsd(num(snap.additionalCreditsUsd)))}</b><span class="dim">beyond the included usage</span></div>
      ${snap.onDemandNote ? `<div class="uv-note dim">${esc(snap.onDemandNote)}</div>` : ''}
    </div>
    <div class="uv-qh"><b>Top bots</b><span class="grow"></span><span class="dim">share of the selected window</span></div>
    ${chips}
    ${rows || '<div class="uv-note dim">no bot shares in this window</div>'}
    <div class="uv-note dim">updated ${esc(updated || '&mdash;')}${link ? ` &middot; ${link}` : ''}</div>
    ${sectionEnd()}`;
}


// ---------- MiniMax usage (owner 2026-10-27): who is eating the 5h window ----------
const callsFmt = (n) => String(Math.round(num(n)));
const modelLine = (e) => `M3 ${callsFmt(e.byModel.m3.calls)} &middot; Flash ${callsFmt(e.byModel.flash.calls)}${e.byModel.other.calls ? ` &middot; other ${callsFmt(e.byModel.other.calls)}` : ''}`;
// mm = /api/usage `minimax` (minimax-meter.js snapshot). Sessions are ranked by calls this window: the plan appears to count calls, not tokens.
export function minimaxHtml(mm) {
  if (!mm) return '<div class="uv-empty">no MiniMax meter yet</div>';
  const w = mm.window, pct = mm.plan?.usedPercent;
  const bar = pct == null ? '<div class="uv-note dim">plan 5h reading unavailable</div>'
    : `<div class="uv-qh"><b>Plan 5h window</b><span class="grow"></span><b>${Math.round(pct)}%</b></div><div class="uv-bar"><i style="width:${Math.min(100, Math.max(0, pct))}%"></i></div>`;
  const reset = mm.plan?.resetsAt ? `resets ${esc(new Date(mm.plan.resetsAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }))}` : '';
  const rows = (mm.sessions || []).filter((s) => s.window.calls || s.h24.calls).map((s) => `<div class="urow${s.top ? ' out' : ''}">
      <div class="u1">${s.top ? `<span class="uw" title="top consumer this window">${icon('alert', 12)}</span>` : ''}<b>${esc(s.name)}</b>${s.manager ? ' <span class="dim" title="manager session">manager</span>' : ''}${s.pollLoop ? ' <span class="chip-m late" title="many calls with almost no new tokens: a tight status-poll loop">possible poll loop</span>' : ''}<span class="grow"></span><b class="tk">${callsFmt(s.window.calls)} calls &middot; ${s.share}%</b></div>
      <div class="uv-bar sm"><i style="width:${Math.min(100, s.share)}%"></i></div>
      <div class="u2">${modelLine(s.window)} &middot; new ${fmtTok(s.window.newTokens)} &middot; cache r ${fmtTok(s.window.cacheRead)} &middot; 24h ${callsFmt(s.h24.calls)} calls (${modelLine(s.h24)})</div></div>`).join('');
  return `<section class="uv-sec"><h2>MiniMax usage</h2>${bar}<div class="uv-note dim">${callsFmt(w.calls)} calls this window ${reset ? `&middot; ${reset} ` : ''}&middot; ${callsFmt(mm.h24.calls)} in 24 h</div>
    ${rows || '<div class="dim">no MiniMax calls in the last 24 h</div>'}
    <div class="uv-note dim">${esc(mm.note || '')}</div></section>`;
}

// ---------- Waste (owner 2026-11-28): where the tokens go and what is waste; data = usage-summary `waste`, `perAccount`, `burn`, `loops` ----------
const KIND_LABEL = { 'high-avg-context': 'big context', 'low-cache-hit': 'cache miss', 'cache-churn': 'cache churn', 'subagent-heavy': 'subagents', 'heavy-session': 'heavy session', 'runaway-session': 'runaway session', 'idle-polling': 'idle polling', 'expensive-model-cheap-work': 'big model, small work', 'test-loop': 'test loop', 'wait-loop': 'wait loop', 'command-loop': 'command loop', 'prompt-repeat': 'repeated prompt', 'single-call-turns': 'one call per turn' };
const hrs = (h) => (h == null ? 'n/a' : h < 1 ? `${Math.round(h * 60)} min` : `${Math.round(h * 10) / 10} h`);
// The share of the counted context that was a cached read (session-minimax review 2026-12-03, point 3): the bar counts every
// token the model read, cached or not; a cached read is far cheaper, so the split is what turns the volume into a price.
const cacheShare = (v) => { const read = Number(v?.cacheRead ?? v?.cache_read ?? 0), write = Number(v?.cacheWrite ?? v?.cache_write ?? 0), input = Number(v?.input ?? 0); const asked = read + write + input; return asked ? Math.round((read / asked) * 100) : 0; };
export function wasteHtml(u) {
  const w = u?.waste;
  if (!w) return '<div class="uv-empty">no waste data yet — needs the updated ghosty-usage tailer (restart the unit)</div>';
  const accs = Object.entries(u.perAccount || w.perAccount || {}).map(([k, v]) => `<div class="urow"><div class="u1"><b>${esc(k)}</b><span class="grow"></span><b>${v.share}%</b><span class="dim">&nbsp;of context</span></div>
      <div class="uv-bar sm"><i style="width:${Math.min(100, v.share)}%"></i></div>
      <div class="u2">${esc(String(v.turns))} calls &middot; ctx ${fmtTok(v.context)} &middot; ${v.cost ? `$${(Math.round(v.cost * 100) / 100).toFixed(0)}` : 'unpriced'} &middot; subagents ${v.context ? Math.round((v.subagentContext / v.context) * 100) : 0}%${k === 'unknown' ? ' &middot; <span class="dim">sessions not seen alive yet; shrinks as they run</span>' : ''}</div>
      <div class="u2 dim">${cacheShare(v) ? `of the context read, ${cacheShare(v)}% was a cached read (cheap); the rest is fresh input` : ''}</div></div>`).join('');
  const burn = (u.burn || []).map((b) => {
    if (b.stale) return `<div class="urow"><div class="u1"><b>${esc(b.account)}</b> <span class="dim">${esc(b.window.replace('_', ' '))}</span><span class="grow"></span><span class="dim">reading is from a finished window</span></div></div>`;
    const bad = b.hitsBeforeReset;
    return `<div class="urow${bad ? ' out' : ''}"><div class="u1">${bad ? `<span class="uw" title="at this pace the limit is hit before the reset">${icon('alert', 12)}</span>` : ''}<b>${esc(b.account)}</b> <span class="dim">${esc(b.window.replace('_', ' '))}</span><span class="grow"></span><b>${Math.round(b.usedPct)}%</b></div>
      <div class="uv-bar sm"><i style="width:${Math.min(100, Math.max(0, b.usedPct))}%"></i></div>
      <div class="u2">${b.avgPctPerHour} %/h avg &middot; 100% in ${hrs(b.etaHours)} &middot; resets in ${hrs(b.hoursToReset)}${bad ? ' &middot; <b>hits the limit first</b>' : ''}${b.recentCostPerHour ? ` &middot; last 3 h $${b.recentCostPerHour}/h` : ''}</div></div>`;
  }).join('') || '<div class="dim">no rate-limit reading</div>';
  const byHour = new Map();
  for (const h of w.hourly || []) byHour.set(h.hour, (byHour.get(h.hour) || 0) + h.context);
  const hours = [...byHour].sort((a, b) => a[0] - b[0]), max = Math.max(1, ...hours.map((x) => x[1]));
  const bars = hours.length ? `<div class="uv-bars" style="position:relative;inset:auto;height:64px;margin:6px 0">${hours.map(([t, c]) => `<i title="${esc(new Date(t).toISOString().slice(5, 13))}h UTC: ${esc(fmtTok(c))} context" style="flex:1;height:${Math.max(2, Math.round((c / max) * 100))}%;background:var(--accent);border-radius:2px 2px 0 0"></i>`).join('')}</div><div class="uv-note dim">context tokens read per hour, last ${w.windowH} h (all agents)</div>` : '';
  const row = (kind, name, agent, detail, extra = '') => `<div class="urow"><div class="u1"><span class="tag" style="white-space:nowrap;font-size:11px;padding:1px 6px;border-radius:8px;background:var(--bg-3);color:var(--ink)">${esc(KIND_LABEL[kind] || kind)}</span> <i class="adot ${esc(agent || '')}"></i><b>${esc(name)}</b>${extra}</div><div class="u2">${esc(detail)}</div></div>`;
  const finds = (w.findings || []).slice(0, 30).map((f) => row(f.kind, f.session, f.agent, f.detail, f.cost ? `<span class="grow"></span><span class="dim">$${Math.round(f.cost)}</span>` : '')).join('') || '<div class="dim">no waste found in this window</div>';
  const loops = (u.loops || []).slice(0, 15).map((l) => row(l.kind, l.label || l.session, 'claude', `${l.count}× ${l.sample}`)).join('') || '<div class="dim">no repeated commands or prompts</div>';
  const rts = (u.toolRoundTrips || []).slice(0, 15).map((r) => row('single-call-turns', r.label || r.session, 'minimax', r.detail)).join('') || '<div class="dim">no session issues one call per turn</div>';
  const ADV = [['context-advisory', 'context'], ['subagent-advisory', 'subagent'], ['manager-restart-advisory', 'manager restart'], ['heavy-advisory', 'heavy session']];
  const adv = u.advisories?.kinds ? ADV.map(([k, l]) => { const a = u.advisories.kinds[k]; const ms = a ? Date.now() - new Date(a.at).getTime() : 0;
    return `<div class="urow"><div class="u1"><b>${esc(l)}</b><span class="grow"></span><span class="dim">${a ? `${esc(hrs(ms / 3600e3))} ago${a.session ? ` &middot; ${esc(a.session)}` : ''}` : `never${u.advisories.since ? ` since ${esc(String(u.advisories.since).slice(5, 10))}` : ''}`}</span></div></div>`; }).join('') : '';
  const th = w.thresholds || {};
  return `<section class="uv-sec"><h2>Waste &mdash; last ${esc(String(w.windowH))} h</h2><div class="uv-note dim">${esc(u.wasteLine || '')}</div>${bars}</section>
    <section class="uv-sec"><h2>Burn vs plan limit</h2>${burn}</section>
    <section class="uv-sec"><h2>By account</h2>${accs}</section>
    <section class="uv-sec"><h2>Findings (${(w.findings || []).length})</h2>${finds}<div class="uv-note dim">rules: avg context &gt; ${Math.round((th.avgCtx || 0) / 1e3)}k &middot; cache hit &lt; ${Math.round((th.hitBelow || 0) * 100)}% &middot; cache writes &ge; ${fmtTok(th.churnWrite || 0)} &middot; subagents &ge; ${Math.round((th.subShare || 0) * 100)}% &middot; polling calls &ge; ${Math.round((th.pollShare || 0) * 100)}%</div></section>
    <section class="uv-sec"><h2>Tool round trips</h2>${rts}<div class="uv-note dim">one tool call is one full-context round trip: a turn that batches three calls reads the context once</div></section>
    ${adv ? `<section class="uv-sec"><h2>Advisories <span class="dim">last sent to the manager</span></h2>${adv}</section>` : ''}
    <section class="uv-sec"><h2>Loops</h2>${loops}<div class="uv-note dim">same command or prompt repeated in one session (transcripts)</div></section>`;
}

// ---------- the page ----------

// ui = { tab, view, dim, dimSpeed, range, selDay, f: {agent, project, q}, openAgents: Set, langfuse }
export function pageHtml({ usage, tab = 'today', score = null, jev = null, quota = null, grokbot = null, ui = {}, rows = [], live = () => false, links = {} }) {
  const today = tab === 'today' && ui.view !== 'waste';
  if (today && !usage) return '<div class="uv-empty">loading…</div>';
  if (today && usage && !summaryFresh(usage, Date.now())) return '<div class="uv-empty">no usage today yet — the summary is from an earlier day</div>';
  if (today && usage && !usage.today) return '<div class="uv-empty">today needs the updated ghosty-usage tailer (restart the unit)</div>';

  // The MiniMax meter had its own tab; it is gone (owner 2026-12-07: "remove the minimax tab we should not have one").
  // A view stored before the removal falls back to the overview.
  const view = ['overview', 'time', 'trend', 'sessions', 'waste'].includes(ui.view) ? ui.view : 'overview';
  const head = `<div class="uv-head">
    <div class="uv-tabs">${[['today', 'Today'], ['14d', '14 days']].map(([k, l]) => `<button class="uv-tab${tab === k ? ' on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div>
    <div class="uv-nav">${[['overview', 'Overview'], ['time', 'Tokens'], ['trend', 'Trending'], ['sessions', 'Sessions'], ['waste', 'Waste']].map(([k, l]) => `<button class="uv-navb${view === k ? ' on' : ''}" data-view="${k}">${l}</button>`).join('')}</div>
  </div>`;

  const filters = ['overview', 'sessions'].includes(view) ? `<div class="uv-filters">
    <select data-dd data-f="agent" aria-label="Filter by agent"><option value="">all agents</option></select>
    <select data-dd data-f="project" aria-label="Filter by project"><option value="">all projects</option></select>
    <select data-dd data-f="q" aria-label="Filter by session"><option value="">all sessions</option></select>
  </div>` : '';

  let bodyHtml;
  if (view === 'waste') bodyHtml = wasteHtml(usage);
  else if (view === 'time') bodyHtml = tokensHtml(usage, tab, ui, rows);
  else if (view === 'trend') bodyHtml = trendHtml(usage, tab, ui);
  else if (view === 'sessions') bodyHtml = projectsHtml(usage, tab, rows, ui) + sessionHistHtml(rows, ui) + sessionsHtml(rows, ui, live);
  else bodyHtml = tilesHtml(usage, tab, score, rows, ui)
    + providerCardsHtml(usage, tab, rows, ui, grokbot)
    + (tab === 'today' && score && (!ui.f?.agent || ui.f.agent === 'claude') ? qualityHtml(score) : '')
    + agentsHtml(usage, tab, rows, ui)
    + providersHtml(usage, tab, rows, ui)
    + speedHtml(usage, tab, ui)
    + projectsHtml(usage, tab, rows, ui)
    + sessionHistHtml(rows, ui)
    + quotaHtml(quota, jev, ui, grokbot)
    + grokbotHtml(grokbot, ui);

  return `<div class="uv-root">${head}${filters}<div class="uv-body">${bodyHtml}</div></div>`;
}
