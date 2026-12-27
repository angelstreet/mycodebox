// The alert row as four status tiles (owner 2026-11-29, mockup /p/topstrip-mockup/ option A): Needs you, Deploying, Integration, Leases;
// Testing beside Integration since 2026-11-30.
// Each tile: a big count, a normal-case name, ONE line on the most urgent item; the full list is in a dropdown. Idle tiles stay (greyed)
// so the row never jumps. Pure HTML builders (no DOM, no fetch: unit tested in test/status-tiles.test.js); app.js renders and wires them.
import { icon } from './icons.js';
import { fmtMin } from './leases-view.js';
import { awaitingAnswer, ownerTurn } from './integration-view.js';
import { esc } from './escape.js';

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

// ---- One project at a time (owner 2026-11-30: "i need to filter per project") ----
// Each list remembers its own choice, so looking only at one project's merges never hides a question under Needs you.
export const KNOWN_PROJECTS = ['virtualpytest', 'mycodebox'];
// projects: the project names of one item. An item with none stays in every view: a filter never loses a question for the owner
export const inProject = (projects = [], selected = '') => { const p = projects.filter(Boolean); return !selected || !p.length || p.includes(selected); };
// list: the project names per item -> the All / project buttons, each with what it would show
export function projectBarHtml(list = [], selected = '') {
  const keys = ['', ...new Set([...KNOWN_PROJECTS, ...list.flat().filter(Boolean), selected].filter(Boolean))];
  return `<div class="pfbar" role="group" aria-label="Project">${keys.map((k) => `<button type="button" data-pf="${esc(k)}" aria-pressed="${k === selected}">${esc(k || 'All')} <i>${list.filter((p) => inProject(p, k)).length}</i></button>`).join('')}</div>`;
}
const titled = (title, project) => (project ? `${title} · ${project}` : title);
const noneFor = (project, hidden) => ({ line: `Nothing for ${esc(project)}`, meta: `${hidden} elsewhere` });

// ---- Needs you ----
// waiting: [{ name, label, sub }] sessions that need the owner (sub: the AI line or ''), already in priority order
// mgrAsks: the manager's open questions no waiting session carries. The parked suggestions have their own tile (owner 2026-11-29)
// project: the chosen one ('' = all); projectFor(session) -> its project, '' when unknown
// holds: the integration requests waiting for the owner's approval; holdProject(request) -> its project
export function needsModel({ waiting = [], mgrAsks = [], holds = [], holdProject = (r) => r.repo, project = '', projectFor = () => '' }) {
  const mine = (session) => inProject([projectFor(session)], project);
  const projects = [...mgrAsks.map((q) => [projectFor(q.session)]), ...waiting.map((w) => [projectFor(w.name)]), ...holds.map((r) => [holdProject(r)])];
  const shownWaiting = waiting.filter((w) => mine(w.name)), shownMgr = mgrAsks.filter((q) => mine(q.session));
  const shownHolds = holds.filter((r) => inProject([holdProject(r)], project));
  const items = [
    ...(shownMgr.length ? [{ kind: 'mgr', name: 'manager', what: plural(shownMgr.length, 'question') }] : []),
    ...shownWaiting.map((w) => ({ kind: 'session', name: w.label, session: w.name, what: w.sub || 'needs your answer', hasq: !!w.hasq })),
    ...shownHolds.map((r) => ({ kind: 'lane', name: r.branch, what: 'approve the integration' })),
  ];
  const count = shownWaiting.length + shownMgr.length + shownHolds.length;
  const first = items[0];
  const base = { count, items, projects, shownWaiting, shownMgr, shownHolds, title: titled('Needs you', project), idle: !projects.length };
  if (!first && projects.length) return { ...base, ...noneFor(project, projects.length) };   // not idle: the choice must stay reachable
  const line = first ? `<b>${esc(first.name)}</b> · ${esc(first.what)}` : 'Nothing to answer';
  return { ...base, line, meta: more(items.length - 1) };
}
// ---- Suggestions ----
// parked: GET /api/suggestions/owner .items, the improvement suggestions the Opus triage left to the owner (no session waits on them).
// Its dropdown is the yes / no list (app.js showParked); name(session) -> the display name
const sessionsIn = (i) => [i.session, ...(i.also || []).map((t) => t.session)];   // a merged row names its twin sessions too
// undelivered: .undelivered of the same reply, approvals no one has confirmed reached their Mac session. The project choice covers both.
export function suggestionsModel(parked = [], { name = (s) => s, undelivered = [], project = '', projectFor = () => '' } = {}) {
  const rows = [...parked, ...undelivered];
  if (!rows.length) return { count: 0, title: titled('Suggestions', project), line: 'None left to you', idle: true, key: `idle|${project}`, shown: [], lost: [], projects: [] };
  const projects = rows.map((i) => sessionsIn(i).map(projectFor));
  const shown = parked.filter((i, x) => inProject(projects[x], project));
  const lost = undelivered.filter((i, x) => inProject(projects[parked.length + x], project));
  const base = { count: shown.length || lost.length, title: titled('Suggestions', project), idle: false, shown, lost, projects,
    key: `${project}|${projects.map((p) => p.join(',')).join(';')}|${parked.map((i) => `${i.session}:${i.n}`).join('|')}${undelivered.map((i) => `|u:${i.session}:${i.n}:${i.by}:${i.plain || ''}`).join('')}` };
  const first = shown[0] || lost[0];
  if (!first) return { ...base, ...noneFor(project, rows.length) };
  const sessions = new Set(shown.flatMap(sessionsIn)).size;
  return { ...base, line: `<b>${esc(name(first.session))}</b> · ${esc(first.plain || first.text)}`, meta: lost.length ? `${lost.length} not delivered` : (sessions > 1 ? `${sessions} sessions` : '') };
}

