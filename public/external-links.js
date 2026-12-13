// Every http(s) link opens in a new browser tab (owner 2026-12-07: "any url link always opens in a new browser";
// it kept regressing one view at a time). One guard for the whole dashboard instead of a target="_blank" per renderer:
// - a link that leaves the dashboard (another address, or a server page / file: /p/, /files/, /view.html ...) always
//   gets target="_blank" rel="noopener", whoever rendered it;
// - in the installed app (standalone) a link to the app's own address would open in a small app window, not the
//   browser: it goes to the same server on its plain port, another address, so the browser takes it (owner 2026-12-06).
//   window.open(url, '_blank') gets the same rewrite (terminal links, media links).
// The dashboard's own links (/?s=x with a click handler, href="#") and file-panel links (.rd-path) are left alone.

// Mirrors desktop/lib/links.cjs: server paths that are content, not the dashboard.
const CONTENT = /^\/(p|files|files-in|downloads)(\/|$)|^\/(view|page-preview)\.html$/;
const APP_HANDLED = 'a.rd-path, [data-a], [data-dv-open], [data-lv-open], [data-iv-open], [download]';

const webUrl = (href, base) => {
  try { const u = new URL(href, base); return u.protocol === 'http:' || u.protocol === 'https:' ? u : null; } catch { return null; }
};

// Does a click on this link belong in a new browser tab? href as written, origin = location.href, blank = it says _blank.
export function opensInNewTab(href, origin, blank = false) {
  if (!href || String(href).startsWith('#')) return false;
  const u = webUrl(href, origin);
  if (!u) return false;
  const o = webUrl(origin);
  if (!o || u.origin !== o.origin) return true;
  return blank || CONTENT.test(u.pathname);
}

// The URL to open from the installed app: the app's own address moves to the server's plain port (another address,
// so the browser takes it, not an app window); any other address is kept.
export function browserUrl(href, origin, { standalone = false, plainPort = '' } = {}) {
  const u = webUrl(href, origin);
  if (!u) return href;
  const o = webUrl(origin);
  if (!standalone || !plainPort || !o || u.origin !== o.origin) return u.href;
  if (o.protocol === 'http:' && String(o.port || 80) === String(plainPort)) return u.href;   // already the plain port
  return `http://${o.hostname}:${plainPort}${u.pathname}${u.search}${u.hash}`;
}

export function installLinkGuard({ win = window, doc = document, standalone = false, plainPort = () => '' } = {}) {
  const open = win.open.bind(win);
  const rewrite = (url) => browserUrl(String(url), win.location.href, { standalone, plainPort: plainPort() });
  win.open = (url, target, features) => (url && (!target || target === '_blank') && opensInNewTab(String(url), win.location.href, true)
    ? open(rewrite(url), '_blank', features ?? 'noopener') : open(url, target, features));
  const onClick = (e) => {
    if (e.defaultPrevented || (e.type === 'click' && e.button !== 0) || (e.type === 'auxclick' && e.button !== 1)) return;
    const a = e.target?.closest?.('a[href]');
    if (!a || a.closest(APP_HANDLED)) return;
    const href = a.getAttribute('href');
    if (!opensInNewTab(href, win.location.href, a.target === '_blank')) return;
    const url = rewrite(a.href || href);
    if (standalone && url !== webUrl(href, win.location.href)?.href) {   // the app's own address: open the plain port
      e.preventDefault(); open(url, '_blank', 'noopener'); return;
    }
    a.target = '_blank';
    if (!/\bnoopener\b/.test(a.rel)) a.rel = `${a.rel ? a.rel + ' ' : ''}noopener`.trim();
  };
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('auxclick', onClick, true);
  return () => { doc.removeEventListener('click', onClick, true); doc.removeEventListener('auxclick', onClick, true); win.open = open; };
}

// The installed app's plain port, known at every click (owner 2026-12-13 regression: one /api/health call at load, failed
// during a deploy restart, left a long-lived app window with no port, so every page opened in an app window again).
// The last port seen is kept in storage, so a reload works at once; the fetch retries until it succeeds.
export const PLAIN_PORT_KEY = 'ghosty.plainPort';
export function trackPlainPort({ fetchPort, storage = null, later = setTimeout, retryMs = 5000, maxMs = 60000 } = {}) {
  let port = '';
  try { port = String(storage?.getItem(PLAIN_PORT_KEY) || ''); } catch {}
  const attempt = (wait) => Promise.resolve().then(fetchPort).then((p) => {
    if (!/^\d+$/.test(String(p || ''))) throw new Error('no port');
    port = String(p);
    try { storage?.setItem(PLAIN_PORT_KEY, port); } catch {}
  }).catch(() => { later(() => attempt(Math.min(wait * 2, maxMs)), wait); });
  attempt(retryMs);
  return () => port;
}

// A window where a same-address link would open inside the app, not the browser: the installed web app, or the Mac
// desktop app (an older build opens its own server's pages in an app window; owner 2026-12-13).
export function isAppWindow(win = window) {
  const standalone = !!win.matchMedia?.('(display-mode: standalone)')?.matches || win.navigator?.standalone === true
    || String(win.document?.referrer || '').startsWith('android-app://');
  return standalone || !!win.desktop || /\bElectron\//.test(String(win.navigator?.userAgent || ''));
}
