// The Map as a picture: the same data the area list holds, drawn as a graph. One cluster per area, the code
// of a cluster in the middle and its tests and docs as a halo around it, and one line for every edge the
// builder found.
//
// The layout is computed here, from the answer of GET /api/map, so the picture is never a snapshot: it is the
// live map. It is deterministic (the same map draws the same picture) and needs nothing but arithmetic.
//
// The sheet is one picture, the words of the selected node and the list of the areas. Nothing is behind a
// switch and something is always selected, so the sheet never opens on an empty panel.
//
// Pure builders over plain data (unit tested in test/map-graph.test.js) plus mountMapGraph(), which wires the
// sheet. No canvas, no animation, no d3, no new dependency: plain SVG.

import { esc, bucketOf, indexMap, areaRows, areaListHtml, nodeMatches, relationsHtml, KIND_ORDER, KIND_LABEL, HOW_LABEL } from './map-view.js';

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

// What the picture shows. A kind chip ISOLATES its kind and a search hides what does not match: both are
// filters, so what they leave out is hidden, never faded. A selection is not a filter: the whole picture
// stays, and the selected node and its links are marked (`near` = the nodes it links to, `hot` = its links).
// A relation chip that is off hides its lines.
export function graphVisible(layout, { kind = null, q = '', selected = null, howOff = null } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  const off = howOff instanceof Set ? howOff : new Set(howOff || []);
  const nodes = new Set();
  for (const n of layout.nodes) {
    if (kind && n.kind !== kind) continue;
    if (!nodeMatches(n, needle)) continue;
    nodes.add(n.id);
  }
  const links = new Set(), hot = new Set(), near = new Set();
  if (selected) near.add(selected);
  layout.links.forEach((l, i) => {
    if (off.has(l.how) || !nodes.has(l.s) || !nodes.has(l.t)) return;
    links.add(i);
    if (selected && (l.s === selected || l.t === selected)) { hot.add(i); near.add(l.s === selected ? l.t : l.s); }
  });
  return { nodes, links, hot, near };
}

// What the sheet selects when it holds no valid selection: the node with the most links of the first area
// the filter leaves. A selection the filter has hidden is replaced, so the words beside the picture never
// describe something the picture does not show.
export function pickSelection(data, layout, { q = '', kind = null, selected = null } = {}) {
  const vis = graphVisible(layout, { q, kind });
  if (selected && vis.nodes.has(selected)) return selected;
  const rows = areaRows(data, { q, kind });
  return rows.length ? rows[0].best : null;
}

