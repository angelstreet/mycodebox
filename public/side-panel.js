// The right panel of a single card on a computer (owner 2026-11-30): the last reply's summary, every manager decision, the owner's
// prompts (click: the reader moves there), the session's files (click: the file panel, as in the reader) and its links.
// Its sections sit on an icon rail on the right edge, one shown at a time, like the bot panel (owner 2026-12-07); closed, only
// the rail is left. The chevron at the rail's foot shows the names. What is open is remembered in this browser.
import { icon } from './icons.js';
import { askSummary, askOptions } from '/manager-ask.js';
import { kindOf, fileUrl } from './media-links.js';
import { panelTarget, newerSameAs, promptBefore, shortPrompt, shortName, whenLabel, splitPath } from './side-panel-model.js';
import { esc } from './escape.js';
import { getOkJson } from './http.js';

const LS = 'ghosty.sidePanel';
const PANEL_MS = 8000, DECISIONS_MS = 30000, PAGE = 40;
const SECTIONS = [['sum', 'Summary', 'note'], ['q', 'Questions', 'help'], ['dec', 'Manager decisions', 'scale'], ['pr', 'My prompts', 'user'], ['fi', 'Files', 'file'], ['li', 'Links', 'link']];
const DEFAULT_TAB = 'q';   // the summary used to start folded (owner): open on the questions
const none = (t) => `<div class="sp-none">${t}</div>`;
const getJson = (url) => getOkJson(url);

