#!/usr/bin/env node
// A throwaway dashboard of THIS checkout for testers: temp state and HOME, its own tmux server, a free loopback port, a stand-in
// Claude session and a model login, all removed afterwards. Never touches the live dashboard (2026-11-30: testers rebuilt this by
// hand; model calls failed without a login, and a leftover server on a fixed port blocked the restart).
//   node scripts/test-dashboard.js [--session name]... [--account id | --no-model] [--seed dir] [--idle-host] [--stops]
//     [--screen name=screen]... [--done-check seconds] [-- command args...]
// --screen: what that stand-in shows once the server is up (menu, plan, confirm [word], ask <question>, end <closing text>, box);
// change it later with `echo 'menu' > "$TEST_DASHBOARD_SCREENS/name"`. What is typed into it is in <screens>/<name>.typed.
// --stops: the dashboard reads the stand-ins' stops (cards, voice queue); --screen turns it on. Model jobs and automatic typing stay off.
// --done-check: the test server's done check first runs after that many seconds, then as often, instead of 4 and 5 minutes.
// A session named zz-... sends no notices, gets no automatic check and makes no manager event: use another name to see them.
// --idle-host: the test server reads the host as idle, so its done check messages sessions however loaded the real host is.
// --seed: the files in dir are copied into the temp state before the server starts (a ledger it reads once cannot be added later).
// With a command: runs it with TEST_DASHBOARD_URL / _STATE / _TMUX / _SCREENS set, then removes everything and exits with its code. Without:
// prints those and stays until Ctrl-C / SIGTERM, or until the shell that started it is gone.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync, rmSync, openSync, cpSync, lstatSync, statSync, realpathSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, homedir } from 'node:os';
import { join, basename, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, hasLogin } from '../claude-accounts.js';
import { TMP_MARK, makeTmp } from './tmp-mark.js';

const NAME = 'testdash-run-';   // no test folder starts with this, so reap() looks at dashboards only
export const PREFIX = TMP_MARK + NAME;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Every model-driven background job is off: a test asks for the one it tests.
const MANAGER_OFF = { enabled: false, autoSend: false, aiTriage: 'off', routerShadow: false, wakeShadow: false, suggestionTriage: 'off', ownerStopTriage: 'off' };

// The login for model calls: the named account, else the active one when it has a login, else the first that has one.
export function loginOf(cfg, { id = null, home = homedir(), has = hasLogin } = {}) {
  const c = normalize(cfg, home);
  const ok = (a) => a && has(a.configDir ? a : { ...a, configDir: join(home, '.claude') });
  const a = id ? c.accounts.find((x) => x.id === id) : [c.accounts.find((x) => x.id === c.active), ...c.accounts].find(ok);
  if (!ok(a)) throw new Error(id ? `Claude account "${id}" is unknown or not logged in` : 'no logged-in Claude account found: use --no-model, or log one in');
  return { id: a.id, configDir: a.configDir || join(home, '.claude') };
}

// A seed is prepared test data. Refused: anything overlapping a live state dir (its tokens and push subscriptions would reach real people),
// and links (the test server would write through one into the real file). -> the real path
export function checkSeed(seed, live) {
  let real; try { real = realpathSync(seed); } catch { throw new Error(`--seed ${seed}: no such directory`); }
  if (!statSync(real).isDirectory()) throw new Error(`--seed ${seed}: not a directory`);
  const within = (a, b) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
  for (const dir of live.filter((d) => d && existsSync(d)).map((d) => realpathSync(d))) {
    if (within(real, dir) || within(dir, real)) throw new Error(`--seed ${seed}: overlaps the live state dir; write the test data into its own directory`);
  }
  const walk = (d) => readdirSync(d).forEach((n) => {
    const at = join(d, n), st = lstatSync(at);
    if (st.isDirectory()) walk(at); else if (!st.isFile()) throw new Error(`--seed ${seed}: ${at.slice(real.length + 1)} is not a plain file`);
  });
  walk(real);
  return real;
}