// Which clusters carry a name at this zoom, and where the name sits. The names are laid out in screen space,
// biggest cluster first: a name is drawn when it fits inside the picture and touches no name already drawn,
// so the overview names the areas that matter instead of overlapping itself. A cluster smaller than a
// readable disc is named by the list, not by the picture, and `max` keeps the overview to a few names
// (`always` is the area of the selected node: where you are is always named). Returns [{ name, y }], y in
// world units (a name keeps its size on screen whatever the zoom).
export function placedLabels(clusters, view, rect, widthOf = (c) => c.name.length * 6.2 + 10, { max = 0, always = null } = {}) {
  const out = [], boxes = [], H = 14;
  for (const c of clusters) {
    const sx = c.x * view.k + view.x, sy = c.y * view.k + view.y, sr = c.r * view.k;
    const wanted = c.name === always;
    if (!wanted && (sr < 16 || (max && out.length >= max))) continue;   // a speck, or the overview is full
    const w = widthOf(c);
    // [top of the box, baseline] above the cluster, else under it: the box is what an 11 px line of text covers
    for (const [top, base] of [[-(sr + 17), -(sr + 6)], [sr + 6, sr + 17]]) {
      const box = { x0: sx - w / 2, x1: sx + w / 2, y0: sy + top, y1: sy + top + H };
      if (box.x0 < 2 || box.x1 > rect.width - 2 || box.y0 < 2 || box.y1 > rect.height - 2) continue;
      if (boxes.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue;
      boxes.push(box);
      out.push({ name: c.name, y: (sy + base - view.y) / view.k });
      break;
    }
  }
  return out;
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
  const label = `the map as a picture: ${layout.nodes.length} nodes, ${layout.links.length} links`;
  return `<svg class="mapg-svg" role="img" aria-label="${esc(label)}"><g data-mapg-world>`
    + `<g class="mapg-clusters">${circles}</g><g class="mapg-links">${lines}</g><g class="mapg-nodes">${dots}</g><g class="mapg-labels">${labels}</g>`
    + `</g></svg>`;
}

// The sheet: the search, the kind chips (isolate), the relations (on/off, behind one control), the picture,
// and beside it the words of the selected node and the list of the areas.
export function graphHtml(layout, { kind = null, q = '' } = {}) {
  const kinds = KIND_ORDER.map((k) => `<button class="map-kind${kind === k ? ' on' : ''}" data-mapg-kind="${k}">${KIND_LABEL[k]}</button>`).join('');
  const hows = HOW_ORDER.map((h) => `<button class="map-kind" data-mapg-how="${esc(h)}">${esc(HOW_LABEL[h] || h)}</button>`).join('');
  return `<div class="map">
    <div class="map-head">
      <input class="map-q" type="search" placeholder="find a file, a skill, a routine" value="${esc(q)}" data-mapg-q>
      <div class="map-tools">
        <div class="map-kinds">${kinds}</div>
        <details class="map-rels"><summary class="map-kind">relations</summary><div class="map-kinds map-hows">${hows}</div></details>
        <button class="map-kind" data-mapg-fit>fit</button>
      </div>
    </div>
    <div class="map-stats">${layout.nodes.length} nodes · ${layout.links.length} links · one cluster per area</div>
    <div class="map-body">
      <div class="mapg-stage">${graphSvg(layout)}</div>
      <div class="map-side">
        <div class="mapg-focus" data-mapg-focus></div>
        <div class="map-areas-box">
          <div class="map-areas-h">areas</div>
          <div data-mapg-areas></div>
        </div>
      </div>
    </div>
  </div>`;
}

// Mount the sheet and wire it. The fetch and the sheet come from app.js, one line there.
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
  const areasBox = root.querySelector('[data-mapg-areas]');
  const nodeEls = new Map([...svg.querySelectorAll('[data-mapg-node]')].map((el) => [el.dataset.mapgNode, el]));
  const linkEls = [...svg.querySelectorAll('[data-mapg-link]')];
  const clusterByName = new Map(layout.clusters.map((c) => [c.name, c]));
  // the selected node carries a ring of its own, drawn over everything and of the same width at any zoom, so
  // it can be found in the picture without reading a label
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  ring.setAttribute('class', 'mapg-selring');
  ring.style.display = 'none';
  world.appendChild(ring);
  const labelEls = [...svg.querySelectorAll('[data-mapg-cluster]')].map((el) => ({ el, c: clusterByName.get(el.dataset.mapgCluster) }));
  const labelWidth = new Map(labelEls.map(({ el, c }) => [c.name, el.textContent.length * 6.2 + 10]));
  const discEls = [...svg.querySelectorAll('.mapg-cluster')];   // one per cluster, in the order of layout.clusters
  let live = null;                                             // the buckets that still hold a visible node

  const draw = () => {
    world.setAttribute('transform', `translate(${view.x.toFixed(1)},${view.y.toFixed(1)}) scale(${view.k.toFixed(4)})`);
    // a name keeps its size on screen whatever the zoom, and only the names that fit without touching are drawn
    const r = svg.getBoundingClientRect();
    const fs = (11 / view.k).toFixed(2), halo = (3 / view.k).toFixed(2);
    const sel = state.selected && byId.get(state.selected);
    const placed = new Map(placedLabels(layout.clusters.filter((c) => !live || live.has(c.name)), view, r, (c) => labelWidth.get(c.name) || 60,
      { max: Math.max(4, Math.round(r.width / 80)), always: sel ? sel.bucket : null }).map((p) => [p.name, p.y]));
    for (const { el, c } of labelEls) {
      const y = placed.get(c.name);
      el.style.display = y === undefined ? 'none' : '';
      if (y === undefined) continue;
      el.setAttribute('y', y.toFixed(1));
      el.style.fontSize = `${fs}px`;
      el.style.strokeWidth = `${halo}px`;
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
  // What the picture was last asked to show, so a resize (a rotation, a window) shows it again at the new size
  // instead of jumping. A view the owner moved by hand is left where it is.
  let intent = { type: 'fit' };
  // the whole picture in the box; a pane that is not on screen yet has no size, so app.js calls this again
  // once it is in the sheet
  const fit = () => {
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return;
    intent = { type: 'fit' };
    view.k = Math.min(r.width / layout.width, r.height / layout.height) * 0.98;
    view.x = (r.width - layout.width * view.k) / 2; view.y = (r.height - layout.height * view.k) / 2;
    draw();
  };
  // the nodes given, and nothing else, in the box. The floor is how far out the view may go: the whole
  // picture by default, so a neighbourhood wider than the screen is still in view.
  const zoomTo = (ids, pad = 120, floor = null) => {
    const pts = ids.map((id) => byId.get(id)).filter(Boolean);
    const r = svg.getBoundingClientRect();
    if (!pts.length || !r.width || !r.height) return;
    intent = { type: 'ids', ids, pad, floor };
    const xs = pts.map((n) => n.x), ys = pts.map((n) => n.y);
    const bx = Math.max(...xs) - Math.min(...xs) + pad, by = Math.max(...ys) - Math.min(...ys) + pad;
    const whole = Math.min(r.width / layout.width, r.height / layout.height) * 0.98;
    centreOn((Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2, Math.min(6, Math.max(floor === null ? whole : floor, Math.min(r.width / bx, r.height / by))));
  };
  // what the filter leaves, and nothing else, in the box: a kind chip leaves one cluster, and one cluster
  // should fill the picture instead of sitting in the middle of an empty one
  const fitShown = () => {
    const ids = [...graphVisible(layout, { ...state, selected: null }).nodes];
    if (ids.length) zoomTo(ids, 120, 0); else fit();
  };
  const zoomToCluster = (c) => {
    const r = svg.getBoundingClientRect();
    if (!r.width) return;
    intent = { type: 'cluster', name: c.name };
    centreOn(c.x, c.y, Math.min(6, Math.max(1.1, Math.min(r.width, r.height) / (c.r * 2.6))));
  };
  const apply = () => {
    const vis = graphVisible(layout, state);
    for (const [id, el] of nodeEls) {
      el.style.display = vis.nodes.has(id) ? '' : 'none';
      el.classList.toggle('sel', id === state.selected);
      el.classList.toggle('near', id !== state.selected && vis.near.has(id));
    }
    linkEls.forEach((el, i) => { el.style.display = vis.links.has(i) ? '' : 'none'; el.classList.toggle('hot', vis.hot.has(i)); });
    // a cluster that holds nothing of what is shown is not drawn at all: hidden, never an empty disc
    live = new Set([...vis.nodes].map((id) => byId.get(id).bucket));
    discEls.forEach((el, i) => { el.style.display = live.has(layout.clusters[i].name) ? '' : 'none'; });
    const sel = state.selected && byId.get(state.selected);
    if (sel && vis.nodes.has(sel.id)) {
      ring.setAttribute('cx', sel.x.toFixed(1)); ring.setAttribute('cy', sel.y.toFixed(1)); ring.setAttribute('r', (sel.r + 5).toFixed(1));
      ring.style.display = '';
    } else ring.style.display = 'none';
    areasBox.innerHTML = areaListHtml(data, { q: state.q, kind: state.kind, mark: sel ? sel.bucket : null });
  };
  // What the picture looks at: the few hits of a search, else the selected node and what it links to, else
  // the whole map. A node or a hit in a zoomed-out picture is a dot, so the view comes close enough to read it.
  const refocus = () => {
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (state.q.trim()) {
      const hits = layout.nodes.filter((n) => graphVisible(layout, { ...state, selected: null }).nodes.has(n.id));
      if (hits.length && hits.length <= 25) zoomTo(hits.map((n) => n.id), 80); else fitShown();
      return;
    }
    if (state.selected) { zoomTo([...graphVisible(layout, state).near], 140); return; }
    fit();
  };
  const renderFocus = () => {
    focus.innerHTML = state.selected
      ? relationsHtml(data, state.selected, ix)
      : '<div class="map-empty">no area holds what was asked for</div>';
    focus.scrollTop = 0;   // the words of a new node start at its name, not where the last one was scrolled to
  };
  // A selection the filter has hidden is replaced by the first area's node, so the words always describe
  // something the picture shows.
  const settle = () => { state.selected = pickSelection(data, layout, state); renderFocus(); apply(); };
  const select = (id, { zoom = true } = {}) => {
    state.selected = id;
    renderFocus();
    apply();
    if (zoom) refocus();
  };

  const q = root.querySelector('[data-mapg-q]');
  if (q) q.addEventListener('input', () => { state.q = q.value; settle(); refocus(); });
  for (const b of root.querySelectorAll('[data-mapg-kind]')) b.addEventListener('click', () => {
    state.kind = state.kind === b.dataset.mapgKind ? null : b.dataset.mapgKind;   // click again: every kind back
    for (const x of root.querySelectorAll('[data-mapg-kind]')) x.classList.toggle('on', x.dataset.mapgKind === state.kind);
    settle();
    fitShown();   // a filter is global: what is left of the picture fills it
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
    if (pointers.size === 1) { intent = { type: 'free' }; view.x += dx; view.y += dy; draw(); return; }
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
    intent = { type: 'free' };
    const r = svg.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });
  // A tap on a name or on a node selects what it stands for; a tap on the empty picture keeps the selection,
  // so the words beside it never go empty.
  const pickArea = (name) => {
    const row = areaRows(data, state).find((r) => r.name === name);
    const c = clusterByName.get(name);
    if (row) select(row.best, { zoom: false });
    if (c) zoomToCluster(c);
  };
  svg.addEventListener('click', (e) => {
    if (moved > 6) return;
    const label = e.target.closest('[data-mapg-cluster]');
    if (label) { pickArea(label.dataset.mapgCluster); return; }
    const node = e.target.closest('[data-mapg-node]');
    if (node) select(node.dataset.mapgNode);
  });
  areasBox.addEventListener('click', (e) => {
    const row = e.target.closest('[data-map-area]');
    if (row) pickArea(row.dataset.mapArea);
  });
  focus.addEventListener('click', (e) => {
    const open = e.target.closest('[data-map-open]');
    if (open) { if (onOpen) onOpen(open.dataset.mapOpen); return; }
    const link = e.target.closest('[data-map-id]');
    if (link) { e.preventDefault(); select(link.dataset.mapId); }
  });
  // a resize shows again what the picture was last asked to show
  window.addEventListener('resize', () => {
    if (intent.type === 'ids') zoomTo(intent.ids, intent.pad, intent.floor);
    else if (intent.type === 'cluster') { const c = clusterByName.get(intent.name); if (c) zoomToCluster(c); }
    else if (intent.type === 'fit') fit();
  });

  settle();
  fit();
  return { fit, redraw: apply, layout };
}
