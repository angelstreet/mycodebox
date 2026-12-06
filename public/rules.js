// The mycodebox rules page (public/rules.html): each check, its rules, its switch, and its file. Owner 2026-12-06: "i want to have
// disable" in place of Keep / Drop / Change. A switch writes manager.json through POST /api/manager (public/rule-switches.js lists them).
import { RULE_SWITCHES, SWITCH_LABEL } from '/rule-switches.js';

const G = window.G || globalThis.G;
// The switches of each check (card id -> manager.json keys). A check with none is always on.
const SW = { plain: ['plainWords'], triage: ['ownerStopTriage', 'ownerStopProceed'], uireview: ['uiReviewAsk'], donecheck: ['doneCheck', 'summaryCheck'],
  goal: ['goalCheck'], reflect: ['reflection', 'suggestionTriage'], leftovers: ['leftovers'], proof: ['proofRisk'] };
const all = G.flatMap((g) => g.items);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let values = {};   // key -> live | dry | off
let rulesOff = new Set();   // rule line ids turned off
// The owner's marks on single rule lines (owner 2026-12-06: "for each rule on off drop"): Drop / Change, kept in this browser,
// listed under Your choices to paste into a session. A line with an id (third element) also has its own On / Off (manager.json
// rulesOff, public/rule-switches.js RULE_LINES; owner 2026-12-06: "disable per line"); a line without one says so.
const KEY = 'rules-choices';
let marks = {}; try { marks = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { marks = {}; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(marks)); } catch { /* private mode: kept for this visit */ } };
const switchesOf = (it) => (SW[it.id] || []).map((k) => RULE_SWITCHES.find((s) => s.key === k)).filter(Boolean);
const isOff = (it) => { const s = switchesOf(it); return s.length > 0 && s.every((x) => values[x.key] === 'off'); };