// ---- Deploying ----
const laneSession = (agent, lane) => { const r = String(agent || '').startsWith('integration:') && (lane || []).find((x) => x.id === String(agent).slice(12)); return r ? String(r.session || r.forSession || '').replace(/^[^:]*:/, '') : ''; };
// deploys: the runner's active deploys; since(id) -> ms first seen running or null; dur(sec) -> "47s"
export function deployModel(deploys = [], { now = Date.now(), since = () => null, dur = (s) => `${Math.round(s)}s`, shortRef = (r) => r, named = (s) => s, lane = [] } = {}) {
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
  const rows = act.map((x) => ({ id: x.id, state: x.state, what: `${x.env} ${x.scope} · ${shortRef(x.ref)}`, who: named([laneSession(x.agent, lane), String(x.agent || '').replace(/^[^:]*:/, ''), x.purpose].filter(Boolean).join(' · ')), blocking: (x.blocking || []).map((b) => named(String(b.agent || b.purpose || b.id).replace(/^[^:]*:/, ''))) }));
  return { count: act.length, title, line: `<b>${esc(lead.env)}</b> ${esc(lead.scope)}`, meta: [state, restTxt].filter(Boolean).join(' · '), idle: false, spin: !!running.length, wait: !running.length, rows, key: act.map((x) => x.id + x.state).join('|') };
}
export function deployRowsHtml(rows) {
  const label = { running: 'running', queued: 'queued', 'awaiting-approval': 'needs approval' };
  return rows.map((r) => `<button class="trow" type="button" data-dep-open="${esc(r.id)}"><span class="tdot ${r.state === 'running' ? 'run' : 'wait'}"></span>`
    + `<span class="tw"><b>${esc(r.what)}</b><span>${esc([label[r.state] || r.state, r.who].filter(Boolean).join(' · '))}${r.blocking.length ? ` · blocked by ${esc([...new Set(r.blocking)].join(', '))}` : ''}</span></span>${icon('chevron-right', 13, 'tgo')}</button>`).join('');
}

