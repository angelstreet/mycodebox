// suggestion 2 (owner 2026-12-04): a suggestion the triage parked with the owner is answered by a typed "yes 2" in the
// session window, not only by an answer sent from the board. The real server, a temp state dir, no live session touched.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: a typed "yes 2" answers a suggestion that waits for the owner', { timeout: 90_000 }, async () => {
  const base = tmp('sugg-typed-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(bin, 'tmux'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'tmux'), 0o755);
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', routerShadow: false, wakeShadow: false, suggestionDupCheck: 'off' }));
  // the triage parked item 2 with the owner (answer 'owner'): the owner still has to say yes or no
  const at = new Date().toISOString();
  writeFileSync(join(state, 'suggestions.json'), JSON.stringify({ since: at, s: { 'typed-session': { items: [
    { n: 2, tier: 'worth', text: 'the item that waits for the owner', at, answer: 'owner', by: 'opus', answeredAt: at, proposed: 'yes', why: 'a product choice' },
  ] } } }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: join(bin, 'tmux'), GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  const post = async (path, body, headers = {}) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const token = readFileSync(join(state, 'reporter.token'), 'utf8').trim();
  const typed = (text) => post('/api/reporter/event', { v: 1, event: 'prompt', session: 'typed-session', text }, { 'x-ghosty-reporter-token': token });
  const record = async () => (await (await fetch(`${url}/api/suggestions`)).json()).sessions['typed-session'];
  const until = async (ok, what) => { for (let i = 0; i < 40; i++) { if (await ok()) return; await sleep(250); } throw new Error(`${what}\n${JSON.stringify(await record())}\n${log.slice(-2000)}`); };

  // a bare "yes" answers nothing: a parked item takes its number, never a bare yes (2026-11-29)
  assert.equal((await typed('yes')).status, 200);
  await sleep(2000);
  assert.equal((await record()).items[0].answer, 'owner', 'a bare "yes" answers nothing');

  // the typed "yes 2" is recorded, as the owner's answer
  assert.equal((await typed('yes 2')).status, 200);
  await until(async () => (await record()).items[0].answer === 'yes', 'the typed answer is recorded');
  const it = (await record()).items[0];
  assert.deepEqual([it.answer, it.by, it.via], ['yes', 'owner', 'typed']);
});
