// TTS audio chip (TASK-70 Part 1): the wake brief / stall summary becomes audio. Three controls
// per chip:
//   - play / pause toggle (one button, two icons)
//   - download (saves the rendered .wav to disk)
//   - speed selector (1x / 1.25x / 1.5x, default 1x)
//
// The reader's chip (`session` set) asks what to read first: reply, full session or summary (owner 2026-12-30). A long text
// is rendered and played in parts (audio-source.js), one part ahead; download is offered when there is only one part.
//
// Nothing renders until the first tap on play (owner 2026-11-25). Lifecycle of that tap:
//   1. compute SHA-256 hash of the brief text (32 hex chars, tts.js-compatible)
//   2. POST /api/tts/<hash> with {text}; spinner + disabled play while pending
//   3. poll GET /api/tts/<hash>/status until state=='ready'
//   4. on ready, point the <audio> element at /api/tts/<hash>.wav and play (if the browser refuses
//      because the tap is too old, as iOS does, the next tap plays)
//
// Repeat plays use the browser HTTP cache (Cache-Control: public, max-age=86400 on the .wav
// route) and never re-render server-side (the hash is the cache key).

import { icon } from '/icons.js';
import { esc } from './escape.js';
import { sendJson } from './http.js';
import { speakable, speechParts, SOURCE_LABELS } from './audio-source.js';
import { spokenSummaryOf } from './reader-summary.js';

// The reader's texts, per session: { replyOf, summaryOf, fullOf }.
let sources = {};
export function setAudioSources(s) { sources = s || {}; }

// SHA-256 -> 32 hex chars, must match tts.js hashText() exactly (server enforces equality).
async function hashText(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '').trim() + '|' + String(text || '').length));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

const POLL_MS = 500;       // how often to poll /status while pending
const POLL_MAX_MS = 10 * 60e3; // renders are niced, 2 threads and one at a time (8000 chars ≈ 1 min plus the queue); errors report 'failed' sooner

// Returns HTML for one audio chip. The chip is inert until wireAudioChip() is called on its root.
// `text` is what piper will read aloud (the truncated "[kind] title — body [jev pick]" body, or
// the full stall block for [asks] events).
// `off` (why there is nothing to read) draws only a disabled play button, never wired (owner 2026-11-29: a greyed icon, not a text hint).
export function audioChipHtml({ text, label = 'audio', off = '', session = '' } = {}) {
  if (off) return `<span class="audio-chip off" data-wired="1" aria-label="${label}" title="${off}"><button class="ac-play" type="button" aria-label="${label}" disabled>${icon('play', 14)}</button></span>`;
  const safe = esc(text || '');
  const id = session ? 'ac-menu-' + Array.from(String(session), (c) => c.codePointAt(0).toString(16)).join('-') : '';   // stable: the reader compares its HTML to skip a repaint
  const menu = id ? `<div id="${id}" class="rd-copy-pop ac-menu" popover="auto" role="menu" aria-label="What to read aloud">${Object.entries(SOURCE_LABELS).map(([kind, l]) => `<button type="button" role="menuitem" data-play-kind="${kind}">Play ${l}</button>`).join('')}<span class="rd-copy-note" role="status"></span></div>` : '';
  return `<span class="audio-chip" ${id ? `data-session="${esc(session)}"` : `data-text="${safe}"`} aria-label="${label}">
    <button class="ac-play" type="button" aria-label="Play audio" title="Play audio"${id ? ' aria-haspopup="menu" aria-expanded="false"' : ''}>${icon('play', 14)}</button>${menu}
    <button class="ac-loader hidden" type="button" aria-label="Loading audio" tabindex="-1">${icon('loader', 14)}</button>
    <a class="ac-download hidden" href="#" download aria-label="Download audio" title="Download audio">${icon('download', 14)}</a>
    <span class="ac-speeds" role="group" aria-label="Playback speed">
      <button class="ac-speed on" type="button" data-rate="1" aria-label="Speed 1x">1×</button>
      <button class="ac-speed" type="button" data-rate="1.25" aria-label="Speed 1.25x">1.25×</button>
      <button class="ac-speed" type="button" data-rate="1.5" aria-label="Speed 1.5x">1.5×</button>
    </span>
    <audio class="ac-audio" preload="none"></audio>
  </span>`;
}

