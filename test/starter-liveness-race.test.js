// A live starter stays live while ordinary actions run (tester T-261130-560255, 2026-11-30): a priority change, create, kill or hook clears the
// server's status cache until the next poll, and the starter route read only that cache, so during the churn a live starter counted as gone
// and its child's needs-owner stop reached the owner. Adapted from the tester's repro (174 priority changes in 30 s while the child stops).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { isOwnersTurn } from '../public/ask-model.js';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { NEXT_MESSAGE } from './helpers/stand-in.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
// The digest leaves on a once-a-minute timer and never in the owner's quiet hours: with the default hours a night run could not hear it at all.
const ALWAYS_AWAKE = { pushAwakeFrom: '00:00', pushAwakeTo: '24:00', pushDigestMinutes: 0.05 };
const DIGEST_SENT_MS = 65_000;   // one tick of that timer, plus a margin
// A new connection for every request: the digest wait is longer than the server's 5 s idle limit (starter-route-wire.test.js).
const CLOSE = { connection: 'close' };
const get = (u) => fetch(u, { headers: CLOSE });
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: priority changes on the starter while its child stops: the stop still goes to the starter, never the owner or the manager', { timeout: 280_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('starter-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false, ...ALWAYS_AWAKE }));
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ kid: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'lead' }, lead: { priority: 'P2', paused: false, seenAt: Date.now() } }));
  writeFileSync(join(state, 'suggestions.json'), JSON.stringify({ since: 1, s: { kid: { asked: { at: 1, sig: 'earlier-done' }, items: [] } } }));
  const socket = `starterrace${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  const kidLog = join(base, 'kid.log'), leadLog = join(base, 'lead.log');
  // one stand-in agent: $1 = the file of what was typed into it; kid's turns: 1 and 3 end needs-owner, 2 lists suggestions; lead only listens
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
${NEXT_MESSAGE}
box() { printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'; }
n=0
box
while next_message; do
  [ -z "$line" ] && continue
  printf '%s\\n' "$line" >> "$1"
  [ "$2" = listen ] && continue
  case "$line" in *mycodebox:*) continue;; esac
  n=$((n+1))
  clear
  for i in 1 2 3 4 5 6; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' $i; sleep 0.5; done
  clear
  printf '● Turn %s is over.\\n\\n' $n
  if [ $n = 2 ]; then printf '  Suggestions:\\n  - add a retry on the walk\\n  - shorter journal rows\\n\\n  STATUS: done — turn-%s finished\\n\\n✻ Crunched for 3s\\n\\n' $n
  else printf '  STATUS: needs-owner: which of the two layouts should I keep for turn %s?\\n\\n✻ Crunched for 3s\\n\\n' $n; fi
  box
done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  reapTmuxWhenGone(socket);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'lead', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${leadLog} listen`]);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'kid', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${kidLog}`]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`${url}`, () => log, { child });
  await sleep(4000);
  const post = async (path, body, headers = {}) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...CLOSE, ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const record = async () => (await (await get(`${url}/api/suggestions`)).json()).sessions.kid;
  const feed = async () => (await (await get(`${url}/api/push/feed?since=0`)).json()).items;
  const row = async () => (await (await get(`${url}/api/sessions`)).json()).status.kid;
  const jsonl = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const typed = () => (existsSync(leadLog) ? readFileSync(leadLog, 'utf8') : '');
  const until = async (ok, what) => { for (let i = 0; i < 80; i++) { if (await ok()) return; await sleep(500); } throw new Error(`${what}\n${JSON.stringify(await row())}\nlead got: ${typed()}\n${JSON.stringify(await feed())}\n${log.slice(-3000)}`); };
  // anything that names the child, in any field: a grouped digest is titled "1 item for you" and names it only further in
  const namesKid = (x) => /\bkid\b/.test(JSON.stringify(x));
  const ownerHeard = async () => (await feed()).filter(namesKid);
  const digestWaiting = () => (existsSync(join(state, 'push-digest.json')) ? JSON.parse(readFileSync(join(state, 'push-digest.json'), 'utf8')).pending.filter(namesKid) : []);
  const managerHeard = () => jsonl('manager-events.jsonl').filter((e) => /^kid:/.test(e.key));
  const dashboard = { origin: url };
  await until(async () => (await row())?.starter === 'lead', 'kid answers to lead');

  // race: an ordinary priority change on another session (it clears the server's status cache) while kid stops
  let spam = true, hits = 0, i = 0;
  const loop = (async () => { while (spam) { const r = await post('/api/session-meta/lead', { priority: (i++ % 2) ? 'P1' : 'P2' }); if (r.status === 200) hits++; await sleep(150); } })();
  assert.equal((await post('/api/send/kid', { keys: 'start the task' }, dashboard)).status, 200);
  await sleep(30000);
  spam = false; await loop;
  await until(() => /kid \(you started it\) needs you/.test(typed()), 'the stop reaches lead');
  // a digest tier notice reaches the feed only when the digest leaves: look after that; nothing may still be queued either
  await sleep(DIGEST_SENT_MS);
  assert.ok(hits > 50, `the churn ran (${hits} changes)`);
  assert.deepEqual(await ownerHeard(), [], 'the owner heard nothing of kid');
  assert.deepEqual(digestWaiting(), [], 'nothing of kid waits for the next digest');
  assert.deepEqual(managerHeard().map((e) => e.key), [], 'the manager heard nothing of kid');
  assert.deepEqual(jsonl('stalls.jsonl').filter((e) => e.type === 'starter-fallback'), [], 'no fallback: the starter is not gone');
  const c = await row(); assert.equal(c.starter, 'lead'); assert.notEqual(c.stall?.escalatedTo, 'owner'); assert.equal(isOwnersTurn(c), false);
});
