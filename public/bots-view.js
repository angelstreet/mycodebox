// Bots tab (TASK-280, DEV plan §6.4, mockup bots.html): a grouped bot list with status dots and unread badges, the chat
// with thread chips, and the Settings panel (Settings, Memory, Skills, Tools). Hermes bots chat; Native and Linked rows
// show disabled until their backends are built. The pure builders are exported for tests; mountBots() owns the DOM.
// No login (owner request 2026-12-05): the browser sends its own Origin on writes, which the server checks (auth.js).
import { renderMd } from './md.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const GROUPS = [['hermes', 'Hermes'], ['native', 'Native'], ['linked', 'Linked']];
export const groupOf = (b) => (b.type === 'hermes' ? 'hermes' : b.type === 'native' ? 'native' : 'linked');
const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
export const modelLabel = (models, id) => (models || []).find((m) => m.id === id)?.label || id || '';
export const totalUnread = (bots) => (bots || []).reduce((n, b) => n + (b.disabled ? 0 : b.unread || 0), 0);

// Bots whose status moved to done/failed since the last poll (they get a toast unless the owner is looking at them).
export function newlyFinished(prev, next) {
  const was = new Map((prev || []).map((b) => [b.id, b]));
  return (next || []).filter((b) => (b.status === 'done' || b.status === 'failed') && was.get(b.id) && was.get(b.id).status === 'working');
}

export function listHtml(bots, sel, { creating = false, newOpen = false } = {}) {
  const rows = (g) => bots.filter((b) => groupOf(b) === g).map((b) => `<button class="bt-row${b.id === sel ? ' on' : ''}${b.disabled ? ' off' : ''}" data-bot="${esc(b.id)}"
      title="${esc(b.disabled ? b.reason : `${b.label}: ${b.status}${b.error ? ` (${b.error})` : ''}`)}" aria-label="${esc(`${b.label}, ${b.status}${b.unread ? `, ${b.unread} unread` : ''}`)}">
      <span class="dot ${esc(b.status)}"></span><span class="bt-name">${esc(b.label)}</span><span class="bt-proj">${esc(b.project || '—')}</span>${b.unread ? `<span class="bt-badge">${b.unread}</span>` : ''}</button>`).join('');
  const groups = GROUPS.map(([g, label]) => { const r = rows(g); return r || g === 'hermes' ? `<div class="bt-grp">${label}</div>${r || '<div class="bt-none">No Hermes bot yet.</div>'}` : ''; }).join('');
  const form = newOpen ? `<form class="bt-newform" data-new-form>
      <input name="label" maxlength="60" placeholder="Bot name" required ${creating ? 'disabled' : ''}>
      <input name="project" maxlength="60" placeholder="Project (optional)" ${creating ? 'disabled' : ''}>
      <div class="bt-newbtns"><button type="button" class="bt-ghost" data-new-cancel ${creating ? 'disabled' : ''}>Cancel</button><button class="bt-btn" ${creating ? 'disabled' : ''}>${creating ? 'Creating…' : 'Create'}</button></div>
    </form>` : '<button class="bt-new" data-new>+ New Hermes bot</button>';
  return groups + form;
}

export function chatHeadHtml(b, models, { asCard = false } = {}) {
  if (!b) return '';
  // a bot opened from the session list is a card (TASK-280): bot icon, status dot, chips, a gear for the panel and a close
  if (asCard) return `<span class="bt-bi" aria-hidden="true">${BOT_SVG}</span><span class="dot ${esc(b.status)}"></span><b>${esc(b.label)}</b>
    ${b.type === 'hermes' ? '<span class="bt-chip h">Hermes</span>' : ''}${b.model ? `<span class="bt-chip">${esc(modelLabel(models, b.model))}</span>` : ''}${b.project ? `<span class="bt-chip">${esc(b.project)}</span>` : ''}
    <span class="grow"></span><button class="bt-ico" data-panel-toggle aria-label="Bot settings" title="Settings, memory, skills and tools">${GEAR_SVG}</button><button class="bt-ico" data-close aria-label="Close the bot card" title="Close">×</button>`;
  return `<button class="bt-back" data-back aria-label="Back to the bot list">‹</button><span class="dot ${esc(b.status)}"></span><b>${esc(b.label)}</b>
    ${b.type === 'hermes' ? '<span class="bt-chip h">Hermes</span>' : ''}${b.model ? `<span class="bt-chip">${esc(modelLabel(models, b.model))}</span>` : ''}${b.project ? `<span class="bt-chip">${esc(b.project)}</span>` : ''}
    <span class="grow"></span><button class="bt-ghost bt-panelbtn" data-panel-toggle aria-label="Bot settings">Settings</button>`;
}

