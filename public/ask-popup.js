// Answer popup (TASK-44 phase 11). One bottom-right popup for every session that needs the owner:
// the question, answer buttons (yes/no, numbered options, Reply...), the AI reviewer's pick pre-highlighted
// and Jev's probabilities. Sends go through the page's askSend() (same /api/send path, same
// confirm-on-forbidden second tap); each owner answer is logged through onAnswer() as an owner-vs-AI-vs-Jev record.
// The queue logic is pure and lives in ask-model.js.
// TTS audio chip: the [asks] stall body is read aloud (Q94=2 every surface). One chip per popup
// item; audio covers the question and (when the owner expanded it) the details block. Import
// placed at the top of the file (this comment) so the wiring below can pick the right spot.

import { icon } from './icons.js';
import { audioChipHtml, wireAudioChips } from './audio-chip.js';
import { askOptions, looseRecommendation, answerText, askSummary, answerTarget } from './manager-ask.js';
import { renderMd } from './md.js';
import { copyPromptButtonHtml } from './copy-prompt.js';
import { deriveButtons, lastQuestion, listQuestions, displayQuestion, reflowPane, parseManagerItems, extractRecommendation } from './buttons.js';
import { reconcileQueue, markAnswered, mapAiToButton, shouldHighlight, jevLine, whyModel, detailsText, multiFormModel, multiSendText, multiComplete, topicLabel, confirmText } from './ask-model.js';
import { offerItems, offerQuestion, offerText, OFFER_HEAD } from './suggestion-offer.js';
import { esc } from './escape.js';
import { storyOf, holdWhy } from './integration-view.js';

