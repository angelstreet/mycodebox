// Focus projects on the dashboard (focus-projects.js): the "Focus on · N hidden" / "Focus off" chip, what it hides and the switch.
// Pure HTML builders; app.js polls GET /api/focus and wires the buttons.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// focus: { on, items: [{ session, project, kind, text }], projects } -> the strip chip; '' when it is off with no project list
// (never set up). `.t` words are dropped on a phone: on = eye-off and N, off = the open eye.
export function focusChipHtml(focus, iconHtml = '', offIconHtml = '') {
  if (!focus?.on && !focus?.projects?.length) return '';
  const label = focus.on ? `Focus on · ${focus.items.length} hidden` : 'Focus off';
  const words = focus.on ? `<span class="t">Focus on · </span>${focus.items.length}<span class="t"> hidden</span>` : '<span class="t">Focus off</span>';
  return `<button class="chip focus" data-focus-chip="1" title="${label}" aria-label="${label}">${focus.on ? iconHtml : offIconHtml}<span>${words}</span></button>`;
}

// Read only: nothing is answered here. Switching off brings every item back where it normally is.
export function focusListHtml(focus, { name = (s) => s } = {}) {
  if (!focus?.on) return `<div class="qrow1 fhid">Everything shows. With focus on, only these projects reach Needs you: ${esc((focus?.projects || []).join(', '))}</div><div class="prkbtns"><button data-focus-switch="on">Turn focus on</button></div>`;
  const rows = (focus?.items || []).map((i) => `<div class="qrow1 fhid"><b>${esc(name(i.session))}</b> <span class="fproj">${esc(i.project)} · ${esc(i.kind)}</span><div>${esc(i.text.length > 200 ? `${i.text.slice(0, 199)}…` : i.text)}</div></div>`).join('');
  return `${rows || '<div class="qrow1 fhid">Nothing is hidden.</div>'}<div class="prkbtns"><button data-focus-switch="off">Turn focus off</button></div>`;
}
