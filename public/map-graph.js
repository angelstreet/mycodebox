// The Map as a graph: the same data as the matrix, drawn as a picture. One cluster per bucket (a row of the
// matrix), the code of a cluster in the middle and its tests and docs as a halo around it, and one line for
// every edge the builder found.
//
// The layout is computed here, from the answer of GET /api/map, so the picture is never a snapshot: it is the
// live map. It is deterministic (the same map draws the same picture) and needs nothing but arithmetic.
//
// Pure builders over plain data (unit tested in test/map-graph.test.js) plus mountMapGraph(), which wires the
// picture. No canvas, no animation, no d3, no new dependency: plain SVG, like the chain of the matrix.

import { esc, bucketOf, indexMap, relationsHtml, KIND_ORDER, KIND_LABEL, HOW_LABEL } from './map-view.js';

// Inside a cluster: what the code IS sits in the middle, what proves and describes it is the halo.
export const CLUSTER_ORDER = ['harness', 'root', 'routine', 'skill', 'script', 'module', 'view', 'session', 'test', 'doc'];
export const HALO_KINDS = ['test', 'doc'];
export const NODE_R = { harness: 9, root: 8, routine: 5.4, skill: 5.4, script: 5.4, module: 5.4, view: 5.4, session: 5.4, test: 2, doc: 2.4 };
export const HOW_ORDER = ['runs', 'ships', 'imports', 'covers', 'documents', 'works in', 'governs', 'uses'];

// The sunflower angle: an even density with no rings to read, so a cluster of 700 tests looks like a disc.
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const HALO = new Set(HALO_KINDS);
const rank = (kind) => { const i = CLUSTER_ORDER.indexOf(kind); return i < 0 ? CLUSTER_ORDER.length : i; };
const howClass = (how) => `h-${String(how || '').replace(/\s+/g, '-')}`;

// The picture of a map: where every node sits, the clusters around them, and the links between them.
// step = the distance between two neighbours, pad = the free rim of a cluster, gap = the space between two
// clusters, rowWidth = where a shelf of clusters wraps (0: as wide as the square root of their area, so the
// picture is roughly square and a phone can fill its screen with it).
export function layoutGraph(data, { step = 11, pad = 18, gap = 26, rowWidth = 0 } = {}) {
  const groups = new Map();
  for (const n of data?.nodes || []) {
    const name = bucketOf(n);
    if (!groups.has(name)) groups.set(name, { name, area: n.area || '', nodes: [] });
    groups.get(name).nodes.push(n);
  }
  const clusters = [...groups.values()].sort((a, b) => b.nodes.length - a.nodes.length || a.name.localeCompare(b.name));
  for (const c of clusters) {
    c.nodes.sort((a, b) => rank(a.kind) - rank(b.kind) || (b.degree || 0) - (a.degree || 0) || a.id.localeCompare(b.id));
    c.r = pad + step * Math.sqrt(c.nodes.length);
  }
  const side = Math.sqrt(clusters.reduce((s, c) => s + (c.r * 2 + gap) ** 2, 0));
  const wrap = rowWidth || Math.max(600, Math.round(side * 1.05));
  const nodes = [];
  let x = 0, y = 0, rowH = 0, width = 0, height = 0;
  for (const c of clusters) {
    const d = c.r * 2 + gap;
    if (x > 0 && x + d > wrap) { x = 0; y += rowH; rowH = 0; }   // shelf packing, biggest first
    c.x = x + c.r; c.y = y + c.r;
    x += d; rowH = Math.max(rowH, d);
    width = Math.max(width, x); height = Math.max(height, y + rowH);
    c.nodes.forEach((n, i) => {
      const r = step * Math.sqrt(i + 0.5);
      const a = i * GOLDEN;
      nodes.push({
        id: n.id, kind: n.kind, label: n.label || n.id, area: n.area || '', path: n.path || null,
        degree: n.degree || 0, bucket: c.name, halo: HALO.has(n.kind),
        x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a), r: NODE_R[n.kind] || 4,
      });
    });
  }
  const at = new Map(nodes.map((n) => [n.id, n]));
  const links = [];
  for (const l of data?.links || []) if (at.has(l.s) && at.has(l.t)) links.push({ s: l.s, t: l.t, how: l.how });
  return {
    width, height, nodes, links,
    clusters: clusters.map((c) => ({ name: c.name, area: c.area, x: c.x, y: c.y, r: c.r, n: c.nodes.length })),
  };
}