// ---- Integration ----
// requests: the lane's running + queued requests, plus any open approval hold (GET /api/integration/requests?state=...).
// A returned hold is still a question: the tile counts it ("1 needs you") instead of reading "Lane empty".
// name(session) -> the display name; projectFor(request) -> its project
const holdNote = (ownerN, mgrN) => (ownerN && mgrN ? `${ownerN} needs you · ${mgrN} waiting for approval` : ownerN ? `${ownerN} needs you` : mgrN ? `${mgrN} waiting for approval` : '');
export function integrationModel(requests = [], { error = null, now = Date.now(), project = '', projectFor = (r) => r.repo, name = (s) => s } = {}) {
  const title = titled('Integration', project);
  if (error) return { count: 0, title, line: 'Lane unavailable', idle: true, rows: [], projects: [], key: `err|${project}` };
  const isHold = (r) => r.state !== 'running' && r.state !== 'queued' && awaitingAnswer(r);
  const holds = requests.filter(isHold);
  const lane = [...requests.filter((r) => r.state === 'running'), ...requests.filter((r) => r.state === 'queued').sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9)), ...holds];
  if (!lane.length) return { count: 0, title, line: 'Lane empty', idle: true, rows: [], projects: [], key: `idle|${project}` };
  const projects = lane.map((r) => [projectFor(r)]);
  const all = lane.filter((r, x) => inProject(projects[x], project));
  const keyBase = `${project}|${projects.join(',')}|`;
  if (!all.length) return { count: 0, title, ...noneFor(project, lane.length), idle: false, rows: [], projects, key: keyBase };
  const queued = all.filter((r) => r.state === 'queued');
  const ownerHolds = all.filter((r) => isHold(r) && ownerTurn(r));
  const mgrHolds = all.filter((r) => isHold(r) && !ownerTurn(r));
  const lead = all[0];
  const onlyHolds = all.every(isHold);
  // the session leads, the branch only when no session or label asked for it (owner 2026-11-30: "the session name first bold")
  const who = (r) => { const s = r.session || r.forSession; return s ? name(s) : r.external || ''; };
  const step = (r) => (r.state === 'running' ? (r.live?.step || r.step?.name || r.step || 'running') : `queued${r.position ? ` #${r.position}` : ''}`);
  const note = holdNote(ownerHolds.length, mgrHolds.length);
  const line = onlyHolds ? esc(note) : `<b>${esc(who(lead) || lead.branch)}</b> · ${esc(step(lead))}`;
  const meta = onlyHolds ? '' : [queued.length && lead.state === 'running' ? `${queued.length} queued` : more(all.length - 1 - ownerHolds.length - mgrHolds.length), note].filter(Boolean).join(' · ');
  // A row says its place as "#2" and its integration id, not the word "queued" (owner 2026-11-29: map "integration int-…" in a
  // session's text to a row); the orange dot already says it waits.
  const wait = (r) => (r.state === 'running' ? waitText(r.startedAt || r.createdAt, 'processing', now) : isHold(r) ? waitText(r.endedAt || r.updatedAt || r.createdAt, 'waiting', now) : waitText(r.createdAt, 'queued', now).replace(/ queued$/, ''));
  const place = (r) => (r.state === 'running' ? step(r) : isHold(r) ? (ownerTurn(r) ? 'needs you' : 'needs approval') : r.position ? `#${r.position}` : '');
  const rows = all.map((r) => ({ id: r.id, state: r.state, branch: r.branch, who: who(r), wait: wait(r), sub: [r.repo, place(r)].filter(Boolean).join(' · ') }));
  return { count: all.length, title, line, meta, idle: false, rows, projects, key: keyBase + rows.map((r) => `${r.id}${r.state}${r.who}${r.sub}${r.wait}`).join('|') };
}
export function integrationRowsHtml(rows) {
  return rows.map((r) => `<button class="trow" type="button" data-iv="${esc(r.id)}"><span class="tdot ${r.state === 'running' ? 'int' : 'wait'}"></span><span class="tw"><b>${esc(r.who || r.branch)}${waitHtml(r.wait)}</b>${r.who ? `<span class="tbr">${esc(r.branch)}</span>` : ''}<span>${esc(r.sub)}</span><span class="tiid">${esc(r.id)}</span></span>${icon('chevron-right', 13, 'tgo')}</button>`).join('')
    + '<button class="tfoot" type="button" data-iv-all>Open the integration lane</button>';
}

