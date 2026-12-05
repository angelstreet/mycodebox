// The Map view: what runs on a timer, what the agent owns, and how those things link.
//
// Three parts, in this order: a matrix (the areas of docs/MAP.md across the kinds of thing), a chain (the
// selected node with what leads into it and what it leads to), and the relations of that node in words.
// The data comes from GET /api/map (brain.js), which reads the edges out of the tree: a systemd ExecStart,
// an import statement, a test that imports its module, a doc that names a file.
//
// Pure builders over plain data (unit tested in test/brain.test.js) plus mountMap(), which wires the sheet.

import { icon } from './icons.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const KIND_ORDER = ['harness', 'routine', 'skill', 'script', 'module', 'view', 'test', 'doc', 'session'];
export const KIND_LABEL = { harness: 'Harness', routine: 'Routines', skill: 'Skills', script: 'Scripts', module: 'Core', view: 'Views', test: 'Tests', doc: 'Docs', session: 'Running', root: 'Root' };
export const HOW_LABEL = { runs: 'runs', ships: 'ships', imports: 'imports', covers: 'is covered by', documents: 'is documented by', 'works in': 'works in', governs: 'governs', uses: 'uses' };
export const NOT_SIGNPOSTED = '(not in the signpost)';

// The map is a picture of a tree that rarely moves, so the page keeps it between openings: the sheet shows
// the copy it has at once, and a fresh one is fetched in the background once the copy is older than this
// window (the server keeps its own copy for the same 60 s).
export const MAP_FRESH_MS = 60_000;
export function mapIsStale(at, now = Date.now(), freshMs = MAP_FRESH_MS) {
  return !at || now - at >= freshMs;
}

