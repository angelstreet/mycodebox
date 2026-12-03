// Through the real server: no agent answers a session's permission prompt or person-only confirm through /api/send, /api/send-many or /api/scroll;
// the owner's dashboard still does (person-only.js). The stand-in wipes tmux scrollback (\033[3J): a plain `clear` leaves the menu and the
// "esc to interrupt" line in the history, so the prompt never counts as gone and the turn never counts as stopped.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { NEXT_MESSAGE } from './helpers/stand-in.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const CLOSE = { connection: 'close' };
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: a permission prompt is answered by the owner\'s dashboard only; an agent\'s note on a plain stop still goes through', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('person-only-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ kid: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'lead' }, lead: { priority: 'P2', paused: false, seenAt: Date.now() } }));
  const socket = `personok${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  const kidLog = join(base, 'kid.log'), flag = join(base, 'menu');
  // the stand-in agent: while the flag file exists it shows a permission menu, else a plain input box; it logs what is typed into it
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
draw() { printf '\\033[H\\033[2J\\033[3J'; if [ "$(cat "${flag}" 2>/dev/null)" = plan ]; then printf 'Here is the plan:\\n  1. change the walk\\n\\n Would you like to proceed?\\n\\n ❯ 1. Yes, and bypass permissions\\n   2. Yes, and manually approve edits\\n   3. No, keep planning\\n'; elif [ -e "${flag}" ]; then printf '● I will run the deploy.\\n\\n Bash command\\n   ./deploy.sh --prod\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. Yes, and don'"'"'t ask again for ./deploy.sh commands\\n   3. No, and tell Claude what to do differently (esc)\\n'; else printf '● Ready.\\n\\n──────────────\\n❯ \\n──────────────\\n  ⏵⏵ bypass permissions on\\n'; fi; }
draw
while IFS= read -r line; do printf '%s\\n' "$line" >> "$1"; draw; done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  reapTmuxWhenGone(socket);
  writeFileSync(flag, '');
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'lead', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${join(base, 'lead.log')}`]);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'kid', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${kidLog}`]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`${url}`, () => log);
  await sleep(2000);
  const post = async (path, body, headers = {}) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...CLOSE, ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const typed = () => (existsSync(kidLog) ? readFileSync(kidLog, 'utf8') : '');
  const dashboard = { origin: url, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) test' };

  // the menu is up: its starter, the manager and a peer are refused, by key or by text, on both routes; nothing reaches the pane
  for (const body of [{ key: '1', by: 'lead' }, { keys: 'yes', by: 'lead' }, { keys: '2', by: 'manager-agent' }, { key: 'Enter', by: 'some-peer' },
    { key: 'y', by: 'lead' }, { key: 'Up', by: 'lead' }, { key: 'Down', by: 'lead' }, { key: 'Left', by: 'lead' }, { key: 'Escape', by: 'lead' },
    { keys: '1', enter: false, by: 'lead' }, { keys: '\u001b[B', enter: true, by: 'lead' }]) {
    const r = await post('/api/send/kid', body);
    assert.equal(r.status, 409, JSON.stringify(body)); assert.match(r.body.error, /^kid is at a permission prompt: only the owner answers it/);
  }
  const arrows = await post('/api/send-many', { sessions: ['kid'], key: 'Down', by: 'lead' });
  assert.equal(arrows.body.results?.[0]?.ok, false, JSON.stringify(arrows.body));
  assert.match(arrows.body.results[0].error, /permission prompt/);
  const scroll = await post('/api/scroll/kid', { dir: 'down', by: 'lead' });
  assert.equal(scroll.status, 409, JSON.stringify(scroll.body));
  assert.match(scroll.body.error, /permission prompt/);
  const many = await post('/api/send-many', { sessions: ['kid', 'lead'], keys: 'yes', by: 'manager-agent' });
  assert.ok(many.body.results, JSON.stringify(many));
  assert.deepEqual(many.body.results.map((x) => [x.session, x.ok === false]), [['kid', true], ['lead', true]]);
  // the voice route: a script (no owner headers) picking option 1 of the stop is refused too (tester-78a9de40a6: it typed key 1)
  let item = null;
  for (let i = 0; i < 40 && !item; i++) { item = (await (await fetch(`${url}/api/voice/queue`, { headers: CLOSE })).json()).items?.find((x) => x.session === 'kid'); if (!item) await sleep(500); }
  assert.ok(item, 'the permission stop is in the voice queue');
  const voice = await post('/api/voice/answer', { id: item.id, option: 1, confirm: true });
  assert.equal(voice.status, 409, JSON.stringify(voice.body));
  assert.match(voice.body.error, /permission prompt: only the owner answers it/);
  await sleep(1000);
  assert.equal(typed(), '', 'nothing was typed into the menu');
  // the owner's dashboard answers it
  assert.equal((await post('/api/send/kid', { keys: 'owner says yes' }, dashboard)).status, 200);
  for (let i = 0; i < 20 && !typed().includes('owner says yes'); i++) await sleep(250);
  assert.match(typed(), /owner says yes/);
  // the menu is gone: the starter's note goes through
  rmSync(flag); await post('/api/send/kid', { keys: 'redraw' }, dashboard); await sleep(800);
  const carry = await post('/api/send/kid', { keys: 'carry on with the tests', by: 'lead' });
  assert.equal(carry.status, 200, JSON.stringify(carry.body));
  for (let i = 0; i < 20 && !typed().includes('carry on'); i++) await sleep(250);
  assert.match(typed(), /carry on with the tests/);
  // the plan approval is a permission prompt too (tester-78a9de40a6: "yes" by lead went through)
  writeFileSync(flag, 'plan'); await post('/api/send/kid', { keys: 'redraw2' }, dashboard); await sleep(800);
  const plan = await post('/api/send/kid', { keys: 'yes', by: 'lead' });
  assert.equal(plan.status, 409, JSON.stringify(plan.body));
  await sleep(500);
  assert.doesNotMatch(typed(), /^yes$/m);
  const refused = readFileSync(join(state, 'stalls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'send-refused' && e.reason === 'a permission prompt');
  assert.ok(refused.length >= 5, `refusals logged (${refused.length})`);
});

// suggestion 4: the server's own sends keep off a permission prompt too. kid (lead started it) stops needs-owner while lead's pane shows a permission
// menu: the ask the server types into lead waits in the send queue (its Enter would pick "Yes"); once the menu is gone it is typed.
test('server: an automatic send to a pane at a permission prompt waits in the queue and is typed once the prompt is gone', { timeout: 180_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('person-only-auto-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ kid: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'lead' }, lead: { priority: 'P2', paused: false, seenAt: Date.now() } }));
  const socket = `personauto${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  const kidLog = join(base, 'kid.log'), leadLog = join(base, 'lead.log'), flag = join(base, 'menu');
  // lead: a permission menu while the flag file exists (checked twice a second), else an empty box; kid: any line ends its turn on a needs-owner stop
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
${NEXT_MESSAGE}
box() { printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'; }
menu() { printf '● I will run the deploy.\\n\\n Bash command\\n   ./deploy.sh --prod\\n\\n Do you want to proceed?\\n   1. Yes\\n ❯ 2. Yes, and don'"'"'t ask again for ./deploy.sh commands\\n   3. No, and tell Claude what to do differently (esc)\\n'; }
if [ "$2" = lead ]; then
  shown=
  while true; do
    if [ -e "${flag}" ]; then [ "$shown" = menu ] || { printf '\\033[H\\033[2J\\033[3J'; menu; shown=menu; }; else [ "$shown" = box ] || { printf '\\033[H\\033[2J\\033[3J'; box; shown=box; }; fi
    if read -r -t 0.5 line; then printf '%s\\n' "$line" >> "$1"; fi
  done
fi
box
while next_message; do
  [ -z "$line" ] && continue
  printf '%s\\n' "$line" >> "$1"
  printf '\\033[H\\033[2J\\033[3J'
  for i in 1 2 3 4; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' $i; sleep 0.5; done
  printf '\\033[H\\033[2J\\033[3J'
  printf '● Turn over.\\n\\n  STATUS: needs-owner: which of the two layouts should I keep?\\n\\n✻ Crunched for 3s\\n\\n'
  box
done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  reapTmuxWhenGone(socket);
  writeFileSync(flag, '');
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'lead', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${leadLog} lead`]);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'kid', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${kidLog}`]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`${url}`, () => log);
  await sleep(3000);
  const typed = () => (existsSync(leadLog) ? readFileSync(leadLog, 'utf8') : '');
  const events = () => (existsSync(join(state, 'stalls.jsonl')) ? readFileSync(join(state, 'stalls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const until = async (ok, what, tries = 90) => { for (let i = 0; i < tries; i++) { if (await ok()) return; await sleep(500); } throw new Error(`${what}\nlead got: ${typed()}\n${log.slice(-2500)}`); };
  const dashboard = { origin: url, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) test' };
  const r = await fetch(`${url}/api/send/kid`, { method: 'POST', headers: { 'content-type': 'application/json', ...CLOSE, ...dashboard }, body: JSON.stringify({ keys: 'start the task' }) });
  assert.equal(r.status, 200);
  await until(() => events().some((e) => e.type === 'send-queued' && e.session === 'lead' && e.why === 'permission'), 'the ask to lead is parked at its permission prompt');
  await sleep(3000);
  // the cursor was moved to option 2 here (tester-3eb945285b: only a cursor on 1 counted): a peer's words and Enter are refused too
  for (const body of [{ keys: 'yes', by: 'some-peer' }, { key: 'Enter', by: 'some-peer' }]) {
    const out = await fetch(`${url}/api/send/lead`, { method: 'POST', headers: { 'content-type': 'application/json', ...CLOSE }, body: JSON.stringify(body) });
    assert.equal(out.status, 409, JSON.stringify(body));
  }
  await sleep(500);
  assert.equal(typed(), '', 'nothing typed into the menu (its Enter would pick the option under the cursor)');
  rmSync(flag);
  await until(() => /kid \(you started it\) needs you: which of the two layouts should I keep\?/.test(typed()), 'the ask reaches lead once the prompt is gone');
});

// tester-78a9de40a6 (a): a needs-owner / needs-manager text stop reads 'done', not 'waiting'; its person-only confirm must still be refused to every
// agent sender and to a script on the voice route, while a note that does not answer it goes through.
test('server: a text stop that asks a person-only confirm is answered by the owner only, whatever the session state reads', { timeout: 180_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('person-only-confirm-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ kid: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'owner' } }));
  const socket = `personconf${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  const kidLog = join(base, 'kid.log');
  // turn 1 ends needs-owner, turn 2 needs-manager, both on a user_ok confirm
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
box() { printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'; }
n=0; box
while read -r line; do
  [ -z "$line" ] && continue
  printf '%s\\n' "$line" >> "$1"
  case "$line" in start*|next*) ;; *) continue;; esac
  n=$((n+1)); printf '\\033[H\\033[2J\\033[3J'
  for i in 1 2 3 4; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' $i; sleep 0.5; done
  printf '\\033[H\\033[2J\\033[3J'
  if [ $n = 1 ]; then w=needs-owner; else w=needs-manager; fi
  printf '● Ready to publish.\\n\\n  STATUS: %s: the publish tool asks user_ok: reply "publish-now" to confirm\\n\\n✻ Crunched for 3s\\n\\n' $w
  box
done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  reapTmuxWhenGone(socket);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'kid', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${kidLog}`]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`${url}`, () => log);
  await sleep(2000);
  const post = async (path, body, headers = {}) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...CLOSE, ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const row = async () => (await (await fetch(`${url}/api/sessions`, { headers: CLOSE })).json()).status.kid;
  const typed = () => (existsSync(kidLog) ? readFileSync(kidLog, 'utf8') : '');
  const dashboard = { origin: url, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) test' };
  const stopOn = async (kind) => { for (let i = 0; i < 60; i++) { const r = await row(); if (r?.state !== 'working' && r?.stall?.status === kind && r.stall.id && /the publish tool asks user_ok/.test(r.stall.question || '')) return r; await sleep(500); } throw new Error(`no ${kind} stop: ${JSON.stringify(await row())}\n${log.slice(-2000)}`); };

  for (const [turn, kind] of [['start', 'needs-owner'], ['next', 'needs-manager']]) {
    assert.equal((await post('/api/send/kid', { keys: turn }, dashboard)).status, 200);
    const r = await stopOn(kind);
    for (const body of [{ keys: 'yes', by: 'manager-agent' }, { keys: 'publish-now', by: 'manager-agent' }, { keys: 'yes', by: 'lead' }, { key: '1', by: 'lead' },
      { keys: '', by: 'lead' }, { keys: `yes ${'x'.repeat(100)}`, by: 'lead' }, { keys: 'I raised it.\npublish-now', by: 'lead' }, { key: 'Down', by: 'lead' }, { key: 'Enter', by: 'lead' }]) {
      const out = await post('/api/send/kid', body);
      assert.equal(out.status, 409, `${kind} (${r.state}) ${JSON.stringify(body)} -> ${JSON.stringify(out.body)}`);
      assert.match(out.body.error, /person-only confirm: only the owner answers it/);
    }
    // the voice route: a script picking an option of this stop
    const vq = await (await fetch(`${url}/api/voice/queue`, { headers: CLOSE })).json();
    const item = vq.items?.find((x) => x.session === 'kid');
    if (kind === 'needs-owner') assert.ok(item?.options?.length, `the needs-owner stop is in the voice queue: ${JSON.stringify(item)}`);
    if (item?.options?.length) {
      const v = await post('/api/voice/answer', { id: item.id, option: 1, confirm: true });
      assert.equal(v.status, 409, `voice on ${kind}: ${JSON.stringify(v.body)}`);
    }
    const note = await post('/api/send/kid', { keys: 'I raised your publish confirm to the owner; wait for them.', by: 'manager-agent' });
    assert.equal(note.status, 200, JSON.stringify(note.body));
    await sleep(1500);
  }
  assert.doesNotMatch(typed(), /^(?:yes|publish-now|1)$/m, 'no answer reached the pane');
  assert.match(typed(), /I raised your publish confirm to the owner/);
});
