// A headless browser does not save the layout (2026-11-30, api-extras.js headlessLayoutRefused): through the real server on a temp state
// folder, refused by default and allowed on a test server that says GHOSTY_HEADLESS_LAYOUT=1. A person's browser saves either way.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { BROWSER_UA } from './helpers/dashboard.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HEADLESS = BROWSER_UA.replace('Chrome', 'HeadlessChrome');
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const children = [];
after(() => children.forEach((c) => c.kill('SIGKILL')));

async function serve(extra) {
  const base = tmp('headless-layout-'), state = join(base, 'state'), home = join(base, 'home'), sock = join(base, 'tmux');
  [state, home, sock].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', routerShadow: false, wakeShadow: false }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: sock, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
    GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), ...extra };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  const put = (agent, body) => fetch(`${url}/api/layout`, { method: 'PUT', headers: { 'content-type': 'application/json', 'user-agent': agent }, body: JSON.stringify(body) });
  const favs = async () => (await (await fetch(`${url}/api/layout`, { headers: { 'user-agent': HEADLESS } })).json()).favDirs;
  return { put, favs, file: join(state, 'layout.json') };
}

test('server: a headless layout save is refused and changes nothing; a browser saves', { timeout: 60_000 }, async () => {
  const s = await serve({});
  assert.equal((await s.put(BROWSER_UA, { favDirs: ['/home/x/mine'] })).status, 200);
  const before = readFileSync(s.file, 'utf8');
  const r = await s.put(HEADLESS, { favDirs: ['/home/x/headless'] });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).reason, 'headless');
  assert.equal(readFileSync(s.file, 'utf8'), before);
  assert.deepEqual(await s.favs(), ['/home/x/mine'], 'a headless browser still reads');
});

test('server: a test server with GHOSTY_HEADLESS_LAYOUT=1 takes a headless save', { timeout: 60_000 }, async () => {
  const s = await serve({ GHOSTY_HEADLESS_LAYOUT: '1' });
  assert.equal((await s.put(HEADLESS, { favDirs: ['/home/x/headless'] })).status, 200);
  assert.deepEqual(await s.favs(), ['/home/x/headless']);
});