// What the picture shows. The rules are the ones of the matrix: a kind chip ISOLATES its kind (the others are
// hidden, never faded), the search hides what does not match, and a selected node keeps only its
// neighbourhood. A relation chip that is off hides its lines.
export function graphVisible(layout, { kind = null, q = '', selected = null, howOff = null } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  const off = howOff instanceof Set ? howOff : new Set(howOff || []);
  const near = new Set();
  if (selected) {
    near.add(selected);
    for (const l of layout.links) { if (l.s === selected) near.add(l.t); if (l.t === selected) near.add(l.s); }
  }
  const shown = (n) => (!kind || n.kind === kind)
    && (!needle || n.label.toLowerCase().includes(needle) || (n.path || '').toLowerCase().includes(needle))
    && (!selected || near.has(n.id));
  const nodes = new Set();
  for (const n of layout.nodes) if (shown(n)) nodes.add(n.id);
  const links = new Set();
  layout.links.forEach((l, i) => { if (!off.has(l.how) && nodes.has(l.s) && nodes.has(l.t)) links.add(i); });
  return { nodes, links };
}

// The whole picture as markup: every node and every link is in it once, and what is hidden is hidden by
// apply() (display:none), so a chip or a keystroke never rebuilds the SVG.
export function graphSvg(layout) {
  const at = new Map(layout.nodes.map((n) => [n.id, n]));
  const f = (v) => v.toFixed(1);
  const circles = layout.clusters.map((c) => `<circle class="mapg-cluster" cx="${f(c.x)}" cy="${f(c.y)}" r="${f(c.r)}"/>`).join('');
  const labels = layout.clusters.filter((c) => c.n > 1).map((c) => {
    const text = c.name.length > 30 ? `${c.name.slice(0, 29)}…` : c.name;
    return `<text class="mapg-alabel" data-mapg-cluster="${esc(c.name)}" x="${f(c.x)}" y="${f(c.y - c.r - 6)}" text-anchor="middle">${esc(text)}</text>`;
  }).join('');
  const lines = layout.links.map((l, i) => {
    const a = at.get(l.s), b = at.get(l.t);
    const inner = a.bucket === b.bucket ? ' in' : '';   // a link inside a cluster is the readable one
    return `<line class="mapg-link ${howClass(l.how)}${inner}" data-mapg-link="${i}" x1="${f(a.x)}" y1="${f(a.y)}" x2="${f(b.x)}" y2="${f(b.y)}"/>`;
  }).join('');
  const dots = layout.nodes.map((n) => {
    const ring = (n.kind === 'harness' || n.kind === 'root') ? `<circle class="mapg-ring" cx="${f(n.x)}" cy="${f(n.y)}" r="${f(n.r + 5)}"/>` : '';
    return `<g class="mapg-node k-${esc(n.kind)}" data-mapg-node="${esc(n.id)}"><circle cx="${f(n.x)}" cy="${f(n.y)}" r="${n.r}"/>${ring}</g>`;
  }).join('');
  const label = `the map as a graph: ${layout.nodes.length} nodes, ${layout.links.length} links`;
  return `<svg class="mapg-svg" role="img" aria-label="${esc(label)}"><g data-mapg-world>`
    + `<g class="mapg-clusters">${circles}</g><g class="mapg-links">${lines}</g><g class="mapg-nodes">${dots}</g><g class="mapg-labels">${labels}</g>`
    + `</g></svg>`;
}

