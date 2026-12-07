// The Map: what runs on a timer, what the agent owns, and how those things link.
//
// The picture is drawn by map-graph.js. This file holds what a picture cannot say: the words of the selected
// node (who leads into it, what it leads to) and the list of the areas with what each one holds.
//
// The data comes from GET /api/map (brain.js), which reads the edges out of the tree: a systemd ExecStart,
// an import statement, a test that imports its module, a doc that names a file.
//
// Pure builders over plain data (unit tested in test/brain.test.js); map-graph.js wires them into the sheet.

import { icon } from './icons.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const KIND_ORDER = ['harness', 'routine', 'skill', 'script', 'module', 'view', 'test', 'doc', 'session'];
export const KIND_LABEL = { harness: 'Harness', routine: 'Routines', skill: 'Skills', script: 'Scripts', module: 'Core', view: 'Views', test: 'Tests', doc: 'Docs', session: 'Running', root: 'Root' };
export const HOW_LABEL = { runs: 'runs', ships: 'ships', imports: 'imports', covers: 'is covered by', documents: 'is documented by', 'works in': 'works in', governs: 'governs', uses: 'uses' };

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

// What a search matches: the name, the path or the id of a node. The picture uses the same rule, so the
// list and the picture always hold the same nodes.
export const nodeMatches = (n, needle) => !needle
  || (n.label || '').toLowerCase().includes(needle)
  || (n.path || '').toLowerCase().includes(needle)
  || (n.id || '').toLowerCase().includes(needle);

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
    if (n.kind === 'root') continue;      // the repository itself is a hub, not a line of the list
    const b = bucketOf(n);
    if (!buckets.has(b)) buckets.set(b, { name: b, area: n.area || '', nodes: [], counts: {} });
    const e = buckets.get(b);
    e.nodes.push(n);
    e.counts[n.kind] = (e.counts[n.kind] || 0) + 1;
  }
  const areas = [...buckets.values()].sort((a, b) => b.nodes.length - a.nodes.length || a.name.localeCompare(b.name));
  return { nodes, byId, out, inn, areas };
}

// The areas the filter in force leaves, biggest first, with what each one holds. `best` is the node with the
// most links of the area: the one the sheet selects when the area is picked. A kind chip leaves only that
// kind, so a line then counts that kind and points at a node of it. An area that holds nothing of what was
// asked for is not in the list at all: hidden, never dimmed.
export function areaRows(data, { q = '', kind = null } = {}) {
  const ix = indexMap(data);
  const needle = q.trim().toLowerCase();
  const rows = [];
  for (const a of ix.areas) {
    let members = a.nodes.filter((n) => nodeMatches(n, needle));
    if (kind) members = members.filter((n) => n.kind === kind);
    if (!members.length) continue;
    const counts = {};
    for (const n of members) counts[n.kind] = (counts[n.kind] || 0) + 1;
    const best = members.slice().sort((x, y) => (y.degree || 0) - (x.degree || 0) || x.id.localeCompare(y.id))[0];
    rows.push({ name: a.name, area: a.area || '', total: members.length, counts, best: best.id });
  }
  return rows;
}

// The areas as a list: one line per area, its colour, its name, how much it holds and its three biggest
// kinds in words. It is the index of the picture (the picture draws the same areas as clusters) and the
// legend of its colours. `mark` is the area of the selected node.
export function areaListHtml(data, { q = '', kind = null, mark = null } = {}) {
  const rows = areaRows(data, { q, kind });
  if (!rows.length) {
    const what = kind ? `${KIND_LABEL[kind] || kind}${q ? ` matching “${esc(q)}”` : ''}` : `“${esc(q)}”`;
    return `<div class="map-empty">no area holds ${what}</div>`;
  }
  // with a kind picked the count is that kind: saying it twice would be noise
  const kinds = (counts) => {
    if (kind) return '';
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const words = top.map(([k, n]) => `<span class="map-ak">${n} ${esc((KIND_LABEL[k] || k).toLowerCase())}</span>`).join('');
    const plain = top.map(([k, n]) => `${n} ${(KIND_LABEL[k] || k).toLowerCase()}`).join(', ');
    return words ? `<span class="map-akinds" title="${esc(plain)}">${words}</span>` : '';
  };
  return `<div class="map-areas">${rows.map((r) => `<button class="map-arow${r.name === mark ? ' on' : ''}" data-map-area="${esc(r.name)}" title="${esc(r.name)}">`
    + `<span class="map-swatch" style="background:${areaColor(r.area || r.name)}"></span>`
    + `<span class="map-aname">${esc(r.area || r.name)}</span><b class="map-n">${r.total}</b>`
    + `${kinds(r.counts)}</button>`).join('')}</div>`;
}

// The relations of the selected node, in words: who leads into it, what it leads to, and what it says.
export function relationsHtml(data, id, ixIn = null) {
  const ix = ixIn || indexMap(data);
  const node = ix.byId.get(id);
  if (!node) return '';
  const row = (l, other, dir) => `<li class="map-rel"><span class="map-dir ${dir}">${icon(dir === 'in' ? 'chevron-right' : 'chevron-left', 11)}</span>`
    + `<span class="map-how">${esc(HOW_LABEL[l.how] || l.how)}</span>`
    + `<a class="map-link" data-map-id="${esc(other.id)}" title="${esc(other.label || other.id)}">${esc(other.label || other.id)}</a>`
    + `<span class="map-path" title="${esc(other.path || other.id)}">${esc(other.path || other.id)}</span></li>`;   // one line: the path is cut, the title holds it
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
    + '<div class="map-sel-links">'   // the links are their own block: a phone puts the areas between the name and them
    + (ins.length ? `<div class="map-rel-h">leads into it</div><ul class="map-rels">${ins.join('')}${more(allIn.length)}</ul>` : '')
    + (outs.length ? `<div class="map-rel-h">it leads to</div><ul class="map-rels">${outs.join('')}${more(allOut.length)}</ul>` : '')
    + (!ins.length && !outs.length ? '<div class="map-empty">nothing links here yet</div>' : '')
    + '</div></div>';
}
