// Session row buttons: delete is the far-right one (owner 2026-11-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the delete button is the last button of a session row', () => {
  const i = app.indexOf('<span class="acts">');
  const buttons = [...app.slice(i, app.indexOf('</span>`;', i)).matchAll(/<button class="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(buttons, ['edit pin', 'edit park', 'edit rot', 'edit', 'edit acct', 'edit kill']);
});