// Wire one chip: attach the listeners only. The first play tap renders (POST /api/tts/<hash>, poll /status).
// Idempotent: a chip wired twice is a no-op (data-wired flag).
export function wireAudioChip(root) {
  if (!root || root.dataset.wired) return;
  root.dataset.wired = '1';
  const session = root.dataset.session || '';
  const menu = root.querySelector('.ac-menu');
  const playBtn = root.querySelector('.ac-play');
  const loaderBtn = root.querySelector('.ac-loader');
  const dlBtn = root.querySelector('.ac-download');
  const speedBtns = [...root.querySelectorAll('.ac-speed')];
  const audio = root.querySelector('.ac-audio');

  let parts = menu ? [] : [root.dataset.text || ''];
  let at = 0, url, rate = 1, busy = false, picking = 0, failedAt = null;
  let renders = [];   // one promise of a .wav url per part

  async function play() {
    // QF-05: iOS Safari rejects play() with NotAllowedError when the user-gesture
    // context is lost, or with NotSupportedError on a bad codec. Surface the
    // real error instead of swallowing it so the user can see what went wrong.
    try { await audio.play(); }
    catch (err) {
      console.error('[tts] play failed', err);
      root.classList.add('ac-failed');
      const orig = playBtn.getAttribute('aria-label') || 'Play audio';
      playBtn.setAttribute('aria-label', `audio failed: ${err && err.message ? err.message : (err && err.name) || err}`);
      setTimeout(() => { root.classList.remove('ac-failed'); playBtn.setAttribute('aria-label', orig); }, 2400);
    }
  }
  playBtn.addEventListener('click', async () => {
    if (menu) {
      if (url && !audio.paused) audio.pause();
      else openMenu();
      return;
    }
    if (!url) {
      // Not if the chip left the page during the render: its audio would start with no button to stop it.
      if (await load(0) && root.isConnected !== false) await audio.play().catch(() => {});   // refused (tap too old): the next tap plays
      return;
    }
    if (audio.paused) await play();
    else audio.pause();
  });
  audio.addEventListener('play', () => { playBtn.innerHTML = icon('pause', 14); playBtn.setAttribute('aria-label', 'Pause audio'); });
  audio.addEventListener('pause', () => { playBtn.innerHTML = icon('play', 14); playBtn.setAttribute('aria-label', 'Play audio'); });
  audio.addEventListener('ended', async () => {
    playBtn.innerHTML = icon('play', 14); playBtn.setAttribute('aria-label', 'Play audio');
    if (at + 1 < parts.length && await load(at + 1) && root.isConnected !== false) await play();
  });
  for (const b of speedBtns) {
    b.addEventListener('click', () => {
      rate = Number(b.dataset.rate);
      audio.defaultPlaybackRate = audio.playbackRate = rate;
      for (const x of speedBtns) x.classList.toggle('on', x === b);
    });
  }

  if (menu) {
    menu.addEventListener('beforetoggle', (e) => {
      playBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
      if (e.newState !== 'open') picking++;
    });
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-play-kind]');
      if (!b || b.disabled) return;
      e.stopPropagation();
      pick(b.dataset.playKind);
    });
  }
  // The reply and the summary are at hand; the full session is fetched when picked.
  const textOf = (kind) => (kind === 'summary' ? spokenSummaryOf(sources.summaryOf?.(session)) : speakable(sources.replyOf?.(session)));
  function openMenu() {
    for (const b of menu.querySelectorAll('[data-play-kind]')) b.disabled = b.dataset.playKind !== 'full' && !textOf(b.dataset.playKind);
    menu.querySelector('.rd-copy-note').textContent = '';
    picking++;
    if (menu.showPopover) menu.showPopover();
    else {   // no popover API: shown by data-open, closed by a tap elsewhere or Escape
      menu.setAttribute('data-open', '');
      playBtn.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', outside, true);
    }
    const a = playBtn.getBoundingClientRect(), r = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(a.left, innerWidth - r.width - 8))}px`;
    menu.style.top = `${Math.max(8, a.top >= r.height + 8 ? a.top - r.height - 6 : Math.min(a.bottom + 6, innerHeight - r.height - 8))}px`;
  }
  const isOpen = () => (menu.showPopover ? menu.matches(':popover-open') : menu.hasAttribute('data-open'));
  function closeMenu() {
    if (menu.showPopover) { menu.hidePopover(); return; }
    picking++;
    menu.removeAttribute('data-open');
    playBtn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', outside, true);
  }
  function outside(e) { if (e.type === 'keydown' ? e.key === 'Escape' : !root.contains(e.target)) closeMenu(); }
  async function pick(kind) {
    const turn = ++picking;
    const note = menu.querySelector('.rd-copy-note');
    let text;
    if (kind === 'full') {
      note.textContent = 'Loading full session…';
      try { text = speakable(await sources.fullOf(session)); }
      catch { note.textContent = 'Could not load full session. Try again.'; return; }
      if (turn !== picking || !isOpen()) return;   // closed or picked again meanwhile
    } else text = textOf(kind);
    if (!text) { note.textContent = 'Nothing to read aloud'; return; }
    closeMenu();
    const next = speechParts(text);
    const same = next.join('\n') === parts.join('\n');
    // the same text after a failed part: carry on from that part
    if (same && failedAt !== null) {
      root.classList.remove('failed');
      if (await load(failedAt) && root.isConnected !== false) await audio.play().catch(() => {});
      return;
    }
    // the same audio again: carry on where it was paused
    if (same && url && !audio.ended) { await play(); return; }
    audio.pause();
    parts = next; renders = []; url = undefined; failedAt = null;
    root.dataset.source = kind;
    root.classList.remove('ready', 'failed');
    dlBtn.classList.add('hidden');
    if (await load(0) && root.isConnected !== false) await audio.play().catch(() => {});
  }

  // The .wav url of one part, rendered once.
  function renderPart(i) {
    const list = renders;
    if (list[i]) return list[i];
    const job = (async () => {
      const text = parts[i];
      const hash = await hashText(text);
      const post = await sendJson(`/api/tts/${hash}`, { text });
      if (!post.ok && post.status !== 202) throw new Error(`tts post ${post.status}`);
      const body = await post.json();
      if (body.ready) return { hash, url: body.url };
      // poll until ready (or fail)
      const startedAt = Date.now();
      while (Date.now() - startedAt < POLL_MAX_MS) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const st = await fetch(`/api/tts/${hash}/status`).then((r) => r.json()).catch(() => ({ state: 'pending' }));
        if (st.state === 'ready') return { hash, url: st.url };
        if (st.state === 'failed') throw new Error(st.error || 'render failed');
      }
      throw new Error('tts render timed out');
    })();
    job.catch(() => { delete list[i]; });   // a failed part is rendered again when asked for
    return (list[i] = job);
  }

  function onReady(part) {
    url = part.url;
    root.dataset.hash = part.hash;
    loaderBtn.classList.add('hidden');
    root.classList.remove('loading');
    playBtn.disabled = false;
    audio.src = url;
    audio.defaultPlaybackRate = audio.playbackRate = rate;
    dlBtn.href = url;
    dlBtn.classList.toggle('hidden', parts.length > 1);
    dlBtn.setAttribute('download', `${part.hash.slice(0, 12)}.wav`);
    root.classList.toggle('ready', parts.length === 1);
    root.classList.add('loaded');
  }

  // Errors fail loudly: the chip shows the loader in the warning colour. Resolves true when part i is in the player.
  async function load(i) {
    if (busy) return false;
    busy = true;
    playBtn.disabled = true;   // also stops a second tap while pending
    loaderBtn.classList.remove('hidden');
    root.classList.add('loading');
    try {
      const part = await renderPart(i);
      at = i; failedAt = null;
      onReady(part);
      if (i + 1 < parts.length) renderPart(i + 1).catch(() => {});   // one part ahead, so the next one follows without a wait
      return true;
    } catch (err) {
      console.error('[tts]', err.message);
      root.classList.remove('loading');
      root.classList.add('failed');
      failedAt = i;
      if (menu) { playBtn.disabled = false; loaderBtn.classList.add('hidden'); }   // the menu can be opened again
      return false;
    } finally { busy = false; }
  }
}

// A repaint replaces the chip, and a removed <audio> stops: call before the rebuild, then the result after it, to keep a chip
// whose audio was picked (moved back at once, so it keeps playing).
export function keepAudioChip(root) {
  const used = root.querySelector('.audio-chip[data-source]');
  return () => { if (used) root.querySelector('.audio-chip[data-session]')?.replaceWith(used); };
}

// Wire every audio chip under `root`. Call after rendering a surface that contains chips.
export function wireAudioChips(root = document) {
  const chips = [...root.querySelectorAll('.audio-chip:not([data-wired])')];
  for (const c of chips) wireAudioChip(c);
}