const MIN_KEY = 'ghosty.askPopup.minimized';
const WHY_KEY = 'ghosty.askPopup.whyOpen';
const DET_KEY = 'ghosty.askPopup.detailsOpen';
const stripNum = (label) => String(label).replace(/^\s*\d+\s*[.\-)\]:|·•]?\s*/, '');
const JEV_PLAIN = { continue: 'continue', take_recommended: 'take recommended', ask_owner: 'ask you' };
const truncText = (s, n) => { s = String(s); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
// Severity stripe on each mini-card. Maps the keys parseManagerItems() returns to short labels.
// 'owner' = needs the owner (red); 'money' = .env / credit / secrets / refund (orange);
// 'auto'  = mm-manager can do it itself, no owner action (green); 'fyi' = everything else (blue).
const SEV_LABEL = { owner: 'you', money: 'money', auto: 'auto', fyi: 'fyi' };

export function mountAskPopup({ state, openCard, prefillDock, askSend, confirmThen, onAnswer, openLane, decideLane, onShow }) {
  const el = document.getElementById('askPopup');
  const pill = document.getElementById('askPopupPill');
  const body = el?.querySelector('.ap-body');
  if (!el || !pill || !body) return null;
  // The popup came on screen (not the tucked-away pill): the page can clear what it would cover, e.g. the phone's Sessions drawer.
  let wasShown = false;
  const syncShown = () => {
    const now = !el.classList.contains('hidden');
    if (now && !wasShown && onShow) { try { onShow(); } catch {} }
    wasShown = now;
  };
  // The reader's copy + audio row steps left of the pill: CSS needs its real width (it grows with the count),
  // and 0 while the pill is hidden (owner 2026-12-05: with the side panel open the pill sat over the two buttons).
  const syncPillWidth = () => {
    const w = pill.classList.contains('hidden') ? 0 : Math.round(pill.getBoundingClientRect().width);
    document.documentElement.style.setProperty('--ask-pill-w', `${w}px`);
  };
  syncPillWidth();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => syncPillWidth()).observe(pill);

  let q = { items: [], answered: new Map() };   // the queue (ask-model.js)
  let curKey = null;                            // which item is showing
  let minimised = false;
  const DISMISS_KEY = 'ghosty.askPopup.dismissed';
  const dismissed = new Set();                  // item keys (session + stop) the owner dismissed: not shown again until the stop changes or the session is opened from the strip
  let whyOpen = false;                          // expandable AI/Jev "Why" section, collapsed by default
  const detScroll = { key: null, top: null, atBottom: true, seen: false };   // where the owner scrolled the Details log to
  let expanded = false;                         // the bigger popup (more of the log)
  let detOpen = false;                          // "Details" (tail of the closing text), collapsed by default, remembered like Why
  const freeDraft = new Map();                  // item.key -> text typed in a manager question's own-answer box
  const picks = new Map();                      // item.key -> { questionN: optionN } (the multi-question form, owner's taps)
  const fqOpen = new Set();                     // `${item.key}|${questionN}`: question whose full option texts are expanded
  const exOpen = new Set();                     // option descriptions expanded: `${item.key}|${button id}`
  let renderedKey = '';                         // content signature: re-render only when it changes (keeps a armed confirm alive)
  let ctx = null;                               // the showing item's derived view: { item, kind, buttons, aiId, aiConf, jev }
  const known = new Set();                      // stop ids already shown: only a new one slides in
  const replying = new Map();                   // name -> ctx of a Reply... tap, logged when the dock send happens
  const ownSend = new Map();                    // name -> ts of a send the popup made itself
  try { minimised = sessionStorage.getItem(MIN_KEY) === '1'; } catch {}
  try { whyOpen = sessionStorage.getItem(WHY_KEY) === '1'; } catch {}
  try { expanded = sessionStorage.getItem('ghosty.askPopup.big') === '1'; } catch {}
  try { detOpen = sessionStorage.getItem(DET_KEY) === '1'; } catch {}
  try { for (const k of JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')) dismissed.add(k); } catch {}   // survives a refresh (per device)
  const saveDismissed = () => { try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...dismissed].slice(-200))); } catch {} };

  // Keep the popup above the send dock: --ask-bottom = the dock's real top edge measured from the viewport bottom.
  const dockEl = document.getElementById('dock');
  const syncDock = () => {
    const top = dockEl ? dockEl.getBoundingClientRect().top : window.innerHeight;
    document.documentElement.style.setProperty('--ask-bottom', `${Math.max(0, Math.round(window.innerHeight - top))}px`);
  };
  syncDock();
  window.addEventListener('resize', syncDock);
  if (dockEl && typeof ResizeObserver !== 'undefined') new ResizeObserver(syncDock).observe(dockEl);

  const setMin = (on) => {
    minimised = !!on;
    try { sessionStorage.setItem(MIN_KEY, on ? '1' : '0'); } catch {}
    render(true);
  };
  const setExpanded = (on) => {
    expanded = !!on;
    if (expanded) { detOpen = true; try { sessionStorage.setItem(DET_KEY, '1'); } catch {} }   // bigger = read the log
    try { sessionStorage.setItem('ghosty.askPopup.big', expanded ? '1' : '0'); } catch {}
    render(true);
  };
  const setWhy = (on) => {
    whyOpen = !!on;
    try { sessionStorage.setItem(WHY_KEY, on ? '1' : '0'); } catch {}
    render(true);
  };
  const setDet = (on) => {
    detOpen = !!on;
    try { sessionStorage.setItem(DET_KEY, on ? '1' : '0'); } catch {}
    render(true);
  };
  const cur = () => q.items.find((i) => i.key === curKey) || q.items[0] || null;
  const move = (d) => {
    if (q.items.length < 2) return;
    const i = Math.max(0, q.items.findIndex((x) => x.key === curKey));
    curKey = q.items[(i + d + q.items.length) % q.items.length].key;
    render();
  };

  function view(item) {
    const st = state.status[item.name];
    if (!st) return null;
    const owed = st.suggestions?.state === 'open' || st.suggestions?.state === 'parked';   // open suggestions: no AI pick, the answer is the owner's own
    const d = deriveButtons({ state: st.state, stall: st.stall, triage: owed || st.ownerAsk ? null : st.triage, suggestions: st.suggestions, ownerAsk: st.ownerAsk });
    const ai = owed || st.ownerAsk ? null : st.triage?.ai || null;   // an AI pick answers the technical line, not these choices
    let aiId = ai?.proposed_reply ? mapAiToButton(d.buttons, d.kind, ai.proposed_reply) : null;
    const btns = d.buttons.map((b) => (b.id === aiId && ai?.forbidden ? { ...b, confirm: true } : b));   // a forbidden AI pick needs the second tap
    if (!btns.some((b) => b.reply)) btns.push({ id: 'reply', label: '\u270e reply\u2026', reply: true });   // a live menu has no Reply button of its own
    const sugId = aiId;   // the AI's pick, kept even when it may not be highlighted (a sensitive topic): it still gets an orange border + its confidence
    const marked = btns.map((b) => ({ ...b, hl: !!aiId && b.id === aiId && shouldHighlight(b, st.triage), sug: !!sugId && b.id === sugId }));
    if (!marked.some((b) => b.hl)) aiId = null;
    // Several decisions in one stop: when the closing text has ≥ 2 numbered decision lines, render
    // each of them in the question area (max 3) and prefix the sent button text with the last
    // question's number so Claude knows which one the owner answered.
    const closingText = st.stall?.closing || st.stall?.excerpt || st.stall?.question || '';
    const form = multiFormModel(st.stall, st.triage);   // >= 2 numbered questions with parsed options: one chip row per question
    const plain = st.ownerAsk || '';   // the stop in plain words (plain-ask.js): it is the question; the technical text stays under Details
    const decisions = form || plain ? [] : listQuestions(closingText);
    let btnsView = marked;
    let questionsView = null;
    let lastDecisionN = null;
    if (decisions.length >= 2) {
      lastDecisionN = decisions.length;
      questionsView = decisions;
      btnsView = marked.map((b) => (b.text ? { ...b, text: `${lastDecisionN}: ${b.text}` } : b));
    }
    // stall.question can be only "OK?" (the server keeps the last sentence): when it is short, take its context from the closing text.
    let dq = st.stall?.question ? displayQuestion(reflowPane(st.stall.question)) : '';
    if (dq.length < 60 && closingText) { const alt = displayQuestion(reflowPane(closingText)); if (alt.length > dq.length) dq = alt; }
    const baseQ = ((st.state === 'waiting' ? st.waitReason : null) || dq || 'waiting for your answer').slice(0, 2000);   // the question area scrolls; never cut it mid-line
    // Manager-style structured digest: one card per Q-letter ("Q144.a OpenRouter credit ... Q144.b ...").
    // Empty when the closing text doesn't carry the enumeration; the popup then falls back to the
    // raw `<pre>` block. The "Recommends: N — ..." line is lifted out as the TL;DR card.
    const closing = String(st.stall?.closing || st.stall?.excerpt || st.stall?.question || '');
    const items = form || questionsView || plain ? [] : parseManagerItems(closing);
    const recommendation = form || questionsView || plain ? null : extractRecommendation(closing);
    // A session that offers improvement suggestions shows the numbered items with the ask (owner 2026-12-04): the bare ask
    // ("improvement suggestions above") pointed at text the owner had to scroll up to find.
    const offer = offerItems(st);
    const question = plain ? plain.split('\n').join('\n\n') : (form || questionsView || items.length) ? '' : offerQuestion(st, baseQ);
    // The Details pane is the tail of the stop's closing text. Reflow it (pane-wrapped at 25-60 cols
    // and indented) before display so it fills the popup width instead of a narrow column.
    const details = [st.lastTurn?.line, reflowPane(detailsText(st.stall, expanded ? 6000 : 1800))].filter(Boolean).join('\n');   // the metered STATUS line leads the details
    return { item, kind: form ? 'multi' : d.kind, form, suggestion: form ? null : d.suggestion, buttons: form ? btnsView.filter((b) => b.reply) : btnsView, aiId, sugConf: sugId ? Number(ai?.confidence) : null, aiConf: aiId ? Number(ai.confidence) : null, jev: st.stall?.jev || null, details, items, question, offer, plain: !!plain, questions: questionsView, decisionCount: decisions.length, prio: st.priority || item.priority || 'P2', why: whyModel(st), forbidden: (typeof st.stall?.forbidden === 'string' && st.stall.forbidden) || (typeof ai?.forbidden === 'string' && ai.forbidden) || '', recommendation };
  }

  function metaText(v) {
    const jp = v.jev?.probabilities || {};
    const jl = (v.jev?.choice && Number.isFinite(jp[v.jev.choice]) && jp[v.jev.choice] > 0)
      ? `Jev: ${JEV_PLAIN[v.jev.choice] || v.jev.choice} ${Math.round(jp[v.jev.choice] * 100)}%`   // footer stays one short line; the Why section lists all three
      : jevLine(v.jev);
    const by = v.why?.ai?.source === 'MiniMax, free fallback' ? ' (MiniMax)' : '';
    const a = v.aiId ? `AI ★ ${Math.round((v.aiConf || 0) * 100)}%${by}` : v.why?.ai?.present ? `AI suggestion${by}` : v.why?.ai?.missing && /^failed/.test(v.why.ai.missing) ? 'AI failed' : 'AI suggestions';
    return jl ? `${a}  ·  ${jl}` : a;
  }

  function whyHtml(v) {
    const w = v.why || { ai: { present: false }, jev: { present: false } };
    const ai = w.ai;
    const jev = w.jev;
    let aiRow;
    if (ai.present) {
      const conf = ai.conf != null ? `${Math.round(ai.conf * 100)}%` : '–';
      aiRow = `<div class="ap-why-row"><span class="ap-why-name">AI</span><span class="ap-why-pick">${esc(ai.label)}</span><span class="ap-why-conf">${esc(conf)}</span>${ai.source ? `<span class="ap-why-conf">by ${esc(ai.source)}</span>` : ''}</div>`;
    } else {
      aiRow = `<div class="ap-why-row"><span class="ap-why-name">AI</span><span class="ap-why-missing">${esc(ai.missing || 'not run yet')}</span></div>`;
    }
    const aiReason = (ai.present && ai.reasoning)
      ? `<div class="ap-why-reason">${esc(truncText(ai.reasoning, 240))}</div>`
      : '';
    let jevRow;
    if (jev.present) {
      const probs = jev.probs || {};
      const main = jev.label || jev.choice || 'unknown';
      const mainKey = jev.choice;
      const mainPct = (mainKey && Number.isFinite(probs[mainKey])) ? `${Math.round(probs[mainKey] * 100)}%` : '–';
      const others = ['continue', 'take_recommended', 'ask_owner']
        .filter((k) => k !== mainKey && Number.isFinite(probs[k]) && probs[k] > 0)
        .map((k) => `${esc(JEV_PLAIN[k] || k)} ${Math.round(probs[k] * 100)}%`)
        .join('  ·  ');
      jevRow = `<div class="ap-why-row"><span class="ap-why-name">Jev</span><span class="ap-why-pick">${esc(main)}</span><span class="ap-why-conf">${esc(mainPct)}</span>${jev.source && jev.source !== 'Jev' ? `<span class="ap-why-conf">by ${esc(jev.source)}</span>` : ''}${others ? `<span class="ap-why-probs">${others}</span>` : ''}</div>`;
    } else {
      jevRow = `<div class="ap-why-row"><span class="ap-why-name">Jev</span><span class="ap-why-missing">${esc(jev.missing || 'not asked')}</span></div>`;
    }
    return `<div class="ap-why">${aiRow}${aiReason}${jevRow}</div>`;
  }

  // The multi-question form: per question a short label, a row of compact option chips (1 / 2 / 3 + short text, full
  // text as title and in the expandable list), the agent's recommended chip tagged "rec", the AI's pick starred.
  function formHtml(v) {
    const pk = picks.get(v.item.key) || {};
    const rows = v.form.questions.map((fq) => {
      const open = fqOpen.has(`${v.item.key}|${fq.n}`);
      const chips = fq.options.map((o) => {
        const sel = pk[fq.n] === o.n;
        const aiShow = o.ai && pk[fq.n] == null;   // the AI's green fill steps aside once the owner picked
        const cls = ['ap-b', 'ap-chip', sel || aiShow ? 'hl' : '', o.recommended ? 'isrec' : ''].filter(Boolean).join(' ');
        return `<button type="button" class="${cls}" data-q="${esc(fq.n)}" data-o="${esc(o.n)}" aria-pressed="${sel}" title="${esc(o.text)}"><span class="ap-ch"><span class="n">${esc(o.n)}</span>${o.recommended ? '<span class="ap-rec" title="agent recommends">rec</span>' : ''}${o.ai ? '<i class="star" title="AI pick">\u2605</i>' : ''}</span><span class="t">${esc(o.short)}</span></button>`;
      }).join('');
      const full = open ? `<div class="ap-fq-full">${fq.options.map((o) => `<div><b>${esc(o.n)}</b> ${esc(o.text)}${o.recommended ? ' <span class="ap-rec">agent recommends</span>' : ''}</div>`).join('')}</div>` : '';
      return `<div class="ap-fq"><button type="button" class="ap-fq-l" data-fq="${esc(fq.n)}" aria-expanded="${open}"><span class="ap-q-n">${esc(fq.n)}.</span><span class="ap-q-t">${esc(fq.label)}</span><span class="ap-toggle">${open ? '\u25be' : '\u25b8'}</span></button><div class="ap-chips">${chips}</div>${full}</div>`;
    }).join('');
    return `<div class="ap-form"><div class="ap-qs-note">${v.form.questions.length} questions \u2014 tap one answer for each (rec = agent recommends)</div>${rows}</div>`;
  }
  // "Send answers" sits in the button row under the scrolling form, so it is always visible.
  function sendBtnHtml(v) {
    const pk = picks.get(v.item.key) || {};
    const got = Object.keys(pk).filter((n) => v.form.questions.some((q) => q.n === n)).length;
    const total = v.form.questions.length;
    const label = got === total ? 'Send answers' : got ? `Send ${got} of ${total} answers` : `Send answers (0 of ${total})`;
    return `<button type="button" class="ap-b yn" data-act="msend"${got ? '' : ' disabled'}>${esc(label)}</button>`;
  }

  function btnHtml(b, label, n) {
    if (n) label = String(label).replace(new RegExp(`^${n} \u00b7 `), '');   // the button already shows its number
    const rec = b.rec ? '<span class="ap-rec">agent recommends</span>' : (b.sug && !b.hl ? `<span class="ap-rec">AI ${Math.round((ctx?.sugConf || 0) * 100)}%</span>` : '');
    const hasDesc = !!b.desc;
    const cls = ['ap-b', b.hl ? 'hl' : '', b.rec || (b.sug && !b.hl) ? 'isrec' : '', b.confirm ? 'cf' : '', b.muted ? 'muted' : '', b.id === 'yes' || b.id === 'no' ? 'yn' : b.reply ? 'rep' : 'op', hasDesc ? 'has-ex' : ''].filter(Boolean).join(' ');
    const star = b.hl ? '<i class="star">★</i>' : '';
    // The chevron is rendered INSIDE the option's own button area (small, right-aligned, stopPropagation
    // so a tap on the chevron doesn't fire the option's send). Only options with a description get it;
    // Yes / No / Reply… without a description keep their full width.
    let chev = '';
    if (hasDesc) {
      const open = exOpen.has(`${curKey}|${b.id}`);
      chev = `<span class="ap-ex" data-ex="${esc(b.id)}" role="button" tabindex="-1" aria-expanded="${open}" aria-label="What does this do?" title="What does this do?">${open ? '▾' : '▸'}</span>`;
    }
    const inner = n
      ? `<button class="${cls}" data-btn="${esc(b.id)}"><span class="n">${n}</span><span class="t">${esc(label)}${rec}</span>${star}${chev}</button>`
      : `<button class="${cls}" data-btn="${esc(b.id)}"><span class="t">${esc(label)}${rec}</span>${star}${chev}</button>`;
    return inner;   // the description is NOT inside the button column: descLineHtml() shows one full-width line under the row
  }

  // One consequence line under the buttons: the option the owner opened with its chevron, else the highlighted /
  // suggested one. Buttons stay label-only and the same height (owner 2026-12-04: a 7-line column under "No" was bad).
  function descLineHtml(opts) {
    const withDesc = opts.filter((b) => b.desc);
    if (!withDesc.length) return '';
    const b = withDesc.find((x) => exOpen.has(`${curKey}|${x.id}`)) || withDesc.find((x) => x.hl || x.sug);
    if (!b) return '';
    return `<div class="ap-desc" title="${esc(b.desc)}"><b>${esc(String(b.label).replace(/^\d+ \u00b7 /, ''))}:</b> ${esc(b.desc)}</div>`;
  }

  // A manager question (ledger ask): read-only card. The owner answers by telling the manager.
  function renderManagerAsk(item, r) {
    ctx = null;
    const a = item.ask;
    const idx = q.items.findIndex((i) => i.key === item.key);
    pill.querySelector('.ap-pill-n').textContent = String(q.items.length);
    pill.classList.toggle('hidden', !minimised);
    document.body.classList.toggle('has-ask-pill', minimised && !pill.classList.contains('hidden'));
    el.classList.toggle('hidden', minimised);
    el.classList.toggle('ap-big', expanded);
    syncShown();
    const mopts = askOptions(a), loose = looseRecommendation(a);
    // What the owner reads, in the order he asked for (2026-10-25): the id, the one-line what, why it is his,
    // the recommendation. The options below them are how he answers.
    const s = askSummary(a);
    const text = [a.question, s.what, s.decide ? `You decide: ${s.decide}` : '', s.why ? `Why you: ${s.why}` : '', s.nothing ? `If you do nothing: ${s.nothing}` : '', s.replied, mopts.length ? mopts.map((o) => `${o.n}. ${o.label}${o.rec ? ' (recommended)' : ''}`).join('\n') : '', loose ? `Recommends: ${loose}` : ''].filter(Boolean).join('\n');
    const sig = JSON.stringify(['ask', item.key, idx, q.items.length, expanded, text]);
    if (renderedKey === sig && body.firstChild) return;   // the 1 s tick must not wipe what the owner is typing
    body.innerHTML = `<div class="ap-head">
        <span class="ap-prio P2">manager</span>
        <button class="ap-name ap-from" data-act="ask-card" title="Open the chat where this was asked">${esc([s.from, a.id || 'question'].filter(Boolean).join(' \u00b7 '))}</button>
        ${q.items.length > 1 ? `<span class="ap-cnt">${idx + 1}/${q.items.length}</span>
        <button class="ap-nav" data-act="prev" aria-label="Previous">\u2039</button>
        <button class="ap-nav" data-act="next" aria-label="Next">\u203a</button>` : ''}
        ${expanded ? '' : `<button class="ap-x" data-act="min" aria-label="Hide">${icon('chevron-down', 16)}</button>`}
        <button class="ap-x" data-act="dismiss" aria-label="Dismiss">${icon('x', 16)}</button>
      </div>
      <div class="ap-q mdbody whole">${copyPromptButtonHtml({ text, label: 'Copy question' })}${renderMd(s.what || String(a.question || ''))}${s.decide ? `<div class="ap-tldr"><div class="ap-tldr-what">You decide: ${esc(s.decide)}</div></div>` : ''}${s.why ? `<div class="ap-tldr"><div class="ap-tldr-what">Why you: ${esc(s.why)}</div></div>` : ''}${s.nothing ? `<div class="ap-tldr"><div class="ap-tldr-what">If you do nothing: ${esc(s.nothing)}</div></div>` : ''}${s.replied ? `<div class="ap-tldr"><div class="ap-tldr-what">${esc(s.replied)}</div></div>` : ''}</div>
      ${mopts.length ? `<div class="ap-btns op">${mopts.map((o, i) => `<button type="button" class="ap-b op${o.rec ? ' hl isrec' : ''}" data-mopt="${i}"${o.why ? ` title="${esc(o.why)}"` : ''}><span class="n">${esc(o.n)}</span><span class="t">${esc(o.label)}</span>${o.rec ? '<i class="star">\u2605</i>' : ''}</button>`).join('')}</div>` : ''}
      ${loose ? `<div class="ap-tldr"><div class="ap-tldr-what">Recommends: ${esc(loose)}</div></div>` : ''}
      <div class="ap-free"><input type="text" class="ap-free-in" data-free placeholder="${mopts.length ? 'Something else\u2026' : 'Your answer\u2026'}" aria-label="Your own answer" autocomplete="off" value="${esc(freeDraft.get(item.key) || '')}"><button type="button" class="ap-b ap-free-go" data-act="free-send">Send</button></div>
      <div class="ap-meta">${mopts.length ? 'Tap an answer or type your own: it is sent to the manager' : 'Answer in: tell the manager'}</div>`;
    renderedKey = sig;
    if (!r.added.length) el.classList.remove('ap-anim');
  }

  // An integration request waiting for the owner's approval: what it is, why the AI did not pass it, approve or decline.
  function renderLane(item, r) {
    ctx = null;
    const n = item.lane;
    const idx = q.items.findIndex((i) => i.key === item.key);
    pill.querySelector('.ap-pill-n').textContent = String(q.items.length);
    pill.classList.toggle('hidden', !minimised);
    document.body.classList.toggle('has-ask-pill', minimised);
    el.classList.toggle('hidden', minimised);
    el.classList.toggle('ap-big', expanded);
    syncShown();
    const story = storyOf(n), why = holdWhy(n);
    const fresh = r.added.filter((it) => !known.has(it.id));
    for (const it of r.added) known.add(it.id);
    const sig = JSON.stringify(['lane', item.key, idx, q.items.length, expanded, story, why]);
    if (renderedKey === sig && body.firstChild) return;   // the 1 s tick must not disarm a button waiting for its second tap
    renderedKey = sig;
    body.innerHTML = `<div class="ap-head">
        <span class="ap-prio P2">integration</span>
        <button class="ap-name" data-act="lane-open" title="Open this request">${esc(n.branch)}</button>
        ${q.items.length > 1 ? `<span class="ap-cnt">${idx + 1}/${q.items.length}</span>
        <button class="ap-nav" data-act="prev" aria-label="Previous">\u2039</button>
        <button class="ap-nav" data-act="next" aria-label="Next">\u203a</button>` : ''}
        ${expanded ? '' : `<button class="ap-x" data-act="min" aria-label="Hide">${icon('chevron-down', 16)}</button>`}
        <button class="ap-x" data-act="dismiss" aria-label="Dismiss">${icon('x', 16)}</button>
      </div>
      <div class="ap-q">${esc(story)}</div>
      ${why ? `<div class="ap-tldr"><div class="ap-tldr-what">${esc(why)}</div></div>` : ''}
      <div class="ap-btns yesno"><button type="button" class="ap-b yn" data-act="lane-approve">Approve</button><button type="button" class="ap-b yn" data-act="lane-decline">Decline</button></div>`;
    if (fresh.length && !minimised) { el.classList.remove('ap-anim'); void el.offsetWidth; el.classList.add('ap-anim'); }
    else if (!r.added.length) el.classList.remove('ap-anim');
  }
  // The second tap decides, for the commit shown. A refused call (the branch moved on) leaves the item in the popup.
  function answerLane(btn, approve) {
    const item = cur(); if (!item?.lane) return;
    confirmThen(btn, true, async () => {
      for (const b of body.querySelectorAll('.ap-btns button')) b.disabled = true;
      if (await decideLane(item.lane, approve)) q = markAnswered(q, item.name);
      render(true); renderedKey = ''; render();
    }, approve ? 'Confirm approve?' : 'Confirm decline?');
  }

  // A tap on a manager question's option: type the answer to the manager session, then drop the question from the popup.
  function answerManagerAsk(btn) {
    const item = cur(); const a = item?.ask; if (!a) return;
    const opt = askOptions(a)[Number(btn.dataset.mopt)]; if (!opt) return;
    const target = answerTarget(a, state.status);
    if (!target) { btn.classList.add('muted'); btn.title = 'The manager session is not running'; return; }
    for (const b of body.querySelectorAll('[data-mopt]')) b.disabled = true;
    Promise.resolve(askSend(target, a.id, { text: answerText(a, opt) }, null)).then(() => { dismissed.add(item.key); saveDismissed(); curKey = null; render(true); });
  }

  // The owner's own words for a manager question: sent to the manager as the answer, then the question leaves the popup.
  function answerManagerFree() {
    const item = cur(); const a = item?.ask; if (!a) return;
    const input = body.querySelector('[data-free]');
    const txt = String(input?.value || '').trim();
    if (!txt) { input?.focus(); return; }
    const target = answerTarget(a, state.status);
    if (!target) { input.title = 'The manager session is not running'; return; }
    input.disabled = true;
    Promise.resolve(askSend(target, a.id, { text: `Owner answer to ${a.id || 'your question'}: ${txt}` }, null)).then(() => { freeDraft.delete(item.key); dismissed.add(item.key); saveDismissed(); curKey = null; render(true); });
  }

  function render(force) {
    const r = reconcileQueue(q, state.status || {}, state.sessions || [], Date.now(), state.ownerAsks || [], state.laneHolds || []);
    q = { items: r.items.filter((i) => !dismissed.has(i.key)), answered: r.answered };
    const hiddenN = r.items.length - q.items.length;   // still open but dismissed earlier: the strip counts them, so the pill must offer them back
    r.added = r.added.filter((i) => !dismissed.has(i.key));
    if (!q.items.length) {
      curKey = null; ctx = null; renderedKey = '';
      el.classList.add('hidden'); body.innerHTML = '';
      pill.querySelector('.ap-pill-n').textContent = String(hiddenN);
      pill.classList.toggle('hidden', !hiddenN);
      document.body.classList.toggle('has-ask-pill', hiddenN > 0);
      syncShown();
      return;
    }
    if (!q.items.some((i) => i.key === curKey)) {
      // the shown item left: stay on the same slot when possible
      curKey = q.items[0].key;
    }
    const item = cur();
    if (item.ask) return renderManagerAsk(item, r);
    if (item.lane) return renderLane(item, r);
    const v = view(item);
    if (!v) return;
    ctx = v;
    const idx = q.items.findIndex((i) => i.key === item.key);
    pill.querySelector('.ap-pill-n').textContent = String(q.items.length);
    pill.classList.toggle('hidden', !minimised);
    document.body.classList.toggle('has-ask-pill', minimised && !pill.classList.contains('hidden'));   // QF-15: lift the per-card jump arrows while the pill is on screen (QF-02 had the predicate inverted — class never set)
    const wasHidden = el.classList.contains('hidden');
    el.classList.toggle('hidden', minimised);
    el.classList.toggle('ap-big', expanded);
    syncShown();
    const sig = JSON.stringify([item.key, state.rename?.[item.name] || '', idx, q.items.length, v.question, v.questions, v.offer && v.offer.map((i) => [i.n, i.text]), v.prio, v.details, detOpen, expanded, [...exOpen].join(','), v.form && [JSON.stringify(picks.get(item.key) || {}), [...fqOpen].join(','), v.form.questions.map((fq) => [fq.n, fq.label, fq.aiPick, fq.options.map((o) => [o.n, o.short, o.recommended])])], v.suggestion, v.buttons.map((b) => [b.id, b.label, b.hl, b.sug, b.confirm, b.muted, b.rec, b.desc]), metaText(v), v.items && v.items.map((it) => [it.letter, it.severity, it.title, (it.body || '').slice(0, 80)]), v.recommendation && [v.recommendation.n, v.recommendation.text.slice(0, 120)], v.why && { ai: { present: v.why.ai.present, conf: v.why.ai.conf, reasoning: v.why.ai.reasoning, source: v.why.ai.source, missing: v.why.ai.missing }, jev: { present: v.why.jev.present, choice: v.why.jev.choice, probs: v.why.jev.probs, source: v.why.jev.source, missing: v.why.jev.missing } }]);
    if (sig !== renderedKey || force) {
      renderedKey = sig;
      const opts = v.buttons.filter((b) => !b.reply);
      const reply = v.buttons.find((b) => b.reply);
      let btns;
      if (v.form) btns = sendBtnHtml(v) + (reply ? btnHtml(reply, 'Other / Reply\u2026') : '');
      else if (v.kind === 'yesno') btns = opts.map((b) => btnHtml(b, b.label)).join('') + (reply ? btnHtml(reply, 'Other / Reply\u2026') : '');
      else btns = opts.map((b, i) => btnHtml(b, v.kind === 'menu' ? stripNum(b.label) : b.label, i + 1)).join('') + (reply ? btnHtml(reply, 'Other / Reply\u2026') : '');
      const qSource = v.questions ? v.questions.join('\n\n') : v.question;
      // The offer of improvement suggestions: the ask, then every suggestion with its number (owner 2026-12-04). The numbers are
      // written here, not left to the markdown list, so the owner sees which is 1, 2, 3 and can answer with them.
      const offerBlock = v.offer && v.offer.length
        ? `<div class="ap-q mdbody">${copyPromptButtonHtml({ text: offerText(v.offer), label: 'Copy suggestions' })}<div>${esc(OFFER_HEAD)}</div>${v.offer.map((i) => `<div class="ap-q-row"><span class="ap-q-n">${esc(i.n)}.</span><span class="ap-q-t">${esc(i.text)}</span></div>`).join('')}</div>`
        : '';
      const qBlock = v.form ? formHtml(v) : offerBlock || (v.questions
        ? `<div class="ap-qs mdbody">${copyPromptButtonHtml({ text: qSource, label: 'Copy questions' })}${v.questions.map((qq, i) => `<div class="ap-q-row"><span class="ap-q-n">${i + 1}.</span><span class="ap-q-t">${renderMd(qq)}</span></div>`).join('')}<div class="ap-qs-note">${v.questions.length} decisions — Reply… to answer all</div></div>`
        : `<div class="ap-q mdbody${v.plain ? ' plain' : ''}">${copyPromptButtonHtml({ text: qSource, label: 'Copy question' })}${renderMd(v.question)}</div>`);
      const topicBadge = v.buttons.some((b) => b.confirm) ? `<span class="ap-topic" title="Sensitive topic: nothing is suggested and every answer asks you to confirm">${esc(topicLabel(v.forbidden))}</span>` : '';
      const detBtn = v.details ? `<button type="button" class="ap-det" data-act="details" aria-expanded="${detOpen}">Details <span class="ap-toggle">${detOpen ? '▾' : '▸'}</span></button>` : '';
      const detBlock = (detBtn || topicBadge ? `<div class="ap-subrow">${detBtn}${topicBadge}</div>` : '') + (v.details && detOpen ? `<pre class="ap-det-t">${esc(v.details)}</pre>` : '');
      // Manager digest: one TL;DR card + one mini-card per Q-letter. When the popup doesn't carry
      // the manager enumeration we fall back to the legacy qBlock + raw `<pre>` behaviour above.
      // The TL;DR card replaces qBlock (the question area) for the manager path: that's why
      // view() blanks `v.question` when items are present.
      const itemsText = v.items && v.items.length ? v.items.map((it) => `${it.letter}. ${it.title}${it.body ? ' ' + it.body : ''}`).join('\n') : '';
      const tldrHtml = (v.items && v.items.length)
        ? `<div class="ap-tldr">
            <div class="ap-tldr-top">
              <span class="ap-tldr-label">${esc(v.recommendation ? `needs you · ${v.items.length} items · pick ${v.recommendation.n}` : `${v.items.length} items`)}</span>
              ${copyPromptButtonHtml({ text: itemsText, label: 'Copy items' })}
            </div>
            ${v.recommendation ? `<div class="ap-tldr-what">${esc(v.recommendation.text)}</div>` : ''}
          </div>`
        : '';
      const itemsHtml = (v.items && v.items.length)
        ? `<div class="ap-items">${v.items.map((it) => `<div class="ap-item ap-item-sev-${esc(it.severity)}">
            <div class="ap-item-head"><span class="ap-item-letter">${esc(it.letter)}</span><span class="ap-item-tag ap-tag-${esc(it.severity)}">${esc(SEV_LABEL[it.severity] || it.severity)}</span></div>
            <div class="ap-item-title">${esc(it.title)}</div>
            ${it.body ? `<div class="ap-item-body">${esc(it.body)}</div>` : ''}
          </div>`).join('')}</div>`
        : '';
      body.innerHTML = `<div class="ap-head">
          <span class="ap-prio ${esc(v.prio)}">${esc(v.prio)}</span>
          <button class="ap-name" data-act="card" title="Open ${esc(item.name)}">${esc(state.rename?.[item.name] || item.name)}</button>
          ${q.items.length > 1 ? `<span class="ap-cnt">${idx + 1}/${q.items.length}</span>
          <button class="ap-nav" data-act="prev" aria-label="Previous">‹</button>
          <button class="ap-nav" data-act="next" aria-label="Next">›</button>` : ''}
          <button class="ap-x" data-act="expand" aria-label="${expanded ? 'Smaller' : 'Bigger'}" title="${expanded ? 'Back to the small popup' : 'Bigger: read more of the log'}">${icon(expanded ? 'shrink' : 'expand', 16)}</button>
          ${expanded ? '' : `<button class="ap-x" data-act="min" aria-label="Hide" title="Hide (tap the red pill to bring it back)">${icon('chevron-down', 16)}</button>`}
          <button class="ap-x" data-act="dismiss" aria-label="Dismiss" title="Dismiss: I won't answer this one, don't show it again">${icon('x', 16)}</button>
        </div>
        ${tldrHtml}
        ${qBlock}
        ${itemsHtml}
        ${audioChipHtml({ text: `${state.rename?.[item.name] || item.name} asks: ${v.question}${v.suggestion ? `. Claude suggests: ${truncText(v.suggestion.text, 90)}.` : ''}${detOpen && v.details ? ` Details: ${truncText(v.details, 200)}.` : ''}`.replace(/\s+/g, ' ').trim(), label: 'Read this stall aloud' })}
        ${detBlock}
        <div class="ap-btns ${esc(v.kind)}">${btns}</div>
        ${v.form ? '' : descLineHtml(opts)}
        ${v.suggestion ? `<div class="ap-sug"><span class="ap-sug-t">Claude suggests: ${esc(truncText(v.suggestion.text, 90))}</span><button type="button" class="ap-use" data-act="sug" title="Send Claude's suggestion">use</button></div>` : ''}
        <button type="button" class="ap-meta" data-act="why" aria-expanded="${whyOpen ? 'true' : 'false'}" title="Why these buttons?">${esc(metaText(v))} <span class="ap-toggle">${whyOpen ? '▾' : '▸'}</span></button>
        ${whyOpen ? whyHtml(v) : ''}`;
    }
    { const dt = body.querySelector('.ap-det-t');
      if (dt) {
        const last = detScroll;
        // first time for this question: show the tail; afterwards stay where the owner is (a re-render never pushes down)
        if (last.key !== curKey || !last.seen) dt.scrollTop = dt.scrollHeight;
        else if (last.top != null && !last.atBottom) dt.scrollTop = last.top;
        else dt.scrollTop = dt.scrollHeight;
        detScroll.key = curKey; detScroll.seen = true;
        dt.onscroll = () => { detScroll.key = curKey; detScroll.top = dt.scrollTop; detScroll.atBottom = dt.scrollHeight - dt.scrollTop - dt.clientHeight < 24; };
      } }
    // slide in only for a stop id never shown before (and only when the popup is visible)
    const fresh = r.added.filter((it) => !known.has(it.id));
    for (const it of r.added) known.add(it.id);
    if (fresh.length && !minimised) {
      el.classList.remove('ap-anim'); void el.offsetWidth; el.classList.add('ap-anim');
    } else if (!wasHidden && !fresh.length) el.classList.remove('ap-anim');
    wireAudioChips(body);
  }

  function answer(b, extra) {
    const v = ctx; if (!v) return;
    const item = v.item;
    onAnswer({ name: item.name, id: item.id, kind: v.kind, button: b ? b.id : 'reply', text: extra?.text ?? (b && b.text) ?? null, aiButtonId: v.aiId, aiConfidence: v.aiConf, jev: v.jev });
  }
  function pick(b) {
    const v = ctx; if (!v || !b) return;
    if (b.reply) { replying.set(v.item.name, v); q = markAnswered(q, v.item.name); prefillDock(v.item.name, ''); render(); return; }
    const go = () => {
      answer(b);
      ownSend.set(v.item.name, Date.now());
      askSend(v.item.name, v.item.id, b.choose ? { choose: b.choose } : b.key != null ? { key: b.key } : { text: b.text }, b.id === v.aiId ? 'sent' : null);
      q = markAnswered(q, v.item.name);
      render();
    };
    const node = body.querySelector(b.id === 'sug' ? '[data-act="sug"]' : `[data-btn="${CSS.escape(b.id)}"]`);
    confirmThen(node, !!b.confirm, go, confirmText(ctx?.forbidden));
  }
  const btnById = (id) => ctx?.buttons.find((b) => b.id === id);
  // Send the form's picks as one line "1: 1, 2: 1, ...". An incomplete form (or a forbidden topic) needs the second tap.
  function sendForm(node) {
    const v = ctx; if (!v?.form) return;
    const pk = picks.get(v.item.key) || {};
    const text = multiSendText(pk, v.form);
    if (!text) return;
    const go = () => {
      onAnswer({ name: v.item.name, id: v.item.id, kind: 'multi', button: 'multi', text, multi: { ...pk }, multiAi: Object.keys(v.form.aiPicks).length ? v.form.aiPicks : null, aiButtonId: null, aiConfidence: null, jev: v.jev });
      ownSend.set(v.item.name, Date.now());
      askSend(v.item.name, v.item.id, { text }, Object.keys(v.form.aiPicks).length && JSON.stringify(v.form.aiPicks) === JSON.stringify(pk) ? 'sent' : null);
      picks.delete(v.item.key);
      q = markAnswered(q, v.item.name);
      render();
    };
    const partial = !multiComplete(pk, v.form);
    confirmThen(node, partial || !!st0(v)?.stall?.forbidden, go, partial ? `Confirm sending ${Object.keys(pk).length} of ${v.form.questions.length}?` : confirmText(v.forbidden));
  }
  const st0 = (v) => state.status[v.item.name];

  body.addEventListener('click', (e) => {
    // The description chevron lives inside the option button (data-ex is on a <span>, not a <button>);
    // check it first so a tap on the chevron doesn't fall through to the option's data-btn picker.
    const exT = e.target.closest('[data-ex]');
    if (exT) {
      e.stopPropagation();
      const k = `${curKey}|${exT.dataset.ex}`;
      const was = exOpen.has(k);
      for (const x of [...exOpen]) if (x.startsWith(`${curKey}|`)) exOpen.delete(x);   // one line at a time
      if (!was) exOpen.add(k);
      return render(true);
    }
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.mopt != null) return answerManagerAsk(t);
    if (t.dataset.act === 'free-send') return answerManagerFree();
    if (t.dataset.q) {   // a chip: one pick per question (tap again to clear)
      const k = curKey; const pk = { ...(picks.get(k) || {}) };
      if (pk[t.dataset.q] === t.dataset.o) delete pk[t.dataset.q]; else pk[t.dataset.q] = t.dataset.o;
      picks.set(k, pk);
      return render(true);
    }
    if (t.dataset.fq) { const k = `${curKey}|${t.dataset.fq}`; if (fqOpen.has(k)) fqOpen.delete(k); else fqOpen.add(k); return render(true); }
    if (t.dataset.act === 'msend') return sendForm(t);
    if (t.dataset.act === 'sug') { const sg = ctx?.suggestion; if (sg) pick({ id: 'sug', text: sg.text, confirm: sg.confirm }); return; }
    if (t.dataset.act === 'card') { const i = cur(); if (i) { openCard(i.name); setMin(true); } return; }
    if (t.dataset.act === 'ask-card') { const a = cur()?.ask; if (a) { openCard(a.session && state.status[a.session] ? a.session : 'manager', [a]); setMin(true); } return; }
    if (t.dataset.act === 'lane-open') { const n = cur()?.lane; if (n) { openLane(n.id); setMin(true); } return; }
    if (t.dataset.act === 'lane-approve' || t.dataset.act === 'lane-decline') return answerLane(t, t.dataset.act === 'lane-approve');
    if (t.dataset.act === 'prev') return move(-1);
    if (t.dataset.act === 'next') return move(+1);
    if (t.dataset.act === 'expand') return setExpanded(!expanded);
    if (t.dataset.act === 'min') return setMin(true);
    if (t.dataset.act === 'dismiss') { const i = cur(); if (i) { dismissed.add(i.key); saveDismissed(); curKey = null; } return render(true); }
    if (t.dataset.act === 'why') return setWhy(!whyOpen);
    if (t.dataset.act === 'details') return setDet(!detOpen);
    if (t.dataset.btn) pick(btnById(t.dataset.btn));
  });
  body.addEventListener('input', (e) => { if (e.target.matches?.('[data-free]') && curKey) freeDraft.set(curKey, e.target.value); });
  body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches?.('[data-free]')) { e.preventDefault(); answerManagerFree(); } });
  pill.addEventListener('click', () => {
    if (!q.items.length) { dismissed.clear(); saveDismissed(); minimised = false; try { sessionStorage.setItem(MIN_KEY, '0'); } catch {} }   // only dismissed items are left: bring them back
    setMin(false);
  });
  // a click anywhere outside the popup hides it (the red pill brings it back)
  document.addEventListener('pointerdown', (e) => {
    if (minimised || el.classList.contains('hidden')) return;
    if (e.target.closest('#askPopup, #askPopupPill, .sheet-back, .toast, .toast-reload')) return;
    setMin(true);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (minimised || el.classList.contains('hidden') || !ctx) return;
    const tg = e.target; if (tg && (tg.tagName === 'TEXTAREA' || tg.tagName === 'INPUT' || tg.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') { e.preventDefault(); return expanded ? setExpanded(false) : setMin(true); }   // Esc: first back to small, then hide
    const opts = ctx.buttons.filter((b) => !b.reply);
    let b = null;
    if (/^[1-9]$/.test(e.key)) b = opts[Number(e.key) - 1];
    else if (ctx.kind === 'yesno' && /^[yn]$/i.test(e.key)) b = btnById(e.key.toLowerCase() === 'y' ? 'yes' : 'no');
    else if (e.key === 'Enter') b = ctx.buttons.find((x) => x.hl);
    if (b) { e.preventDefault(); pick(b); }
  });
  setInterval(() => render(), 1000);   // expires the 8 s keep-alive even when no status arrives

  return {
    tick: () => render(),
    // jump to a session (strip name / card chip): reopens the popup and drops any "answered" mark on it
    showFor(name) {
      for (const k of [...q.answered.keys()]) if (k.startsWith(`${name}\x1f`)) q.answered.delete(k);
      for (const k of [...dismissed]) if (k.startsWith(`${name}\x1f`)) dismissed.delete(k);
      saveDismissed();
      minimised = false; try { sessionStorage.setItem(MIN_KEY, '0'); } catch {}
      render(true);
      const it = q.items.find((i) => i.name === name);
      if (it) { curKey = it.key; render(true); }
    },
    // the page sent keys to a session (dock, card, popup...): that stop is answered
    sent(name, text) {
      const own = ownSend.get(name);
      ownSend.delete(name);
      const rep = replying.get(name);
      if (rep && !(own && Date.now() - own < 10000)) {
        replying.delete(name);
        onAnswer({ name, id: rep.item.id, kind: rep.kind, button: 'reply', text: text ?? '', aiButtonId: rep.aiId, aiConfidence: rep.aiConf, jev: rep.jev });
      }
      q = markAnswered(q, name);
      render();
    },
    isOpen: () => !minimised && !el.classList.contains('hidden'),
    minimise: () => setMin(true),   // the page tucks the popup into its pill (e.g. the phone's Sessions drawer asks for the screen)
  };
}
