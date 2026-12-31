// Speech out and in, in one place (voice-view.js and companion-view.js): piper through /api/tts with the browser voice as the fallback,
// and the microphone with end-of-speech detection through /api/transcribe. Switching a speech model stays behind those two endpoints.
import { sendJson, readJson } from './http.js';

// ---------- end-of-speech detection ----------
// `levels` = RMS (0..1) sampled every intervalMs since listening started. Done when: about silenceMs of quiet after speech, maxMs in
// total, or noSpeechMs without any speech. The threshold follows the room: 3x the quiet part of the first 300 ms, between floor and cap.
export const VAD = { intervalMs: 50, silenceMs: 1200, maxMs: 8000, noSpeechMs: 5000, minSpeechMs: 200, floor: 0.015, factor: 3, cap: 0.06, calibMs: 300 };
export const EARLY = { quietMs: 1000, speechMs: 15000 };
export function endOfSpeech(levels, opts = {}) {
  const c = { ...VAD, ...opts };
  const calibN = Math.max(1, Math.round(c.calibMs / c.intervalMs));
  const head = levels.slice(0, calibN).filter(Number.isFinite).sort((a, b) => a - b);
  const noise = head.length ? head[Math.floor((head.length - 1) * 0.2)] : 0;
  const threshold = Math.min(c.cap, Math.max(c.floor, noise * c.factor));
  let speechMs = 0, lastSpeechAt = 0, started = false;
  for (let i = 0; i < levels.length; i++) {
    const t = (i + 1) * c.intervalMs;
    if (levels[i] > threshold) { speechMs += c.intervalMs; lastSpeechAt = t; if (speechMs >= c.minSpeechMs) started = true; }
    if (started && t - lastSpeechAt >= c.silenceMs) return { done: true, reason: 'silence', speechMs, started, threshold };
    if (t >= c.maxMs) return { done: true, reason: 'max', speechMs, started, threshold };
    if (!started && t >= c.noSpeechMs) return { done: true, reason: 'no-speech', speechMs, started, threshold };
  }
  return { done: false, reason: null, speechMs, started, threshold, quietMs: started ? levels.length * c.intervalMs - lastSpeechAt : 0 };
}
export const rms = (buf) => { let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i]; return buf.length ? Math.sqrt(s / buf.length) : 0; };

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function hashText(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '').trim() + '|' + String(text || '').length));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// rate(): playback speed; level(rms): the live mic level, for a meter.
export function createSpeechIo({ rate = () => 1, level = () => {} } = {}) {
  const audio = new Audio(); audio.preload = 'auto';
  let cancelSpeak = null, listenStop = null, stream = null, opening = null, speakGen = 0, micGen = 0;

  async function ttsUrl(text) {
    const hash = await hashText(text);
    const r = await sendJson(`/api/tts/${hash}`, { text });
    if (r.status === 200) return (await r.json()).url;
    if (r.status !== 202) throw new Error(`tts HTTP ${r.status}`);
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      await sleepMs(400);
      const s = await (await fetch(`/api/tts/${hash}/status`)).json();
      if (s.state === 'ready') return s.url;
      if (s.state === 'failed') throw new Error(s.error || 'tts failed');
    }
    throw new Error('tts timeout');
  }
  const prefetch = (text) => { hashText(text).then((h) => sendJson(`/api/tts/${h}`, { text })).catch(() => {}); };

  function browserSpeak(text) {
    return new Promise((resolve) => {
      const ss = globalThis.speechSynthesis;
      if (!ss || typeof SpeechSynthesisUtterance === 'undefined') return resolve();
      const u = new SpeechSynthesisUtterance(text); u.rate = rate(); u.onend = u.onerror = () => resolve();
      cancelSpeak = () => { try { ss.cancel(); } catch {} resolve(); };
      ss.speak(u);
    });
  }
  // A newer speak() or stopSpeaking() wins over one still rendering.
  async function speak(text) {
    stopSpeaking();
    if (!text) return;
    const gen = speakGen;
    let url = null;
    try { url = await ttsUrl(text); } catch { url = null; }
    if (gen !== speakGen) return;
    if (url) {
      const ok = await new Promise((resolve) => {
        audio.src = url; audio.playbackRate = rate();
        const done = (v) => { audio.onended = audio.onerror = null; cancelSpeak = null; resolve(v); };
        audio.onended = () => done(true); audio.onerror = () => done(false);
        cancelSpeak = () => { try { audio.pause(); } catch {} done(true); };
        audio.play().catch(() => done(false));
      });
      if (ok || gen !== speakGen) return;
    }
    await browserSpeak(text);
    cancelSpeak = null;
  }
  function stopSpeaking() { speakGen++; const c = cancelSpeak; cancelSpeak = null; try { c?.(); } catch {} }

  async function chime() {
    try {
      const ac = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = 880; g.gain.setValueAtTime(0.0001, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.25, ac.currentTime + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.35);
      o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.4);
      await sleepMs(450); ac.close().catch(() => {});
    } catch { /* no audio context: the spoken line follows anyway */ }
  }

  // one microphone at a time; one that opens after closeMic() is stopped at once
  async function openMic() {
    if (stream) return stream;
    const gen = micGen;
    opening ||= navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).finally(() => { opening = null; });
    const got = await opening;
    if (gen !== micGen) { got.getTracks().forEach((t) => t.stop()); return null; }
    stream = got;
    return got;
  }
  function closeMic() { micGen++; listenStop?.(true); stream?.getTracks().forEach((t) => t.stop()); stream = null; }

  async function transcribe(blob, trim) {
    const r = await fetch(trim ? '/api/transcribe?trim=1' : '/api/transcribe', { method: 'POST', headers: { 'content-type': blob.type || 'audio/webm' }, body: blob });
    const j = await readJson(r);
    if (!r.ok) throw new Error(j?.error || `transcribe HTTP ${r.status}`);
    return String(j.text || '');
  }

  // Record until the speaker stops -> the transcript ('' = heard nothing, or cancelled). finishListening() keeps what was
  // said so far, cancelListening() drops it. Throws when the microphone cannot be opened or the server cannot transcribe.
  // early(text): asked with the words so far at each short pause of the first EARLY.speechMs of speech. It returns the quiet (ms) that now
  // ends the recording (0: these words are complete, end at once), or null to go on as before.
  async function listen(vad = {}, { trim = false, onRecorded, early = null } = {}) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('the microphone needs https');
    listenStop?.(true);
    let stop = null;   // null: keep going; false: end now and transcribe; true: drop
    const mine = (cancel) => { stop = cancel; };
    listenStop = mine;
    const mic = await openMic();
    if (!mic || stop === true) return '';
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => globalThis.MediaRecorder?.isTypeSupported?.(m)) || '';
    const rec = new MediaRecorder(mic, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    const ac = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    const an = ac.createAnalyser(); an.fftSize = 1024;
    const src = ac.createMediaStreamSource(mic); src.connect(an);
    const buf = new Float32Array(an.fftSize), levels = [];
    const stopped = new Promise((r) => { rec.onstop = r; });
    const type = () => rec.mimeType || mime || 'audio/webm';
    let peeking = false, peeked = false, quietLimit = null, whole = null;
    async function peek() {
      peeking = peeked = true;
      try {
        const flushed = new Promise((r) => rec.addEventListener('dataavailable', r, { once: true }));
        rec.requestData();
        await flushed;
        const text = await transcribe(new Blob(chunks, { type: type() }), false);
        if (stop !== null || !peeked) return;   // ended, or the speaker went on
        quietLimit = early(text);
        if (quietLimit === 0) whole = text;
      } catch { /* the whole recording is transcribed at its end */ }
      finally { peeking = false; }
    }
    rec.start();
    while (stop === null) {
      await sleepMs(VAD.intervalMs);
      an.getFloatTimeDomainData(buf);
      const lv = rms(buf); levels.push(lv);
      level(lv);
      const end = endOfSpeech(levels, vad);
      if (end.done || whole !== null || (quietLimit && end.quietMs >= quietLimit)) break;
      if (early && end.started) {
        if (end.quietMs < VAD.intervalMs * 2) peeked = false;
        else if (!peeked && !peeking && end.quietMs >= EARLY.quietMs && end.speechMs <= EARLY.speechMs) peek();
      }
    }
    try { rec.stop(); } catch {}
    await stopped; try { src.disconnect(); ac.close(); } catch {}
    level(0);
    if (stop === true || !endOfSpeech(levels, vad).started) return '';
    if (whole !== null) return whole;
    const blob = new Blob(chunks, { type: type() });
    if (!blob.size) return '';
    onRecorded?.();
    const text = await transcribe(blob, trim);
    return stop === true ? '' : text;
  }
  const cancelListening = () => { listenStop?.(true); };
  const finishListening = () => { listenStop?.(false); };
  // close the microphone (the browser's recording light goes out)
  function release() { closeMic(); stopSpeaking(); }

  return { speak, stopSpeaking, prefetch, chime, listen, cancelListening, finishListening, closeMic, release, audio };
}
