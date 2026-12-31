// Companion mode (/?companion=1 and the More menu, owner 2026-12-31): follow and steer every session from a phone, by tap or voice.
// Three lists (Needs you, Running, Done), one big Speak button, "Always listening" and Brainstorm. Server side: companion.js.
// The voice speaks content only (project, question, result), never the controls or how to answer (owner rule).
// The decisions (what a spoken line means, what is read, how text is sent) are pure and unit tested; openCompanion() does the DOM.
import { esc } from './escape.js';
import { icon } from './icons.js';
import { sendJson, readJson, getOkJson } from './http.js';
import { createSpeechIo } from './speech-io.js';

export const BRAIN_SILENCE_MS = 120000;
const SPEAK_VAD = { silenceMs: 1600, maxMs: 30000 };
const BRAIN_VAD = { silenceMs: 2500, maxMs: 90000 };
const TASK_VAD = { silenceMs: 20000, noSpeechMs: 20000, maxMs: 180000 };   // a task is dictated with pauses
const POLL_MS = 5000;

// ---------- pure ----------
const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const COMMANDS = [
  ['yes', /^(?:yes|yes send|yes send it|send|send it|confirm|yes confirm|ok send)$/],
  ['no', /^(?:no|no thanks|cancel|change|change it|never mind|nevermind|do not send|don't send)$/],
  ['next', /^(?:next|next one|skip|skip it)$/], ['later', /^(?:later|not now|keep it for later)$/],
  ['again', /^(?:again|repeat|say it again|read it again)$/], ['clear', /^(?:clear|clear it|got it)$/],
  ['back', /^(?:back|go back|close|close it)$/], ['open', /^(?:open|open it|show it|show me)$/],
  ['need', /^(?:needs? (?:you|me)|what needs me|questions)$/], ['run', /^(?:running|what is running|what's running)$/],
  ['done', /^(?:done|what is done|what's done|results)$/], ['brainstorm', /^(?:brainstorm|let's brainstorm)$/],
  ['stop', /^(?:stop|stop listening|goodbye)$/],
];
// Only an exact command phrase: anything else is an answer or a question for the session.
export const localCommand = (heard) => COMMANDS.find(([, re]) => re.test(norm(heard)))?.[0] || null;

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, first: 1, second: 2, third: 3 };
// The choice the words name exactly: its label, "option two", or yes/no for a label that starts with it.
export function matchChoice(options = [], heard) {
  const t = norm(heard).replace(/\b(?:please|thanks)\b/g, '').trim();
  if (!t) return null;
  const n = /^(?:option |number )?(\d|one|two|three|four|five|six|first|second|third)(?: one)?$/.exec(t);
  if (n) return options.find((o) => o.n === (NUMBERS[n[1]] || Number(n[1]))) || null;
  const exact = options.filter((o) => norm(o.label) === t);
  if (exact.length === 1) return exact[0];
  if (t === 'yes' || t === 'no') {
    const starts = options.filter((o) => norm(o.label).split(' ')[0] === t);
    if (starts.length === 1) return starts[0];
  }
  return null;
}

// What is read for a card. auto = it reads itself (a new question): the project first. Tapped or "again": the content only.
export function cardSpeech(row, { auto = false } = {}) {
  if (!row) return '';
  const body = [row.say, row.hint ?? row.more].filter(Boolean).map((s) => String(s).replace(/([^.?!…])$/, '$1.')).join(' ');
  return auto ? `${row.name}. ${body}` : body;
}

export function ageText(at, now = Date.now()) {
  const ms = now - (Number(at) || Date.parse(at) || now);
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}
export const silenceLabel = (ms) => { const s = Math.min(120, Math.max(0, Math.floor(ms / 1000))); return `Silence ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} of 2:00`; };

// Phones: the soft keyboard shrinks the page (resizes-content drops innerHeight; other browsers shrink
// visualViewport). A keyboard is far taller than the URL bar, and only a focused typing box raises one.
export const KEYBOARD_MIN = 120;
export const keyboardShown = ({ focused, base, height }) => !!focused && base - height > KEYBOARD_MIN;

// How words reach a session once they match no choice. kind: 'need' | 'run' | 'done'.
export function sendPlan(card, kind, status) {
  if (card?.closed || card?.note) return { refuse: card.note ? 'That is a note' : 'That session is closed' };
  if (card?.draft) return { refuse: 'There is a draft in that session' };
  // never free text into a prompt or menu on the terminal; `status` is the session's state right now
  if (card?.menu || status === 'waiting') return { refuse: kind === 'need' ? 'Pick a choice, or open the session' : 'It is asking something first' };
  return { body: { when: 'idle' } };
}

// The card's collapsible log: the newest lines of the session reader's text. more = the full session holds more than this.
export const LOG_LINES = 15, LOG_LINE_MAX = 300, LOG_CHARS = 6000;
export function logTail(text, partial = false) {
  const all = String(text || '').split('\n').filter((l) => l.trim() && !/^\s*```/.test(l));
  const lines = all.slice(-LOG_LINES);
  return {
    lines: lines.map((l) => (l.length > LOG_LINE_MAX ? `${l.slice(0, LOG_LINE_MAX)}…` : l)),
    more: !!partial || all.length > lines.length || lines.some((l) => l.length > LOG_LINE_MAX),
  };
}

export const askPrefix = (card) => (String(card?.id || '').startsWith('ask:') ? `About ${card.id.slice(4)}: ` : '');

// Swipe left (next, +1) or right (previous, -1) across several cards; vertical scroll or a short drag is no swipe.
export const SWIPE_MIN = 48;
export function swipeDir(dx, dy) {
  if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}
export function swipeTarget(list = [], currentId, dir) {
  if (!dir || list.length < 2) return null;
  const i = list.findIndex((r) => r.id === currentId);
  if (i < 0) return null;
  return list[(i + dir + list.length) % list.length].id;
}

// ---------- the page (browser only) ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (url, body) => { const r = await sendJson(url, body); const j = await readJson(r); return { ...j, _ok: r.ok }; };
const PREFS = 'companion';
const TABS = [['need', 'Needs you', 'bell'], ['run', 'Running', 'clock'], ['done', 'Done', 'check-circle']];

export function openCompanion({ onClose = () => {}, onOpenSession = null, storage = globalThis.localStorage } = {}) {
  if (document.getElementById('companionView')) return;
  if (!document.getElementById('companionCss')) {
    const l = document.createElement('link'); l.id = 'companionCss'; l.rel = 'stylesheet'; l.href = '/companion.css'; document.head.appendChild(l);
  }
  let prefs = { read: true, hands: false, theme: null };
  try { prefs = { ...prefs, ...JSON.parse(storage?.getItem(PREFS) || '{}') }; } catch { /* first visit */ }
  prefs.theme ||= globalThis.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  const savePrefs = () => { try { storage?.setItem(PREFS, JSON.stringify(prefs)); } catch { /* private window */ } };

  let data = null, tab = 'need', pick = null, open = null, draft = null, confirm = null, brain = null, task = null, more = false;
  let listening = false, speaking = 0, sending = false, alive = true, known = null, unread = null, offline = false, handsRunning = false, wakeLock = null;
  let log = null;   // the open log: { session, hash, tail, error }

  const root = document.createElement('div');
  root.id = 'companionView'; root.className = 'cm'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Companion mode');
  const btn = (id, ic, label, extra = '') => `<button type="button" class="cm-ico" id="${id}" aria-label="${label}" title="${label}"${extra}>${icon(ic, 22)}</button>`;
  root.innerHTML = `<div class="cm-app"><header class="cm-head"><h1>Companion mode</h1>${btn('cmHands', 'headphones', 'Always listening')}${btn('cmRead', 'volume', 'Read aloud')}${btn('cmTheme', 'sun', 'Light or dark')}${btn('cmClose', 'x', 'Back to the dashboard')}</header>
    <nav class="cm-tabs" role="tablist"></nav><main class="cm-main" id="cmMain" aria-live="polite"></main>
    <footer class="cm-foot">${btn('cmNew', 'plus', 'New task')}${btn('cmBrain', 'zap', 'Brainstorm')}<button type="button" class="cm-mic" id="cmMic">${icon('mic', 24)}<span>Speak</span></button>${btn('cmKey', 'keyboard', 'Type')}</footer>
    <div class="cm-snack" id="cmSnack" role="status"></div></div>`;
  document.body.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const io = createSpeechIo({ level: (lv) => $('#cmMic')?.style.setProperty('--level', String(Math.min(1, lv * 6))) });

  // the + / Speak / keyboard row steps out of the way while the soft keyboard is up (no room on a phone)
  let baseH = 0;
  const syncKeyboard = () => {
    const h = Math.round(Math.min(globalThis.innerHeight || 0, globalThis.visualViewport?.height || Infinity));
    if (!h) return;
    const shown = keyboardShown({ focused: !!$('#cmText:focus'), base: baseH, height: h });
    root.classList.toggle('kb', shown);
    if (!shown) baseH = h;
  };

  let snackTimer = null;
  const snack = (t) => { const s = $('#cmSnack'); s.textContent = t; s.classList.add('show'); clearTimeout(snackTimer); snackTimer = setTimeout(() => s.classList.remove('show'), 2600); };

  async function say(text) {
    if (!text || !alive) return;
    speaking++;
    io.cancelListening();   // never listen to our own voice
    try { await io.speak(text); } finally { speaking--; }
  }
  const read = (text) => { if (prefs.read || prefs.hands) say(text); };

  // ----- what is on screen -----
  const rows = (k) => data?.[k] || [];
  const needCard = () => rows('need').find((c) => c.id === pick) || rows('need')[0] || null;
  const openRow = () => (open ? rows(open.kind).find((r) => r.id === open.id) || open.row : null);
  // the session speech and text go to: the open card, else the big question
  const target = () => (open ? { card: openRow(), kind: open.kind } : tab === 'need' && needCard() ? { card: needCard(), kind: 'need' } : null);

  const who = (name, right, cls = '', acts = '') => `<div class="cm-who"><span>${esc(name)}</span><span class="cm-who-r">${acts}<span class="${cls}">${right}</span></span></div>`;
  const line = (r, attr, ic, cls, label) => `<button type="button" class="cm-row" ${attr}="${esc(r.id)}"><span class="${cls}" title="${label}">${icon(ic, 20)}</span><span class="cm-line"><strong>${esc(r.name)}</strong> <span>${esc(r.say)}</span></span></button>`;

  // shut until tapped; read here, the full session only for what does not fit
  const canLog = (r) => !!r?.session && !r.closed && !r.note;
  // small header icons: replay the card's audio, and open or close its log
  const replayBtn = () => `<button type="button" class="cm-mini" data-act="again" aria-label="Replay audio" title="Replay audio">${icon('rotate-ccw', 18)}</button>`;
  function logToggle(r) {
    if (!canLog(r)) return '';
    const on = log?.session === r.session;
    const label = on ? 'Hide log' : 'Show log';
    return `<button type="button" class="cm-mini" data-act="log" aria-expanded="${on}" aria-label="${label}" title="${label}">${icon(on ? 'chevron-down' : 'chevron-right', 18)}</button>`;
  }
  function logHtml(r) {
    if (!canLog(r) || log?.session !== r.session) return '';
    const t = log.tail;
    const body = t?.lines.length ? `<pre class="cm-log" tabindex="0">${esc(t.lines.join('\n'))}</pre>` : `<p class="cm-hint">${log.error ? 'Log unavailable' : t ? 'The log is empty' : 'Loading'}</p>`;
    return `${body}${t?.more && onOpenSession ? `<div class="cm-choices"><button type="button" data-act="session">${icon('external', 18)} More</button></div>` : ''}`;
  }
  // the More under an open log is the way to the session: no second button for it
  const logMore = (r) => log?.session === r.session && !!log.tail?.more;
  async function loadLog() {
    const me = log;
    if (!me || me.busy) return;
    me.busy = true;
    try {
      const d = await getOkJson(`/api/transcript/${encodeURIComponent(me.session)}?max=${LOG_CHARS}${me.hash ? `&since=${me.hash}` : ''}`, { cache: 'no-store' });
      if (!d.unchanged) { me.tail = logTail(d.text, d.partial); me.hash = d.hash; }
      me.error = false;
    } catch { me.error = true; }
    finally { me.busy = false; if (log === me) paint(); }
  }

  // favorites first, then the last used: only the top ones until More
  function projectHtml() {
    const all = data.projects || [], shown = more ? all : all.slice(0, data.topProjects || 10);
    const chips = shown.map((p, i) => `<button type="button" data-project="${esc(p)}">${i < (data.favProjects || 0) ? icon('star', 16) : ''}${esc(p)}</button>`).join('');
    return `<div class="cm-card">${who('New task', 'Project')}<div class="cm-projects">${chips}${all.length > shown.length ? `<button type="button" class="cm-more" data-act="more">More (${all.length - shown.length})</button>` : ''}</div><div class="cm-choices"><button type="button" data-act="cancel">Back</button></div></div>`;
  }

  // dictating a task: listening until Stop or 20 s of quiet, then the text is made
  function taskBusy(phase) {
    const listen = phase === 'listen';
    const anim = listen ? `<div class="cm-wave" aria-hidden="true">${'<i></i>'.repeat(5)}</div>` : '<div class="cm-spin" aria-hidden="true"></div>';
    return `<div class="cm-card">${who(`New task · ${task.project}`, '')}${anim}<p class="cm-busy" role="status">${listen ? 'Listening' : phase === 'start' ? 'Starting' : 'Processing'}</p><div class="cm-choices${listen ? ' two' : ''}">${listen ? '<button type="button" class="cm-primary" data-act="rec-stop">Stop</button>' : ''}${phase === 'start' ? '' : '<button type="button" data-act="cancel">Cancel</button>'}</div></div>`;
  }

  function mainHtml() {
    if (!data) return `<div class="cm-card"><p class="cm-say">${offline ? 'Server unreachable' : 'Loading'}</p></div>`;
    if (brain) return `<div class="cm-card">${who('Brainstorm', brain.phase)}<p class="cm-say">${esc(brain.last || 'Starting')}</p><p class="cm-hint cm-num" id="cmSilence">${silenceLabel(brain.quietSince ? Date.now() - brain.quietSince : 0)}</p><div class="cm-choices"><button type="button" class="cm-primary" data-act="brain-stop">Stop</button></div></div>`;
    if (task && !task.project) return projectHtml();
    if (task?.phase) return taskBusy(task.phase);
    if (draft) {
      const head = who(task ? `New task · ${task.project}` : draft.card.name, draft.typing ? 'Type' : 'Heard');
      return draft.typing
        ? `<div class="cm-card">${head}<textarea id="cmText" rows="4" aria-label="Your message">${esc(draft.text)}</textarea><div class="cm-choices two"><button type="button" class="cm-primary" data-act="send">Send</button><button type="button" data-act="cancel">Cancel</button></div></div>`
        : `<div class="cm-card">${head}<p class="cm-say">${esc(draft.text)}</p><div class="cm-choices two"><button type="button" class="cm-primary" data-act="send">Send</button><button type="button" data-act="change">Change</button></div></div>`;
    }
    if (task) return `<div class="cm-card">${who(`New task · ${task.project}`, '')}<p class="cm-say">Say or type the task.</p><div class="cm-choices two"><button type="button" class="cm-primary" data-act="rec">${icon('mic', 18)} Speak</button><button type="button" data-act="cancel">Back</button></div></div>`;
    if (open) {
      const r = openRow(), done = open.kind === 'done';
      return `<div class="cm-card">${who(r.name, done ? (r.failed ? 'Failed' : 'Done') : 'Running', done ? (r.failed ? 'need' : 'done') : 'run', replayBtn() + logToggle(r))}<p class="cm-say">${esc(r.say)}</p>${r.more ? `<p class="cm-hint">${esc(r.more)}</p>` : ''}${logHtml(r)}
        <div class="cm-choices two">${done ? '<button type="button" class="cm-primary" data-act="clear">Clear</button>' : '<button type="button" data-act="back">Back</button>'}</div>
        <div class="cm-choices two">${done ? '<button type="button" data-act="back">Back</button>' : ''}${onOpenSession && canLog(r) && !logMore(r) ? `<button type="button" data-act="session">${icon('external', 18)} Session</button>` : ''}</div></div>`;
    }
    if (tab !== 'need') {
      const [, , ic] = TABS.find((t) => t[0] === tab);
      return rows(tab).length ? `<div class="cm-list">${rows(tab).map((r) => line(r, 'data-open', r.failed ? 'alert' : ic, r.failed ? 'need' : tab, r.failed ? 'Failed' : tab === 'run' ? 'Running' : 'Done')).join('')}</div>`
        : `<div class="cm-card"><p class="cm-say">${tab === 'run' ? 'Nothing is running.' : 'Nothing new is done.'}</p></div>`;
    }
    const c = needCard();
    if (!c) {
      const later = rows('later');
      return `<div class="cm-card"><p class="cm-say">Nothing needs you.</p>${later.length ? `<p class="cm-hint">${later.length} kept for the screen</p>` : ''}</div>`
        + (later.length ? `<div class="cm-list">${later.map((r) => line(r, 'data-later', 'eye', 'need', 'Later')).join('')}</div>` : '');
    }
    const ask = confirm?.id === c.id ? confirm : null;
    const choices = ask
      ? `<p class="cm-hint">${esc(ask.label)}?</p><div class="cm-choices two"><button type="button" class="cm-primary" data-act="confirm">Confirm</button><button type="button" data-act="cancel">Cancel</button></div>`
      : `${c.options.length ? `<div class="cm-choices${c.options.length === 2 && c.options.every((o) => o.label.length <= 16) ? ' two' : ''}">${c.options.map((o) => `<button type="button" data-choice="${o.n}" class="${o.recommended ? 'cm-primary' : ''}">${esc(o.label)}</button>`).join('')}</div>` : ''}
        <div class="cm-choices two">${c.link ? `<a class="cm-btn" href="${esc(c.link)}" target="_blank" rel="noopener">${icon('eye', 18)} Open</a>` : onOpenSession && (c.draft || c.menu) && !logMore(c) ? `<button type="button" data-act="session">${icon('external', 18)} Session</button>` : ''}<button type="button" data-act="later">Later</button></div>`;
    const others = rows('need').filter((x) => x.id !== c.id);
    return `<div class="cm-card">${who(c.name, esc(ageText(c.at)), '', replayBtn() + logToggle(c))}<p class="cm-say">${esc(c.say)}</p>${c.hint ? `<p class="cm-hint">${esc(c.hint)}</p>` : ''}${choices}${logHtml(c)}</div>`
      + (others.length ? `<div class="cm-list">${others.map((r) => line(r, 'data-pick', r.link ? 'eye' : 'bell', 'need', 'Needs you')).join('')}</div>` : '');
  }

  let lastMain = '', lastTabs = '';
  function paint() {
    if (!alive) return;
    root.dataset.theme = prefs.theme;
    const tabs = TABS.map(([k, label, ic]) => `<button type="button" class="cm-tab" role="tab" data-tab="${k}" aria-selected="${k === tab}"><b>${data ? rows(k).length : '·'}</b><span class="${k}">${icon(ic, 16)}${label}</span></button>`).join('');
    if (tabs !== lastTabs) $('.cm-tabs').innerHTML = lastTabs = tabs;
    const html = mainHtml();
    // while the owner types, the box is never redrawn under the keyboard
    if (html !== lastMain && !(draft?.typing && $('#cmText'))) {
      $('#cmMain').innerHTML = lastMain = html;
      const box = $('.cm-log');
      if (box) box.scrollTop = box.scrollHeight;   // newest line in view
    }
    const mic = $('#cmMic');
    mic.classList.toggle('on', !brain && (listening || prefs.hands));
    mic.querySelector('span').textContent = brain ? 'Speak' : task?.phase === 'listen' ? 'Stop' : listening && !prefs.hands ? 'Stop' : prefs.hands ? (speaking ? 'Reading' : 'Listening') : open ? 'Ask' : 'Speak';
    mic.disabled = !!brain || task?.phase === 'process' || task?.phase === 'start';
    $('#cmHands').setAttribute('aria-pressed', String(prefs.hands));
    $('#cmRead').setAttribute('aria-pressed', String(prefs.read));
  }

  async function refresh() {
    try {
      const d = await getOkJson('/api/companion', { cache: 'no-store' });
      if (!alive) return;
      data = d; offline = false;
    } catch { offline = true; if (!data) paint(); return; }
    if (confirm && !rows('need').some((c) => c.id === confirm.id)) confirm = null;
    const fresh = known ? rows('need').find((c) => !known.has(c.id)) : needCard();
    known = new Set([...(known || []), ...rows('need').map((c) => c.id)]);
    if (fresh) unread = fresh.id;
    // the big question stays put until it is answered or another one is picked or announced
    if (!rows('need').some((c) => c.id === pick)) pick = rows('need')[0]?.id || null;
    paint();
    loadLog();
    if (!listening) await announce();
  }

  // a new question reads itself, as soon as the owner is not in the middle of something
  async function announce() {
    if (!unread || open || draft || confirm || brain || task || sending || speaking || tab !== 'need') return;
    const c = rows('need').find((x) => x.id === unread);
    unread = null;
    if (!c) return;
    pick = c.id; paint();
    if (prefs.hands) await io.chime();
    read(cardSpeech(c, { auto: true }));
  }

  const readCurrent = () => { const t = target(); if (t?.card) say(cardSpeech(t.card)); else if (tab === 'need') say('Nothing needs you.'); };
  const reset = () => { if (task?.phase) { io.cancelListening(); listening = false; } open = null; draft = null; confirm = null; task = null; more = false; log = null; };

  // swipe left/right: the next/previous card of the same list (wrap around); a single card or a draft stays put
  function stepCard(dir) {
    if (!dir || !data || brain || task || draft) return;
    if (open) {
      const id = swipeTarget(rows(open.kind), open.id, dir);
      if (!id) return;
      open = { kind: open.kind, id, row: rows(open.kind).find((r) => r.id === id) }; log = null;
      paint(); $('#cmMain').scrollTop = 0; return read(cardSpeech(openRow()));
    }
    if (tab !== 'need' || confirm) return;
    const id = swipeTarget(rows('need'), needCard()?.id, dir);
    if (!id) return;
    pick = id; paint(); $('#cmMain').scrollTop = 0; read(cardSpeech(needCard()));
  }

  // ----- answering -----
  async function choose(card, n, confirmed = false) {
    if (sending) return;
    sending = true;
    try {
      const r = await post('/api/voice/answer', { id: card.id, option: n, ...(confirmed ? { confirm: true } : {}) });
      if (r.status === 'confirm') { confirm = { id: card.id, n, label: r.label }; paint(); read(`${r.label}?`); return; }
      confirm = null;
      if (r.status === 'sent') { snack(`Sent to ${card.name}`); pick = null; } else snack(r.say || r.error || 'Not sent');
    } catch (e) { snack(`Not sure it was sent: ${e.message}`); }
    finally { sending = false; if (!pick) unread = rows('need').find((c) => c.id !== card.id)?.id || null; refresh(); }
  }

  async function deliver(card, kind, text) {
    if (sending) return;
    sending = true;
    try {
      if (kind === 'need') {
        const r = await post('/api/voice/answer', { id: card.id, transcript: text });
        if (r.status === 'sent') { snack(`Sent to ${card.name}`); draft = null; pick = null; return; }
        if (r.status === 'confirm') { draft = null; confirm = { id: card.id, n: r.option, label: r.label }; read(`${r.label}?`); return; }
        if (r.status !== 'again' && r.status !== 'intent') { snack(r.say || r.error || 'Not sent'); return; }
      }
      // the screen may have changed while the owner spoke or typed: read it again just before typing into a session
      const now = await getOkJson('/api/companion', { cache: 'no-store' });
      const live = kind === 'need' ? (now.need || []).concat(now.later || []).find((x) => x.id === card.id) : card;
      if (!live) { snack('That one changed. Not sent'); draft = null; return; }
      const plan = sendPlan(live, kind, now.states?.[card.session]);
      if (plan.refuse) { snack(plan.refuse); return; }
      const r = await post(`/api/send/${encodeURIComponent(card.session)}`, { keys: askPrefix(card) + text, ...plan.body });
      if (!r._ok) { snack(r.error || 'Not sent'); return; }
      snack(r.queued ? `Queued for ${card.name}` : `Sent to ${card.name}`);
      draft = null; if (kind === 'need') pick = null;
    } catch (e) { snack(`Not sent: ${e.message}`); }
    finally { sending = false; paint(); refresh(); }
  }

  async function sendDraft() {
    if (!draft) return;
    const text = ($('#cmText')?.value ?? draft.text).trim();
    if (!text) return snack('Nothing to send');
    if (!task) return deliver(draft.card, draft.kind, text);
    if (sending) return;
    sending = true;
    const me = task; me.phase = 'start'; paint();
    try {
      const r = await post('/api/companion/task', { project: me.project, text });
      if (!r._ok) return snack(r.error || 'Not started');
      snack(`Started ${r.name}`); reset(); tab = 'run';
    } catch (e) { snack(`Not sure it started: ${e.message}`); }
    finally { me.phase = null; sending = false; paint(); refresh(); }
  }

  async function mark(kind, id) {
    const r = await post(`/api/companion/${kind}`, { id }).catch((e) => ({ error: e.message }));
    if (!r._ok) return snack(r.error || 'Not saved');
    if (kind === 'later') snack('Kept for the screen');
    pick = null; open = null; await refresh();
    if (prefs.hands && kind !== 'unlater') readCurrent();
  }

  // what speech is aimed at; words heard for another focus are dropped
  const focus = () => `${tab}|${open?.id || (tab === 'need' && needCard()?.id) || ''}|${task?.project || ''}|${confirm?.id || ''}`;

  // words heard for the card in focus
  async function onHeard(heard, aimed) {
    if (aimed !== focus()) return snack('The screen changed. Say it again');
    const cmd = prefs.hands ? localCommand(heard) : null;
    if (confirm && cmd === 'yes') { const c = rows('need').find((x) => x.id === confirm.id); return c && choose(c, confirm.n, true); }
    if (cmd === 'no' && (confirm || draft)) { confirm = null; draft = null; return paint(); }
    if (draft && cmd === 'yes') return sendDraft();
    if (cmd && cmd !== 'yes' && cmd !== 'no') return command(cmd);
    if (task) { if (!task.project) return; draft = { text: heard, typing: false }; paint(); return read(heard); }
    const t = target();
    if (!t?.card) return prefs.hands ? undefined : snack('Open a session first');
    if (prefs.hands && t.kind === 'need') {
      const o = matchChoice(t.card.options, heard);
      if (o) return choose(t.card, o.n);
    }
    draft = { card: t.card, kind: t.kind, text: heard, typing: false };
    paint();
    read(heard);
  }

  async function command(cmd) {
    const t = target();
    if (cmd === 'stop') return setHands(false);
    if (cmd === 'brainstorm') return startBrain();
    if (cmd === 'need' || cmd === 'run' || cmd === 'done') { reset(); tab = cmd; paint(); return say(rows(cmd).length ? rows(cmd).map((r) => `${r.name}. ${r.say}.`).join(' ') : 'Nothing.'); }
    if (cmd === 'again') return readCurrent();
    if (cmd === 'back') { reset(); paint(); return; }
    if (cmd === 'next') {
      const list = rows('need'), i = list.findIndex((c) => c.id === needCard()?.id);
      reset(); tab = 'need'; pick = list[(i + 1) % (list.length || 1)]?.id || null; paint(); return say(cardSpeech(needCard(), { auto: true }));
    }
    if (cmd === 'later' && t?.kind === 'need') return mark('later', t.card.id);
    if (cmd === 'clear' && t?.kind === 'done') return mark('clear', t.card.id);
    if (cmd === 'open' && t?.card?.link) { const w = globalThis.open(t.card.link, '_blank'); if (w) w.opener = null; else snack('Tap Open to see it'); }
  }

  // ----- microphone -----
  async function hear(vad) {
    listening = true; paint();
    try { return await io.listen(vad); } finally { listening = false; paint(); }
  }
  async function recordTask() {
    const me = task;
    if (!me?.project || me.phase) return;
    io.stopSpeaking(); draft = null; lastMain = ''; $('#cmText')?.remove();
    me.phase = 'listen'; listening = true; paint(); awake();
    const on = () => alive && task === me;
    try {
      const heard = await io.listen(TASK_VAD, { trim: true, onRecorded: () => { if (on()) { me.phase = 'process'; listening = false; paint(); } } });
      if (!on()) return;
      me.phase = null; listening = false;
      if (heard) { draft = { text: heard, typing: false }; paint(); read(heard); } else { paint(); snack('Heard nothing'); }
    } catch (e) { if (on()) { me.phase = null; listening = false; paint(); snack(`Microphone: ${e.message}`); } }
    finally {
      if (!task?.phase) { if (!prefs.hands && !brain) io.closeMic(); }
      awake();
    }
  }
  async function speakOnce() {
    if (listening) return io.finishListening();
    if (task?.project) return recordTask();
    io.stopSpeaking();
    const aimed = focus();
    try { const heard = await hear(SPEAK_VAD); if (!prefs.hands && !brain) io.closeMic(); if (heard) await onHeard(heard, aimed); else if (alive) snack('Heard nothing'); }
    catch (e) { snack(`Microphone: ${e.message}`); if (!prefs.hands && !brain) io.closeMic(); }
  }
  async function handsLoop() {
    if (handsRunning) return;
    handsRunning = true;
    while (alive && prefs.hands) {
      if (speaking || sending || brain || task?.phase || draft?.typing || document.visibilityState === 'hidden') { await sleep(300); continue; }
      await announce();
      if (speaking) continue;
      const aimed = focus();
      try { const heard = await hear(SPEAK_VAD); if (heard && alive && prefs.hands) await onHeard(heard, aimed); }
      catch (e) {
        snack(`Microphone: ${e.message}`);
        // no microphone at all turns it off; a network or transcription error is retried
        if (/NotAllowed|NotFound|NotReadable|Security/.test(e.name) || /needs https/.test(e.message)) setHands(false); else await sleep(3000);
      }
      await sleep(150);
    }
    handsRunning = false;
  }
  async function awake() {
    const want = alive && (prefs.hands || !!brain || task?.phase === 'listen');
    try {
      if (want && !wakeLock && navigator.wakeLock) {
        const got = await navigator.wakeLock.request('screen');
        if (!(alive && (prefs.hands || brain || task?.phase === 'listen'))) return void await got.release();
        wakeLock = got; got.addEventListener?.('release', () => { wakeLock = null; });
      }
      if (!want && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch { wakeLock = null; }
  }
  function setHands(on) {
    prefs.hands = on; savePrefs();
    if (!on) { io.cancelListening(); if (!brain) io.release(); }
    awake(); paint();
    if (on) handsLoop();
  }

  // ----- brainstorm -----
  async function startBrain() {
    reset(); io.cancelListening(); io.stopSpeaking();
    const me = brain = { turns: [], last: '', phase: 'Thinking', quietSince: 0 };
    awake(); paint();
    const on = () => alive && brain === me;
    const tick = setInterval(() => { const el = $('#cmSilence'); if (el && brain === me) el.textContent = silenceLabel(me.quietSince ? Date.now() - me.quietSince : 0); }, 1000);
    try {
      while (on()) {
        me.phase = 'Thinking'; me.quietSince = 0; paint();
        const r = await post('/api/companion/brainstorm', { turns: me.turns });
        if (!on()) break;
        if (!r._ok) { snack(r.error || 'The bot did not answer'); break; }
        me.turns.push({ who: 'bot', text: r.say }); me.last = r.say; me.phase = 'Speaking'; paint();
        await say(r.say);
        if (!on()) break;
        me.phase = 'Listening'; me.quietSince = Date.now(); paint();
        let heard = '';
        while (on() && !heard) {
          const left = BRAIN_SILENCE_MS - (Date.now() - me.quietSince);
          if (left <= 0) break;
          heard = await hear({ ...BRAIN_VAD, noSpeechMs: Math.min(15000, left) });
          if (heard && localCommand(heard) === 'stop') { heard = ''; break; }
        }
        if (!on() || !heard) break;
        me.turns.push({ who: 'you', text: heard }); me.last = heard;
      }
    } catch (e) { snack(`Brainstorm: ${e.message}`); }
    clearInterval(tick);
    if (brain === me) await endBrain();
  }
  async function endBrain() {
    const me = brain;
    if (!me) return;
    brain = null;
    io.cancelListening(); io.stopSpeaking(); if (!prefs.hands) io.release();
    awake(); paint();
    if (!me.turns.some((t) => t.who === 'you')) return;
    const r = await post('/api/companion/brainstorm/end', { turns: me.turns }).catch(() => null);
    if (r?.note?.length) { snack('Note kept in Done'); tab = 'done'; }
    refresh();
  }

  // ----- taps and swipes -----
  const mainEl = $('#cmMain');
  let sx = 0, sy = 0, swipeId = null, swipedAt = 0;
  mainEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('textarea,input,select')) return;
    sx = e.clientX; sy = e.clientY; swipeId = e.pointerId;
  });
  mainEl.addEventListener('pointercancel', () => { swipeId = null; });
  mainEl.addEventListener('pointerup', (e) => {
    if (swipeId !== e.pointerId) return;
    swipeId = null;
    const dir = swipeDir(e.clientX - sx, e.clientY - sy);
    if (!dir) return;
    swipedAt = performance.now();
    stepCard(dir);
  });
  root.addEventListener('click', (e) => {
    if (swipedAt && performance.now() - swipedAt < 500) { swipedAt = 0; e.preventDefault(); e.stopPropagation(); return; }
    const b = e.target.closest('button');
    if (!b || !root.contains(b)) return;
    const d = b.dataset;
    if (b.id === 'cmClose') return close();
    if (b.id === 'cmHands') return setHands(!prefs.hands);
    if (b.id === 'cmRead') { prefs.read = !prefs.read; savePrefs(); if (prefs.read) readCurrent(); else io.stopSpeaking(); return paint(); }
    if (b.id === 'cmTheme') { prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark'; savePrefs(); return paint(); }
    if (b.id === 'cmMic') { if (task?.phase === 'listen') return io.finishListening(); if (prefs.hands) return io.stopSpeaking(); return speakOnce(); }
    if (b.id === 'cmNew') { if (brain) return; reset(); task = {}; io.stopSpeaking(); paint(); $('#cmMain').scrollTop = 0; return; }
    if (b.id === 'cmBrain') { if (!brain) startBrain(); return; }
    if (b.id === 'cmKey') {
      if (brain) return;
      const t = draft ? { card: draft.card, kind: draft.kind } : target();
      if (!task?.project && !t?.card) return snack('Open a session first');
      io.stopSpeaking();
      draft = { card: t?.card, kind: t?.kind, text: draft?.text || '', typing: true }; lastMain = ''; $('#cmText')?.remove(); paint(); return $('#cmText')?.focus();
    }
    if (d.tab) { reset(); tab = d.tab; return paint(); }
    if (d.pick) { pick = d.pick; confirm = null; draft = null; paint(); $('#cmMain').scrollTop = 0; return read(cardSpeech(needCard())); }
    if (d.later) return mark('unlater', d.later).then(() => { pick = d.later; paint(); read(cardSpeech(needCard())); });
    if (d.open) { open = { kind: tab, id: d.open, row: rows(tab).find((r) => r.id === d.open) }; draft = null; paint(); return read(cardSpeech(openRow())); }
    if (d.choice) { const c = needCard(); return c && choose(c, Number(d.choice)); }
    if (d.project) { task = { project: d.project }; return recordTask(); }
    if (d.act === 'rec') return recordTask();
    if (d.act === 'rec-stop') return io.finishListening();
    if (d.act === 'log') { const s = (openRow() || needCard())?.session; log = log?.session === s ? null : { session: s }; paint(); return loadLog(); }
    if (d.act === 'more') { more = true; return paint(); }
    if (d.act === 'brain-stop') return endBrain();
    if (d.act === 'cancel') { if (draft) { draft = null; lastMain = ''; $('#cmText')?.remove(); } else if (confirm) confirm = null; else reset(); return paint(); }
    if (d.act === 'change') { draft.typing = true; paint(); return $('#cmText')?.focus(); }
    if (d.act === 'send') return sendDraft();
    if (d.act === 'back') { open = null; io.stopSpeaking(); return paint(); }
    if (d.act === 'again') { const t = target(); return t?.card && say(cardSpeech(t.card)); }
    if (d.act === 'clear') { io.stopSpeaking(); return mark('clear', open.id); }
    if (d.act === 'later') { io.stopSpeaking(); const c = needCard(); return c && mark('later', c.id); }
    if (d.act === 'confirm') { const c = needCard(); return c && confirm && choose(c, confirm.n, true); }
    if (d.act === 'session') { const s = (openRow() || needCard())?.session; if (s) { close(); onOpenSession(s); } }
  });

  const onVis = () => { if (document.visibilityState === 'visible') { awake(); refresh(); } };
  document.addEventListener('visibilitychange', onVis);
  globalThis.addEventListener('resize', syncKeyboard);
  globalThis.visualViewport?.addEventListener('resize', syncKeyboard);
  const timer = setInterval(() => { if (document.visibilityState !== 'hidden') refresh(); }, POLL_MS);
  function close() {
    if (!alive) return;
    if (brain) endBrain();
    alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVis);
    globalThis.removeEventListener('resize', syncKeyboard);
    globalThis.visualViewport?.removeEventListener('resize', syncKeyboard);
    io.release(); awake(); root.remove(); onClose();
  }

  paint();
  syncKeyboard();
  refresh().then(() => { if (prefs.hands) { awake(); handsLoop(); } });
}
