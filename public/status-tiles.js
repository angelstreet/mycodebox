// The alert row as four status tiles (owner 2026-11-29, mockup /p/topstrip-mockup/ option A): Needs you, Deploying, Integration, Leases.
// Each tile: a big count, a normal-case name, ONE line on the most urgent item; the full list is in a dropdown. Idle tiles stay (greyed)
// so the row never jumps. Pure HTML builders (no DOM, no fetch: unit tested in test/status-tiles.test.js); app.js renders and wires them.
import { icon } from './icons.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// the tile's head: one button that opens the dropdown. line is HTML (callers escape their parts).
// meta: the extra facts (time, "+2 more", "1 queued") go on the name line, which has room, so the main line keeps the item itself
export function tileHeadHtml({ count, title, line, meta = '', idle = false, open = false, spin = false }) {
  return `<button class="th" type="button" aria-haspopup="true" aria-expanded="${open ? 'true' : 'false'}"${idle ? ' disabled' : ''}>`
    + `<span class="tn">${Number(count) || 0}</span>`
    + `<span class="tt"><span class="tk">${esc(title)}${meta ? ` <span class="tm">· ${meta}</span>` : ''}</span><span class="tv">${spin ? '<span class="tspin"></span>' : ''}${line}</span></span>`
    + (idle ? '' : icon('chevron-down', 14, 'tch'))
    + '</button>';
}
const more = (n) => (n > 0 ? `+${n} more` : '');

// ---- Needs you ----
// waiting: [{ name, label, sub }] sessions that need the owner (sub: the AI line or ''), already in priority order
// mgrAsks: the manager's open questions no waiting session carries. The parked suggestions have their own tile (owner 2026-11-29)
export function needsModel({ waiting = [], mgrAsks = [] }) {
  const items = [
    ...(mgrAsks.length ? [{ kind: 'mgr', name: 'manager', what: plural(mgrAsks.length, 'question') }] : []),
    ...waiting.map((w) => ({ kind: 'session', name: w.label, session: w.name, what: w.sub || 'needs your answer', hasq: !!w.hasq })),
  ];
  const count = waiting.length + mgrAsks.length;
  const first = items[0];
  const line = first ? `<b>${esc(first.name)}</b> · ${esc(first.what)}` : 'Nothing to answer';
  return { count, items, line, meta: more(items.length - 1), idle: !items.length };
}
export function needsRowsHtml(items, { filterOn = false } = {}) {
  const row = (it) => {
    const attr = it.kind === 'mgr' ? 'data-mgr="1"' : `data-session="${esc(it.session)}"${it.hasq ? ' data-hasq="1"' : ''}`;
    return `<button class="trow" type="button" ${attr}><span class="tdot hot"></span><span class="tw"><b>${esc(it.name)}</b><span>${esc(it.what)}</span></span>${icon('chevron-right', 13, 'tgo')}</button>`;
  };
  return items.map(row).join('')
    + `<button class="tfoot" type="button" data-needs>${filterOn ? 'Show every session' : 'Show only the sessions that need you'}</button>`;
}

// ---- Suggestions ----
// parked: GET /api/suggestions/owner .items, the improvement suggestions the Opus triage left to the owner (no session waits on them).
// Its dropdown is the yes / no list (app.js showParked); name(session) -> the display name
export function suggestionsModel(parked = [], { name = (s) => s } = {}) {
  if (!parked.length) return { count: 0, line: 'None left to you', idle: true, key: 'idle' };
  const first = parked[0];
  const sessions = new Set(parked.map((i) => i.session)).size;
  return { count: parked.length, line: `<b>${esc(name(first.session))}</b> · ${esc(first.text)}`, meta: sessions > 1 ? `${sessions} sessions` : '', idle: false,
    key: parked.map((i) => `${i.session}:${i.n}`).join('|') };
}