// A stable colour per area, so the same concern keeps the same colour in every picture.
export function areaColor(area) {
  const s = String(area || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return `hsl(${h} 62% 58%)`;
}

// The bucket a node belongs to: its area from the signpost, else the folder it lives in. The folder comes
// first, so two unmapped folders never look like the same row.
export function bucketOf(node) {
  if (node.area) return node.area;
  const p = node.path || node.id;
  const dir = p.includes('/') ? p.slice(0, p.indexOf('/')) : '(root)';
  return `${dir} · not in MAP.md`;
}

// Everything the view needs, computed once per map: nodes by id, the links out of and into each node, and
// the areas with their per-kind counts.
export function indexMap(data) {
  const nodes = data?.nodes || [];
  const links = data?.links || [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map(), inn = new Map();
  const push = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  for (const l of links) {
    if (!byId.has(l.s) || !byId.has(l.t)) continue;
    push(out, l.s, l); push(inn, l.t, l);
  }
  const buckets = new Map();
  for (const n of nodes) {
    if (n.kind === 'root') continue;      // the repository itself is a hub, not a row of the matrix
    const b = bucketOf(n);
    if (!buckets.has(b)) buckets.set(b, { name: b, area: n.area || '', nodes: [], counts: {} });
    const e = buckets.get(b);
    e.nodes.push(n);
    e.counts[n.kind] = (e.counts[n.kind] || 0) + 1;
  }
  const areas = [...buckets.values()].sort((a, b) => b.nodes.length - a.nodes.length || a.name.localeCompare(b.name));
  return { nodes, byId, out, inn, areas };
}

// The matrix: one row per area, one column per kind. A cell holds up to six dots (one per file) and the
// count, so a big cell reads as "many" instead of as noise.
//
// A kind chip picks a column. The other columns are HIDDEN, not dimmed: a dimmed column is still a column of
// faint text, and a phone cannot read it. With a kind picked, a row that holds nothing of that kind is
// hidden too, so the list holds only what was asked for.
export function mapMatrixHtml(data, { q = '', kind = null } = {}) {
  const ix = indexMap(data);
  const needle = q.trim().toLowerCase();
  const kinds = kind ? [kind] : KIND_ORDER;
  const rows = ix.areas.map((a) => {
    const members = a.nodes.filter((n) => !needle || (n.label || '').toLowerCase().includes(needle) || (n.id || '').toLowerCase().includes(needle));
    if (!members.length) return null;
    if (kind && !members.some((n) => n.kind === kind)) return null;
    const counts = {};
    for (const n of members) counts[n.kind] = (counts[n.kind] || 0) + 1;
    return { ...a, members, counts };
  }).filter(Boolean);
  if (!rows.length) {
    const what = kind ? `${KIND_LABEL[kind] || kind}${q ? ` matching “${esc(q)}”` : ''}` : `“${esc(q)}”`;
    return `<div class="map-empty">nothing matches ${what}</div>`;
  }

  const cells = (r) => kinds.map((k) => {
    const ns = r.members.filter((n) => n.kind === k).sort((x, y) => (y.degree || 0) - (x.degree || 0));
    if (!ns.length) return '<td class="map-cell empty"></td>';
    const dots = ns.slice(0, 6).map((n) => `<i class="map-dot k-${k}" style="background:${areaColor(r.area || r.name)}" title="${esc(n.id)}" data-map-node="${esc(n.id)}"></i>`).join('');
    const more = ns.length > 6 ? `<b class="map-n">${ns.length}</b>` : '';
    return `<td class="map-cell" data-map-cell="${esc(r.name)}|${k}">${dots}${more}</td>`;
  }).join('');

  const head = kinds.map((k) => `<th class="k-${k}">${KIND_LABEL[k]}</th>`).join('');
  const body = rows.map((r) => {
    const total = r.members.length;
    return `<tr data-map-area="${esc(r.name)}">
      <th class="map-area" title="${esc(r.name)}"><span class="map-swatch" style="background:${areaColor(r.area || r.name)}"></span><span class="map-aname">${esc(r.area || r.name)}</span><b class="map-n">${total}</b></th>
      ${cells(r)}</tr>`;
  }).join('');
  return `<table class="map-matrix"><thead><tr><th class="map-area"></th>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

// The chain: the selected node in the middle, what leads into it on the left, what it leads to on the right.
// One picture, no scrolling, and every edge says how it was found. The viewBox is wide on purpose: the SVG
// scales with the sheet, so the type has to be drawn small to read at its real size.
export function chainSvg(data, id, ixIn = null) {
  const ix = ixIn || indexMap(data);
  const node = ix.byId.get(id);
  if (!node) return '<div class="map-empty">pick a file, a skill or a routine</div>';
  const ins = (ix.inn.get(id) || []).slice().sort((a, b) => (ix.byId.get(b.s)?.degree || 0) - (ix.byId.get(a.s)?.degree || 0)).slice(0, 7);
  const outs = (ix.out.get(id) || []).slice().sort((a, b) => (ix.byId.get(b.t)?.degree || 0) - (ix.byId.get(a.t)?.degree || 0)).slice(0, 7);
  const W = 900, H = 250, CX = 450, CY = 118, LX = 200, RX = 700;
  const short = (s, n = 18) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const step = (n) => (n > 1 ? (H - 66) / (n - 1) : 0);
  const left = ins.map((l, i) => ({ l, n: ix.byId.get(l.s), y: 32 + i * step(ins.length) }));
  const right = outs.map((l, i) => ({ l, n: ix.byId.get(l.t), y: 32 + i * step(outs.length) }));
  const line = (x1, y1, x2, y2, how) => {
    const mx = (x1 + x2) / 2;
    return `<path d="M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}" class="map-edge"/>`
      + `<text class="map-how" x="${mx}" y="${(y1 + y2) / 2 - 4}">${esc(HOW_LABEL[how] || how)}</text>`;
  };
  const side = (arr, x, key) => arr.map(({ l, n, y }) => {
    const anchor = key === 's' ? 'end' : 'start';
    const tx = key === 's' ? x - 14 : x + 14;
    return line(x, y, key === 's' ? CX - 40 : CX + 40, CY, l.how)
      + `<g class="map-node${key === 's' ? ' in' : ' out'}" data-map-id="${esc(n.id)}">`
      + `<circle cx="${x}" cy="${y}" r="8" style="fill:${areaColor(n.area || bucketOf(n))}"/>`
      + `<text class="map-nlabel" x="${tx}" y="${y + 4}" text-anchor="${anchor}">${esc(short(n.label || n.id))}</text></g>`;
  }).join('');
  const centre = `<g class="map-node sel" data-map-id="${esc(node.id)}">
    <circle cx="${CX}" cy="${CY}" r="15" style="fill:${areaColor(node.area || bucketOf(node))}"/>
    <text class="map-clabel" x="${CX}" y="${CY + 36}" text-anchor="middle">${esc(short(node.label || node.id, 30))}</text>
    <text class="map-ckind" x="${CX}" y="${CY + 52}" text-anchor="middle">${esc(KIND_LABEL[node.kind] || node.kind)}</text></g>`;
  return `<svg class="map-chain" viewBox="0 0 ${W} ${H}" role="img" aria-label="what links to ${esc(node.label || node.id)}">`
    + side(left, LX, 's') + side(right, RX, 't') + centre + '</svg>';
}

// The relations of the selected node, in words: who leads into it, what it leads to, and what it says.
export function relationsHtml(data, id, ixIn = null) {
  const ix = ixIn || indexMap(data);
  const node = ix.byId.get(id);
  if (!node) return '';
  const row = (l, other, dir) => `<li class="map-rel"><span class="map-dir ${dir}">${icon(dir === 'in' ? 'chevron-right' : 'chevron-left', 11)}</span>`
    + `<span class="map-how">${esc(HOW_LABEL[l.how] || l.how)}</span>`
    + `<a class="map-link" data-map-id="${esc(other.id)}">${esc(other.label || other.id)}</a>`
    + `<span class="map-path">${esc(other.path || other.id)}</span></li>`;
  const LIMIT = 12;
  const allIn = ix.inn.get(id) || [], allOut = ix.out.get(id) || [];
  const ins = allIn.slice(0, LIMIT).map((l) => row(l, ix.byId.get(l.s), 'in'));
  const outs = allOut.slice(0, LIMIT).map((l) => row(l, ix.byId.get(l.t), 'out'));
  const more = (n) => (n > LIMIT ? `<li class="map-rel map-more">… and ${n - LIMIT} more</li>` : '');
  const note = node.note ? `<div class="map-note">${esc(node.note)}</div>` : '';
  const meta = `<div class="map-meta"><span class="map-badge">${esc(KIND_LABEL[node.kind] || node.kind)}</span>`
    + (node.area ? `<span class="map-badge area" style="border-color:${areaColor(node.area)}">${esc(node.area)}</span>` : '')
    + `<span class="map-badge">${node.degree || 0} links</span>`
    + (node.changed ? `<span class="map-badge">${esc(node.changed.slice(0, 10))}</span>` : '')
    + (node.path ? `<button class="sbtn" data-map-open="${esc(node.path)}">${icon('note', 12)} open</button>` : '')
    + `</div>`;
  return `<div class="map-sel"><div class="map-sel-h">${esc(node.label || node.id)}</div>${meta}${note}`
    + (ins.length ? `<div class="map-rel-h">leads into it</div><ul class="map-rels">${ins.join('')}${more(allIn.length)}</ul>` : '')
    + (outs.length ? `<div class="map-rel-h">it leads to</div><ul class="map-rels">${outs.join('')}${more(allOut.length)}</ul>` : '')
    + (!ins.length && !outs.length ? '<div class="map-empty">nothing links here yet</div>' : '')
    + '</div>';
}

// The whole sheet: the matrix on top, the chain and the relations under it.
export function mapHtml(data, { q = '', kind = null, selected = null } = {}) {
  const ix = indexMap(data);
  const stats = data.stats || {};
  const head = `<div class="map-head">
    <input class="map-q" type="search" placeholder="find a file, a skill, a routine" value="${esc(q)}" data-map-q>
    <div class="map-kinds">${KIND_ORDER.map((k) => `<button class="map-kind ${kind === k ? 'on' : ''}" data-map-kind="${k}">${KIND_LABEL[k]}</button>`).join('')}</div>
  </div>
  <div class="map-stats">${stats.nodes || 0} nodes · ${stats.links || 0} links · built ${esc((data.generatedAt || '').slice(0, 16).replace('T', ' '))}</div>`;
  const chain = selected ? `<div class="map-chain-wrap">${chainSvg(data, selected, ix)}</div>${relationsHtml(data, selected, ix)}` : '<div class="map-empty">pick a cell or a node to see what links to what</div>';
  return `<div class="map">${head}<div class="map-matrix-wrap">${mapMatrixHtml(data, { q, kind })}</div><div class="map-focus">${chain}</div></div>`;
}

// Mount the sheet content and wire it. The fetch and the sheet come from app.js (one line there), so this
// file stays a pure view that a test can call without a browser.
export function mountMap(root, data, { onOpen } = {}) {
  let state = { q: '', kind: null, selected: null };
  const draw = () => {
    root.innerHTML = mapHtml(data, state);
    const q = root.querySelector('[data-map-q]');
    if (q) {
      q.addEventListener('input', () => { state.q = q.value; draw(); const again = root.querySelector('[data-map-q]'); if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); } });
    }
    for (const b of root.querySelectorAll('[data-map-kind]')) b.addEventListener('click', () => { state.kind = state.kind === b.dataset.mapKind ? null : b.dataset.mapKind; draw(); });
    for (const c of root.querySelectorAll('[data-map-cell]')) c.addEventListener('click', () => {
      const [area, kind] = c.dataset.mapCell.split('|');
      const ix = indexMap(data);
      const bucket = ix.areas.find((a) => a.name === area);
      const best = (bucket?.nodes || []).filter((n) => n.kind === kind).sort((x, y) => (y.degree || 0) - (x.degree || 0))[0];
      if (best) state.selected = best.id;
      draw();
    });
    for (const n of root.querySelectorAll('[data-map-id]')) n.addEventListener('click', (e) => { e.preventDefault(); state.selected = n.dataset.mapId; draw(); });
    for (const n of root.querySelectorAll('[data-map-node]')) n.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); state.selected = n.dataset.mapNode; draw(); });
    for (const o of root.querySelectorAll('[data-map-open]')) o.addEventListener('click', () => onOpen && onOpen(o.dataset.mapOpen));
  };
  draw();
  return { redraw: () => draw() };
}
