// Focus projects on the dashboard (focus-projects.js): the "Focus on · N hidden" chip, the list of what it hides and the off switch.
// Pure HTML builders; app.js polls GET /api/focus and wires the buttons.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// focus: { on, items: [{ session, project, kind, text }] } -> the strip chip, or '' while focus is off. `.t` words are dropped on a phone.
export function focusChipHtml(focus, iconHtml = '') {
  if (!focus?.on) return '';
  const n = focus.items.length, label = `Focus on · ${n} hidden`;
  return `<button class="chip focus" data-focus-chip="1" title="${label}" aria-label="${label}">${iconHtml}<span><span class="t">Focus on · </span>${n}<span class="t"> hidden</span></span></button>`;
}

// Read only: nothing is answered here. Switching off brings every item back where it normally is.
export function focusListHtml(focus, { name = (s) => s } = {}) {
  const rows = (focus?.items || []).map((i) => `<div class="qrow1 fhid"><b>${esc(name(i.session))}</b> <span class="fproj">${esc(i.project)} · ${esc(i.kind)}</span><div>${esc(i.text.length > 200 ? `${i.text.slice(0, 199)}…` : i.text)}</div></div>`).join('');
  return `${rows || '<div class="qrow1 fhid">Nothing is hidden.</div>'}<div class="prkbtns"><button data-focus-off="1">Turn focus off</button></div>`;
}