export function threadsHtml(threads, cur) {
  return (threads || []).map((t) => `<button class="bt-th${t.id === cur ? ' on' : ''}" data-thread="${esc(t.id)}" title="${esc(t.title)}">${esc(t.title)}</button>`).join('')
    + `<button class="bt-th${cur ? '' : ' on'}" data-thread="">+ New thread</button>`;
}

export function messagesHtml(msgs, { working = false, label = 'Hermes' } = {}) {
  const out = (msgs || []).map((m) => {
    if (m.from === 'owner') return `<div class="bt-m me">${esc(m.text)}<div class="bt-meta">You · ${hhmm(m.at)}</div></div>`;
    if (m.from === 'system') return `<div class="bt-m err">${esc(m.text)}<div class="bt-meta">${hhmm(m.at)}</div></div>`;
    return `<div class="bt-m"><div class="mdbody">${renderMd(m.text)}</div><div class="bt-meta">${esc(label)} · ${hhmm(m.at)}${m.ms ? ` · ${Math.max(1, Math.round(m.ms / 1000))} s` : ''}</div></div>`;
  });
  if (working) out.push(`<div class="bt-m working">Working…<div class="bt-meta">${esc(label)}</div></div>`);
  if (!out.length) out.push('<div class="bt-empty">A new thread starts a new Hermes session. Write the first message below.</div>');
  return out.join('');
}

export function toolsHtml(toolsets, on) {
  const set = new Set(on || []);
  return `<p class="bt-note">Only these toolsets are passed to Hermes (<code>-t</code>). Hermes runs every tool action without asking, so a risky one (red) lets the bot act on the Hermes host.</p>`
    + (toolsets || []).map((t) => `<label class="bt-sw${t.risky ? ' risky' : ''}"><span>${esc(t.label)} <span class="bt-dim">${esc(t.id)}</span></span><input type="checkbox" data-tool="${esc(t.id)}" ${set.has(t.id) ? 'checked' : ''}></label>`).join('');
}

export function skillsHtml(skills) {
  if (!skills) return '<div class="bt-dim">loading…</div>';
  if (!skills.length) return '<div class="bt-dim">No skills in this profile.</div>';
  const by = new Map();
  for (const s of skills) { if (!by.has(s.category)) by.set(s.category, []); by.get(s.category).push(s.name); }
  return `<div class="bt-dim">${skills.length} skills in this bot's profile (installed and learned).</div>` + [...by].map(([c, n]) => `<div class="bt-skcat">${esc(c || 'other')}</div><div class="bt-sk">${n.map((x) => `<span class="bt-chip">${esc(x)}</span>`).join('')}</div>`).join('');
}

export function memoryHtml(mem) {
  if (!mem) return '<div class="bt-dim">loading…</div>';
  const block = (t, empty) => `<div class="bt-mem">${t ? esc(t).replace(/\n/g, '<br>') : `<span class="bt-dim">${empty}</span>`}</div>`;
  return `<div class="bt-f"><label>Memory (MEMORY.md)</label>${block(mem.memory, 'empty')}</div>
    <div class="bt-f"><label>About you (USER.md)</label>${block(mem.user, 'empty')}</div>
    <p class="bt-note">Read-only: the bot writes its own memory with the memory tool.</p>
    <button class="bt-danger" data-mem-clear>Clear memory</button>`;
}

