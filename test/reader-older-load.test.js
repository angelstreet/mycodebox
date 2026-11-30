// A prompt jump while "older conversation" is still loading must wait for it, and a short tail refresh must not throw it away
// (2026-11-30: the jump said the prompt was older than the loaded conversation). Runs app.js's own two functions on fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const cut = (name) => src.match(new RegExp(`\\n((?:async )?function ${name}\\([\\s\\S]*?\\n\\})`))[1];
function load() {
  const asked = [], c = { full: 'tail', fullPartial: true };
  const getJson = (url) => new Promise((resolve) => asked.push({ url, resolve }));
  const fns = new Function('state', 'getJson', 'TAIL_CHARS', 'cardCell', 'paintReader',
    `${cut('loadTranscript')}\n${cut('loadOlderConversation')}\nreturn { loadTranscript, loadOlderConversation };`)(
    { replies: new Map([['s', c]]), terms: new Map() }, getJson, 5000, () => null, () => {});
  return { asked, c, ...fns };
}

test('a second caller waits for the older load already on its way', async () => {
  const { asked, c, loadOlderConversation } = load();
  const first = loadOlderConversation('s');
  let done = false;
  const second = loadOlderConversation('s').then(() => { done = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(done, false);
  assert.equal(asked.length, 1);
  asked[0].resolve({ text: 'everything', partial: false });
  await Promise.all([first, second]);
  assert.equal(c.full, 'everything');
});

test('a tail refresh does not replace the older load on its way', async () => {
  const { asked, c, loadTranscript, loadOlderConversation } = load();
  const older = loadOlderConversation('s');
  assert.equal(await loadTranscript('s', c), false);
  assert.equal(asked.length, 1);
  asked[0].resolve({ text: 'everything', partial: false });
  await older;
  assert.equal(c.full, 'everything');
});
