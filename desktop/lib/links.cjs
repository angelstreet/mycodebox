'use strict';
// Where a link goes: the system browser, or nowhere. No Electron import: tests run it as is.
// Owner 2026-12-03 (replaces 2026-12-01 and 2026-11-29): every http(s) link the app opens goes to the computer's
// normal browser, as a new page. The app never opens a second window of its own for a link.
const { sameOrigin } = require('./config.cjs');

// Server paths that are content, not the dashboard: shared pages, agents' files, the full-tab file viewer, the mockups.
const CONTENT = /^\/(p|files|files-in|downloads)(\/|$)|^\/(view|page-preview)\.html$/;

const webUrl = (target) => {
  try { const u = new URL(target); return u.protocol === 'http:' || u.protocol === 'https:' ? u : null; } catch { return null; }
};

// A new window (window.open, target=_blank, cmd / shift / middle click): always a clicked link. -> 'browser' | 'deny'.
// Only http(s) is ever handed to the system, and every http(s) link goes there: a page or file of the server included.
function newWindowRoute(target) { return webUrl(target) ? 'browser' : 'deny'; }

// The app window navigating itself. -> 'app' | 'browser' | 'deny'. The dashboard's own pages stay in the app window;
// every other http(s) link goes to the browser, a page or file of the server included.
function navigationRoute(target, serverUrl) {
  if (String(target).startsWith('file:')) return 'app';   // the setup page
  const u = webUrl(target);
  if (!u) return 'deny';
  if (serverUrl && sameOrigin(u.href, serverUrl) && !CONTENT.test(u.pathname)) return 'app';
  return 'browser';
}

module.exports = { newWindowRoute, navigationRoute };