// ---- Deploying ----
// deploys: the runner's active deploys; since(id) -> ms first seen running or null; dur(sec) -> "47s"
export function deployModel(deploys = [], { now = Date.now(), since = () => null, dur = (s) => `${Math.round(s)}s`, shortRef = (r) => r } = {}) {
  const rank = { running: 0, 'awaiting-approval': 1, queued: 2 };
  const act = deploys.filter((x) => x.state in rank).sort((p, q) => rank[p.state] - rank[q.state] || (p.created ?? 0) - (q.created ?? 0));
  if (!act.length) return { count: 0, title: 'Deploying', line: 'Nothing running', idle: true, rows: [], key: 'idle' };
  const running = act.filter((x) => x.state === 'running');
  const ask = act.filter((x) => x.state === 'awaiting-approval');
  const lead = running[0] || ask[0] || act[0];
  const title = running.length ? 'Deploying' : ask.length ? 'Deploy needs approval' : 'Deploy queued';
  const t0 = lead.state === 'running' ? since(lead.id) : null;
  const state = lead.state === 'running' ? (t0 ? `<i data-since="${t0}">${esc(dur((now - t0) / 1000))}</i>` : '') : lead.state === 'awaiting-approval' ? 'approve?' : 'queued';
  const rest = act.filter((x) => x !== lead);
  const restTxt = rest.length ? (rest.every((x) => x.state === 'queued') ? `${rest.length} queued` : `+${rest.length} more`) : '';
  const rows = act.map((x) => ({ id: x.id, state: x.state, what: `${x.env} ${x.scope} · ${shortRef(x.ref)}`, who: [String(x.agent || '').replace(/^[^:]*:/, ''), x.purpose].filter(Boolean).join(' · '), blocking: (x.blocking || []).map((b) => String(b.agent || b.purpose || b.id).replace(/^[^:]*:/, '')) }));
  return { count: act.length, title, line: `<b>${esc(lead.env)}</b> ${esc(lead.scope)}`, meta: [state, restTxt].filter(Boolean).join(' · '), idle: false, spin: !!running.length, wait: !running.length, rows, key: act.map((x) => x.id + x.state).join('|') };
}
export function deployRowsHtml(rows) {
  const label = { running: 'running', queued: 'queued', 'awaiting-approval': 'needs approval' };
  return rows.map((r) => `<button class="trow" type="button" data-dep-open="${esc(r.id)}"><span class="tdot ${r.state === 'running' ? 'run' : 'wait'}"></span>`
    + `<span class="tw"><b>${esc(r.what)}</b><span>${esc([label[r.state] || r.state, r.who].filter(Boolean).join(' · '))}${r.blocking.length ? ` · blocked by ${esc([...new Set(r.blocking)].join(', '))}` : ''}</span></span>${icon('chevron-right', 13, 'tgo')}</button>`).join('');
}

// ---- Integration ----
// requests: the lane's running + queued requests (GET /api/integration/requests?state=...); error: the lane did not answer
export function integrationModel(requests = [], { error = null } = {}) {
  const running = requests.filter((r) => r.state === 'running');
  const queued = requests.filter((r) => r.state === 'queued').sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9));
  if (error) return { count: 0, line: 'Lane unavailable', idle: true, rows: [], key: 'err' };
  const all = [...running, ...queued];
  if (!all.length) return { count: 0, line: 'Lane empty', idle: true, rows: [], key: 'idle' };
  const lead = all[0];
  const step = (r) => (r.state === 'running' ? (r.live?.step || r.step?.name || r.step || 'running') : `queued${r.position ? ` #${r.position}` : ''}`);
  const line = `<b>${esc(lead.branch)}</b> · ${esc(step(lead))}`;
  const meta = queued.length && lead.state === 'running' ? `${queued.length} queued` : more(all.length - 1);
  const rows = all.map((r) => ({ id: r.id, state: r.state, branch: r.branch, sub: [r.repo, step(r), r.session || r.external].filter(Boolean).join(' · ') }));
  return { count: all.length, line, meta, idle: false, rows, key: all.map((r) => `${r.id}${r.state}${step(r)}`).join('|') };
}
export function integrationRowsHtml(rows) {
  return rows.map((r) => `<button class="trow" type="button" data-iv="${esc(r.id)}"><span class="tdot ${r.state === 'running' ? 'int' : 'wait'}"></span><span class="tw"><b>${esc(r.branch)}</b><span>${esc(r.sub)}</span></span>${icon('chevron-right', 13, 'tgo')}</button>`).join('')
    + '<button class="tfoot" type="button" data-iv-all>Open the integration lane</button>';
}

// ---- Leases ----
// summary: leaseHostSummary(ls) ("mf1 ×2 · pi1"); blocks: a lease is in the way of a pending deploy
export function leaseModel(leases = [], { summary = '', blocks = false, error = null } = {}) {
  if (!leases.length) return { count: 0, line: error ? 'Registry unavailable' : 'All hosts free', idle: true };
  return { count: leases.length, line: `${blocks ? '<span class="tblk">blocks a deploy</span> · ' : ''}${esc(summary)}`, idle: false, blocks };
}
