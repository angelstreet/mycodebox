// History view: pure helpers and HTML builders for GET /api/history (one row per session instance, newest first).
// No DOM, no fetch: the formatting rules are unit-tested. Unknown stays unknown: a missing cost is "unknown", never $0;
// a subscription session shows "subscription" (per-token cost is not meaningful there).
import { icon } from './icons.js';
import { fmtTok, fmtUsd } from './usage.js';
import { rowHtml as cloudRowHtml } from './cloud-view.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const PAGE = 50;
export const STARTED_BY = ['dashboard', 'cbsession', 'v2', 'manager'];
export const PROVIDERS = ['claude', 'codex', 'minimax', 'opencode'];
const p2 = (n) => String(n).padStart(2, '0');

// 90061000 -> "1d 1h"; 3725000 -> "1h 2m"; 125000 -> "2m 5s"; 4000 -> "4s"; null -> "—"
export function fmtDuration(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${p2(s % 60)}s`.replace(' 0', ' ');
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
// local "2026-10-14 09:30"; null -> "—"
export function fmtWhen(ts) {
  if (ts == null || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
// tokens {input,output,cache_read,cache_write} | null -> "in 1.2k · out 300 · cache 5k"; null (no turns seen) -> "—"
export function fmtTokens(t) {
  if (!t) return '—';
  return `in ${fmtTok(t.input)} · out ${fmtTok(t.output)} · cache ${fmtTok((t.cache_read || 0) + (t.cache_write || 0))}`;
}
// -> { text, cls }: subscription | unknown | $x.xx
export function fmtCost(row) {
  if (row.billing === 'subscription') return { text: 'subscription', cls: 'sub' };
  if (row.cost_usd == null || !Number.isFinite(row.cost_usd)) return { text: 'unknown', cls: 'unk' };
  return { text: fmtUsd(row.cost_usd), cls: '' };
}
export const fmtModel = (r) => [r.provider, r.model].filter(Boolean).join(' / ') || 'unknown';

// filters {provider, model, started_by, from, to (YYYY-MM-DD, local), status} -> query string for /api/history
export function buildQuery(f, offset = 0, limit = PAGE) {
  const q = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  for (const k of ['provider', 'model', 'started_by', 'status']) if (f[k]) q.set(k, f[k]);
  const day = (s, end) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0).getTime() : null; };
  const from = day(f.from, false), to = day(f.to, true);
  if (from != null) q.set('from', String(from));
  if (to != null) q.set('to', String(to));
  return q.toString();
}

// cloud: the number of cloud sessions that match the other filters (the badge filter; f.where === 'cloud' shows only them).
export function filtersHtml(f, seen = {}, cloud = 0) {
  const opts = (vals, cur) => ['<option value="">all</option>', ...[...new Set([...vals, cur].filter(Boolean))].map((v) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(v)}</option>`)].join('');
  const sel = (k, label, vals) => `<label class="hs-f">${label}<select data-dd data-hs-f="${k}">${opts(vals, f[k])}</select></label>`;
  const on = f.where === 'cloud';
  const chip = `<button type="button" class="hs-chip${on ? ' on' : ''}" data-hs-cloud-chip aria-pressed="${on}">${icon('cloud', 13)} cloud <b>${cloud}</b></button>`;
  return `<div class="hs-filters">${chip}${sel('provider', 'provider', [...PROVIDERS, ...(seen.provider || [])])}${sel('model', 'model', seen.model || [])}${sel('started_by', 'started by', STARTED_BY)}`
    + `<label class="hs-f">status<select data-dd data-hs-f="status"><option value="">all</option><option value="running"${f.status === 'running' ? ' selected' : ''}>running</option><option value="ended"${f.status === 'ended' ? ' selected' : ''}>ended</option></select></label>`
    + `<label class="hs-f">from<input type="date" data-hs-f="from" value="${esc(f.from || '')}"></label><label class="hs-f">to<input type="date" data-hs-f="to" value="${esc(f.to || '')}"></label>`
    + `<button class="sbtn" data-hs-clear>clear</button></div>`;
}

