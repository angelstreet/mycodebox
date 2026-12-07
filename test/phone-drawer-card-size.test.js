// Phones (owner 2026-11-30): the Sessions drawer lists every session whatever filter is saved, manager-waiting sessions have a count,
// S / M / L is in the card header, and a message past one line gets the full width with the buttons beside the session selector.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const fn = (name) => { const i = app.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return app.slice(i, app.indexOf('\n}\n', i) + 2); };

test('drawer: phones list every unhidden session; the web list follows the filters', () => {
  const body = fn('layoutSide');
  const pick = body.slice(body.indexOf('const phone ='), body.indexOf("$('#sideFilterEmpty')"));
  const run = (phone) => runInNewContext(`${pick}\n({ list: [...visible], filtered })`, {
    phoneView: { matches: phone }, names: ['a', 'b', 'gone'], state: { layout: { hidden: ['gone'] } },
    visibleSessions: () => [{ name: 'a' }], anyFilter: () => true,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(run(true))), { list: ['a', 'b'], filtered: false });
  assert.deepEqual(JSON.parse(JSON.stringify(run(false))), { list: ['a'], filtered: true });
});

test('top bar: sessions waiting on the manager have their own count button', () => {
  assert.match(fn('renderSummary'), /counts = \{ waiting: 0, manager: 0,/);
  assert.match(fn('renderSummary'), /\['manager', counts\.manager, 'waiting on the manager'\]/);
});

test('S / M / L: in the dock on desktop, in the card header on a touch tablet, nowhere on a phone', () => {
  assert.match(app, /<button class="fsz" aria-label="Text size: medium"/);
  assert.match(app, /cell\.querySelector\('\.fsz'\)\.onclick = [^\n]*cycleSize\(\)[^\n]*\n  syncSizeBtn\(cell\);/);
  assert.match(css, /\.cell \.h \.fsz\{ display:none; \}/, 'the card header hides it unless a rule below shows it');
  // a phone's card header has no buttons at all (owner 2026-12-05): the size button is hidden in the dock and not shown in the header
  assert.match(css, /@media \(max-width: 720px\)\{\n  \.dock \.row > #sizeBtn\{ display:none; \}\n\}/);
  assert.match(css, /@media \(min-width: 721px\) and \(hover: none\) and \(pointer: coarse\)\{\n  \.dock \.row > #sizeBtn\{ display:none; \}\n  \.cell \.h \.fsz\{ display:inline-block;/, 'a touch tablet takes it in the card header');
  assert.match(app, /const phoneView = matchMedia\('\(max-width: 720px\), \(hover: none\) and \(pointer: coarse\)'\)/, 'the script calls a touch tablet a phone, as the CSS does');
});

test('composer on phones: send, mic and attach always sit right of the session selector, whatever the box holds', () => {
  const phone = css.slice(css.indexOf('/* phones: the send target gets its own wide slot'));
  for (const [id, order] of [['sendBtn', 2], ['micBtn', 3], ['attachBtn', 4]]) assert.ok(phone.includes(`.dock .row > #${id}{ order:${order}; }`), id);
  assert.match(phone, /\.dock \.row > \.tchip\{ order:1; flex:1 1 0;/);
  assert.match(phone, /\.dock \.row > #sendInput\{ order:5; flex:1 0 100%; \}/);
  assert.doesNotMatch(css, /\.row\.tall/, 'no second layout');
  const sendInput = { style: {}, scrollHeight: 400 };
  runInNewContext(`${fn('autoGrow')}\nautoGrow()`, { els: { sendInput }, window: { innerHeight: 800 } });
  assert.equal(sendInput.style.height, '240px', 'the box grows with its text, up to 30% of the screen');
});

test('back on a phone: a card opens the drawer, the drawer is home (press twice to exit); desktop keeps close-the-drawer', () => {
  const run = ({ phone, dockable = false, side = false, mode = 'card', prevMode = 'card' }) => {
    const did = [];
    const state = { side, mode, prevMode, reading: false };
    const handled = runInNewContext(`${app.slice(app.indexOf('const drawerIsHome ='), app.indexOf('\n', app.indexOf('const drawerIsHome =')))}\n${fn('handleBack')}\nhandleBack()`, {
      state, phoneView: { matches: phone }, dockMQ: { matches: dockable }, sheetEl: null, closeFilePanel: () => false, closeImageViewer: () => false, $: () => null,
      document: { querySelector: () => null }, openSide: () => did.push('open'), closeSide: () => did.push('close'), setMode: (m) => did.push(m),
    });
    return [handled, ...did];
  };
  assert.deepEqual(run({ phone: true }), [true, 'open']);
  assert.deepEqual(run({ phone: true, prevMode: 'list' }), [true, 'open']);
  assert.deepEqual(run({ phone: true, side: true }), [false]);
  assert.deepEqual(run({ phone: false, side: true }), [true, 'close']);
  assert.deepEqual(run({ phone: false, mode: 'grid' }), [false]);
  assert.match(app, /\nif \(drawerIsHome\(\) && !location\.search\) openSide\(\);/, 'the app opens on home');
});

test('a row waiting on the manager shows its quiet time, never "offline"', () => {
  const badge = (s) => runInNewContext(`${app.slice(app.indexOf('function badgeText('), app.indexOf('\n', app.indexOf('function badgeText(')))}\n${fn('stateText')}\nbadgeText('a')`, {
    state: { status: { a: { lastActivitySec: 420 } }, statusAt: Date.now(), sentAt: {} }, vstateOf: () => s, fmtDur: (x) => `${Math.round(x / 60)}m`, fmtShort: () => '',
  });
  assert.equal(badge('manager'), '7m');
  assert.equal(badge('starter'), '7m', 'needs starter shows its age, not a cut "starte" (bug-97cec455)');
  assert.equal(badge('offline'), 'offline');
});
