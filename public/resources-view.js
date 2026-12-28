// The codebox resources popup: three columns (top CPU, top RAM, biggest folders). Pure HTML over /api/resources.
// `more` holds the other rows over 1 %; `open` says which columns show them.
import { esc } from './escape.js';

export const size = (b) => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB`);

function column(title, rows, { name, sub, tip, value, text }, empty, { more = [], expanded = false, key = '' } = {}) {
  const shown = expanded ? [...(rows || []), ...more] : (rows || []);
  const max = Math.max(0, ...shown.map(value));
  const body = shown.map((r) => `<div class="rs-row" title="${esc(tip(r))}">
    <span class="rs-name">${esc(name(r))}<i>${esc(sub(r))}</i></span><b>${esc(text(r))}</b>
    <span class="rs-bar"><span style="width:${max ? Math.round((100 * value(r)) / max) : 0}%"></span></span></div>`).join('');
  const toggle = more.length
    ? `<button class="rs-more" type="button" data-rs-more="${esc(key)}" aria-expanded="${expanded}">${expanded ? 'Show less' : `Show ${more.length} more over 1%`}</button>`
    : '';
  return `<section class="rs-col"><h4>${esc(title)}</h4>${body || `<div class="sheet-empty">${esc(empty)}</div>`}${toggle}</section>`;
}

export function resourcesHtml(d, now = Date.now(), open = {}) {
  const proc = { name: (r) => r.name, sub: (r) => r.where || '', tip: (r) => `${r.name} · PID ${r.pid}${r.where ? ` · in ${r.where}` : ''}` };
  const age = d.foldersAt ? Math.round((now - d.foldersAt) / 60000) : 0;
  const when = d.folders ? ` · ${age < 1 ? 'just measured' : `${age} min ago`}` : '';
  const opt = (key) => ({ more: d[`${key}More`] || [], expanded: !!open[key], key });
  return `<div class="rs-cols">
    ${column('Top 10 by CPU', d.cpu, { ...proc, value: (r) => r.cpu, text: (r) => `${r.cpu.toFixed(1)} %` }, 'no reading', opt('cpu'))}
    ${column('Top 10 by RAM', d.ram, { ...proc, value: (r) => r.rss, text: (r) => size(r.rss) }, 'no reading', opt('ram'))}
    ${column(`Top 10 folders${when}`, d.folders, { name: (r) => r.path, sub: () => '', tip: (r) => r.path, value: (r) => r.bytes, text: (r) => size(r.bytes) },
    d.scanning ? 'measuring the disk…' : d.failed ? 'the disk scan failed' : 'nothing measured', opt('folders'))}
  </div>`;
}