// One row = one line: every cell truncates with an ellipsis (the full value stays in the title attribute), the long
// prompt/handover paths live in the expanded panel only. The row is a <summary> inside a <details>, so it expands in
// place and the list stays visible.
export function rowHtml(r, i) {
  const run = r.end == null, c = fmtCost(r), model = fmtModel(r), tok = fmtTokens(r.tokens);
  return `<summary class="hs-sum" data-hs-i="${i}" aria-label="${esc(`${r.name}, ${run ? 'running' : 'ended'}`)}"><span class="hs-row${run ? ' running' : ''}">`
    + `<span class="hs-c hs-name"><b title="${esc(r.name)}">${esc(r.name)}</b><span class="hs-badge ${run ? 'run' : 'end'}">${run ? 'running' : 'ended'}</span></span>`
    + `<span class="hs-c hs-model" title="${esc(model)}">${esc(model)}</span><span class="hs-c hs-by"><span class="hs-k">by</span> ${esc(r.started_by || '—')}</span>`
    + `<span class="hs-c hs-start"><span class="hs-k">start</span> ${esc(fmtWhen(r.start))}</span><span class="hs-c hs-end"><span class="hs-k">end</span> ${run ? 'running' : esc(fmtWhen(r.end))}</span>`
    + `<span class="hs-c hs-el"><span class="hs-k">elapsed</span> ${esc(fmtDuration(r.elapsed_ms))}</span><span class="hs-c hs-act"><span class="hs-k">active</span> ${esc(fmtDuration(r.active_ms))}</span>`
    + `<span class="hs-c hs-turns"><span class="hs-k">turns</span> ${r.turns ?? 0}</span><span class="hs-c hs-tok" title="${esc(tok)}">${esc(tok)}</span>`
    + `<span class="hs-c hs-cost ${c.cls}">${esc(c.text)}</span>`
    + `<span class="hs-c hs-chev">${icon('chevron-right', 13)}</span></span></summary>`;
}

export function headHtml() {
  return '<div class="hs-head" aria-hidden="true"><span>session</span><span>model</span><span>by</span><span>start</span><span>end</span><span>elapsed</span><span>active</span><span>turns</span><span>tokens</span><span>cost</span><span></span></div>';
}

// A cloud session as one line of the same list, badged "cloud"; its full card (task, hand-off, open) is the expanded panel.
function cloudItemHtml(c, { openKeys, now, cardOf }) {
  const t = Date.parse(c.at || ''), what = [c.kind || 'claude', c.repo || c.env, c.task].filter(Boolean).join(' · ');
  return `<details class="hs-item" data-hs-cloud="${esc(c.id)}"${openKeys.has(cloudKey(c.id)) ? ' open' : ''}><summary class="hs-sum"><span class="hs-row">`
    + `<span class="hs-c hs-name"><b title="${esc(c.label)}">${esc(c.label)}</b><span class="hs-badge cloud">cloud</span></span>`
    + `<span class="hs-c hs-model" title="${esc(what)}">${esc(what)}</span><span class="hs-c hs-by"><span class="hs-k">by</span> ${esc(c.by || '—')}</span>`
    + `<span class="hs-c hs-start"><span class="hs-k">start</span> ${esc(fmtWhen(Number.isFinite(t) ? t : null))}</span>`
    + '<span class="hs-c hs-end">—</span><span class="hs-c hs-el">—</span><span class="hs-c hs-act">—</span><span class="hs-c hs-turns">—</span><span class="hs-c hs-tok">—</span><span class="hs-c hs-cost"></span>'
    + `<span class="hs-c hs-chev">${icon('chevron-right', 13)}</span></span></summary><div class="hs-exp">${cloudRowHtml(c, { now, cardOf })}</div></details>`;
}
export const cloudKey = (id) => `cloud|${id}`;

// rows: { name, ... } summaries; cloud: the matching cloud sessions, placed among them by start time (one older than the
// last loaded row waits for "load more"). openKeys: the row keys that stay expanded across a repaint.
// The panel of a codebox row is filled on demand (app.js), so the list stays light with 50 rows.
export function listHtml(rows, total, { openKeys = new Set(), cloud = [], now = Date.now(), cardOf } = {}) {
  const floor = rows.length < total ? rows[rows.length - 1]?.start ?? Infinity : -Infinity;
  const entries = rows.map((r, i) => ({ at: r.start, html: () => `<details class="hs-item${r.end == null ? ' running' : ''}" data-hs-item="${i}"${openKeys.has(keyOf(r)) ? ' open' : ''}>${rowHtml(r, i)}<div class="hs-exp" data-hs-exp="${i}"></div></details>` }));
  for (const c of cloud) {
    const at = Date.parse(c.at || '') || 0;
    if (at >= floor) entries.push({ at, html: () => cloudItemHtml(c, { openKeys, now, cardOf }) });
  }
  if (!entries.length) return '<div class="sheet-empty">No sessions match.</div>';
  return `<div class="hs-list">${headHtml()}${entries.sort((a, b) => b.at - a.at).map((e) => e.html()).join('')}</div>`
    + (total ? `<div class="hs-more">${rows.length} of ${total}${rows.length < total ? ' <button class="sbtn" data-hs-more>load more</button>' : ''}</div>` : '');
}
// a row is identified by its name and start: the same name can run twice.
export const keyOf = (r) => `${r.name}|${r.start}`;

