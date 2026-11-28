// Runs a Python Playwright file of test/browser/. Skips only where Playwright or its browser is not installed (a cloud VM, a Mac).
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = () => ({ ...process.env, PYTHONDONTWRITEBYTECODE: '1' });
const PROBE = 'from playwright.sync_api import sync_playwright\nwith sync_playwright() as p: p.chromium.launch().close()';

export function noBrowser() {
  const r = spawnSync('python3', ['-c', PROBE], { env: env(), encoding: 'utf8', timeout: 120000 });
  if (r.status === 0) return false;
  const why = `${r.stderr || r.error?.message || ''}`;
  return /No module named|Executable doesn't exist|ENOENT/.test(why) ? 'Python Playwright or its browser is not installed here' : false;   // any other failure fails the test
}

export const runBrowser = (file) => new Promise((resolve) => {
  const p = spawn('python3', [join(root, 'test', 'browser', file)], { env: env(), timeout: 480000 });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => resolve({ code, out: out.slice(-3000) }));
});
