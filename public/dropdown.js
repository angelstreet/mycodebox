// One dropdown for every list (owner 2026-12-03): a native <select> opens its popup up or down by the browser's whim, so the list
// could land over the top bar. A select marked data-dd stays in the page but is hidden; a button and a panel take its place, and the
// panel always opens downwards, under the field. The native select keeps the code that fills it (innerHTML) and reads it
// (.value, 'change') working unchanged, so a view only has to mark its selects.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The button needs a name of its own: the select's aria-label, or the text of the label that wraps it ("provider", "model"...).
const fieldName = (sel) => {
  const al = sel.getAttribute('aria-label');
  if (al) return al;
  const lab = sel.closest('label');
  if (lab) {
    const t = [...lab.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).filter(Boolean).join(' ');
    if (t) return t;
  }
  return sel.getAttribute('name') || '';
};

export function enhanceSelect(sel) {
  if (sel.__dd) return sel.__dd;
  const wrap = document.createElement('div');
  wrap.className = 'ddcombo';
  wrap.innerHTML = '<button type="button" class="ddb" aria-haspopup="listbox" aria-expanded="false"><span class="ddl"></span></button>'
    + '<div class="ddpanel hidden" role="listbox"></div>';
  const btn = wrap.querySelector('.ddb'), lab = wrap.querySelector('.ddl'), panel = wrap.querySelector('.ddpanel');
  const name = fieldName(sel);
  if (name) btn.setAttribute('aria-label', name);
  sel.classList.add('dd-native');
  sel.after(wrap);

  const sync = () => {
    const o = sel.options[sel.selectedIndex];
    lab.textContent = o ? o.textContent : '';
    btn.classList.toggle('sel', !!sel.value);
  };
  const close = () => { panel.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false'); };
  const draw = () => {
    panel.innerHTML = [...sel.options].map((o, i) => `<button type="button" class="ddrow${i === sel.selectedIndex ? ' on' : ''}"`
      + ` role="option" aria-selected="${i === sel.selectedIndex}" data-i="${i}">${esc(o.textContent)}</button>`).join('');
  };
  const open = () => {
    for (const p of document.querySelectorAll('.ddpanel:not(.hidden)')) if (p !== panel) p.classList.add('hidden');
    draw();
    panel.classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'true');
    panel.querySelector('.ddrow.on')?.scrollIntoView({ block: 'nearest' });
  };
  const rows = () => [...panel.querySelectorAll('.ddrow')];
  const move = (from, step) => {
    const rs = rows();
    if (!rs.length) return;
    const i = rs.indexOf(from);
    rs[Math.min(rs.length - 1, Math.max(0, i < 0 ? 0 : i + step))]?.focus();
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();   // the button can sit inside a <label>: the label's own activation must not fire the hidden select
    if (panel.classList.contains('hidden')) { open(); (panel.querySelector('.ddrow.on') || rows()[0])?.focus(); }
    else close();
  });
  panel.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('[data-i]');
    if (!b) return;
    sel.selectedIndex = Number(b.dataset.i);
    sync();
    close();
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    btn.focus();
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); btn.focus(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(e.target.closest('.ddrow'), 1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); move(e.target.closest('.ddrow'), -1); }
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (panel.classList.contains('hidden')) { open(); (panel.querySelector('.ddrow.on') || rows()[0])?.focus(); }
      else move(panel.querySelector('.ddrow.on'), e.key === 'ArrowDown' ? 1 : -1);
    }
  });
  sel.addEventListener('change', sync);
  // the page fills the options itself (innerHTML), so the label follows the select
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['selected'] });
  sync();
  sel.__dd = { sync, close };
  return sel.__dd;
}

let started = false;
export function startDropdowns(root = document) {
  const scan = (n) => {
    if (n.nodeType !== 1) return;
    if (n.matches?.('select[data-dd]')) enhanceSelect(n);
    n.querySelectorAll?.('select[data-dd]').forEach(enhanceSelect);
  };
  scan(root.documentElement || root);
  if (started) return;
  started = true;
  // a view redraws its filters (innerHTML), so a new select is enhanced as it arrives
  new MutationObserver((ms) => { for (const m of ms) m.addedNodes.forEach(scan); }).observe(root.documentElement || root, { childList: true, subtree: true });
  root.addEventListener('click', () => { root.querySelectorAll('.ddpanel:not(.hidden)').forEach((p) => p.classList.add('hidden')); });
}
