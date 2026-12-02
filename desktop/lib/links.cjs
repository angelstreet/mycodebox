'use strict';
// Where a link goes: the system browser, the app window, or nowhere. No Electron import: tests run it as is.
// Owner 2026-12-01 (replaces 2026-11-29): a page or file of the dashboard's own server opens in a new window of the app;
// a link to any other site opens in the computer's normal browser.
const { sameOrigin } = require('./config.cjs');

// Server paths that are content, not the dashboard: shared pages, agents' files, the full-tab file viewer, the mockups.
const CONTENT = /^\/(p|files|files-in)(\/|$)|^\/(view|page-preview)\.html$/;

const webUrl = (target) => {
  try { const u = new URL(target); return u.protocol === 'http:' || u.protocol === 'https:' ? u : null; } catch { return null; }
};

// A new window (window.open, target=_blank, cmd / shift / middle click): always a clicked link. -> 'window' | 'browser' | 'deny'.
// Only http(s) is ever handed to the system or loaded.
function newWindowRoute(target, serverUrl) {
  const u = webUrl(target);
  if (!u) return 'deny';
  return serverUrl && sameOrigin(u.href, serverUrl) ? 'window' : 'browser';
}

// The app window navigating itself. -> 'app' | 'window' | 'browser' | 'deny'. The rest of the server (dashboard, a sign-in page) stays.
function navigationRoute(target, serverUrl) {
  if (String(target).startsWith('file:')) return 'app';   // the setup page
  const u = webUrl(target);
  if (!u) return 'deny';
  if (!serverUrl || !sameOrigin(u.href, serverUrl)) return 'browser';
  return CONTENT.test(u.pathname) ? 'window' : 'app';
}

module.exports = { newWindowRoute, navigationRoute };
