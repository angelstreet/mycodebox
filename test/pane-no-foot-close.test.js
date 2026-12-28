// A page hosted in the page pane has one close button, in the pane bar (owner 2026-12-28).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'), 'utf8');
test('in-pane sheets drop the footer close button', () => {
  assert.match(app, /if \(inPane\) \{\s*api\.foot\.querySelectorAll\('\[data-a="close"\]'\)\.forEach\(\(b\) => b\.remove\(\)\);/);
  assert.match(app, /if \(!api\.foot\.querySelector\('button, a, input, select, textarea'\)\) api\.foot\.classList\.add\('hidden'\);/);
});
