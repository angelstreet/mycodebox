// Full-screen viewer for the pictures in the reader (owner 2026-12-01: "on mobile i cannot see the img you put in chat"): a wide
// screenshot shrunk to a phone is unreadable, a new tab was no better in the installed app, and the page turns browser pinch off.
// So: fit the width, pinch or tap to zoom, drag to move (native scrolling), Back / Esc / x to close.
import { icon } from '/icons.js';

export const ZOOM_MAX = 8;
export const clampZoom = (z) => Math.min(ZOOM_MAX, Math.max(1, Number(z) || 1));
// a tap goes to the picture's own pixels (readable), at least 2.5x; a second tap goes back to fit
export const tapZoom = (z, naturalWidth, fitWidth) => (z > 1.01 ? 1 : clampZoom(Math.max(2.5, (naturalWidth || 0) / (fitWidth || 1))));
// the scroll offset that keeps the content under the point `at` (px from the stage's edge) in place while the width changes by `ratio`
export const keepScroll = (scroll, at, ratio) => Math.max(0, (scroll + at) * ratio - at);

let open = null;
export function closeImageViewer() {
  if (!open) return false;
  document.removeEventListener('keydown', open.onKey, true);
  open.el.remove();
  open = null;
  return true;
}

export function openImageViewer(src, name = '') {
  closeImageViewer();
  const el = document.createElement('div');
  el.className = 'imgview';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', name || 'picture');
  el.innerHTML = `<div class="iv-bar"><span class="iv-name"></span><a class="iv-btn" target="_blank" rel="noopener" aria-label="Open in a new tab" title="Open in a new tab">${icon('external', 18)}</a><button class="iv-btn" data-a="close" aria-label="Close" title="Close">${icon('x', 18)}</button></div><div class="iv-stage"><img draggable="false" alt=""></div>`;
  el.querySelector('.iv-name').textContent = name;
  el.querySelector('a').href = src;
  const stage = el.querySelector('.iv-stage'), img = el.querySelector('img');
  img.src = src; img.alt = name;
  let zoom = 1;
  const setZoom = (z, x = stage.clientWidth / 2, y = stage.clientHeight / 2) => {
    const next = clampZoom(z), ratio = next / zoom;
    const left = keepScroll(stage.scrollLeft, x, ratio), top = keepScroll(stage.scrollTop, y, ratio);
    zoom = next;
    img.style.width = `${next * 100}%`;
    stage.classList.toggle('zoomed', next > 1.01);
    stage.scrollLeft = left; stage.scrollTop = top;
  };
  const at = (cx, cy) => { const r = stage.getBoundingClientRect(); return [cx - r.left, cy - r.top]; };
  img.addEventListener('click', (e) => setZoom(tapZoom(zoom, img.naturalWidth, stage.clientWidth), ...at(e.clientX, e.clientY)));
  let pinch = null;
  const spread = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  stage.addEventListener('touchstart', (e) => { if (e.touches.length === 2) pinch = { d: spread(e.touches), z: zoom }; }, { passive: true });
  stage.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const [a, b] = e.touches;
    setZoom(pinch.z * (spread(e.touches) / (pinch.d || 1)), ...at((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2));
  }, { passive: false });
  stage.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; }, { passive: true });
  stage.addEventListener('wheel', (e) => { if (!e.ctrlKey) return; e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), ...at(e.clientX, e.clientY)); }, { passive: false });
  el.querySelector('[data-a="close"]').onclick = closeImageViewer;
  stage.addEventListener('click', (e) => { if (e.target === stage) closeImageViewer(); });
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeImageViewer(); } };
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(el);
  open = { el, onKey };
}

// a plain tap on a reader picture opens the viewer; a modified or middle click keeps the browser's new tab
export function wireImageViewer(root = document) {
  root.addEventListener('click', (e) => {
    const a = e.target.closest?.('a.rd-media');
    if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); e.stopPropagation();
    const img = a.querySelector('img');
    openImageViewer(a.getAttribute('href'), img?.alt || '');
  }, true);
}
