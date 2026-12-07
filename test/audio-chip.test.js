import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The browser module imports '/icons.js': swap that line for a stub and load the rest as it is.
const src = readFileSync(new URL('../public/audio-chip.js', import.meta.url), 'utf8').replace(/^import \{ icon \}.*$/m, 'const icon = () => "";')
  .replace("'./escape.js'", `'${new URL('../public/escape.js', import.meta.url)}'`)
  .replace("'./http.js'", `'${new URL('../public/http.js', import.meta.url)}'`);
const { wireAudioChip } = await import(`data:text/javascript,${encodeURIComponent(src)}`);

function el() {
  const on = {};
  return { on, dataset: {}, paused: true, disabled: true, classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(type, fn) { on[type] = fn; }, setAttribute() {}, getAttribute: () => '' };
}

test('wireAudioChip: nothing renders before a tap; the tap renders and plays; speed is wired', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  for (const replies of [[{ ready: true, url: '/a.wav' }], [{ ready: false }, { state: 'ready', url: '/a.wav' }]]) {
    let fetches = 0;
    globalThis.fetch = async () => { fetches++; const body = replies.shift(); return { ok: true, status: 200, json: async () => body }; };
    const parts = Object.fromEntries(['.ac-play', '.ac-loader', '.ac-download', '.ac-audio'].map((k) => [k, el()]));
    const speed = el();
    speed.dataset.rate = '1.5';
    let played = 0;
    parts['.ac-audio'].play = async () => { played++; };
    wireAudioChip({ ...el(), dataset: { text: 'hello' }, querySelector: (k) => parts[k], querySelectorAll: () => [speed] });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetches, 0);
    await parts['.ac-play'].on.click();
    assert.equal(played, 1);
    assert.equal(parts['.ac-play'].disabled, false);
    assert.ok(fetches > 0);
    speed.on.click();
    assert.equal(parts['.ac-audio'].playbackRate, 1.5);
  }
});

test('wireAudioChip: a chip that left the page during the render stays silent', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ready: true, url: '/a.wav' }) });
  const parts = Object.fromEntries(['.ac-play', '.ac-loader', '.ac-download', '.ac-audio'].map((k) => [k, el()]));
  let played = 0;
  parts['.ac-audio'].play = async () => { played++; };
  wireAudioChip({ ...el(), isConnected: false, dataset: { text: 'gone' }, querySelector: (k) => parts[k], querySelectorAll: () => [] });
  await parts['.ac-play'].on.click();
  assert.equal(played, 0);
});
