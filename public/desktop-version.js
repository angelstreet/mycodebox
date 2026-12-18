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
  if (!latest?.version || !newerThan(latest.version, v) || !latest.download) return `<span class="dv-ver" title="mycodebox desktop app">${esc(mine)}</span>`;
  return `<a class="dv-ver dv-up" href="${esc(latest.download)}" target="_blank" rel="noopener" title="Download the new desktop app, open the .dmg and drag mycodebox to Applications">${esc(mine)} · update to ${esc(latest.version)} ↓</a>`;
}

// The web app's version, x.x.x (owner 2026-12-18: "version of our app is x.x.x"); the commit it runs is in the tooltip.
export function webBadgeHtml(version, commit = '') {
  if (!version) return '';
  const tip = `mycodebox web app${commit ? `, commit ${String(commit).slice(0, 7)}` : ''}`;
  return `<span class="dv-ver" title="${esc(tip)}">${esc(version)}</span>`;
}

// The ⋮ menu's "Download app" row on the web and in the desktop app (owner 2026-12-18): only the build for the system the
// browser runs on (owner: "on Windows, why show Android?"). Only a Mac build exists; Android has its own row
// (android-version.js), so Windows, Linux and iPhone get no row. desk: the /api/desktop/latest answer.
export function userOs(ua = '') {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  if (/Windows/i.test(ua)) return 'windows';
  return /Linux|X11/i.test(ua) ? 'linux' : '';
}

export function downloadMenuHtml(ua, desk) {
  if (userOs(ua) !== 'mac' || !desk?.download) return '';
  return `<span class="av-ver">Download app</span><a class="av-up" href="${esc(desk.download)}" target="_blank" rel="noopener" title="Open the .dmg and drag mycodebox to Applications">Mac ${esc(desk.version)}</a>`;
}

// Bottom right: the desktop app's version (with an update link), or the web app's version. menuEl: the ⋮ menu row.
export async function showDesktopVersion({ ua = navigator.userAgent, getJson, doc = document, menuEl = null } = {}) {
  if (/Android/i.test(ua)) return;   // the Android app has its own row (android-version.js)
  const get = (u) => getJson(u, 5000).catch(() => null);
  const [latest, health] = await Promise.all([get('/api/desktop/latest'),
    desktopVersion(ua) === null ? get('/api/health') : null]);
  const html = desktopVersion(ua) === null ? webBadgeHtml(health?.version, health?.runningCommit) : desktopBadgeHtml(ua, latest);
  if (html) {
    const el = doc.createElement('div');
    el.className = 'dv-corner';
    el.innerHTML = html;
    doc.body.appendChild(el);
  }
  if (menuEl) {
    const row = downloadMenuHtml(ua, latest);
    menuEl.innerHTML = row;
    menuEl.classList.toggle('hidden', !row);
  }
}
