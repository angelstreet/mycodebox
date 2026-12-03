// Bugs page and the Bugs tile. Pure HTML over groupBugs() (public/bug-projects.js). No fetch, no DOM: unit tested.
// The records are the live GET /api/bugs list. This file does not store them.
import { icon } from './icons.js';
import { isBlocking, isIdea } from './bug-projects.js';

export { groupBugs } from './bug-projects.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (s, n = 180) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const when = (at) => String(at || '').slice(0, 16).replace('T', ' ');
const ntxt = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The status tile: the count is open bugs, ideas excluded. One line is how many of those block.
export function bugsTileModel(grouped, { error = null } = {}) {
  const g = grouped || { projects: [], totals: { open: 0, blocking: 0, ideas: 0 } };
  const totals = g.totals || { open: 0, blocking: 0, ideas: 0 };
  const rows = (g.projects || []).filter((p) => p.open || p.blocking || p.ideas);
  if (error && !rows.length) return { count: 0, title: 'Bugs', line: 'List unavailable', meta: '', idle: false, hot: false, rows: [], key: `err:${error}` };
  const idle = totals.open === 0 && totals.blocking === 0 && totals.ideas === 0;
  const line = idle ? 'None open' : totals.blocking ? `<b>${totals.blocking} blocking</b>` : totals.open ? 'none blocking' : 'ideas only';
  const meta = totals.ideas ? ntxt(totals.ideas, 'idea') : '';
  const key = `${totals.open}|${totals.blocking}|${totals.ideas}|${rows.map((p) => `${p.project}:${p.open}:${p.blocking}:${p.ideas}`).join(',')}`;
  return { count: totals.open, title: 'Bugs', line, meta, idle, hot: totals.blocking > 0, rows, key };
}

export function bugsTileRowsHtml(rows) {
  return (rows || []).map((p) => `<button class="trow" type="button" data-bg-project="${esc(p.project)}">`
    + `<span class="tdot ${p.blocking ? 'hot' : 'quiet'}"></span><span class="tw"><b>${esc(p.project)}</b>`
    + `<span>${p.open} open${p.blocking ? ` · ${p.blocking} blocking` : ''}${p.ideas ? ` · ${ntxt(p.ideas, 'idea')}` : ''}</span></span>`
    + `${icon('chevron-right', 13, 'tgo')}</button>`).join('')
    + '<button class="tfoot" type="button" data-bg-all>Open the bug list</button>';
}

function tags(b) {
  const idea = isIdea(b), blocks = isBlocking(b);
  return `${idea ? '<i class="bg-tag idea">idea</i>' : ''}${blocks ? '<i class="bg-tag block">blocking</i>' : ''}${b.possiblyFixed ? '<i class="bg-tag maybe">may be fixed</i>' : ''}`;
}

function bugRow(b) {
  const err = clip(b.error);
  const sub = [b.endpoint, b.claim?.by ? `claimed by ${b.claim.by}` : '', b.workaround ? `workaround: ${clip(b.workaround, 80)}` : ''].filter(Boolean).join(' · ');
  const sess = b.session ? `<a href="/?s=${encodeURIComponent(b.session)}" data-bg-open="${esc(b.session)}">${esc(b.session)}</a>` : '<span class="bg-dim">no session</span>';
  return `<article class="bg-bug${isBlocking(b) ? ' block' : ''}${isIdea(b) ? ' idea' : ''}">`
    + `<div class="bg-top">${tags(b)}<span class="bg-title">${esc(b.title)}</span></div>`
    + `<div class="bg-meta">${sess}${b.id ? `<code>${esc(b.id)}</code>` : ''}${b.at ? `<time>${esc(when(b.at))}</time>` : ''}</div>`
    + (err ? `<p class="bg-err" title="${esc(b.error)}">${esc(err)}</p>` : '')
    + (sub ? `<p class="bg-sub">${esc(sub)}</p>` : '')
    + '</article>';
}

function section(p, { showIdeas }) {
  const rows = p.bugs.map(bugRow).join('');
  const ideas = showIdeas ? p.ideaBugs.map(bugRow).join('') : '';
  const empty = rows || ideas ? '' : '<p class="bg-none">No open bugs.</p>';
  return `<section class="bg-proj" data-project="${esc(p.project)}">`
    + `<h3><span>${esc(p.project)}</span><b>${p.open} open</b><i class="${p.blocking ? 'hot' : ''}">${p.blocking} blocking</i>`
    + (p.ideas ? `<i class="dim">${ntxt(p.ideas, 'idea')}</i>` : '') + '</h3>'
    + empty + rows + ideas + '</section>';
}

// grouped: groupBugs(). showIdeas lists idea rows; they stay out of the open and blocking numbers either way.
export function bugsViewHtml(grouped, { showIdeas = false } = {}) {
  const g = grouped || { projects: [], totals: { open: 0, blocking: 0, ideas: 0 } };
  const totals = g.totals || { open: 0, blocking: 0, ideas: 0 };
  const projects = g.projects || [];
  const stats = projects.filter((p) => p.open || p.blocking || p.ideas).map((p) => `<button type="button" class="bg-stat" data-bg-jump="${esc(p.project)}">`
    + `<b>${p.open}</b><span>${esc(p.project)}</span><i>${p.blocking} blocking</i></button>`).join('');
  const note = 'Read from the found-bug list. A record with no repo is grouped from its endpoint or its live session, otherwise Unassigned. Ideas are not part of the open count.';
  const body = projects.length
    ? projects.map((p) => section(p, { showIdeas })).join('')
    : '<p class="bg-none">No open bugs.</p>';
  return `<div class="bg-view">`
    + `<div class="bg-head"><p class="bg-sum"><b>${totals.open} open</b><i class="${totals.blocking ? 'hot' : ''}">${totals.blocking} blocking</i>`
    + (totals.ideas ? `<i class="dim">${ntxt(totals.ideas, 'idea')} not counted</i>` : '') + '</p>'
    + `<button type="button" class="sbtn" data-bg-ideas aria-pressed="${showIdeas ? 'true' : 'false'}">${showIdeas ? 'Hide ideas' : 'Show ideas'}</button></div>`
    + `<p class="bg-note">${note}</p>`
    + (stats ? `<div class="bg-stats" role="group" aria-label="Open bugs by project">${stats}</div>` : '')
    + body + '</div>';
}