export function settingsHtml(b, models, soul) {
  return `<form class="bt-settings" data-settings>
    <div class="bt-f"><label>Name</label><input name="label" maxlength="60" value="${esc(b.label)}"></div>
    <div class="bt-f"><label>Project</label><input name="project" maxlength="60" value="${esc(b.project || '')}" placeholder="none"></div>
    <div class="bt-f"><label>Model</label><select name="model">${(models || []).map((m) => `<option value="${esc(m.id)}" ${m.id === b.model ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select></div>
    <button class="bt-btn">Save</button></form>
    <form class="bt-settings" data-soul>
    <div class="bt-f"><label>Personality (SOUL.md)</label><textarea name="soul" rows="7" maxlength="20000" ${soul == null ? 'disabled placeholder="loading…"' : ''}>${esc(soul ?? '')}</textarea></div>
    <button class="bt-btn" ${soul == null ? 'disabled' : ''}>Save personality</button></form>
    <div class="bt-dim">Hermes profile <code>${esc(b.profile)}</code></div>
    <button class="bt-danger" data-delete>Delete bot</button>`;
}

const svg = (inner) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const BOT_SVG = svg('<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4"/><circle cx="12" cy="3.5" r="1"/><line x1="9" y1="14" x2="9" y2="14.01"/><line x1="15" y1="14" x2="15" y2="14.01"/><line x1="9" y1="17" x2="15" y2="17"/>');
const GEAR_SVG = svg('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>');

export const PANEL_TABS = [['settings', 'Settings'], ['memory', 'Memory'], ['skills', 'Skills'], ['tools', 'Tools']];

// ---------------------------------------------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------------------------------------------
// asCard (TASK-280): the bot opened from the session list, as a card over the board (parent = the board's main area):
// no bot list, the gear opens the panel, × closes. Without it: the old full-screen view (kept for the tests).
export function mountBots({ toast = () => {}, onClose = () => {}, onUnread = () => {}, onBots = () => {}, onSelect = () => {}, initialBot = null, asCard = false, parent = null, panel = false } = {}) {
  const root = document.createElement('div');
  root.className = asCard ? 'bots-view as-card' : 'bots-view';
  const SHELL = `<aside class="bt-side" data-side></aside>
    <section class="bt-chat"><div class="bt-ch" data-head></div><div class="bt-threads" data-threads></div><div class="bt-msgs" data-msgs></div>
      <form class="bt-in" data-send><textarea name="text" rows="1" maxlength="4000" placeholder="Message"></textarea><button class="bt-btn">Send</button></form></section>
    <aside class="bt-panel" data-panel><div class="bt-ptabs" data-ptabs></div><div class="bt-pb" data-pb></div></aside>`;
  root.innerHTML = SHELL;
  (parent || document.body).appendChild(root);
  const $ = (s) => root.querySelector(s);
  const v = { bots: [], models: [], toolsets: [], sel: initialBot, threads: [], thread: undefined, msgs: [], tab: 'settings', mem: null, skills: null, soul: undefined,
    creating: false, newOpen: false, panelOpen: !!panel, timer: null, sig: '', dead: false };

  async function api(path, { method = 'GET', body } = {}) {
    const r = await fetch(path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}), credentials: 'same-origin' });
    const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    if (!r.ok || j.ok === false) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status, code: j.code });
    return j;
  }

  const bot = () => v.bots.find((b) => b.id === v.sel) || null;
  const narrow = () => matchMedia('(max-width: 900px)').matches;

  function paintList() { if (asCard) return; $('[data-side]').innerHTML = '<div class="bt-tabs"><button class="bt-tab" data-close>Sessions</button><button class="bt-tab on">Bots</button></div>' + listHtml(v.bots, v.sel, { creating: v.creating, newOpen: v.newOpen }); }
  function paintChat() {
    const b = bot();
    root.classList.toggle('has-bot', !!b);
    $('[data-head]').innerHTML = b ? chatHeadHtml(b, v.models, { asCard }) : asCard ? '<span class="bt-dim">This bot is gone. Pick a bot in the session list.</span><span class="grow"></span><button class="bt-ico" data-close aria-label="Close the bot card">×</button>' : '<span class="bt-dim">Pick a bot, or create a Hermes bot.</span>';
    $('[data-threads]').innerHTML = b && !b.disabled ? threadsHtml(v.threads, v.thread) : '';
    const working = !!b && b.status === 'working' && (b.runningThread === v.thread || (!v.thread && !b.runningThread));
    const box = $('[data-msgs]');
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.innerHTML = !b ? '' : b.disabled ? `<div class="bt-empty">${esc(b.reason)}</div>` : messagesHtml(v.msgs, { working, label: 'Hermes' });
    if (atEnd) box.scrollTop = box.scrollHeight;
    const f = $('[data-send]');
    f.classList.toggle('hidden', !b || !!b.disabled);
    f.text.placeholder = b ? `Message ${b.label}` : 'Message';
    f.querySelector('button').disabled = !!b && b.status === 'working';
  }
  function paintPanel() {
    const b = bot();
    root.classList.toggle('panel-open', v.panelOpen);
    const panel = $('[data-panel]');
    panel.classList.toggle('hidden', !b || !!b.disabled);
    if (!b || b.disabled) return;
    $('[data-ptabs]').innerHTML = PANEL_TABS.map(([k, l]) => `<button class="bt-pt${v.tab === k ? ' on' : ''}" data-ptab="${k}">${l}</button>`).join('')
      + '<button class="bt-pt bt-pclose" data-panel-toggle aria-label="Close settings">×</button>';
    const pb = $('[data-pb]');
    if (pb.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) return;   // never repaint under the cursor
    pb.innerHTML = v.tab === 'settings' ? settingsHtml(b, v.models, v.soul) : v.tab === 'memory' ? memoryHtml(v.mem) : v.tab === 'skills' ? skillsHtml(v.skills) : toolsHtml(v.toolsets, b.toolsets);
  }
  const paint = () => { if (v.dead) return; paintList(); paintChat(); paintPanel(); };

  async function loadBots() {
    const j = await api('/api/bots');
    const prev = v.bots;
    v.bots = j.bots; v.models = j.models; v.toolsets = j.toolsets;
    onBots(v.bots);
    for (const b of newlyFinished(prev, v.bots)) if (b.id !== v.sel || document.hidden) toast(b.status === 'done' ? `${b.label} bot replied` : `${b.label} bot failed`, 4000);
    onUnread(totalUnread(v.bots));
    if (v.sel && !bot()) v.sel = null;
  }
  async function loadThreads() {
    const b = bot();
    if (!b || b.disabled) { v.threads = []; v.msgs = []; return; }
    v.threads = (await api(`/api/bots/${b.id}/threads`)).threads;
    if (v.thread && !v.threads.some((t) => t.id === v.thread)) v.thread = null;
    if (v.thread === undefined || (v.thread === null && v.autoPick)) v.thread = v.threads[0]?.id || null;
    v.autoPick = false;
    v.msgs = v.thread ? (await api(`/api/bots/${b.id}/thread?thread=${encodeURIComponent(v.thread)}`)).messages : [];
  }
  async function markSeen() {
    const b = bot();
    if (b && !b.disabled && (b.unread || b.status === 'failed') && !document.hidden) { const j = await api(`/api/bots/${b.id}/seen`, { method: 'POST', body: {} }); Object.assign(b, j.bot); onUnread(totalUnread(v.bots)); }
  }
  async function loadPanel(force = false) {
    const b = bot();
    if (!b || b.disabled) return;
    try {
      if (v.tab === 'memory' && (force || !v.mem)) { v.mem = null; paintPanel(); v.mem = await api(`/api/bots/${b.id}/memory`); }
      if (v.tab === 'skills' && (force || !v.skills)) { v.skills = null; paintPanel(); v.skills = (await api(`/api/bots/${b.id}/skills`)).skills; }
      if (v.tab === 'settings' && (force || v.soul === undefined)) { v.soul = null; paintPanel(); v.soul = (await api(`/api/bots/${b.id}/soul`)).soul; }
    } catch (e) { toast(e.message, 4000); if (v.tab === 'settings') v.soul = ''; }
    paintPanel();
  }
  async function refresh() {
    try { await loadBots(); await loadThreads(); await markSeen(); paint(); }
    catch (e) { toast(e.message, 3000); }
  }
  async function select(id, { panel: openPanel = false } = {}) {
    if (id === v.sel && v.bots.length) { if (openPanel) { v.panelOpen = true; paintPanel(); } return; }
    v.sel = id; v.thread = undefined; v.autoPick = true; v.mem = null; v.skills = null; v.soul = undefined; v.panelOpen = !!openPanel;
    onSelect(id);
    history.replaceState(null, '', `/?bots=1${id ? `&bot=${encodeURIComponent(id)}` : ''}`);
    paint(); await refresh(); loadPanel();
  }

  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    const b = bot();
    if (t.dataset.bot !== undefined) return select(t.dataset.bot);
    if ('close' in t.dataset) return handle.close();
    if ('back' in t.dataset && asCard) return handle.close();
    if ('back' in t.dataset) { v.sel = null; history.replaceState(null, '', '/?bots=1'); return paint(); }
    if ('new' in t.dataset) { v.newOpen = true; paintList(); return root.querySelector('[data-new-form] input')?.focus(); }
    if ('newCancel' in t.dataset) { v.newOpen = false; return paintList(); }
    if ('panelToggle' in t.dataset) { v.panelOpen = !v.panelOpen; return paintPanel(); }
    if (t.dataset.thread !== undefined) { v.thread = t.dataset.thread || null; v.autoPick = false; await refresh(); return root.querySelector('[data-send] textarea').focus(); }
    if (t.dataset.ptab) { v.tab = t.dataset.ptab; paintPanel(); return loadPanel(); }
    if ('memClear' in t.dataset && b) {
      if (!confirm(`Clear the memory of ${b.label}? It forgets what it saved (MEMORY.md and USER.md). This cannot be undone.`)) return;
      try { v.mem = await api(`/api/bots/${b.id}/memory/clear`, { method: 'POST', body: { confirm: b.id } }); toast('memory cleared', 2000); } catch (er) { toast(er.message, 4000); }
      return paintPanel();
    }
    if ('delete' in t.dataset && b) {
      if (!confirm(`Delete ${b.label}? Its Hermes profile (memory, skills, sessions) and its threads here are removed. This cannot be undone.`)) return;
      t.disabled = true;
      try { await api(`/api/bots/${b.id}`, { method: 'DELETE', body: { confirm: b.id } }); toast(`${b.label} deleted`, 2500); v.sel = null; history.replaceState(null, '', '/?bots=1'); await refresh(); }
      catch (er) { toast(er.message, 5000); t.disabled = false; }
    }
  });
  root.addEventListener('change', async (e) => {
    const c = e.target.closest('[data-tool]'); const b = bot(); if (!c || !b) return;
    const on = [...root.querySelectorAll('[data-tool]')].filter((x) => x.checked).map((x) => x.dataset.tool);
    if (!on.length) { c.checked = true; return toast('keep at least one toolset', 2500); }
    try { Object.assign(b, (await api(`/api/bots/${b.id}/settings`, { method: 'POST', body: { toolsets: on } })).bot); toast('tools saved: used from the next message', 2000); }
    catch (er) { toast(er.message, 4000); c.checked = !c.checked; }
  });
  root.addEventListener('submit', async (e) => {
    const f = e.target; const b = bot();
    e.preventDefault();
    if ('newForm' in f.dataset) {
      const label = f.label.value.trim(), project = f.project.value.trim();
      if (!label) return;
      v.creating = true; paintList();
      try { const j = await api('/api/bots', { method: 'POST', body: { label, ...(project ? { project } : {}) } }); v.creating = false; v.newOpen = false; toast(`${j.bot.label} created`, 2000); return select(j.bot.id); }
      catch (er) { v.creating = false; paintList(); return toast(er.message, 6000); }
    }
    if ('send' in f.dataset && b) {
      const text = f.text.value.trim(); if (!text) return;
      f.querySelector('button').disabled = true;
      try { const j = await api(`/api/bots/${b.id}/send`, { method: 'POST', body: { text, ...(v.thread ? { thread: v.thread } : {}) } }); f.text.value = ''; autosize(f.text); v.thread = j.thread; await refresh(); }
      catch (er) { toast(er.message, 4000); f.querySelector('button').disabled = false; }
      return;
    }
    if ('settings' in f.dataset && b) {
      try { Object.assign(b, (await api(`/api/bots/${b.id}/settings`, { method: 'POST', body: { label: f.label.value, project: f.project.value, model: f.model.value } })).bot); toast('saved', 1500); document.activeElement?.blur(); paint(); }
      catch (er) { toast(er.message, 4000); }
      return;
    }
    if ('soul' in f.dataset && b) {
      try { v.soul = (await api(`/api/bots/${b.id}/soul`, { method: 'PUT', body: { soul: f.soul.value } })).soul; toast('personality saved', 1500); document.activeElement?.blur(); paintPanel(); }
      catch (er) { toast(er.message, 4000); }
    }
  });
  const autosize = (ta) => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`; };
  root.addEventListener('input', (e) => { if (e.target.matches('[data-send] textarea')) autosize(e.target); });
  root.addEventListener('keydown', (e) => {
    if (e.target.matches('[data-send] textarea') && e.key === 'Enter' && !e.shiftKey && !narrow()) { e.preventDefault(); e.target.form.requestSubmit(); }
  });

  // poll: fast while a turn runs, slower otherwise
  const tick = async () => { if (v.dead) return; await refresh(); v.timer = setTimeout(tick, v.bots.some((b) => b.status === 'working') ? 2500 : 8000); };
  function stop() { clearTimeout(v.timer); }
  const onVis = () => { if (!document.hidden) refresh(); };
  document.addEventListener('visibilitychange', onVis);
  const handle = {
    el: root,
    close() { v.dead = true; stop(); document.removeEventListener('visibilitychange', onVis); root.remove(); if (/[?&]bots=1/.test(location.search)) history.replaceState(null, '', '/'); onClose(); },
    select,
    selected: () => v.sel,
  };
  (async () => {
    paint(); await tick(); loadPanel();
  })();
  return handle;
}
