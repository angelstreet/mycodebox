// The Mac app's .dmg on this host (owner 2026-12-13, approved suggestion 2 of navskel-html-links-new-tab:
// "Have the desktop CI build put each new .dmg on codebox automatically, so the update link never points at an
// old file").
//
// This server is tailnet-only, so a GitHub runner cannot write to it; the flow is a pull, not a push:
//   1. desktop-mac.yml builds on every push to main that touches desktop/ (and on manual dispatch), and keeps
//      the unsigned universal .dmg as the run's `mycodebox-desktop-dmg` artifact.
//   2. this module asks gh for the newest successful run on main and, when it is not the build already
//      installed, downloads that artifact into <state>/desktop/, then removes the builds it replaces.
// server.js serves /downloads/mycodebox-desktop.dmg from exactly `mycodebox-<desktop/package.json version>-
// universal.dmg`, so a missing or mismatched file hides the update link instead of offering an old one.
// The module also runs alone for a manual catch-up: `node desktop-artifact.js --once`.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isEntry } from './scripts/is-entry.js';

const execFileAsync = promisify(execFile);

export const REPO = 'angelstreet/mycodebox';
export const WORKFLOW = 'desktop-mac.yml';
export const ARTIFACT = 'mycodebox-desktop-dmg';
export const DMG_RE = /^mycodebox-(\d+\.\d+\.\d+)-universal\.dmg$/;
// Windows and Linux (owner 2026-12-19): built by desktop-win-linux.yml, one artifact each, their own marker file.
// mac stays the default target, with its old marker name, so an installed .dmg is not fetched again.
export const TARGETS = {
  mac: { workflow: WORKFLOW, artifact: ARTIFACT, re: DMG_RE, marker: 'synced.json' },
  windows: { workflow: 'desktop-win-linux.yml', artifact: 'mycodebox-desktop-win', re: /^mycodebox-(\d+\.\d+\.\d+)-setup\.exe$/, marker: 'synced-windows.json' },
  linux: { workflow: 'desktop-win-linux.yml', artifact: 'mycodebox-desktop-linux', re: /^mycodebox-(\d+\.\d+\.\d+)\.AppImage$/, marker: 'synced-linux.json' },
};
export const POLL_MS = 10 * 60 * 1000;      // one cheap `gh run list` per tick; a finished build shows up within it
const LIST_TIMEOUT_MS = 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const MIN_DMG_BYTES = 1024 * 1024;          // a truncated or empty artifact never replaces a working one

const short = (e) => String(e?.stderr || e?.message || e || 'error').trim().replace(/\s+/g, ' ').slice(0, 300);

// "mycodebox-0.1.3-universal.dmg" -> "0.1.3"; anything else -> null.
export function versionOfDmg(name, re = DMG_RE) {
  const m = re.exec(String(name || ''));
  return m ? m[1] : null;
}

// The newest build of a target actually in <state>/desktop: { file, version } or null.
// The server serves whatever build exists, not only one matching desktop/package.json (owner 2026-12-29):
// a version bump before CI finishes must not grey out the builds already on disk.
export function newestBuild(dir, re) {
  let best = null;
  let names = [];
  try { names = readdirSync(dir); } catch { return null; }
  for (const f of names) {
    const m = re.exec(f);
    if (m && (!best || semverCmp(m[1], best.version) > 0)) best = { file: f, version: m[1] };
  }
  return best;
}

