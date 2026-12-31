// Dictation into a text field: tap to record, tap again to stop -> /api/transcribe -> onText(words). Nothing is sent by itself.
// `alive()` false (its dialog was closed): the microphone is released and the words are dropped.
export const DICTATE_MAX_MS = 120e3;
export const appendText = (cur, text) => (cur && !/\s$/.test(cur) ? `${cur} ` : cur || '') + text;

export function createDictation({ onText, onState = () => {}, onError = () => {}, alive = () => true, maxMs = DICTATE_MAX_MS, watchMs = 300 }) {
  let state = 'idle', rec = null;   // idle -> opening -> recording -> busy (transcribing) -> idle
  const set = (s) => { state = s; onState(s); };

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
      onError(globalThis.isSecureContext === false ? 'the microphone needs https' : 'no microphone support in this browser');
      return;
    }
    set('opening');
    let stream = null;
    const release = () => stream?.getTracks().forEach((t) => t.stop());
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive()) { release(); set('idle'); return; }
      const chunks = [], r = new MediaRecorder(stream), began = Date.now();
      r.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      const watch = setInterval(() => { if (!alive() || Date.now() - began >= maxMs) stop(); }, watchMs);
      r.onstop = () => { clearInterval(watch); release(); rec = null; finish(new Blob(chunks, { type: r.mimeType || 'audio/webm' })); };
      r.start();
      rec = r;
      set('recording');
    } catch (err) { release(); set('idle'); onError(`microphone blocked: ${err.message}`); }
  }
  function stop() { if (rec && rec.state !== 'inactive') rec.stop(); }

  async function finish(blob) {
    if (!alive()) { set('idle'); return; }
    if (blob.size < 1000) { set('idle'); onError('too short'); return; }
    set('busy');
    try {
      const r = await fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      const text = String(j.text || '').trim();
      if (!alive()) return;
      if (text) onText(text); else onError("didn't catch that");
    } catch (err) { if (alive()) onError(`transcription failed: ${err.message}`); }
    finally { set('idle'); }
  }

  return { toggle: () => { if (state === 'idle') return start(); if (state === 'recording') stop(); }, state: () => state };
}
