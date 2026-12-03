// A session spawned by another agent session, through the real server (manager-owned.js routeOf, owner 2026-11-30: "it should not go to me nor the
// manager but the agent that spawned the session"). Two stand-in agent panes on an isolated tmux socket: `lead` spawned `kid`. kid's needs-owner stop and
// its suggestion list are typed into lead's pane, nothing reaches the owner or the manager; lead answers the suggestions, nobody else may. With lead gone,
// kid's next stop takes today's route (the owner, for an owner-started chain).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { displayState } from '../public/state.js';
import { isOwnersTurn } from '../public/ask-model.js';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { NEXT_MESSAGE } from './helpers/stand-in.js';
import { SCALE, ms, pollMs, budget, QUIET_MS, STARTER_TIMEOUT_MS, STARTER_TIMEOUT_MIN, DIGEST_MINUTES, serverEnv } from '../scripts/test-clock.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (t) => new Promise((r) => setTimeout(r, t));
// The stand-in agent's own turn: it prints a line every half second and then the verdict. On the scaled clock it is faster, so the
// test does not wait for the fake agent to be done (the server's stall detection is the clock that matters, and it is not scaled).
const AGENT_STEP = Math.max(0.02, 0.5 * SCALE).toFixed(3);
// The stand-in agent ends a message after a pause; on the scaled clock that pause is a tenth of a second. The wait is the test's own
// clock (the shared helper keeps its second, so the other tests that use it are untouched).
const NEXT = NEXT_MESSAGE.replace('-t 1 ', `-t ${Math.max(0.05, SCALE).toFixed(2)} `);
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
// A new connection for every request: this file sleeps 3-4 s between calls, close to the server's 5 s idle limit, and a busy server then closes
// a kept connection just as the next request arrives on it ("fetch failed", read ECONNRESET: red after the deploy of 2026-11-30).
const CLOSE = { connection: 'close' };
const get = (u) => fetch(u, { headers: CLOSE });
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

// The digest never leaves in the owner's quiet hours: with the default hours a night run could not hear it at all. Its timer is a minute on the
// live server and DIGEST_TICK_MS here, so a queued item leaves within about 5 s (3 s between digests plus a tick).
const ALWAYS_AWAKE = { pushAwakeFrom: '00:00', pushAwakeTo: '24:00', pushDigestMinutes: DIGEST_MINUTES };
// How long the owner must hear nothing after the last ask, with the spawner still alive. The digest is the only path that delivers a
// notice late (every other notice is written to the feed at once), so the window outlasts the digest with a margin. It cannot be a look
// at the end instead: once the spawner is gone, a notice about an earlier stop is expected, and a late leak would look the same.
const QUIET = QUIET_MS;