// Pure. Compare two x.y.z versions number by number.
export function semverCmp(a, b) {
  const p = (v) => String(v || '0.0.0').split('.').map((n) => Number(n) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

// Pure. The .dmg among a downloaded artifact's files (highest version if the artifact ever carries two).
export function pickDmg(names, re = DMG_RE) {
  const dmgs = (names || []).map(String).filter((n) => re.test(n));
  if (!dmgs.length) return null;
  return dmgs.sort((a, b) => semverCmp(versionOfDmg(b, re), versionOfDmg(a, re)))[0];
}

// Pure. `gh run list --json` output -> rows; unreadable output is no run at all.
export function parseRuns(out) {
  try {
    const rows = JSON.parse(String(out || ''));
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

// Pure. The newest completed, successful run (gh 2.23 has no --status filter, so the rows are filtered here).
// A run that is still queued or running is skipped: its artifact does not exist yet.
export function newestSuccess(runs) {
  return (runs || []).find((r) => r && (r.status || 'completed') === 'completed' && r.conclusion === 'success') || null;
}

// Pure. Download when the run is a real id that is not the one already installed, or when the installed .dmg is gone
// (2026-12-19: the file was deleted, the marker stayed, so the menu offered no Mac download for days). has: the file exists.
export function shouldDownload(marker, run, has = true) {
  const id = run?.databaseId == null ? '' : String(run.databaseId);
  return !!id && (id !== String(marker?.runId || '') || !has);
}

async function ghCall(args, opts = {}) {
  const { stdout } = await execFileAsync('gh', args, { timeout: opts.timeoutMs || LIST_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
  return stdout;
}

// One check-and-sync pass. Never throws; `state` is synced | current | none | error.
// `call(args, { timeoutMs })` is injectable so the test runs without gh or the network.
export async function runSync({ stateDir, repo = REPO, call = ghCall, log = () => {}, now = Date.now, minBytes = MIN_DMG_BYTES, target = 'mac' } = {}) {
  if (!stateDir) return { state: 'error', error: 'no state dir' };
  const T = TARGETS[target];
  if (!T) return { state: 'error', error: `unknown target ${target}` };
  const dir = join(stateDir, 'desktop');
  const markerFile = join(dir, T.marker);
  let marker = {};
  try { marker = JSON.parse(readFileSync(markerFile, 'utf8')); } catch { /* first sync */ }

  let run;
  try {
    run = newestSuccess(parseRuns(await call(['run', 'list', '--repo', repo, '--workflow', T.workflow, '--branch', 'main',
      '--limit', '20', '--json', 'databaseId,headSha,conclusion,status,createdAt'])));
  } catch (e) {
    return { state: 'error', error: `gh run list: ${short(e)}` };
  }
  if (!run) return { state: 'none' };
  if (!shouldDownload(marker, run, !!marker.file && existsSync(join(dir, marker.file)))) return { state: 'current', runId: String(run.databaseId) };

  let tmp = '';
  try {
    mkdirSync(dir, { recursive: true });
    tmp = mkdtempSync(join(dir, '.incoming-'));
    await call(['run', 'download', String(run.databaseId), '--repo', repo, '--name', T.artifact, '--dir', tmp],
      { timeoutMs: DOWNLOAD_TIMEOUT_MS });
    const name = pickDmg(readdirSync(tmp), T.re);
    if (!name) throw new Error(`no ${T.re.source} in the artifact`);
    const size = statSync(join(tmp, name)).size;
    if (size < minBytes) throw new Error(`the artifact dmg is only ${size} bytes`);
    const version = versionOfDmg(name, T.re);
    // Install first (a same-version rebuild replaces its file atomically), then drop the builds it replaces.
    renameSync(join(tmp, name), join(dir, name));
    for (const f of readdirSync(dir)) if (f !== name && T.re.test(f)) rmSync(join(dir, f), { force: true });
    const rec = { runId: String(run.databaseId), headSha: run.headSha || '', version, file: name, at: now() };
    writeFileSync(`${markerFile}.tmp`, JSON.stringify(rec));
    renameSync(`${markerFile}.tmp`, markerFile);
    log(`installed ${name} (run ${run.databaseId}, ${(size / 1048576).toFixed(1)} MB)`);
    return { state: 'synced', ...rec };
  } catch (e) {
    return { state: 'error', error: `sync: ${short(e)}` };
  } finally {
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
}

// Default on for the live service. A test or alternate server with its own GHOSTY_STATE_DIR stays off unless asked.
export function syncEnabled(env = process.env) {
  const v = String(env.GHOSTY_DESKTOP_SYNC || '').toLowerCase();
  if (['off', '0', 'no', 'false'].includes(v)) return false;
  if (['on', '1', 'yes', 'true'].includes(v)) return true;
  return !env.GHOSTY_STATE_DIR;
}

// Start the periodic sync on the live server; returns { tick, stop } or null when disabled.
export function startDesktopArtifactSync({ stateDir, repo = REPO, env = process.env, log = () => {}, call, now, intervalMs } = {}) {
  if (!syncEnabled(env) || !stateDir) return null;
  let busy = false;
  const last = {};
  const say = (m, key = '') => { if (m !== last[key]) { last[key] = m; log(m); } };   // a stuck error is not repeated every tick
  const tick = async () => {
    if (busy) return;                                            // a 180 MB download may outlast one interval
    busy = true;
    try {
      for (const target of Object.keys(TARGETS)) {
        const r = await runSync({ stateDir, repo, call, now, target, log: (m) => log(`${target}: ${m}`) });
        if (r.state === 'error') say(`${target}: error: ${r.error}`, target);
        else say(`${target}: ${r.state === 'current' ? 'current' : r.version ? `${r.state} ${r.version}` : r.state}`, target);
      }
    } catch (e) {
      say(`error: ${short(e)}`, '*');
    } finally { busy = false; }
  };
  const ms = Math.max(60_000, Number(intervalMs || env.GHOSTY_DESKTOP_SYNC_MS) || POLL_MS);
  const first = setTimeout(tick, 15_000);                        // let boot finish; also catches up after a restart
  first.unref?.();
  const timer = setInterval(tick, ms);
  timer.unref?.();
  return { tick, stop: () => { clearTimeout(first); clearInterval(timer); } };
}

// `node desktop-artifact.js [--once] [--state <dir>]`: a manual catch-up, same code as the service.
export async function main(argv = []) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('usage: node desktop-artifact.js [--once] [--state <dir>]\n  download the newest desktop CI build into <state>/desktop');
    return 0;
  }
  const i = argv.indexOf('--state');
  const stateDir = (i >= 0 && argv[i + 1]) || process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  let failed = false;
  for (const target of Object.keys(TARGETS)) {
    const r = await runSync({ stateDir, target, log: (m) => console.log(`[desktop-artifact] ${target}: ${m}`) });
    console.log(`[desktop-artifact] ${target}: ${JSON.stringify(r)}`);
    if (r.state === 'error') failed = true;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && isEntry(import.meta.url, process.argv[1])) process.exitCode = await main(process.argv.slice(2));
