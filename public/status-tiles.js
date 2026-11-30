// The alert row as four status tiles (owner 2026-11-29, mockup /p/topstrip-mockup/ option A): Needs you, Deploying, Integration, Leases.
// Each tile: a big count, a normal-case name, ONE line on the most urgent item; the full list is in a dropdown. Idle tiles stay (greyed)
// so the row never jumps. Pure HTML builders (no DOM, no fetch: unit tested in test/status-tiles.test.js); app.js renders and wires them.
import { icon } from './icons.js';
import { fmtMin } from './leases-view.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// "12m processing" / "<1m queued": how long a row has been waiting or running (owner 2026-11-29). '' without a start time
export function waitText(sinceMs, state, now = Date.now()) {
  const t = typeof sinceMs === 'string' ? Date.parse(sinceMs) : sinceMs;
  return Number.isFinite(t) && t > 0 ? `${fmtMin(Math.floor(Math.max(0, now - t) / 60000))} ${state}` : '';
}
const waitHtml = (text) => (text ? ` <i>${esc(text)}</i>` : '');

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
// ---- Suggestions ----
// parked: GET /api/suggestions/owner .items, the improvement suggestions the Opus triage left to the owner (no session waits on them).
// Its dropdown is the yes / no list (app.js showParked); name(session) -> the display name
// undelivered: .undelivered of the same reply, approvals no one has confirmed reached their Mac session.
export function suggestionsModel(parked = [], { name = (s) => s, undelivered = [] } = {}) {
  const lost = undelivered.length ? `${undelivered.length} not delivered` : '';
  const lostKey = undelivered.map((i) => `|u:${i.session}:${i.n}`).join('');
  if (!parked.length && lost) return { count: undelivered.length, line: `<b>${esc(name(undelivered[0].session))}</b> · ${esc(undelivered[0].text)}`, meta: lost, idle: false, key: lostKey };
  if (!parked.length) return { count: 0, line: 'None left to you', idle: true, key: 'idle' };
  const first = parked[0];
  const sessions = new Set(parked.flatMap((i) => [i.session, ...(i.also || []).map((t) => t.session)])).size;   // a merged row names its twin sessions too
  return { count: parked.length, line: `<b>${esc(name(first.session))}</b> · ${esc(first.text)}`, meta: lost || (sessions > 1 ? `${sessions} sessions` : ''), idle: false,
    key: parked.map((i) => `${i.session}:${i.n}`).join('|') + lostKey };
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
export function integrationModel(requests = [], { error = null, now = Date.now() } = {}) {
  const running = requests.filter((r) => r.state === 'running');
  const queued = requests.filter((r) => r.state === 'queued').sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9));
  if (error) return { count: 0, line: 'Lane unavailable', idle: true, rows: [], key: 'err' };
  const all = [...running, ...queued];
  if (!all.length) return { count: 0, line: 'Lane empty', idle: true, rows: [], key: 'idle' };
  const lead = all[0];
  const step = (r) => (r.state === 'running' ? (r.live?.step || r.step?.name || r.step || 'running') : `queued${r.position ? ` #${r.position}` : ''}`);
  const line = `<b>${esc(lead.branch)}</b> · ${esc(step(lead))}`;
  const meta = queued.length && lead.state === 'running' ? `${queued.length} queued` : more(all.length - 1);
  // A row says its place as "#2" and its integration id, not the word "queued" (owner 2026-11-29: map "integration int-…" in a
  // session's text to a row); the orange dot already says it waits.
  const wait = (r) => (r.state === 'running' ? waitText(r.startedAt || r.createdAt, 'processing', now) : waitText(r.createdAt, 'queued', now).replace(/ queued$/, ''));
  const place = (r) => (r.state === 'running' ? step(r) : r.position ? `#${r.position}` : '');
  const rows = all.map((r) => ({ id: r.id, state: r.state, branch: r.branch, wait: wait(r), sub: [r.repo, place(r), r.session || r.external].filter(Boolean).join(' · ') }));
  return { count: all.length, line, meta, idle: false, rows, key: rows.map((r) => `${r.id}${r.state}${r.sub}${r.wait}`).join('|') };
}
export function integrationRowsHtml(rows) {
  return rows.map((r) => `<button class="trow" type="button" data-iv="${esc(r.id)}"><span class="tdot ${r.state === 'running' ? 'int' : 'wait'}"></span><span class="tw"><b>${esc(r.branch)}${waitHtml(r.wait)}</b><span>${esc(r.sub)}</span><span class="tiid">${esc(r.id)}</span></span>${icon('chevron-right', 13, 'tgo')}</button>`).join('')
    + '<button class="tfoot" type="button" data-iv-all>Open the integration lane</button>';
}

// ---- Leases ----
// summary: leaseHolders(ls) (the sessions holding them); blocks: a lease is in the way of a pending deploy
export function leaseModel(leases = [], { summary = '', blocks = false, error = null } = {}) {
  if (!leases.length) return { count: 0, line: error ? 'Registry unavailable' : 'All hosts free', idle: true };
  return { count: leases.length, line: `${blocks ? '<span class="tblk">blocks a deploy</span> · ' : ''}${esc(summary)}`, idle: false, blocks };
}
// The dropdown: one row per held lease, then one per queued claim, each with its time. leases: GET /api/leases rows; queue: its tickets.
// A row leads with the session holding (or waiting for) it, then the resource (owner 2026-11-29).
// short(row) -> "pi1/Phone A"; blocks(lease) -> it is in the way of a pending deploy
export function leaseRows(leases = [], queue = [], { now = Date.now(), short = (r) => r.resource, blocks = () => false } = {}) {
  const who = (a) => String(a || '').replace(/^[^:]*:/, '');
  const row = (r, state, name, sinceMs, blocked) => ({ state, env: r.env, resource: name.resource, name: r.holder || who(r.agent) || 'unknown', wait: waitText(sinceMs, state, now), blocked,
    who: [short({ env: r.env, resource: name.resource, deviceName: name.deviceName }), r.purpose].filter(Boolean).join(' · '), title: [name.resource, r.agent, r.purpose, Number.isFinite(r.ttlLeftMin) ? `lease ends in ${fmtMin(r.ttlLeftMin)}` : ''].filter(Boolean).join('\n') });
  return [
    ...leases.map((l) => row(l, 'processing', l, l.sinceMs ?? (Number.isFinite(l.since) ? l.since * 1000 : null), blocks(l))),
    ...queue.map((t) => row(t, 'queued', { resource: (t.resourceNames || t.resources || []).join(', ') || '*' }, t.createdMs, false)),
  ];
}
export function leaseRowsHtml(rows) {
  return rows.map((r) => `<button class="trow lrow${r.blocked ? ' blocks' : ''}" type="button" data-plat="${esc(`${r.env}|${r.resource}`)}" title="${esc(r.title)}">`
    + `<span class="tdot ${r.state === 'queued' ? 'wait' : r.blocked ? 'hot' : 'lease'}"></span><span class="tw"><b>${esc(r.name)}${waitHtml(r.wait)}</b>`
    + `<span>${esc(r.who || r.env)}${r.blocked ? ' · blocks a deploy' : ''}</span></span>${icon('chevron-right', 13, 'tgo')}</button>`).join('');
}
