// The REAL server.js: a tapped or typed owner answer closes an ask only when it comes from the dashboard in the owner's browser. A `by`
// in the body is only a claim: on live code, curl with by:"owner" closed a money question (tester reopen, 2026-11-30). Temp state and
// HOME, private tmux socket, a stand-in agent whose box is read from a file: no live state.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { BROWSER_UA } from './helpers/dashboard.js';
import { openAsksFromRecords, readLedger, FLOORS } from '../owner-asks.js';
import { answerText } from '../public/manager-ask.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: only the dashboard closes a question with a tapped or typed answer, at once or queued', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('answer-screen-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin'), row = join(base, 'row');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', routerShadow: false, wakeShadow: false, askReply: 'off', suggestionTriage: 'off' }));
  const ledger = join(state, 'manager-owner-asks.jsonl');
  const asks = FLOORS.map((floor, i) => ({ at: new Date().toISOString(), id: `Q${i + 1}`, state: 'open', session: floor === 'money' ? 'manager:box' : floor === 'owner_fact' ? 'box' : `asker-${i}`, question: `Synthetic ${floor} question?`, options: ['1 yes', '2 no'], floor }));
  writeFileSync(ledger, asks.map((a) => JSON.stringify(a)).join('\n') + '\n');
  const socket = `answerscreen${process.pid}`, tmuxBin = join(bin, 'tmux');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  // the prompt row is whatever the file holds, redrawn when it changes and after every submitted line
  writeFileSync(row, '❯ ');
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
box() { clear; printf '\\033[38;5;244m──────────────────────────────\\033[39m\\n%s\\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n' "$last"; }
last="$(cat ${row})"; box
while true; do
  if IFS= read -t 0.3 -r line; then box; else [ $? -gt 128 ] || exit 0; now="$(cat ${row})"; [ "$now" = "$last" ] || { last="$now"; box; }; fi
done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'box', '-x', '200', '-y', '50', join(bin, 'claude')]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  await sleep(1500);
  const post = (body, { agent = 'curl/8.0', origin = null, path = '/api/send/box' } = {}) => new Promise((done, fail) => {
    const r = request(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), 'user-agent': agent } }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => done({ status: res.statusCode, body: JSON.parse(t) }));
    });
    r.on('error', fail); r.end(JSON.stringify(body));
  });
  const dashboard = { agent: BROWSER_UA, origin: url };
  const open = async () => openAsksFromRecords((await readLedger(ledger)).records).map((a) => a.id).sort();
  const events = () => { try { return readFileSync(join(state, 'manager-events.jsonl'), 'utf8'); } catch { return ''; } };
  const typedUnmatched = () => events().includes('box:owner-typed-unmatched');
  const all = asks.map((a) => a.id).sort(), tap = (a) => answerText(a, { n: '1', label: 'yes' });
  // every way a send looks when it is not the owner's screen: each claims by "owner", or says another name from a browser
  const notOwner = [
    [{ by: 'owner' }, {}],                                                          // the tester's curl
    [{ by: 'owner' }, { origin: url }],                                             // curl that sets an Origin
    [{ by: 'owner' }, { agent: BROWSER_UA }],                                       // a copied user agent, no Origin
    [{ by: 'owner' }, { agent: BROWSER_UA, origin: 'http://elsewhere.invalid' }],   // another site
    [{ by: 'owner' }, { agent: 'Mozilla/5.0 HeadlessChrome/141.0.0.0', origin: url }],
    [{}, {}],
    [{ by: 'manager-agent' }, dashboard],
  ];
  for (const [who, how] of notOwner) {
    for (const a of asks) await post({ keys: tap(a), ...who }, how);
    await post({ keys: '1', ...who }, how);
    await post({ sessions: ['box'], keys: tap(asks[0]), ...who }, { ...how, path: '/api/send-many' });
  }
  await sleep(1000);
  assert.deepEqual(await open(), all, 'tapped: nothing but the owner screen closes a question');
  assert.equal(typedUnmatched(), false, 'typed: a bare number that is not from the owner screen is not even matched');

  // queued behind a draft by a script, delivered later: still not the owner
  writeFileSync(row, '❯ half written note'); await sleep(1000);
  const scripted = await post({ keys: tap(asks[0]), by: 'owner', when: 'idle' });
  assert.equal(scripted.body.queued, true, JSON.stringify(scripted.body));
  const queued = async () => (await (await fetch(`${url}/api/send-queue?session=box`)).json()).entries;
  assert.equal((await queued())[0].ownerScreen, undefined);
  const emptied = async () => { for (let i = 0; i < 100 && (await queued()).length; i++) await sleep(200); assert.deepEqual(await queued(), [], `the queue delivered\n${log}`); await sleep(500); };
  writeFileSync(row, '❯ '); await emptied();
  assert.deepEqual(await open(), all, 'a queued script send closes nothing');
  // queued by the dashboard: the delivery has no request, the finding travels with the entry
  writeFileSync(row, '❯ half written note'); await sleep(1000);
  assert.equal((await post({ keys: tap(asks[0]), when: 'idle' }, dashboard)).body.queued, true);
  assert.equal((await queued())[0].ownerScreen, true);
  writeFileSync(row, '❯ '); await emptied();
  assert.deepEqual(await open(), all.filter((id) => id !== 'Q1'), 'the dashboard tap closes its question after the queue delivers it');

  // sent at once and to many, as the dashboard posts it (no `by`)
  await post({ keys: tap(asks[1]) }, dashboard);
  await post({ sessions: ['box'], keys: tap(asks[2]) }, { ...dashboard, path: '/api/send-many' });
  await post({ keys: '1' }, dashboard);   // no stop of this session names the ask: the manager is told, nothing is guessed
  for (let i = 0; i < 50 && !(typedUnmatched() && (await open()).length === all.length - 3); i++) await sleep(100);
  assert.deepEqual(await open(), all.filter((id) => !['Q1', 'Q2', 'Q3'].includes(id)).sort());
  assert.equal(typedUnmatched(), true, 'the dashboard\'s typed number reaches the matcher');
});