// ---- Testing ----
// data: GET /api/tester/open { testers, waiting }; a tester row has its session's state ('working', else it has stopped with no verdict
// yet; 'starting' before the session shows). Rows read like Integration's: the session whose work is tested leads (owner 2026-11-30)
export function testingModel(data = {}, { error = null, now = Date.now(), project = '', projectFor = (r) => r.repo, name = (s) => s } = {}) {
  const title = titled('Testing', project);
  if (error) return { count: 0, title, line: 'Testers unavailable', idle: true, rows: [], projects: [], key: `err|${project}` };
  const rank = { testing: 0, starting: 1, 'no verdict yet': 2, 'waiting to start': 3 };
  const stateOf = (t) => (t.state === 'working' ? 'testing' : t.state === 'starting' ? 'starting' : 'no verdict yet');
  const list = [...(data.testers || []).map((t) => ({ ...t, phase: stateOf(t) })), ...(data.waiting || []).map((w) => ({ ...w, tester: null, phase: 'waiting to start' }))]
    .sort((a, b) => rank[a.phase] - rank[b.phase] || String(a.since).localeCompare(String(b.since)));
  if (!list.length) return { count: 0, title, line: 'No test running', idle: true, rows: [], projects: [], key: `idle|${project}` };
  const projects = list.map((r) => [projectFor(r)]);
  const all = list.filter((r, x) => inProject(projects[x], project));
  const keyBase = `${project}|${projects.join(',')}|`;
  if (!all.length) return { count: 0, title, ...noneFor(project, list.length), idle: false, rows: [], projects, key: keyBase };
  const who = (r) => (r.developer ? name(r.developer) : r.tester || r.request);
  const lead = all[0];
  const rows = all.map((r) => ({ tester: r.tester, request: r.request, phase: r.phase, who: who(r), wait: waitText(r.since, r.phase === 'testing' ? 'testing' : 'waiting', now), sub: [r.repo, r.phase].filter(Boolean).join(' · ') }));
  const testing = all.filter((r) => r.phase === 'testing').length;
  const meta = testing && testing < all.length ? `${testing} testing now` : more(all.length - 1);
  return { count: all.length, title, line: `<b>${esc(who(lead))}</b> · ${esc(lead.phase)}`, meta, idle: false, rows, projects, key: keyBase + rows.map((r) => `${r.request}${r.who}${r.sub}${r.wait}`).join('|') };
}
export function testingRowsHtml(rows) {
  return rows.map((r) => {
    const open = r.tester && r.phase !== 'starting';   // no session to open yet: no link, no chevron
    return `<button class="trow" type="button"${open ? ` data-ts="${esc(r.tester)}"` : ''}><span class="tdot ${r.phase === 'testing' ? 'test' : 'wait'}"></span><span class="tw"><b>${esc(r.who)}${waitHtml(r.wait)}</b><span>${esc(r.sub)}</span><span class="tiid">${esc(r.tester || r.request)}</span></span>${open ? icon('chevron-right', 13, 'tgo') : ''}</button>`;
  }).join('');
}

// ---- Leases ----
// summary: leaseHolders(ls) (the sessions holding them); blocks: a lease is in the way of a pending deploy
export function leaseModel(leases = [], { summary = '', blocks = false, error = null } = {}) {
  if (!leases.length) return { count: 0, line: error ? 'Registry unavailable' : 'All hosts free', idle: true };
  return { count: leases.length, line: `${blocks ? '<span class="tblk">blocks a deploy</span> · ' : ''}${esc(summary)}`, idle: false, blocks };
}
// The dropdown: one row per held lease, then one per queued claim, each with its time. leases: GET /api/leases rows; queue: its tickets.
// A row leads with the session holding (or waiting for) it, then the resource (owner 2026-11-29).
// short(row) -> "pi1/Phone A"; blocks(lease) -> it is in the way of a pending deploy; named(text) writes device ids in free text as names
export function leaseRows(leases = [], queue = [], { now = Date.now(), short = (r) => r.resource, blocks = () => false, named = (s) => s } = {}) {
  const who = (a) => String(a || '').replace(/^[^:]*:/, '');
  // resource stays the id (a row's click opens it); every text that is read gets the device's name
  const row = (r, state, name, sinceMs, blocked) => ({ state, env: r.env, resource: name.resource, name: named(r.holder || who(r.agent) || 'unknown'), wait: waitText(sinceMs, state, now), blocked,
    who: named([short({ env: r.env, resource: name.resource, deviceName: name.deviceName }), r.purpose].filter(Boolean).join(' · ')), title: named([name.resource, r.agent, r.purpose, Number.isFinite(r.ttlLeftMin) ? `lease ends in ${fmtMin(r.ttlLeftMin)}` : ''].filter(Boolean).join('\n')) });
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
