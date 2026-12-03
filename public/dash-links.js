// A dashboard link written as a loopback URL (http://127.0.0.1:7777/?usage-page=1) works on the box and nowhere
// else: the owner reads the card on their phone, where 127.0.0.1 is the phone itself. Such a link is rewritten to
// the origin the reader is on (the tailnet base URL), so it opens wherever it is clicked.
//
// Only the dashboard's own port is rewritten. Another local service (Langfuse on 8099, a dev server) keeps its
// address, and a link that already points at the tailnet is left alone.
//
// Shared by the browser (public/term-links.js, public/md.js) and by the server (push.js: the text of a push is
// read on the owner's phone).

// The dashboard's port (server.js: PORT || 7777).
export const DASH_PORT = 7777;

const LOOPBACK = /^(?:localhost\.?|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i;

// The reader's origin: the browser's origin in the page, PUBLIC_URL on the server. '' when unknown: nothing is
// rewritten then (a link stays as the agent wrote it).
export function readerOrigin(env = globalThis) {
  return String(env?.location?.origin || '').trim().replace(/\/+$/, '');
}

// One URL -> the URL to open. url unchanged when it is not a dashboard loopback URL.
export function dashboardUrl(url, origin, port = DASH_PORT) {
  const base = String(origin || '').trim().replace(/\/+$/, '');
  if (!base) return url;
  let u, b;
  try { u = new URL(url); b = new URL(base); } catch { return url; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
  if (!LOOPBACK.test(u.hostname)) return url;
  if (u.port !== String(port)) return url;
  return `${b.origin}${u.pathname}${u.search}${u.hash}`;
}

// Every dashboard loopback URL inside a text -> the same text with the tailnet origin. The path, the query and
// the punctuation around it are kept as they are.
export function dashboardText(text, origin, port = DASH_PORT) {
  const base = String(origin || '').trim().replace(/\/+$/, '');
  if (!base) return text;
  // the '@' guard: "http://127.0.0.1:7777@host/" is a userinfo, not the dashboard, and is left alone
  const re = new RegExp(`https?://(?:localhost\\.?|127(?:\\.\\d{1,3}){3}|\\[?::1\\]?):${port}(?![\\d@])`, 'gi');
  return String(text).replace(re, () => base);
}
