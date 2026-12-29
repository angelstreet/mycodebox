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

// The update of the desktop app itself is the build for the system that app runs on (its user agent names it).
// latest.versions gives each system's own build version (builds can differ across systems), falling back to latest.version.
const appBuild = (ua, latest) => {
  const os = /Windows NT/.test(ua) ? 'windows' : /Linux|X11/.test(ua) && !/Mac OS X/.test(ua) ? 'linux' : 'mac';
  const how = os === 'windows' ? 'run the installer'
    : os === 'linux' ? 'make the AppImage executable and run it' : 'open the .dmg and drag mycodebox to Applications';
  const url = latest?.downloads?.[os] ?? (os === 'mac' ? latest?.download : undefined);
  return [url, latest?.versions?.[os] || latest?.version, how];
};

// latest: { version, download, downloads, versions } from /api/desktop/latest. -> HTML of the corner label, '' outside the desktop app.
export function desktopBadgeHtml(ua, latest) {
  const v = desktopVersion(ua);
  if (v === null) return '';
  const mine = v || 'old build';
  const [url, ver, how] = appBuild(ua, latest);
  if (!ver || !newerThan(ver, v) || !url) return `<span class="dv-ver" title="mycodebox desktop app">${esc(mine)}</span>`;
  return `<a class="dv-ver dv-up" href="${esc(url)}" target="_blank" rel="noopener" title="Download the new desktop app, then ${how}">${esc(mine)} · update to ${esc(ver)} ↓</a>`;
}

// The web app's version, x.x.x (owner 2026-12-18: "version of our app is x.x.x"); the commit it runs is in the tooltip.
export function webBadgeHtml(version, commit = '') {
  if (!version) return '';
  const tip = `mycodebox web app${commit ? `, commit ${String(commit).slice(0, 7)}` : ''}`;
  return `<span class="dv-ver" title="${esc(tip)}">${esc(version)}</span>`;
}

// The ⋮ menu's "Download app" row on the web and in the desktop app (owner 2026-12-19: "no autodetect, the user chooses"):
// every system in a fixed order; a build here is a link, a system without one is greyed. desk/android: /api/*/latest.
const SYSTEMS = [['mac', 'Mac'], ['windows', 'Windows'], ['linux', 'Linux'], ['android', 'Android']];

// The GitHub mark next to "Download app": opens the project in a new page.
const GITHUB_LINK = '<a class="dl-gh" href="https://github.com/angelstreet/mycodebox" target="_blank" rel="noopener" title="mycodebox on GitHub" aria-label="mycodebox on GitHub">'
  + '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg></a>';

export function downloadMenuHtml(desk, android) {
  const dl = (url, version) => (url ? { download: url, version } : null);
  const v = (os) => desk?.versions?.[os] || desk?.version;
  const builds = { mac: dl(desk?.downloads?.mac ?? desk?.download, v('mac')), windows: dl(desk?.downloads?.windows, v('windows')),
    linux: dl(desk?.downloads?.linux, v('linux')), android: dl(android?.download, android?.version) };
  const list = SYSTEMS.map(([id, name]) => {
    const b = builds[id];
    return b
      ? `<a class="av-up" href="${esc(b.download)}" target="_blank" rel="noopener" title="${esc(name)} app ${esc(b.version)}">${name}</a>`
      : `<span class="dl-none" title="no ${name} build yet">${name}</span>`;
  });
  return `<span class="av-ver">Download app</span>${GITHUB_LINK}<span class="dl-list">${list.join('')}</span>`;
}

// Bottom right: the desktop app's version (with an update link), or the web app's version. menuEl: the ⋮ menu row.
export async function showDesktopVersion({ ua = navigator.userAgent, getJson, doc = document, menuEl = null } = {}) {
  if (/Android/i.test(ua)) return;   // the Android app has its own row (android-version.js)
  const get = (u) => getJson(u, 5000).catch(() => null);
  const [latest, android, health] = await Promise.all([get('/api/desktop/latest'), get('/api/android/latest'),
    desktopVersion(ua) === null ? get('/api/health') : null]);
  const html = desktopVersion(ua) === null ? webBadgeHtml(health?.version, health?.runningCommit) : desktopBadgeHtml(ua, latest);
  if (html) {
    const el = doc.createElement('div');
    el.className = 'dv-corner';
    el.innerHTML = html;
    doc.body.appendChild(el);
  }
  if (menuEl) {
    const row = downloadMenuHtml(latest, android);
    menuEl.innerHTML = row;
    menuEl.classList.toggle('hidden', !row);
  }
}