async function load() {
  try { const j = await (await fetch('/api/rule-switches')).json(); values = Object.fromEntries((j.switches || []).map((s) => [s.key, s.value])); rulesOff = new Set(j.rulesOff || []); }
  catch { values = {}; rulesOff = new Set(); }
}
const nMarks = (it) => it.rules.filter((_, i) => marks[it.id + i]?.v).length;
const nOff = (it) => it.rules.filter((r) => r[2] && rulesOff.has(r[2])).length;
function out() {
  const lines = [];
  for (const it of all) it.rules.forEach(([t], i) => { const m = marks[it.id + i]; if (m?.v) lines.push(`${it.name} #${i + 1} ${m.v.toUpperCase()}: ${t}${m.v === 'change' && m.note ? ` -> ${m.note}` : ''}`); });
  document.getElementById('out').value = lines.length ? 'My choices on the rules:\n' + lines.join('\n') : '';
}
function list() {
  document.getElementById('list').innerHTML = G.map((g) => `<h2>${esc(g.group)}</h2>` + g.items.map((it) =>
    `<div class="item" data-id="${it.id}" style="--c:${it.c}">${isOff(it) ? '<span class="off">Off</span>' : ''}${!isOff(it) && nOff(it) ? `<span class="count">${nOff(it)} off</span>` : ''}${nMarks(it) ? `<span class="count">${nMarks(it)} marked</span>` : ''}<button class="name" aria-label="${esc(it.name)}">${esc(it.name)}</button><span>${esc(it.when)}</span></div>`).join('')).join('');
}
function open(id) {
  const it = all.find((x) => x.id === id), p = document.getElementById('panel'), sws = switchesOf(it);
  document.querySelectorAll('.item').forEach((b) => b.setAttribute('aria-current', b.dataset.id === id));
  p.innerHTML = `<button class="close" aria-label="Close">✕</button><h2>${esc(it.name)}</h2>
   <p class="meta">When: ${esc(it.when)}</p><p class="meta">File: ${esc(it.file).replace(/[\w./-]+\.js/g, (f) => `<button class="raw" data-f="${f}" title="Read the raw file">${f}</button>`)}</p>
   ${sws.length ? sws.map((s) => `<div class="sw"><div class="t"><b>${esc(s.name)}</b><span>${esc(s.what)}</span></div><div class="seg" role="group" aria-label="${esc(s.name)}">${s.values.map((v) =>
      `<button data-k="${s.key}" data-v="${v}" aria-pressed="${(values[s.key] || s.def) === v}">${SWITCH_LABEL[v]}</button>`).join('')}</div></div>`).join('')
     : '<p class="always">Always on: this check has no switch.</p>'}
   <p class="meta"><button class="rf">${filesOf(it).length > 1 ? 'Read the files' : 'Read the file'}</button></p>
   ${it.msg ? `<p class="meta">What the session receives:</p><div class="msg">${it.msg.map((m) => `<p>${esc(m)}</p>`).join('')}</div>` : ''}
   ${it.rules.map(([t, w, rid], i) => { const k = it.id + i, m = marks[k] || {}, off = rid && rulesOff.has(rid); return `<div class="rule${off ? ' lineoff' : ''}"><p>${i + 1}. ${esc(t)}</p><p class="why">Why: ${esc(w)}</p>
     <div class="acts">${rid ? `<div class="seg line" role="group" aria-label="Rule ${i + 1}">${[false, true].map((o) => `<button data-rule="${esc(rid)}" data-off="${o}" aria-pressed="${!!off === o}">${o ? 'Off' : 'On'}</button>`).join('')}</div>` : '<span class="why">No switch of its own yet</span>'}
     <div class="btns">${['drop', 'change'].map((v) => `<button data-mk="${k}" data-v="${v}" aria-pressed="${m.v === v}">${v === 'drop' ? 'Drop' : 'Change'}</button>`).join('')}</div></div>
     ${m.v === 'change' ? `<input class="note" data-mk="${k}" placeholder="What do you want instead?" value="${esc(m.note || '')}">` : ''}</div>`; }).join('')}`;
  p.classList.add('open'); p.dataset.id = id;
}
const filesOf = (it) => it.file.match(/[\w./-]+\.js/g) || [];
// A file as its comment runs (text: the rule and why) and code runs (folded): [kind, first line, text].
function runs(text) {
  const segs = []; let kind = null, buf = [], start = 1, inBlock = false;
  text.split('\n').forEach((line, i) => {
    const s = line.trim();
    const isC = inBlock || s.startsWith('//') || s.startsWith('/*') || s.startsWith('*');
    if (s.startsWith('/*') && !s.includes('*/')) inBlock = true; else if (inBlock && s.includes('*/')) inBlock = false;
    let k = isC ? 'c' : 'x'; if (!s && kind) k = kind;
    if (k !== kind) { if (buf.length) segs.push([kind, start, buf.join('\n')]); kind = k; buf = []; start = i + 1; }
    buf.push(k === 'c' ? line.replace(/^\s*(\/\/+ ?|\/\*+ ?|\*\/|\* ?)/, '').trimEnd() : line);
  });
  if (buf.length) segs.push([kind, start, buf.join('\n')]);
  return segs;
}
const prose = (t) => esc(t.trim()).replace(/\n\s*\n/g, '<br><br>').replace(/\n(?=\s*(?:[-*•]|\d+[.)] ))/g, '<br>').replace(/\n/g, ' ');
async function showFiles() {
  const p = document.getElementById('panel'), id = p.dataset.id, it = all.find((x) => x.id === id);
  p.innerHTML = `<button class="close" aria-label="Close">✕</button><p><button class="back" data-id="${esc(id)}">← Back to the rules</button></p><h2>${esc(it.name)}</h2>
   <p class="meta">Text: the comments in the file. Code: tap to unfold. Numbers are line numbers.</p><div id="files">loading…</div>`;
  p.scrollTop = 0;
  const parts = await Promise.all(filesOf(it).map(async (f) => {
    let body;
    try { const r = await fetch(`/api/rule-file?f=${encodeURIComponent(f)}`); const j = await r.json(); if (!j.ok) throw new Error(j.error);
      body = runs(j.text).map(([k, n, t]) => (k === 'c' ? `<div class="fc"><span class="ln">${n}</span>${prose(t)}</div>`
        : `<details class="fx"><summary>code, lines ${n} to ${n + t.split('\n').length - 1}</summary><pre>${esc(t)}</pre></details>`)).join('');
    } catch (e) { body = `<p class="meta">Could not read it: ${esc(e.message)}</p>`; }
    return `<p class="meta fh">File: <code>${esc(f)}</code></p>${body}`;
  }));
  const box = document.getElementById('files'); if (box && p.dataset.id === id) box.innerHTML = parts.join('');
}
// The raw file, every line, numbered (owner 2026-12-06: "click and read the raw files from here").
async function showRaw(f) {
  const p = document.getElementById('panel'), id = p.dataset.id;
  p.innerHTML = `<button class="close" aria-label="Close">✕</button><p><button class="back" data-id="${esc(id)}">← Back to the rules</button></p>
   <h2><code>${esc(f)}</code></h2><div id="files">loading…</div>`;
  p.scrollTop = 0;
  let body;
  try { const r = await fetch(`/api/rule-file?f=${encodeURIComponent(f)}`); const j = await r.json(); if (!j.ok) throw new Error(j.error);
    body = `<div class="rawf">${j.text.split('\n').map((l, i) => `<div><span class="ln">${i + 1}</span><span class="tx">${esc(l) || ' '}</span></div>`).join('')}</div>`;
  } catch (e) { body = `<p class="meta">Could not read it: ${esc(e.message)}</p>`; }
  const box = document.getElementById('files'); if (box && p.dataset.id === id) box.innerHTML = body;
}
async function setSwitch(b) {
  b.closest('.seg').querySelectorAll('button').forEach((x) => { x.disabled = true; });
  const body = b.dataset.rule ? { ruleOff: { id: b.dataset.rule, off: b.dataset.off === 'true' } } : { [b.dataset.k]: b.dataset.v };
  try {
    const r = await fetch('/api/manager', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) { alert(`Not saved: ${e.message}`); }
  await load(); list(); out(); open(document.getElementById('panel').dataset.id);
}
document.addEventListener('click', (e) => {
  const item = e.target.closest('.item'); if (item) return open(item.dataset.id);
  if (e.target.closest('.close')) return document.getElementById('panel').classList.remove('open');
  const rf = e.target.closest('.rf'); if (rf) return showFiles();
  const raw = e.target.closest('.raw'); if (raw) return showRaw(raw.dataset.f);
  const bk = e.target.closest('.back'); if (bk) return open(bk.dataset.id);
  const mk = e.target.closest('.btns button');
  if (mk) { const k = mk.dataset.mk; marks[k] = marks[k]?.v === mk.dataset.v ? undefined : { v: mk.dataset.v, note: marks[k]?.note || '' }; if (!marks[k]) delete marks[k]; save(); open(document.getElementById('panel').dataset.id); list(); out(); return; }
  if (e.target.id === 'copy') { const t = document.getElementById('out'); t.select(); navigator.clipboard?.writeText(t.value).catch(() => document.execCommand('copy')); return; }
  const sb = e.target.closest('.seg button'); if (sb && sb.getAttribute('aria-pressed') !== 'true') return setSwitch(sb);
});
document.addEventListener('input', (e) => { const k = e.target.classList.contains('note') && e.target.dataset.mk; if (k && marks[k]) { marks[k].note = e.target.value; save(); out(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('panel').classList.remove('open'); });
document.getElementById('pnav-sel').addEventListener('change', (e) => { location.href = e.target.value; });
await load(); list(); out(); open(new URLSearchParams(location.search).get('c') || 'plain');