// The sheet content: the search, the kind chips (isolate), the relation chips (on/off), the picture, and the
// words of the selected node under it (the same relations list the matrix uses).
export function graphHtml(layout, { kind = null, q = '' } = {}) {
  const kinds = KIND_ORDER.map((k) => `<button class="map-kind${kind === k ? ' on' : ''}" data-mapg-kind="${k}">${KIND_LABEL[k]}</button>`).join('');
  const hows = HOW_ORDER.map((h) => `<button class="map-kind" data-mapg-how="${esc(h)}">${esc(HOW_LABEL[h] || h)}</button>`).join('');
  return `<div class="mapg">
    <div class="map-head">
      <input class="map-q" type="search" placeholder="find a file, a skill, a routine" value="${esc(q)}" data-mapg-q>
      <div class="map-kinds">${kinds}</div>
      <div class="map-kinds">${hows}<button class="map-kind" data-mapg-fit>fit</button></div>
    </div>
    <div class="map-stats">${layout.nodes.length} nodes · ${layout.links.length} links · one cluster per area</div>
    <div class="mapg-stage">${graphSvg(layout)}</div>
    <div class="mapg-focus" data-mapg-focus></div>
  </div>`;
}

// Mount the picture and wire it. The fetch and the sheet come from app.js, as for the matrix.
export function mountMapGraph(root, data, { onOpen } = {}) {
  const layout = layoutGraph(data);
  const ix = indexMap(data);
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  const state = { kind: null, q: '', selected: null, howOff: new Set() };
  const view = { x: 0, y: 0, k: 1 };
  root.innerHTML = graphHtml(layout, state);

  const svg = root.querySelector('.mapg-svg');
  const world = svg.querySelector('[data-mapg-world]');
  const focus = root.querySelector('[data-mapg-focus]');
  const nodeEls = new Map([...svg.querySelectorAll('[data-mapg-node]')].map((el) => [el.dataset.mapgNode, el]));
  const linkEls = [...svg.querySelectorAll('[data-mapg-link]')];
  const clusterByName = new Map(layout.clusters.map((c) => [c.name, c]));
  const labelEls = [...svg.querySelectorAll('[data-mapg-cluster]')].map((el) => ({ el, c: clusterByName.get(el.dataset.mapgCluster) }));

  const draw = () => {
    world.setAttribute('transform', `translate(${view.x.toFixed(1)},${view.y.toFixed(1)}) scale(${view.k.toFixed(4)})`);
    // a label keeps its size on screen whatever the zoom, and only a cluster big enough on screen carries one
    const fs = (11 / view.k).toFixed(2);
    for (const { el, c } of labelEls) {
      el.style.fontSize = `${fs}px`;
      el.style.display = c && c.r * view.k >= 90 ? '' : 'none';
    }
  };
  const zoomAt = (mx, my, f) => {
    const k2 = Math.min(8, Math.max(0.25, view.k * f));
    view.x = mx - (mx - view.x) * (k2 / view.k); view.y = my - (my - view.y) * (k2 / view.k); view.k = k2;
    draw();
  };
  const centreOn = (x, y, k) => {
    const r = svg.getBoundingClientRect();
    view.k = k; view.x = r.width / 2 - x * k; view.y = r.height / 2 - y * k;
    draw();
  };
  // the whole picture in the box; a pane that is not on screen yet has no size, so app.js calls this again
  // once it is in the sheet
  const fit = () => {
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return;
    view.k = Math.min(r.width / layout.width, r.height / layout.height) * 0.98;
    view.x = (r.width - layout.width * view.k) / 2; view.y = (r.height - layout.height * view.k) / 2;
    draw();
  };
  const apply = () => {
    const vis = graphVisible(layout, state);
    for (const [id, el] of nodeEls) el.style.display = vis.nodes.has(id) ? '' : 'none';
    linkEls.forEach((el, i) => { el.style.display = vis.links.has(i) ? '' : 'none'; });
  };
  // What the picture looks at: the selected node, else the few hits of a search, else the whole map. A node or
  // a hit in a zoomed-out picture is a dot, so the view comes close enough to read it.
  const refocus = () => {
    const sel = state.selected && byId.get(state.selected);
    if (sel) { centreOn(sel.x, sel.y, Math.max(view.k, 1.6)); return; }
    const hits = state.q.trim() ? layout.nodes.filter((n) => graphVisible(layout, { ...state, selected: null }).nodes.has(n.id)) : [];
    if (hits.length && hits.length <= 25) {
      const xs = hits.map((n) => n.x), ys = hits.map((n) => n.y);
      const bx = Math.max(...xs) - Math.min(...xs) + 80, by = Math.max(...ys) - Math.min(...ys) + 80;
      const r = svg.getBoundingClientRect();
      centreOn((Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2, Math.min(6, Math.max(1.4, Math.min(r.width / bx, r.height / by) * 0.8)));
      return;
    }
    fit();
  };
  const select = (id) => {
    state.selected = id;
    focus.innerHTML = id ? relationsHtml(data, id, ix) : '<div class="map-empty">pick a node to see what links to what</div>';
    apply();
    refocus();
  };

  const q = root.querySelector('[data-mapg-q]');
  if (q) q.addEventListener('input', () => { state.q = q.value; apply(); refocus(); });
  for (const b of root.querySelectorAll('[data-mapg-kind]')) b.addEventListener('click', () => {
    state.kind = state.kind === b.dataset.mapgKind ? null : b.dataset.mapgKind;   // click again: every kind back
    for (const x of root.querySelectorAll('[data-mapg-kind]')) x.classList.toggle('on', x.dataset.mapgKind === state.kind);
    apply();
  });
  for (const b of root.querySelectorAll('[data-mapg-how]')) b.addEventListener('click', () => {
    const h = b.dataset.mapgHow;
    if (state.howOff.has(h)) state.howOff.delete(h); else state.howOff.add(h);
    b.classList.toggle('off', state.howOff.has(h));   // dashed and hollow, never dimmed
    apply();
  });
  const fitBtn = root.querySelector('[data-mapg-fit]');
  if (fitBtn) fitBtn.addEventListener('click', fit);

  // pan with one finger, zoom with two, zoom with the wheel; a drag is not a tap
  const pointers = new Map();
  let moved = 0, pinch = 0;
  svg.addEventListener('pointerdown', (e) => { pointers.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; try { svg.setPointerCapture(e.pointerId); } catch { /* not capturable */ } });
  svg.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p[0], dy = e.clientY - p[1];
    moved += Math.abs(dx) + Math.abs(dy);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 1) { view.x += dx; view.y += dy; draw(); return; }
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (pinch > 0 && d > 0) {
      const r = svg.getBoundingClientRect();
      zoomAt((a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top, d / pinch);
    }
    pinch = d;
  });
  const end = (e) => { pointers.delete(e.pointerId); pinch = 0; };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });
  svg.addEventListener('click', (e) => {
    if (moved > 6) return;
    const label = e.target.closest('[data-mapg-cluster]');
    if (label) {
      const c = layout.clusters.find((x) => x.name === label.dataset.mapgCluster);
      if (c) centreOn(c.x, c.y, Math.min(6, Math.max(1.1, svg.getBoundingClientRect().width / (c.r * 2.6))));
      return;
    }
    const node = e.target.closest('[data-mapg-node]');
    select(node ? node.dataset.mapgNode : null);
  });
  focus.addEventListener('click', (e) => {
    const open = e.target.closest('[data-map-open]');
    if (open) { if (onOpen) onOpen(open.dataset.mapOpen); return; }
    const link = e.target.closest('[data-map-id]');
    if (link) { e.preventDefault(); select(link.dataset.mapId); }
  });
  // a resize keeps what the owner is looking at
  window.addEventListener('resize', refocus);

  apply();
  select(null);
  fit();
  return { fit, redraw: apply, layout };
}
