// The mic of the New session dialog: speech becomes text in the prompt box, never a started session.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDictation, appendText } from '../public/dictate.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function fakeBrowser(t, { answer = { ok: true, status: 200, json: async () => ({ text: ' fix the login ' }) }, size = 2000, deny = false } = {}) {
  const seen = { released: 0, posts: [] };
  const saved = ['navigator', 'MediaRecorder', 'fetch'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  put('navigator', { mediaDevices: { getUserMedia: async () => { if (deny) throw new Error('denied'); return { getTracks: () => [{ stop: () => { seen.released++; } }] }; } } });
  put('MediaRecorder', class {
    state = 'inactive'; mimeType = 'audio/webm';
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['x'.repeat(size)]) }); this.onstop(); }
  });
  put('fetch', async (url, opts) => { seen.posts.push([url, opts]); return answer; });
  t.after(() => { for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } });
  return seen;
}
function dictation(opts = {}) {
  const got = { text: [], errors: [], states: [] };
  const d = createDictation({ onText: (x) => got.text.push(x), onError: (x) => got.errors.push(x), onState: (x) => got.states.push(x), watchMs: 5, ...opts });
  return { d, got };
}

test('tap, speak, tap: the words arrive and the microphone is released', async (t) => {
  const seen = fakeBrowser(t);
  const { d, got } = dictation();
  await d.toggle();
  assert.equal(d.state(), 'recording');
  d.toggle(); await tick(5);
  assert.deepEqual(got.text, ['fix the login']);
  assert.deepEqual(got.states, ['opening', 'recording', 'busy', 'idle']);
  assert.equal(seen.released, 1);
  assert.equal(seen.posts[0][0], '/api/transcribe');
  assert.equal(seen.posts[0][1].headers['content-type'], 'audio/webm');
});

test('closing the dialog while recording releases the microphone and uploads nothing', async (t) => {
  const seen = fakeBrowser(t);
  let open = true;
  const { d, got } = dictation({ alive: () => open });
  await d.toggle();
  open = false; await tick(30);
  assert.equal(d.state(), 'idle');
  assert.equal(seen.released, 1);
  assert.equal(seen.posts.length, 0);
  assert.deepEqual(got.text, []);
});

test('a recording stops by itself at the limit', async (t) => {
  fakeBrowser(t);
  const { d, got } = dictation({ maxMs: 10 });
  await d.toggle(); await tick(50);
  assert.equal(d.state(), 'idle');
  assert.deepEqual(got.text, ['fix the login']);
});

test('a refused microphone and a failed transcription are said, and the button is usable again', async (t) => {
  fakeBrowser(t, { deny: true });
  const a = dictation(); await a.d.toggle();
  assert.match(a.got.errors[0], /microphone blocked: denied/);
  assert.equal(a.d.state(), 'idle');
  fakeBrowser(t, { answer: { ok: false, status: 500, json: async () => ({ error: 'no model' }) } });
  const b = dictation(); await b.d.toggle(); b.d.toggle(); await tick(5);
  assert.match(b.got.errors[0], /transcription failed: no model/);
  assert.equal(b.d.state(), 'idle');
});

test('dictated words are added after what is already typed', () => {
  assert.equal(appendText('', 'b'), 'b');
  assert.equal(appendText('a', 'b'), 'a b');
  assert.equal(appendText('a\n', 'b'), 'a\nb');
});

test('the New session dialog has the mic, and create waits for the words', () => {
  assert.match(app, /id="nsMic"/);
  assert.match(app, /promptIn\.value = appendText\(promptIn\.value, text\)/);
  assert.match(app, /if \(dictation\.state\(\) !== 'idle'\)/);
});
