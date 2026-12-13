// The Mac desktop app's version, bottom right, and an update link when a newer build exists (owner 2026-12-13:
// "show the version bottom right, versioning, and a way to see an update and click to install the new one").
// The app shell never updates itself (the dashboard it loads does): its link routing only changes with a new .dmg.
// Electron puts "<app name>/<version>" before "Chrome/" in its user agent, in every build, old ones included.

export function desktopVersion(ua = '') {
  if (!/\bElectron\//.test(ua)) return null;
  const m = /\b[\w.-]+\/(\d+\.\d+\.\d+)\s+Chrome\//.exec(ua);
  return m ? m[1] : '';   // '' = the desktop app, version not readable
}

export function newerThan(a, b) {   // is version a newer than b? '' / null counts as oldest
  const p = (v) => String(v || '0.0.0').split('.').map((n) => Number(n) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// latest: { version, download } from /api/desktop/latest. -> HTML of the corner label, '' outside the desktop app.
export function desktopBadgeHtml(ua, latest) {
  const v = desktopVersion(ua);
  if (v === null) return '';
  const mine = v || 'old build';
  if (!latest?.version || !newerThan(latest.version, v) || !latest.download) return `<span class="dv-ver" title="mycodebox desktop app">app ${esc(mine)}</span>`;
  return `<a class="dv-ver dv-up" href="${esc(latest.download)}" target="_blank" rel="noopener" title="Download the new desktop app, open the .dmg and drag mycodebox to Applications">app ${esc(mine)} · update to ${esc(latest.version)} ↓</a>`;
}

export async function showDesktopVersion({ ua = navigator.userAgent, getJson, doc = document } = {}) {
  if (desktopVersion(ua) === null) return;
  let latest = null;
  try { latest = await getJson('/api/desktop/latest', 5000); } catch {}
  const el = doc.createElement('div');
  el.className = 'dv-corner';
  el.innerHTML = desktopBadgeHtml(ua, latest);
  doc.body.appendChild(el);
}
