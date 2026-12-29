// The simple view (owner 2026-12-29): on by default, "Expert mode" in the More menu turns it off, remembered per browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rd = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const app = rd('app.js'), css = rd('style.css'), html = rd('index.html');

test('a browser with no saved choice gets the simple view, and the switch is saved', () => {
  assert.match(app, /state\.simple = lsGet\('ghosty\.expert', '0'\) !== '1';/);
  assert.match(app, /\$\('#expertBtn'\)\.onclick = .*lsSet\('ghosty\.expert', state\.simple \? '0' : '1'\); applySimple\(\)/);
  assert.match(html, /id="expertBtn" role="switch"/);
});

test('the simple view hides the expert parts and keeps name, model, reader and full screen', () => {
  const rules = css.split('\n').filter((l) => l.startsWith('body.simple')).join('\n');
  for (const s of ['#health', '#quota', '#tokenDays', '.tile.in', '.tile.ls', '.rd-mode', '.du', '.proj', '.stw', '.lk:not(.on)']) assert.ok(rules.includes(s), s);
  for (const s of ['.nm', '.ag', '.rd', '.open']) assert.doesNotMatch(rules, new RegExp(`\\${s}[,)]`), s);
});