test('server: a spawned session asks its live spawner, never the owner or the manager; the spawner answers its suggestions; spawner gone: today\'s route', { timeout: Math.max(ms(360_000), 180_000), skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('starter-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  // No starter time out here: the starter answers every ask, and the quiet window below (65 s) is longer than a time out would be -
  // a fall back in the middle of it would reach the owner and fail the very check the window is there for.
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false, ...ALWAYS_AWAKE }));
  // kid is spawned by lead; lead is the owner's session. Both openers are recorded, as cbsession/the dashboard record them:
  // a session with no opener is the manager's now, so the owner-started chain must name its top (owner 2026-12-03).
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ kid: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'lead' }, lead: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'owner' } }));
  writeFileSync(join(state, 'suggestions.json'), JSON.stringify({ since: 1, s: { kid: { asked: { at: 1, sig: 'earlier-done' }, items: [] } } }));
  const socket = `starterwire${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  const kidLog = join(base, 'kid.log'), leadLog = join(base, 'lead.log');
  // one stand-in agent: $1 = the file of what was typed into it; kid's turns: 1 and 3 end needs-owner, 2 lists suggestions; lead only listens
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
${NEXT}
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
  for i in 1 2 3 4 5 6; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' $i; sleep ${AGENT_STEP}; done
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
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), ...serverEnv() };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`${url}`, () => log, { child });
  await sleep(ms(4000));
  const post = async (path, body, headers = {}) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...CLOSE, ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const record = async () => (await (await get(`${url}/api/suggestions`)).json()).sessions.kid;
  const feed = async () => (await (await get(`${url}/api/push/feed?since=0`)).json()).items;
  const row = async () => (await (await get(`${url}/api/sessions`)).json()).status.kid;
  const jsonl = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const typed = () => (existsSync(leadLog) ? readFileSync(leadLog, 'utf8') : '');
  const until = async (ok, what, budgetMs = ms(120_000)) => { const { tries, pollMs: every } = budget(budgetMs, pollMs(500)); for (let i = 0; i < tries; i++) { if (await ok()) return; await sleep(every); } throw new Error(`${what}\n${JSON.stringify(await row())}\nlead got: ${typed()}\n${JSON.stringify(await feed())}\n${log.slice(-3000)}`); };
  // anything that names the child, in any field: a grouped digest is titled "1 item for you" and names it only further in
  const namesKid = (x) => /\bkid\b/.test(JSON.stringify(x));
  const ownerHeard = async () => (await feed()).filter(namesKid);
  const digestWaiting = () => (existsSync(join(state, 'push-digest.json')) ? JSON.parse(readFileSync(join(state, 'push-digest.json'), 'utf8')).pending.filter(namesKid) : []);
  const managerHeard = () => jsonl('manager-events.jsonl').filter((e) => /^kid:/.test(e.key));
  const dashboard = { origin: url };
  await until(async () => (await row())?.starter === 'lead', 'kid answers to lead');

  // 1. kid ends needs-owner: typed into lead's pane; no owner push, not NEEDS YOU, no manager event
  assert.equal((await post('/api/send/kid', { keys: 'start the task' }, dashboard)).status, 200);
  await until(() => /kid \(you started it\) needs you: which of the two layouts should I keep for turn 1\?.*"by":"lead"/.test(typed()), 'the stop reaches lead');
  await sleep(ms(4000));
  assert.deepEqual(await ownerHeard(), []);
  assert.deepEqual(managerHeard(), []);
  let card = await row();
  assert.equal(card.starter, 'lead');
  assert.equal(isOwnersTurn(card), false);
  assert.equal(displayState(card), 'starter');
  assert.equal((typed().match(/turn 1\?/g) || []).length, 1, 'typed once');

  // 2. suggestions: lead is told; an automatic, peer, manager or unnamed answer is refused; lead's own is recorded as lead's
  assert.equal((await post('/api/send/kid', { keys: 'list your ideas' }, dashboard)).status, 200);
  await until(async () => (await record())?.items.length === 2, 'the list is recorded');
  await until(() => /kid \(you started it\) needs you: 2 improvement suggestion\(s\).*"keys":"yes 1, no 2","by":"lead"/.test(typed()), 'lead is asked, with how to answer');
  const askedAt = Date.now();
  await sleep(ms(3000));
  assert.deepEqual(await ownerHeard(), []);
  assert.equal(isOwnersTurn(await row()), false);
  for (const body of [{ keys: 'yes 1, no 2', by: 'ghosty-auto' }, { keys: 'no all', by: 'some-peer' }, { keys: 'no all', by: 'manager-agent' }, { keys: 'no all' }, { key: '1', by: 'lead' }]) {
    assert.equal((await post('/api/send/kid', body)).status, 409, JSON.stringify(body));
  }
  assert.equal((await record()).items.filter((i) => i.answer).length, 0);
  const ok = await post('/api/send/kid', { keys: 'yes 1, no 2', by: 'lead' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  await until(async () => (await record()).items.every((i) => i.answer), 'recorded');
  assert.deepEqual((await record()).items.map((i) => [i.answer, i.by]), [['yes', 'lead'], ['no', 'lead']]);
  // a digest tier notice reaches the feed only when the digest leaves: look again after that, for both stops; nothing may still be queued either
  await sleep(Math.max(0, askedAt + QUIET - Date.now()));
  assert.deepEqual(await ownerHeard(), []);
  assert.deepEqual(digestWaiting(), []);
  assert.deepEqual(managerHeard(), []);

  // 3. lead is gone: kid's next needs-owner stop takes today's route (an owner-started chain: the owner)
  // The owner must hear of the NEW stop, by its turn number: the one lead never answered also goes to the owner when lead dies, and must not count.
  // It follows within the live 60 s repeat-alert limit, which holds back only a repeat of the same question.
  const nextTurn = Math.max(...[...typed().matchAll(/turn (\d+)\?/g)].map((m) => Number(m[1]))) + 1;
  execFileSync(tmuxBin, ['kill-session', '-t', 'lead']);
  await until(async () => !(await row()).starter, 'no live spawner any more');
  assert.equal((await post('/api/send/kid', { keys: 'go on' }, dashboard)).status, 200);
  const before = (await feed()).length;
  await until(async () => (await feed()).slice(before).some((x) => new RegExp(`\\bkid\\b.*which of the two layouts should I keep for turn ${nextTurn}\\?`).test(`${x.title} ${x.body}`)), 'the owner hears of it (a push or the digest)', ms(200_000));
  // the row is the last poll's: it can trail the feed on a loaded host, so wait for it before reading
  await until(async () => (await row()).stall?.escalatedTo === 'owner', 'the card shows the escalation');
  card = await row();
  assert.equal(card.stall.escalatedTo, 'owner');
  assert.equal(isOwnersTurn(card), true);
  assert.notEqual(displayState(card), 'starter');
});

// Follow-up (owner 2026-11-30): a stop typed into the starter's pane is never lost. Not answered within the time out (here 30 s), it takes today's route
// once; a dashboard restart in between neither types it again nor restarts its clock; a failed delivery takes today's route at once.
test('server: a starter that does not answer, a restart and a failed delivery: the stop takes today\'s route once', { timeout: Math.max(ms(280_000), 180_000), skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('starter-fallback-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false, starterTimeoutMin: STARTER_TIMEOUT_MIN, ...ALWAYS_AWAKE }));
  // kid is spawned by lead; lead is the owner's session. Both openers are recorded, as cbsession/the dashboard record them:
  // a session with no opener is the manager's now, so the owner-started chain must name its top (owner 2026-12-03).
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ kid: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'lead' }, lead: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'owner' } }));
  const socket = `starterfb${process.pid}`, tmuxBin = join(bin, 'tmux'), failFlag = join(base, 'fail-lead');
  // send-keys into lead fails while the flag file exists (a lost delivery); everything else is the real tmux
  writeFileSync(tmuxBin, `#!/bin/sh\nif [ -f ${failFlag} ] && [ "$1" = send-keys ] && echo "$*" | grep -q lead; then echo "no pane" >&2; exit 1; fi\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  const kidLog = join(base, 'kid.log'), leadLog = join(base, 'lead.log');
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
${NEXT}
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
  for i in 1 2 3 4 5 6; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' $i; sleep ${AGENT_STEP}; done
  clear
  printf '● Turn %s is over.\\n\\n  STATUS: needs-owner: which of the two layouts should I keep for turn %s?\\n\\n✻ Crunched for 3s\\n\\n' $n $n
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
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), ...serverEnv() };
  let log = '', child = null;
  const start = async () => {
    child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const me = child; cleanups.push(() => me.kill('SIGKILL'));
    child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    await waitServer(`${url}`, () => log, { child }); await sleep(ms(3000));
  };
  await start();
  const post = async (path, body) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: url, ...CLOSE }, body: JSON.stringify(body) }); return r.status; };
  const feed = async () => (await (await get(`${url}/api/push/feed?since=0`)).json()).items;
  const row = async () => (await (await get(`${url}/api/sessions`)).json()).status.kid;
  const events = () => (existsSync(join(state, 'stalls.jsonl')) ? readFileSync(join(state, 'stalls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const fallbacks = () => events().filter((e) => e.type === 'starter-fallback');
  const typed = () => (existsSync(leadLog) ? readFileSync(leadLog, 'utf8') : '');
  const ownerHeard = async (n) => (await feed()).filter((x) => new RegExp(`\\bkid\\b[\\s\\S]*layouts should I keep for turn ${n}\\?`).test(`${x.title} ${x.body}`));
  const until = async (ok, what, budgetMs = ms(120_000)) => { const { tries, pollMs: every } = budget(budgetMs, pollMs(500)); for (let i = 0; i < tries; i++) { if (await ok()) return; await sleep(every); } throw new Error(`${what}\n${JSON.stringify(await row())}\nlead got: ${typed()}\n${JSON.stringify(fallbacks())}\n${JSON.stringify(await feed())}\n${log.slice(-3000)}`); };
  await until(async () => (await row())?.starter === 'lead', 'kid answers to lead');

  // 1. turn 1 is typed into lead; the dashboard restarts before the time out: not typed again, and still on lead
  const t0 = Date.now();
  assert.equal(await post('/api/send/kid', { keys: 'start the task' }), 200);
  await until(() => /needs you: which of the two layouts should I keep for turn 1\?/.test(typed()), 'turn 1 reaches lead');
  const typedAt = Date.now();
  child.kill('SIGTERM'); await new Promise((r) => child.once('exit', r));
  await start();
  await sleep(ms(4000));
  assert.equal((typed().match(/turn 1\?/g) || []).length, 1, 'a restart does not type it again');
  assert.deepEqual(await ownerHeard(1), [], 'not the owner yet');
  assert.ok(existsSync(join(state, 'starter-pending.json')));
  // The server's own clock for the ask: the record is written when the stop is routed to the starter, and a dashboard restart does
  // not restart it. The time out runs from there - the typing follows a moment later (the guard reads the process table first), so
  // the server's clock is the exact one the assertion can trust.
  const pendingAt = () => JSON.parse(readFileSync(join(state, 'starter-pending.json'), 'utf8')).kid.at;
  // 2. lead does not answer: about 30 s after the ask (not after the restart) the stop takes today's route, once
  await until(async () => (await ownerHeard(1)).length > 0, 'the owner hears of turn 1 after the time out', ms(200_000));
  assert.ok(Date.now() - pendingAt() >= STARTER_TIMEOUT_MS * 28 / 30, `not before the time out (${Date.now() - pendingAt()} ms after the ask): ${JSON.stringify(fallbacks())}`);
  assert.deepEqual(fallbacks().map((e) => [e.session, e.starter, e.to]), [['kid', 'lead', 'owner']]);
  assert.match(fallbacks()[0].why, /did not answer within/);
  // the row is the last poll's: it can trail the feed on a loaded host, so wait for it before reading
  const ownersCard = async () => { const c = await row(); return !c.starter && isOwnersTurn(c); };
  await until(ownersCard, "the card is the owner's after the time out");
  let card = await row();
  assert.equal(card.starter, undefined); assert.equal(isOwnersTurn(card), true);
  await sleep(ms(4000));
  assert.equal(fallbacks().length, 1, 'recorded once');
  assert.equal((typed().match(/turn 1\?/g) || []).length, 1, 'never typed again');

  // 3. kid works on (its record is cleared), then its turn-2 stop cannot be delivered to lead: today's route at once, not after 30 s
  writeFileSync(failFlag, '1');
  assert.equal(await post('/api/send/kid', { keys: 'go on' }), 200);
  const t2 = Date.now();
  await until(async () => (await ownerHeard(2)).length > 0, 'the owner hears of turn 2 after the failed delivery', ms(200_000));
  assert.deepEqual(fallbacks().slice(1).map((e) => [e.session, e.why]), [['kid', 'delivery to the starter failed']]);
  assert.ok(Date.parse(fallbacks()[1].at) - t2 < STARTER_TIMEOUT_MS * 0.6, 'at once, not after the time out');
  assert.doesNotMatch(typed(), /turn 2\?/);
  await until(ownersCard, "the card is the owner's after the failed delivery");
  card = await row();
  assert.equal(isOwnersTurn(card), true);
});
