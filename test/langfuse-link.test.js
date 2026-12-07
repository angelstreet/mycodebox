// The Langfuse link sits at the top right of the Usage & cost header and of the Quota by provider title
// (owner 2026-12-07, https://langfuse.angelstreet.io).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'public', 'app.js'), 'utf8');
const html = readFileSync(join(root, 'public', 'index.html'), 'utf8');
const css = readFileSync(join(root, 'public', 'style.css'), 'utf8');

test('the page bar carries a hidden Langfuse link', () => {
  assert.match(html, /<a class="pp-lf hidden" id="pageLf"[^>]*>Langfuse ↗<\/a>/);
});

test('the usage pane shows the configured Langfuse link and other pages hide it', () => {
  assert.match(app, /const lf = title === 'Usage & cost' \? state\.links\?\.langfuse : null;/);
  assert.match(app, /lfEl\.classList\.toggle\('hidden', !lf\);/);
  // openPage (a URL page) puts the link away too, so it cannot linger from the usage page
  const openPage = app.slice(app.indexOf('function openPage('), app.indexOf('function openPageById('));
  assert.match(openPage, /\$\('#pageLf'\)\?\.classList\.add\('hidden'\)/);
});

test('the quota sheet title gets the same link at its top right', () => {
  assert.match(app, /titleLink\(title, state\.links\?\.langfuse\);/);
  assert.match(app, /<a class="uv-lf" href="\$\{escapeHtml\(url\)\}" target="_blank" rel="noopener">Langfuse ↗<\/a>/);
});

test('the page bar link keeps the top-right place', () => {
  assert.match(css, /\.pp-lf\{[^}]*white-space:nowrap/);
});
