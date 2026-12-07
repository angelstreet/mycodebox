// Session row buttons: delete is the far-right one (owner 2026-11-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the delete button is the last button of a session row', () => {
  // the bots live in the same list and carry an acts span of their own (1ec1a227): the session row is the one with the kill button
  const at = [...app.matchAll(/<span class="acts">/g)].map((m) => m.index).find((i) => app.slice(i, app.indexOf('</span>`;', i)).includes('edit kill'));
  assert.ok(at !== undefined, 'the session row has its buttons');
  const buttons = [...app.slice(at, app.indexOf('</span>`;', at)).matchAll(/<button class="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(buttons, ['edit pin', 'edit park', 'edit rot', 'edit', 'edit acct', 'edit kill']);
});