// Cloud sessions (GET /api/cloud-sessions). Filters that exist for them apply (provider = claude|codex, from/to on the
// start); model, started by and status have no cloud value, so any of them set leaves none. -> the matching items.
export function cloudMatch(items, f = {}) {
  if (f.model || f.started_by || f.status) return [];
  const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : null), from = day(f.from), to = day(f.to);
  return (items || []).filter((c) => {
    if (f.provider && (c.kind || 'claude') !== f.provider) return false;
    const t = Date.parse(c.at || ''), d = Number.isFinite(t) ? fmtWhen(t).slice(0, 10) : null;
    return (!from || (d && d >= from)) && (!to || (d && d <= to));
  });
}

// The session log's events: one compact line each, the full text on expand.
export function logRowsHtml(items) {
  const when = (at) => { const d = new Date(at); return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${d.toTimeString().slice(0, 5)}`; };
  return (items || []).map((i) => `<details class="tl-row ${esc(i.kind)}"><summary><time>${esc(when(i.at))}</time><b>${esc(i.manager ? `manager · ${i.kind}` : i.kind)}</b><span>${esc(i.text)}</span></summary></details>`).join('');
}

// The expanded panel of a row. The fields the one-line row already shows carry a data-hs-k name: the stylesheet hides
// them on the wide layout (the row shows them), so the panel adds only what the row cannot show on one line:
// the paths and the usage per day.
export function detailHtml(r, { title = true, live = false } = {}) {
  const run = r.end == null, c = fmtCost(r);
  // dup: the row already shows this field on one line, so the panel does not repeat it.
  // dupw: only the wide row shows it (the phone row shows less), so the panel hides it there alone.
  const kv = (k, v, dup = '') => `<div class="hs-kv${dup ? ` ${dup}` : ''}" data-hs-k="${k}"><span class="hs-k">${k}</span><span>${v}</span></div>`;
  const days = (r.days || []).length
    ? `<table class="hs-days"><thead><tr><th>day</th><th>turns</th><th>tokens</th><th>cost</th></tr></thead><tbody>${r.days.map((d) => `<tr><td>${esc(d.day)}</td><td>${d.turns}</td><td>${esc(fmtTok(d.tokens))}</td><td>${esc(fmtCost({ billing: r.billing, cost_usd: d.cost_usd }).text)}</td></tr>`).join('')}</tbody></table>`
    : '<div class="sheet-empty">No usage recorded for this session.</div>';
  return `<div class="hs-detail">${title ? `<div class="hs-dtitle"><b>${esc(r.name)}</b><span class="hs-badge ${run ? 'run' : 'end'}">${run ? 'running' : 'ended'}</span></div>` : ''}`
    + (live ? `<div class="hs-open"><button class="hs-openbtn" data-hs-open="${esc(r.name)}">open session</button></div>` : '')
    + kv('provider / model', esc(fmtModel(r)), 'hs-dup') + kv('started by', esc(r.started_by || '—'), 'hs-dupw') + kv('start', esc(fmtWhen(r.start)), 'hs-dupw') + kv('end', run ? 'running' : esc(fmtWhen(r.end)), 'hs-dupw')
    + kv('elapsed', esc(fmtDuration(r.elapsed_ms)), 'hs-dupw') + kv('active', esc(fmtDuration(r.active_ms)), 'hs-dupw') + kv('turns', String(r.turns ?? 0), 'hs-dupw') + kv('tokens', esc(fmtTokens(r.tokens)), 'hs-dupw')
    + kv('cost', `<span class="hs-cost ${c.cls}">${esc(c.text)}</span>`, 'hs-dup') + (r.cwd ? kv('folder', `<code>${esc(r.cwd)}</code>`) : '')
    + (r.prompt_ref ? kv('prompt', `<code>${esc(r.prompt_ref)}</code>`) : '') + (r.handover_ref ? kv('handover', `<code>${esc(r.handover_ref)}</code>`) : '')
    + (r.remote_control_url ? kv('remote control', `<code>${esc(r.remote_control_url)}</code>`) : '')
    + `<h4 class="hs-h">${icon('history', 12)} usage per day</h4>${days}</div>`;
}
