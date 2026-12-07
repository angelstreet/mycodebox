// Every list opens as an overlay under its field (owner 2026-12-03): no native select popup that the browser opens up or down by itself.
// The browser check of the same rule: test/browser/dropdown_overlay.py (it must name this file, or the
// changed-only selector cannot map a change in it to this test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rd = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');

test('the filter selects of usage, history and Jev use the shared dropdown', () => {
  for (const f of ['usage-view.js', 'history-view.js', 'jev-view.js', 'app.js']) {
    const sels = rd(f).match(/<select [^>]*data-(?:f|hs-f|df)=[^>]*>/g) || [];
    assert.ok(sels.length, f);
    for (const s of sels) assert.match(s, /data-dd/, `${f}: ${s}`);
  }
});

test('the shared dropdown is started, and its panel opens downwards', () => {
  assert.match(rd('app.js'), /import \{ startDropdowns \} from '\/dropdown\.js';/);
  assert.match(rd('app.js'), /startDropdowns\(\);/);
  assert.match(rd('sw.js'), /'\/dropdown\.js'/);   // the shell keeps the module, so the app still starts offline
  const css = rd('style.css');
  assert.match(css, /\.dd-native\{ display:none !important; \}/);
  assert.match(css, /\.ddpanel\{[^}]*top:calc\(100% \+ 4px\)/);
  assert.doesNotMatch(css, /\.ddpanel\{[^}]*bottom:/);
  // one option per row, like the native list it replaces
  assert.match(css, /\.ddpanel\{[^}]*flex-direction:column/);
});

test('the page picker of a dashboard page is the shared dropdown too', () => {
  const tag = (rd('index.html').match(/<select[^>]*id="pageSel"[^>]*>/) || [''])[0];
  assert.match(tag, /data-dd/);
});

test('the native select stays in the page, so the code that fills it still works', () => {
  const d = rd('dropdown.js');
  assert.match(d, /sel\.classList\.add\('dd-native'\)/);
  assert.match(d, /dispatchEvent\(new Event\('change', \{ bubbles: true \}\)\)/);
  assert.match(d, /new MutationObserver\(sync\)\.observe\(sel/);
});

test('the New session project list is an overlay, not inline', () => {
  const css = rd('style.css');
  assert.doesNotMatch(css, /\.newsess \.nsproj \.ucpanel\{[^}]*position:static/);
  assert.match(css, /\.newsess \.nsproj \.ucpanel\{[^}]*top:calc\(100% \+ 4px\)/);
});