// Removes what a run left behind when it was killed outright. Only dirs of this script whose owner process is gone.
export function reap(root = tmpdir()) {
  const gone = [];
  for (const name of readdirSync(root).filter((n) => n.startsWith(PREFIX))) {
    const dir = join(root, name);
    let o; try { o = JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8')); } catch { continue; }
    if (alive(o.pid)) continue;
    cleanup(dir, o.serverPid);
    gone.push(dir);
  }
  return gone;
}

function cleanup(dir, serverPid) {
  // a reused pid is not our server: kill it only while its environment still names this run's state dir
  if (serverPid) try { if (readFileSync(`/proc/${serverPid}/environ`, 'utf8').includes(`GHOSTY_STATE_DIR=${join(dir, 'state')}\0`)) process.kill(serverPid, 'SIGKILL'); } catch { /* gone */ }
  try { execFileSync('tmux', ['-L', basename(dir), 'kill-server'], { stdio: 'ignore' }); } catch { /* none */ }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

// Stands in for Claude Code in a pane: typed text shows inside its input box, so the draft checks read it as they read a real
// one (2026-11-30: the terminal echoed it below the box, which read as empty). Enter empties the box. It keeps the text itself
// and redraws the box around it: a terminal echo that wraps overwrites the lower rule.
// Given a screen file ($1), it also takes one command from it at a time (read, then removed): see SCREENS. A stop that ends a turn
// shows "esc to interrupt" for 3 s first, so the server sees the turn. Every typed character is added to <file>.typed, Enter as a newline.
export const STAND_IN = `#!/bin/bash
stty -echo -icanon
ctl=$1
buf=
top=
live=
rule() { printf '\\033[38;5;244m──────────────────────────────\\033[39m\\n'; }
wipe() { printf '\\033[H\\033[2J\\033[3J'; }
box() { wipe; [ -z "$top" ] || printf '%s\\n\\n' "$top"; rule; printf '❯\\302\\240%s\\n' "$buf"; rule; printf '  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'; }
draw() { if [ -n "$live" ]; then wipe; printf '%s\\n' "$live"; else box; fi; }
turn() {
  wipe
  for i in 1 2 3 4 5 6; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' "$i"; sleep 0.5; done
  top=\${1//$'\\n'/$'\\n  '}
  top="● $top"$'\\n\\n✻ Crunched for 3s'
}
screen() {
  local kind=\${1%%[[:space:]]*} text=
  [ "$kind" = "$1" ] || text=\${1#*[[:space:]]}
  buf= top= live=
  case "$kind" in
    menu) live=$'● I will run the deploy.\\n\\n Bash command\\n   ./deploy.sh --prod\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. Yes, and don\\'t ask again for ./deploy.sh commands\\n   3. No, and tell Claude what to do differently (esc)' ;;
    plan) live=$'Here is the plan:\\n  1. change the walk\\n\\n Would you like to proceed?\\n\\n ❯ 1. Yes, and bypass permissions\\n   2. Yes, and manually approve edits\\n   3. No, keep planning' ;;
    confirm) turn $'Ready to publish.\\n\\nSTATUS: needs-owner: the publish tool asks user_ok: reply "'"\${text:-publish-now}"'" to confirm' ;;
    ask) turn $'Turn over.\\n\\nSTATUS: needs-owner: '"$text" ;;
    end) turn "$text" ;;
  esac
  draw
}
type_in() { [ -z "$ctl" ] || printf '%s' "$1" >> "$ctl.typed"; }
box
while :; do
  if [ -n "$ctl" ] && [ -s "$ctl" ]; then cmd=$(< "$ctl"); rm -f "$ctl"; screen "$cmd"; fi
  IFS= read -r -s -n1 -d '' -t 0.2 c; rc=$?
  [ $rc -le 128 ] || continue
  [ $rc -eq 0 ] || break
  case "$c" in
    $'\\n'|$'\\r') type_in $'\\n'; buf= ;;
    $'\\025') buf= ;;
    $'\\177'|$'\\b') buf=\${buf%?} ;;
    $'\\033') while IFS= read -r -s -n1 -t 0.05 c; do [[ $c == [a-zA-Z~] ]] && break; done ;;   # arrows and the like are not text
    [[:cntrl:]]) ;;
    *) type_in "$c"; buf+=$c ;;
  esac
  read -t 0 || draw   # a paste is drawn once, when it has all arrived
done
`;

export const SCREENS = ['box', 'menu', 'plan', 'confirm', 'ask', 'end'];

export function checkScreen(spec) {
  const [kind, ...rest] = String(spec).trim().split(/\s+/);
  if (!SCREENS.includes(kind)) throw new Error(`unknown screen "${kind}": ${SCREENS.join(', ')}`);
  if ((kind === 'ask' || kind === 'end') && !rest.length) throw new Error(`screen ${kind} needs its text: "${kind} <text>"`);
  return String(spec).trim();
}

export async function start({ sessions = ['box'], account = null, model = true, seed = null, idleHost = false, screens = {}, stops = false, doneCheckSec = null, env: extra = {} } = {}) {
  for (const [name, spec] of Object.entries(screens)) { checkScreen(spec); if (!sessions.includes(name)) sessions = [...sessions, name]; }
  if (doneCheckSec !== null && !(Number(doneCheckSec) >= 1)) throw new Error('done check: give a number of seconds, 1 or more');
  reap();
  const defaultState = join(homedir(), '.local', 'state', 'ghosty');
  const liveState = process.env.GHOSTY_STATE_DIR || defaultState;
  const seedDir = seed ? checkSeed(seed, [liveState, defaultState]) : null;
  let login = null;
  if (model) {
    let cfg = {}; try { cfg = JSON.parse(readFileSync(join(liveState, 'claude-accounts.json'), 'utf8')); } catch { /* default account only */ }
    login = loginOf(cfg, { id: account });
  }
  const dir = makeTmp(NAME);
  let serverPid = null, child = null;
  const stop = () => { child?.kill('SIGKILL'); cleanup(dir, serverPid); };
  try {
    const state = join(dir, 'state'), home = join(dir, 'home'), bin = join(dir, 'bin');
    const screenDir = join(dir, 'screens');
    for (const d of [state, home, bin, screenDir]) mkdirSync(d);
    // written whole, then moved: the stand-in never reads half a command
    const show = (name, spec) => { const at = join(screenDir, name), part = `${at}.part`; writeFileSync(part, checkScreen(spec)); renameSync(part, at); };
    const record = () => writeFileSync(join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, serverPid }));
    record();
    if (seedDir) cpSync(seedDir, state, { recursive: true });
    // a seeded manager.json turns on only what it names
    let seeded = {};
    if (existsSync(join(state, 'manager.json'))) try { seeded = JSON.parse(readFileSync(join(state, 'manager.json'), 'utf8')); } catch (e) { throw new Error(`--seed manager.json: ${e.message}`); }
    const reads = stops || Object.keys(screens).length ? { enabled: true } : {};   // no stall is read while the manager is off
    writeFileSync(join(state, 'manager.json'), JSON.stringify({ ...MANAGER_OFF, ...reads, ...seeded }));
    // only the chosen account: a temp HOME has no ~/.claude login, so the server must not fall back to "default"
    if (login) writeFileSync(join(state, 'claude-accounts.json'), JSON.stringify({ auto: false, autoSwapSessions: false, active: login.id === 'default' ? 'test' : login.id, accounts: [{ id: login.id === 'default' ? 'test' : login.id, configDir: login.configDir }] }));
    const tmux = join(bin, 'tmux'), claude = join(bin, 'claude');
    writeFileSync(tmux, `#!/bin/sh\nexec tmux -L ${basename(dir)} "$@"\n`.replace('exec tmux', `exec ${execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim()}`), { mode: 0o755 });
    writeFileSync(claude, STAND_IN, { mode: 0o755 });
    for (const s of sessions) execFileSync(tmux, ['new-session', '-d', '-s', s, '-x', '200', '-y', '50', claude, join(screenDir, s)]);
    const port = await freePort(), url = `http://127.0.0.1:${port}`;
    let realClaude = null; try { realClaude = execFileSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim(); } catch { if (model) throw new Error('claude is not on PATH: use --no-model'); }
    // a minimal environment: nothing of the caller's (state dir, tokens, topics) reaches the test server
    const env = {
      PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: home, HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmux,
      GHOSTY_HERMES_HOST: 'hermes.invalid',   // bot actions must never reach the real bot host (2026-12-06: a test created a real profile there)
      GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TLS_KEY: join(dir, 'none.pem'), TLS_CERT: join(dir, 'none.pem'),
      CLAUDE_BIN: model ? realClaude : '/bin/false', ...(login ? { CLAUDE_CONFIG_DIR: login.configDir } : {}), ...(idleHost ? { GHOSTY_TEST_IDLE_HOST: '1' } : {}),
      ...(doneCheckSec !== null ? { GHOSTY_TEST_DONE_CHECK_SEC: String(Number(doneCheckSec)) } : {}), ...extra,
    };
    const logFile = join(dir, 'server.log'), fd = openSync(logFile, 'a');
    child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', fd, fd] });
    serverPid = child.pid; record();
    const t0 = Date.now();
    for (;;) {
      if (child.exitCode !== null) throw new Error(`the test server exited:\n${readFileSync(logFile, 'utf8').slice(-3000)}`);
      try { if ((await fetch(`${url}/api/sessions`)).ok) break; } catch { /* not up yet */ }
      if (Date.now() - t0 > (Number(process.env.TEST_START_TIMEOUT_MS) || 60000)) throw new Error(`the test server did not start:\n${readFileSync(logFile, 'utf8').slice(-3000)}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    // after the server is up: it has to see the turn, not only the stop it ends on
    for (const [name, spec] of Object.entries(screens)) show(name, spec);
    return { url, port, dir, state, tmux, screens: screenDir, show, typed: (name) => { try { return readFileSync(join(screenDir, `${name}.typed`), 'utf8'); } catch { return ''; } }, log: logFile, account: login?.id || null, server: child, stop };
  } catch (e) { stop(); throw e; }
}

export function parseArgs(argv) {
  const o = { sessions: [], account: null, model: true, command: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o.command = argv.slice(i + 1); break; }
    if (a === '--no-model') o.model = false;
    else if (a === '--idle-host') o.idleHost = true;
    else if (a === '--stops') o.stops = true;
    else if (a === '--done-check' && Number(argv[i + 1]) >= 1) o.doneCheckSec = Number(argv[++i]);
    else if (a === '--screen' && /^[\w.-]+=./.test(argv[i + 1] || '')) { const v = argv[++i], at = v.indexOf('='); (o.screens ||= {})[v.slice(0, at)] = checkScreen(v.slice(at + 1)); }
    else if (['--session', '--account', '--seed'].includes(a) && argv[i + 1] && !argv[i + 1].startsWith('--')) { if (a === '--session') o.sessions.push(argv[++i]); else o[a.slice(2)] = argv[++i]; }
    else throw new Error(`unknown argument ${a}: test-dashboard [--session name]... [--account id | --no-model] [--seed dir] [--idle-host] [--stops] [--screen name=screen]... [--done-check seconds] [-- command...]`);
  }
  if (!o.sessions.length) o.sessions = o.screens ? Object.keys(o.screens) : ['box'];
  return o;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let dash = null, cmd = null, watch = null, done = false;
  // no forced exit (piped output would be cut off): once the command, the server and the parent watch are gone, node ends by itself
  const finish = (code) => {
    if (done) return;
    done = true; process.exitCode = code;
    clearInterval(watch); cmd?.kill('SIGTERM'); dash?.stop();
  };
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(sig, () => finish(code));
  try {
    const o = parseArgs(process.argv.slice(2)), parent = process.ppid;
    dash = await start(o);
    if (done) dash.stop();   // signalled while it was starting
    const vars = { TEST_DASHBOARD_URL: dash.url, TEST_DASHBOARD_STATE: dash.state, TEST_DASHBOARD_TMUX: dash.tmux, TEST_DASHBOARD_SCREENS: dash.screens };
    console.error(`test dashboard ${dash.url} · sessions ${o.sessions.join(', ')} · model ${dash.account ? `account ${dash.account}` : 'off'} · log ${dash.log}`);
    dash.server.on('exit', () => { if (done) return;   // our own stop
      console.error(`the test server stopped:\n${readFileSync(dash.log, 'utf8').slice(-2000)}`); finish(1); });
    if (!done) watch = setInterval(() => { if (process.ppid !== parent) finish(1); }, 1000);
    if (done) { /* nothing left to run */ } else if (o.command.length) {
      cmd = spawn(o.command[0], o.command.slice(1), { stdio: 'inherit', env: { ...process.env, ...vars } });
      cmd.on('error', (e) => { console.error(e.message); cmd = null; finish(127); });
      cmd.on('exit', (code) => { cmd = null; finish(code ?? 1); });
    } else console.log(Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n'));
  } catch (e) { console.error(`test-dashboard: ${e.message}`); finish(2); }
}