// ctx: { main, target() -> the args of panelTarget, onJump(session, text, newerSame), openFile(session, path), label(session),
//        asks(session) -> its open questions for the owner, onAsk(session, ask) -> the reader moves to where it was asked }
export function mountSidePanel(ctx) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch { /* a fresh browser */ }
  const prefs = { open: saved.open !== false, tab: SECTIONS.some(([k]) => k === saved.tab) ? saved.tab : DEFAULT_TAB };
  let wide = false;
  const counts = {};
  const keep = () => { try { localStorage.setItem(LS, JSON.stringify(prefs)); } catch { /* private mode */ } };
  let session = null, data = null, reply = null, dec = null, other = null;
  let scope = 'one', auto = false, limit = PAGE, openRows = new Set(), at = 0, decAt = 0, seq = 0, decSeq = 0, pokeTimer = 0;

  const el = document.createElement('aside');
  el.id = 'sidePanel'; el.hidden = true; el.setAttribute('aria-label', 'Session panel');
  el.innerHTML = `<div class="sp-full"><div class="sp-head"><span class="sp-title"></span><b class="sp-count"></b><button type="button" class="sp-btn" data-act="close" title="Close the panel" aria-label="Close the panel">${icon('chevron-right', 15)}</button></div>
    <div class="sp-scroll">${SECTIONS.map(([k]) => `<section data-sec="${k}" hidden><div class="sp-body"></div></section>`).join('')}</div></div>
    <button type="button" class="sp-rshade" data-act="names" tabindex="-1" aria-hidden="true"></button>
    <nav class="sp-rail" aria-label="Session panel sections">${SECTIONS.map(([k, title, ico]) => `<button type="button" class="sp-ri" data-go="${k}" title="${title}" aria-label="${title}">${icon(ico, 17)}<span>${title}</span><small></small></button>`).join('')}<button type="button" class="sp-ri sp-rtog" data-act="names">${icon('chevron-left', 17)}<span>Collapse</span></button></nav>`;
  ctx.main.appendChild(el);
  const sec = (k) => el.querySelector(`section[data-sec="${k}"]`);
  // the rail and the header follow prefs.tab / prefs.open / wide
  function paintRail() {
    el.classList.toggle('rail-wide', wide);
    for (const [k, title] of SECTIONS) {
      const on = prefs.open && k === prefs.tab;
      sec(k).hidden = k !== prefs.tab;
      const b = el.querySelector(`.sp-rail [data-go="${k}"]`);
      b.classList.toggle('on', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      if (k === prefs.tab) el.querySelector('.sp-title').textContent = title;
    }
    el.querySelector('.sp-count').textContent = counts[prefs.tab] ?? '';
    const tog = el.querySelector('.sp-rtog');
    tog.title = wide ? 'Collapse' : 'Show names'; tog.setAttribute('aria-label', tog.title); tog.setAttribute('aria-expanded', String(wide));
    tog.querySelector('svg').style.transform = wide ? 'scaleX(-1)' : '';
  }
  // a section is rebuilt only when its html changed: a poll must not move the list under the pointer
  function paint(k, html, count) {
    const body = sec(k).querySelector('.sp-body');
    if (body._h !== html) { body._h = html; body.innerHTML = html; }
    counts[k] = count;
    if (k === prefs.tab) el.querySelector('.sp-count').textContent = count ?? '';
    const small = el.querySelector(`.sp-rail [data-go="${k}"] small`);
    if (small) small.textContent = typeof count === 'number' ? count : '';
  }

  function paintSummary() {
    const own = reply?.summary || [], lines = own.length ? own : data?.summary?.lines || [];
    const label = own.length ? 'last reply' : lines.length ? whenLabel(data.summary.at) : '';
    paint('sum', lines.length ? `<ul class="sp-sum">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : none(reply && data ? 'No summary yet.' : 'Loading…'), label);
  }
  // each open question of this session: the ones it asked in its own words (its reply) and the ones the manager filed in the
  // ledger. The session's own are there even when nothing was filed: the manager may be away (owner 2026-12-03).
  function paintQuestions() {
    const own = data?.questions?.items || [];
    const asks = session ? ctx.asks(session) : [];
    const group = (t) => `<div class="sp-group">${t}</div>`;
    const ownRows = own.map((q, i) => `<button type="button" class="sp-it sp-ask sp-own" data-q="${i}" title="Show the reply that asked it"><b>${esc(q.n)}</b> <span>${esc(q.what)}</span>${q.options?.length ? `<ul class="sp-opts">${q.options.map((o) => `<li${o.rec ? ' class="rec"' : ''}><i>${esc(o.n)}</i> ${esc(o.label)}</li>`).join('')}</ul>` : ''}</button>`).join('');
    const askRows = asks.map((q, i) => { const s = askSummary(q), opts = askOptions(q);
      return `<button type="button" class="sp-it sp-ask" data-i="${i}" title="Show where it was asked"><b>${esc(s.id)}</b> <span>${esc(s.what)}</span>${opts.length ? `<ul class="sp-opts">${opts.map((o) => `<li${o.rec ? ' class="rec"' : ''}><i>${esc(o.n)}</i> ${esc(o.label)}</li>`).join('')}</ul>` : ''}</button>`; }).join('');
    const html = [
      ownRows ? group('Asked by this session') + ownRows : '',
      askRows ? (ownRows ? group('From the manager') : '') + askRows : '',
    ].join('') || none('No open question.');
    paint('q', html, own.length + asks.length);
  }
  function paintLists() {
    if (!data) { for (const k of ['pr', 'fi', 'li']) paint(k, none('Loading…'), ''); return; }
    const empty = data.source ? null : none('No conversation file for this session.');
    paint('pr', empty || data.prompts.map((p, i) => `<button type="button" class="sp-it sp-prompt" data-i="${i}"><small>${esc(whenLabel(p.at))}</small><span>${esc(shortPrompt(p.text))}</span></button>`).join('') || none('No prompt of yours yet.'), data.prompts.length);
    // one line per file: its name and its tag; the folder and the full path are in the tooltip (owner 2026-12-04)
    paint('fi', empty || data.files.map((f, i) => { const { name } = splitPath(f.path); const tag = f.how === 'mentioned' ? '' : `<i class="sp-tag ${esc(f.how)}">${esc(f.how)}</i>`; return `<button type="button" class="sp-it sp-file" data-i="${i}" title="${esc(f.path)}"><span class="sp-name">${esc(shortName(name))}</span>${tag}</button>`; }).join('') || none('No file yet.'), data.files.length);
    paint('li', empty || data.links.map((l) => `<a class="sp-it sp-link" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${esc(l.url)}"><span>${esc(l.url.replace(/^https?:\/\//, ''))}</span></a>`).join('') || none('No link yet.'), data.links.length);
  }
  function decisionRow(d) {
    const x = openRows.has(d.id), jump = d.session === session && data && promptBefore(data.prompts, d.at) >= 0;
    return `<div class="sp-dec${x ? ' x' : ''}" role="button" tabindex="0" aria-expanded="${x}" data-id="${esc(d.id)}"><div class="sp-meta"><span>${esc(whenLabel(d.at))}</span><i class="sp-res ${esc(d.result)}">${esc(d.result)}</i><em>${esc(d.who)}</em></div>
      ${scope === 'all' ? `<div class="sp-who">${esc(d.session ? ctx.label(d.session) : 'no session')}</div>` : ''}${d.q ? `<div class="sp-q">${esc(d.q)}</div>` : ''}<div class="sp-a">${esc(d.a)}</div>
      ${x ? `<div class="sp-more">${d.why ? `<p><b>Why:</b> ${esc(d.why)}</p>` : ''}${d.undo ? `<p><b>To undo:</b> ${esc(d.undo)}</p>` : ''}${jump ? `<button type="button" class="sp-show" data-at="${esc(d.at)}">show in the conversation</button>` : ''}</div>` : ''}</div>`;
  }
  function paintDecisions() {
    const one = scope === 'one' ? dec : other, all = scope === 'all' ? dec : other;
    const tab = (k, text, v) => `<button type="button" class="sp-tab${scope === k ? ' on' : ''}" data-scope="${k}" aria-pressed="${scope === k}">${text}${v ? ` · ${v.total}` : ''}</button>`;
    const rows = !dec ? none('Loading…') : dec.items.length ? dec.items.map(decisionRow).join('') : none('No decision recorded.');
    const more = dec && dec.total > dec.items.length ? `<button type="button" class="sp-older">Show older (${dec.total - dec.items.length} more)</button>` : '';
    const routine = dec && (auto || dec.hidden) ? `<label class="sp-auto"><input type="checkbox" data-auto${auto ? ' checked' : ''}> show automatic${auto ? '' : ` (${dec.hidden} hidden)`}</label>` : '';
    paint('dec', `<div class="sp-tabs">${tab('one', 'This session', one)}${tab('all', 'All sessions', all)}</div>${routine}${rows}${more}`, dec ? dec.total : '');
  }

  async function load() {
    const s = session, mine = ++seq;
    at = Date.now();
    const [panel, rep] = await Promise.all([getJson(`/api/session-panel/${encodeURIComponent(s)}`).catch(() => null), getJson(`/api/reply/${encodeURIComponent(s)}`).catch(() => null)]);
    if (mine !== seq || s !== session) return;   // another card meanwhile
    const first = !data;
    if (panel) data = panel;
    if (rep) reply = rep;
    paintSummary(); paintQuestions(); paintLists();
    if (first && dec) paintDecisions();   // "show in the conversation" needs the prompts
  }
  async function loadDecisions() {
    const s = session, mine = ++decSeq;
    decAt = Date.now();
    const url = (which, n) => `/api/manager/session-decisions?limit=${n}${auto ? '&auto=1' : ''}${which === 'one' ? `&session=${encodeURIComponent(s)}` : ''}`;
    const [a, b] = await Promise.all([getJson(url(scope, limit)).catch(() => null), getJson(url(scope === 'one' ? 'all' : 'one', 1)).catch(() => null)]);
    if (mine !== decSeq || s !== session) return;
    if (a) dec = a;
    if (b) other = b;
    paintDecisions();
  }

  function layout(on) {
    el.hidden = !on;
    el.classList.toggle('closed', !prefs.open);
    paintRail();
    ctx.main.classList.toggle('sp-open', on && prefs.open);
    ctx.main.classList.toggle('sp-closed', on && !prefs.open);
  }
  // called whenever the cards on screen may have changed
  function sync() {
    const next = panelTarget(ctx.target());
    layout(!!next);
    if (next === session) return;
    session = next;
    data = reply = dec = other = null; limit = PAGE; scope = 'one'; openRows = new Set(); seq++; decSeq++;
    if (!session) return;
    paintSummary(); paintQuestions(); paintLists(); paintDecisions();
    el.querySelector('.sp-scroll').scrollTop = 0;
    load(); loadDecisions();
  }
  const setOpen = (open) => { prefs.open = open; keep(); layout(!!session); };

  el.addEventListener('change', (e) => { if (e.target.matches('[data-auto]')) { auto = e.target.checked; limit = PAGE; loadDecisions(); } });
  el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act], [data-go], .sp-tab, .sp-older, .sp-show, .sp-dec, .sp-prompt, .sp-file, .sp-ask');
    if (!t) return;
    if (t.dataset.act === 'close') { wide = false; setOpen(false); }
    else if (t.dataset.act === 'names') { wide = !wide; paintRail(); }
    else if (t.dataset.go) {
      const k = t.dataset.go, same = k === prefs.tab;
      prefs.tab = k; wide = false;
      setOpen(true);
      if (!same) el.querySelector('.sp-scroll').scrollTop = 0;
    } else if (t.classList.contains('sp-tab')) { scope = t.dataset.scope; dec = other = null; limit = PAGE; openRows = new Set(); paintDecisions(); loadDecisions(); }
    else if (t.classList.contains('sp-older')) { limit += PAGE * 2; loadDecisions(); }
    else if (t.classList.contains('sp-show')) {
      const i = promptBefore(data.prompts, t.dataset.at);
      if (i >= 0) ctx.onJump(session, data.prompts[i].text, newerSameAs(data.prompts, i));
    } else if (t.classList.contains('sp-dec')) {
      if (String(getSelection())) return;   // selecting text is not a click
      const id = t.dataset.id;
      openRows.has(id) ? openRows.delete(id) : openRows.add(id);
      paintDecisions();
    } else if (t.classList.contains('sp-prompt')) {
      const i = Number(t.dataset.i);
      ctx.onJump(session, data.prompts[i].text, newerSameAs(data.prompts, i));
    } else if (t.classList.contains('sp-own')) {
      ctx.onReply?.(session, Number(t.dataset.q));   // the session's own question: show the reply that asked it
    } else if (t.classList.contains('sp-ask')) {
      const q = ctx.asks(session)[Number(t.dataset.i)];
      if (q) ctx.onAsk(session, q);
    } else if (t.classList.contains('sp-file')) {
      const f = data.files[Number(t.dataset.i)];
      const url = kindOf(f.path) ? fileUrl(f.path, session) : '';   // a picture, page, PDF or video: a new tab, as its tile in the reader
      if (url) window.open(url, '_blank', 'noopener');
      else ctx.openFile(session, f.path);
    }
  });
  el.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('sp-dec')) { e.preventDefault(); e.target.click(); } });

  setInterval(() => {
    if (!session || document.hidden) return;
    if (Date.now() - at >= PANEL_MS) load();
    if (Date.now() - decAt >= DECISIONS_MS) loadDecisions();
  }, 2000);
  window.addEventListener('resize', sync);
  // the session file was just written: follow it, at most once a second
  const poke = (s) => { if (s !== session || pokeTimer) return; pokeTimer = setTimeout(() => { pokeTimer = 0; if (session === s) load(); }, 1000); };
  return { sync, poke, asksChanged: () => { if (session) paintQuestions(); } };
}
