// The Android app's version at the bottom of the ⋮ menu, and an Update button when the server has a newer APK
// (owner 2026-12-16). Chrome gives the installed version through getInstalledRelatedApps(): the web manifest names the
// package (android-apk.js) and the app and the site vouch for each other (assetlinks.json).
import { newerThan } from './desktop-version.js';
import { isAppWindow } from './external-links.js';
import { esc } from './escape.js';

// Always three numbers (owner 2026-12-16): an APK built as "5" reads 5.0.0.
const xyz = (v) => (/^\d+(\.\d+)?$/.test(v) ? `${v}.0.0`.split('.').slice(0, 3).join('.') : v);

// installed: the version, '' = in the app but not readable, null = no app here. latest: { version, download } | null.
export function androidVersionHtml(installed, latest) {
  if (installed === null) return '';
  const label = `<span class="av-ver">Version ${installed ? esc(xyz(installed)) : 'unknown'}</span>`;
  if (!latest?.version || !latest.download || !newerThan(latest.version, installed)) return label;
  return `${label}<span>-</span><button type="button" class="av-up" data-href="${esc(latest.download)}" title="Download the new app, then open the file to install it">Update ${esc(xyz(latest.version))}</button>`;
}

export async function installedAndroidVersion(win = window, pkg = '') {
  if (!/Android/i.test(win.navigator.userAgent)) return null;
  let apps = [];
  try { apps = await win.navigator.getInstalledRelatedApps?.() || []; } catch {}
  const app = apps.find((a) => a.platform === 'play' && (!pkg || a.id === pkg));
  if (app) return app.version || '';
  return isAppWindow(win) ? '' : null;
}

export async function showAndroidVersion(el, { getJson, toast, win = window } = {}) {
  if (!/Android/i.test(win.navigator.userAgent)) return;
  let latest = null;
  try { latest = await getJson('/api/android/latest', 5000); } catch {}
  const html = androidVersionHtml(await installedAndroidVersion(win, latest?.package), latest);
  el.innerHTML = html;
  el.classList.toggle('hidden', !html);
  const up = el.querySelector('.av-up');
  if (up) up.onclick = () => { toast('downloading the new app: open the file to install it'); win.location.href = up.dataset.href; };
}
