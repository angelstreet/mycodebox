import test from 'node:test';
import assert from 'node:assert/strict';
import { opensInNewTab, browserUrl, installLinkGuard, trackPlainPort, isAppWindow } from '../public/external-links.js';

// Owner 2026-12-07: every http(s) link in mycodebox opens in a new browser tab, from any view; one guard enforces it.
const APP = 'https://box.example.ts.net/?s=work';

test('a link leaving the dashboard opens in a new tab; the dashboard\'s own links do not', () => {
  assert.equal(opensInNewTab('http://127.0.0.1:8901/', APP), true);
  assert.equal(opensInNewTab('https://elsewhere.test/a', APP), true);
  assert.equal(opensInNewTab('/p/report/index.html', APP), true);
  assert.equal(opensInNewTab('/files/work/a.png', APP), true);
  assert.equal(opensInNewTab('/view.html?s=work&p=a.md', APP), true);
  assert.equal(opensInNewTab('/?s=other', APP, true), true);   // asked for a new tab
  assert.equal(opensInNewTab('/?s=other', APP), false);
  assert.equal(opensInNewTab('#x', APP), false);
  assert.equal(opensInNewTab('mailto:a@example.test', APP), false);
  assert.equal(opensInNewTab('javascript:void 0', APP), false);
});

test('from the installed app, the app\'s own address goes to the plain port; other addresses are kept', () => {
  const o = { standalone: true, plainPort: '7777' };
  assert.equal(browserUrl('/p/r/index.html?a=1#h', APP, o), 'http://box.example.ts.net:7777/p/r/index.html?a=1#h');
  assert.equal(browserUrl('http://127.0.0.1:8901/', APP, o), 'http://127.0.0.1:8901/');
  assert.equal(browserUrl('/p/r/', APP, { standalone: false, plainPort: '7777' }), 'https://box.example.ts.net/p/r/');
  assert.equal(browserUrl('/p/r/', APP, { standalone: true, plainPort: '' }), 'https://box.example.ts.net/p/r/');
  assert.equal(browserUrl('/p/r/', 'http://box:7777/', o), 'http://box:7777/p/r/');
});

// A minimal DOM: enough for the guard's click path.
function fakeDom(href, attrs = {}) {
  const a = { href: new URL(href, APP).href, target: attrs.target || '', rel: attrs.rel || '', getAttribute: (k) => (k === 'href' ? href : null),
    closest(sel) { if (sel === 'a[href]') return a; return attrs.handled && sel.includes(attrs.handled) ? a : null; } };
  const listeners = {}; const opened = [];
  const doc = { addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: () => {} };
  const win = { location: { href: APP }, open: (...args) => { opened.push(args); return null; } };
  const click = (type = 'click', button = 0) => { const e = { type, button, defaultPrevented: false, target: { closest: (s) => a.closest(s) }, preventDefault() { this.defaultPrevented = true; } }; listeners[type](e); return e; };
  return { a, doc, win, opened, click };
}

test('the guard gives any outside link target=_blank, whoever rendered it', () => {
  const d = fakeDom('http://127.0.0.1:8901/');
  installLinkGuard({ win: d.win, doc: d.doc });
  const e = d.click();
  assert.equal(e.defaultPrevented, false);
  assert.equal(d.a.target, '_blank');
  assert.match(d.a.rel, /noopener/);
});

test('the guard leaves in-app links and file-panel links alone', () => {
  const inApp = fakeDom('/?s=other');
  installLinkGuard({ win: inApp.win, doc: inApp.doc });
  inApp.click(); assert.equal(inApp.a.target, '');
  const panel = fakeDom('/view.html?s=work&p=a.md', { target: '_blank', handled: 'a.rd-path' });
  installLinkGuard({ win: panel.win, doc: panel.doc, standalone: true, plainPort: () => '7777' });
  assert.equal(panel.click().defaultPrevented, false);
  assert.equal(panel.opened.length, 0);
});

test('in the installed app a server page opens on the plain port in the browser, not an app window', () => {
  const d = fakeDom('/p/report/index.html', { target: '_blank' });
  installLinkGuard({ win: d.win, doc: d.doc, standalone: true, plainPort: () => '7777' });
  assert.equal(d.click().defaultPrevented, true);
  assert.deepEqual(d.opened, [['http://box.example.ts.net:7777/p/report/index.html', '_blank', 'noopener']]);
  d.click('auxclick', 1);
  assert.equal(d.opened.length, 2);
});

test('window.open of a server page from the installed app goes to the plain port too', () => {
  const d = fakeDom('#');
  installLinkGuard({ win: d.win, doc: d.doc, standalone: true, plainPort: () => '7777' });
  d.win.open('/files/work/a.png', '_blank', 'noopener');
  d.win.open('http://127.0.0.1:8901/', '_blank', 'noopener');
  d.win.open('/?s=x', 'other');
  assert.deepEqual(d.opened, [
    ['http://box.example.ts.net:7777/files/work/a.png', '_blank', 'noopener'],
    ['http://127.0.0.1:8901/', '_blank', 'noopener'],
    ['/?s=x', 'other', undefined],
  ]);
});

test('the installed app keeps the plain port: stored port at once, a failed health call is retried', async () => {
  const store = new Map([['ghosty.plainPort', '7777']]);
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const timers = []; let calls = 0;
  const get = trackPlainPort({ fetchPort: () => { calls++; return calls < 3 ? Promise.reject(new Error('restarting')) : Promise.resolve(7778); }, storage, later: (f, ms) => timers.push([f, ms]) });
  assert.equal(get(), '7777');   // the last port seen, before any answer
  for (let i = 0; i < 2; i++) { await new Promise((r) => setImmediate(r)); timers.shift()[0](); }
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 3);
  assert.equal(get(), '7778');
  assert.equal(store.get('ghosty.plainPort'), '7778');
  const fresh = trackPlainPort({ fetchPort: () => Promise.reject(new Error('down')), storage: null, later: () => {} });
  assert.equal(fresh(), '');
});

test('the Mac desktop app and the installed web app both count as an app window; a browser tab does not', () => {
  const w = (o = {}) => ({ matchMedia: () => ({ matches: !!o.standalone }), navigator: { userAgent: o.ua || 'Mozilla/5.0 Chrome/140' }, document: { referrer: '' }, desktop: o.desktop });
  assert.equal(isAppWindow(w()), false);
  assert.equal(isAppWindow(w({ standalone: true })), true);
  assert.equal(isAppWindow(w({ desktop: {} })), true);
  assert.equal(isAppWindow(w({ ua: 'Mozilla/5.0 mycodebox-desktop/0.1.2 Chrome/130 Electron/33.0.0' })), true);
});
