// Setup shared by the real-browser check scripts (send-ui, reader-width, term-links, reader-audio, ui-overflow, v2-ui):
// an isolated dashboard (temp HOME and GHOSTY_STATE_DIR, private tmux socket, free loopback port) and the headless browser.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';

export const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// the newest installed headless shell; with pwPath, the revision that playwright-core asks for when it is installed
export function headlessShell(pwPath = null) {
  let want = null;
  try { if (pwPath) want = JSON.parse(readFileSync(join(pwPath, 'browsers.json'), 'utf8')).browsers.find((b) => b.name === 'chromium-headless-shell')?.revision; } catch { /* any revision */ }
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
  const dirs = existsSync(base) ? readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort() : [];
  const pick = dirs.find((d) => d.endsWith(`-${want}`)) || dirs.at(-1);
  if (!pick) throw new Error(`no chromium_headless_shell in ${base}`);
  return join(base, pick, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
}

export async function launchChromium(pwPath, executablePath = headlessShell()) {
  const pw = await import(pathToFileURL(join(pwPath, 'index.mjs')));
  return (pw.default ?? pw).chromium.launch({ executablePath, headless: true });
}

// PASS / FAIL lines; failed() = how many failed
export function createChecker() {
  let failed = 0;
  return {
    check: (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); },
    failed: () => failed,
  };
}

// a private tmux server on its own socket: never the live one. -> the wrapper script (TMUX_BIN)
export function tmuxWrapper(work, sock) {
  const real = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find(existsSync) || 'tmux';
  const wrapper = join(work, 'tmux-wrapper.sh');
  writeFileSync(wrapper, `#!/bin/sh\nexec ${real} -L ${sock} "$@"\n`);
  chmodSync(wrapper, 0o755);
  return wrapper;
}

// temp state, HOME and tmux wrapper inside `work`
export function sandbox(work, sock) {
  const stateDir = join(work, 'state'), home = join(work, 'home');
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  return { work, stateDir, home, wrapper: tmuxWrapper(work, sock) };
}

// a minimal environment: nothing of the caller's reaches the test server
export const serverEnv = ({ work, home, wrapper, stateDir }, port, extra = {}) => ({
  PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: stateDir,
  TMUX_BIN: wrapper, TLS_KEY: join(work, 'none.pem'), TLS_CERT: join(work, 'none.pem'), ...extra,
});

// server.js of `root` as a child, its output kept for the error message
export function startServer(root, env) {
  const server = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  return { server, log: () => log };
}

// poll url until it answers ok, every 100 ms; -> false when it never did
export async function waitUp(url, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try { if ((await fetch(url)).ok) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
