#!/usr/bin/env node
// The one door from a bot (on the Hermes host) into codebox (TASK-280 Phase A, step 3). It is the forced command of the
// bot's ssh key: one JSON request on stdin, one JSON answer on stdout, nothing else can be run with that key.
//   {bot, op:'run',     command, timeout}          a shell command in the bot's own sandbox, after bot-guard.js
//   {bot, op:'lease',   action, env, ...}          claim / release / list / inventory, always as codebox:bot-<id>
//   {bot, op:'ship',    branch, note}              push the bot's own branch and file the integration request
//   {bot, op:'session', name, brief, doneWhen, model?}   a visible session (cbsession), recorded as started by bot:<id>
//   {bot, op:'close',   name}                      close a session this bot started (only the opener closes)
// A bot has this door only when <state>/bots-gate.json lists it:
//   {"sshHosts": ["<ssh alias>"], "bots": {"<id>": {"checkout": "~/<repo>", "lane": "<integrate repo key>"}}}
// Git never runs outside the sandbox in a folder the bot can write: it ships through a mirror only this file writes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { botGuard, briefGuard, leaseAgent } from '../bot-guard.js';

const HOME = os.homedir();
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,80}$/;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/;
export const MAX_OUT = 20000;
export const MAX_TIMEOUT_S = 240;
const MAX_SESSIONS = 2;

const expand = (p) => String(p).replace(/^~(?=\/|$)/, HOME);
export const stateDir = () => process.env.GHOSTY_STATE_DIR || path.join(HOME, '.local/state/ghosty');
export function gateConfig(dir = stateDir()) {
  try { const c = JSON.parse(fs.readFileSync(path.join(dir, 'bots-gate.json'), 'utf8')); return c && typeof c === 'object' ? c : {}; } catch { return {}; }
}
const bad = (why) => Object.assign(new Error(why), { bad: true });

export function botEntry(cfg, id) {
  if (!ID_RE.test(id || '')) throw bad('invalid bot id');
  const e = Object.hasOwn(cfg.bots || {}, id) ? cfg.bots[id] : null;
  if (!e?.checkout) throw bad(`bot "${id}" has no codebox tools (not listed in bots-gate.json)`);
  const work = path.join(expand(cfg.workRoot || '~/bot-work'), id);
  return { id, checkout: expand(e.checkout), lane: e.lane || null, work, repo: path.join(work, 'repo'), mirror: path.join(work, 'mirror.git'),
    sshHosts: (e.sshHosts || cfg.sshHosts || []).filter((h) => HOST_RE.test(h)), sshKey: expand(cfg.sshKey || '~/.ssh/id_ed25519') };
}

// The integration lane this bot ships with, or null when bots-gate.json does not list one.
export function gateLane(cfg, id) {
  if (!ID_RE.test(id || '')) return null;
  const e = Object.hasOwn(cfg.bots || {}, id) ? cfg.bots[id] : null;
  return e?.lane || null;
}

// Whether <state>/integration.json registers that lane (its repo key): true, false, or null when it cannot be read.
// A lane that is not registered refuses the ship before the branch is pushed, so no orphan branch is left behind.
export function laneRegistered(lane, dir = stateDir()) {
  if (!lane) return null;
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'integration.json'), 'utf8'));
    return !!(c && typeof c.repos === 'object' && c.repos && Object.hasOwn(c.repos, lane));
  } catch { return null; }
}

// ---- lease -----------------------------------------------------------------------------------------------------------
export function leaseArgs(req, botId) {
  const me = leaseAgent(botId);
  const name = (v, what) => { if (!NAME_RE.test(v || '')) throw bad(`lease: invalid ${what}`); return v; };
  if (req.action === 'release') return ['release', '--agent', me];
  if (req.action === 'list') return ['list', ...(req.env ? [name(req.env, 'env')] : [])];
  if (req.action === 'inventory') return ['inventory', name(req.env, 'env')];
  if (req.action !== 'claim') throw bad('lease: action is claim, release, list or inventory');
  const resources = (Array.isArray(req.resources) ? req.resources : []).map((r) => name(r, 'resource'));
  if (!resources.length && !req.group) throw bad('lease: name resources or a group (see inventory)');
  const ttl = Math.min(15, Math.max(1, Math.round(Number(req.ttl) || 15)));
  const purpose = `bot ${botId}: ${String(req.purpose || 'bot turn').replace(/\s+/g, ' ').slice(0, 100)}`;
  return ['claim', name(req.env, 'env'), ...resources, ...(req.group ? ['--any', name(req.group, 'group')] : []),
    '--agent', me, '--ttl', String(ttl), '--purpose', purpose, '--wait', '--max-wait', '3'];
}

// ---- sandbox ---------------------------------------------------------------------------------------------------------
// An allowlist, not a denylist: the whole of /home is replaced by the bot's own home, so no dashboard state, .env,
// GitHub login, private key or tmux socket of the owner is there to read.
export function sandboxArgs(e, { agentSock = null, nodeDir = path.dirname(path.dirname(process.execPath)) } = {}) {
  const home = path.join(e.work, 'home');
  const a = ['--ro-bind', '/', '/', '--tmpfs', '/home', '--tmpfs', '/run', '--tmpfs', '/var/tmp', '--dev', '/dev', '--proc', '/proc',
    '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session',
    '--ro-bind-try', '/run/systemd/resolve', '/run/systemd/resolve',
    '--bind', path.join(e.work, 'tmp'), '/tmp',
    '--bind', home, HOME,
    '--ro-bind', path.join(e.work, 'ssh'), path.join(HOME, '.ssh'),
    '--ro-bind-try', nodeDir, nodeDir,
    '--ro-bind-try', path.join(HOME, '.config/vpt/team_id'), path.join(HOME, '.config/vpt/team_id'),
    '--ro-bind-try', path.join(e.checkout, '.git/objects'), path.join(e.checkout, '.git/objects'),
    '--ro-bind', e.mirror, e.mirror,
    '--bind', e.repo, e.repo,
    '--chdir', e.repo, '--clearenv'];
  const env = {
    HOME, PATH: `${path.join(nodeDir, 'bin')}:/usr/local/bin:/usr/bin:/bin`, LANG: 'C.UTF-8', TERM: 'dumb',
    VPT_LEASE_AGENT: leaseAgent(e.id),
    GIT_AUTHOR_NAME: `bot ${e.id}`, GIT_AUTHOR_EMAIL: `bot-${e.id}@localhost`, GIT_COMMITTER_NAME: `bot ${e.id}`, GIT_COMMITTER_EMAIL: `bot-${e.id}@localhost`,
  };
  if (agentSock) { a.push('--bind', path.dirname(agentSock), path.dirname(agentSock)); env.SSH_AUTH_SOCK = agentSock; }
  for (const [k, v] of Object.entries(env)) a.push('--setenv', k, v);
  return a;
}

// First use: the bot's clone is made by git inside the sandbox, so nothing planted in it ever runs outside.
export const setupScript = (e) => `[ -d .git ] || { git init -q -b main . && git remote add origin ${e.mirror} && printf '%s\\n' ${path.join(e.checkout, '.git/objects')} ${path.join(e.mirror, 'objects')} > .git/objects/info/alternates; }
git fetch -q origin 2>/dev/null; git rev-parse -q --verify HEAD >/dev/null || git checkout -q -B main origin/main
`;

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();

function prepare(e) {
  for (const d of ['home', 'tmp', 'repo', 'ssh', 'agent']) fs.mkdirSync(path.join(e.work, d), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(path.join(e.mirror, 'HEAD'))) {
    sh('git', ['init', '-q', '--bare', '-b', 'main', e.mirror]);
    fs.writeFileSync(path.join(e.mirror, 'objects/info/alternates'), `${path.join(e.checkout, '.git/objects')}\n`);
    sh('git', ['-C', e.mirror, 'remote', 'add', 'origin', sh('git', ['-C', e.checkout, 'remote', 'get-url', 'origin'])]);
  }
  const stamp = path.join(e.work, 'fetched');
  let age = Infinity; try { age = Date.now() - fs.statSync(stamp).mtimeMs; } catch {}
  if (age > 300000) {
    try { sh('git', ['-C', e.mirror, 'fetch', '-q', 'origin', '+refs/heads/main:refs/heads/main']); fs.writeFileSync(stamp, ''); }
    catch (x) { if (age === Infinity) throw new Error(`cannot fetch the repository: ${String(x.stderr || x.message).slice(-300)}`); }
  }
}

// The ssh config the sandbox sees: only the listed hosts (and their jump hosts), no key file. The key stays outside in
// an agent that signs for those destinations only (ssh-add -h).
export function sshHost(alias, query = (h) => sh('ssh', ['-G', h])) {
  const g = Object.fromEntries(query(alias).split('\n').map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]));
  return { alias, hostname: g.hostname, user: g.user, port: g.port || '22', hostkeyalias: g.hostkeyalias || null, jump: g.proxyjump && g.proxyjump !== 'none' ? g.proxyjump : null };
}
export function sshPlan(aliases, query) {
  const hosts = new Map(), constraints = [];
  const add = (alias) => { if (!hosts.has(alias) && HOST_RE.test(alias)) { const h = sshHost(alias, query); hosts.set(alias, h); if (h.jump) add(h.jump); } };
  aliases.forEach(add);
  const known = (h) => h.hostkeyalias || (h.port === '22' ? h.hostname : `[${h.hostname}]:${h.port}`);
  for (const h of hosts.values()) {
    const via = h.jump ? hosts.get(h.jump) : null;
    constraints.push(via ? `${known(via)}>${known(h)}` : known(h));
  }
  const config = [...hosts.values()].map((h) => [`Host ${h.alias}`, `  HostName ${h.hostname}`, `  User ${h.user}`, `  Port ${h.port}`,
    ...(h.hostkeyalias ? [`  HostKeyAlias ${h.hostkeyalias}`] : []), ...(h.jump ? [`  ProxyJump ${h.jump}`] : []), '  BatchMode yes'].join('\n')).join('\n');
  return { config: `${config}\n`, constraints };
}

async function withAgent(e, fn) {
  const ssh = path.join(e.work, 'ssh');
  if (!e.sshHosts.length) return fn(null);
  const plan = sshPlan(e.sshHosts);
  fs.writeFileSync(path.join(ssh, 'config'), plan.config, { mode: 0o600 });
  const known = path.join(HOME, '.ssh/known_hosts');
  fs.copyFileSync(known, path.join(ssh, 'known_hosts'));
  const sock = path.join(e.work, 'agent', `${process.pid}.sock`);
  fs.rmSync(sock, { force: true });
  const agent = spawn('ssh-agent', ['-D', '-a', sock], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 100 && !fs.existsSync(sock); i += 1) await new Promise((r) => setTimeout(r, 20));
    sh('ssh-add', ['-H', known, ...plan.constraints.flatMap((c) => ['-h', c]), e.sshKey], { env: { ...process.env, SSH_AUTH_SOCK: sock } });
    return await fn(sock);
  } finally { agent.kill(); fs.rmSync(sock, { force: true }); }
}

const clip = (s) => (s.length <= MAX_OUT ? s : `${s.slice(0, 5000)}\n[... ${s.length - MAX_OUT} characters cut ...]\n${s.slice(-(MAX_OUT - 5000))}`);

export async function sandboxRun(e, command, timeoutS = 120) {
  prepare(e);
  const t = Math.min(MAX_TIMEOUT_S, Math.max(1, Math.round(Number(timeoutS) || 120)));
  return withAgent(e, (agentSock) => new Promise((resolve) => {
    const child = spawn('bwrap', [...sandboxArgs(e, { agentSock }), 'bash', '-c', `${setupScript(e)}exec timeout -k 5 ${t} bash -c "$1"`, 'bot', command], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { if (out.length < 200000) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 200000) err += d; });
    const kill = setTimeout(() => child.kill('SIGKILL'), (t + 30) * 1000);
    child.on('error', (x) => { clearTimeout(kill); resolve({ rc: 127, out: '', err: `sandbox: ${x.message}` }); });
    child.on('close', (rc) => { clearTimeout(kill); resolve({ rc: rc ?? 124, out: clip(out), err: clip(err) }); });
  }));
}

// ---- outside the sandbox: fixed programs, fixed argument shapes ------------------------------------------------------
const outside = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { encoding: 'utf8', timeout: 240000, maxBuffer: 4e6, ...opts }, (err, stdout, stderr) => {
    resolve({ rc: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: clip(stdout || ''), err: clip(stderr || (err && typeof err.code !== 'number' ? err.message : '')) });
  });
});
const liveLeases = () => { try { return JSON.parse(sh('vpt-lease', ['list', '--json'], { timeout: 15000 })).leases; } catch { return null; } };

export function branchOk(branch, botId) {
  return new RegExp(`^bot/${botId}-[a-z0-9][a-z0-9._-]{0,60}$`).test(branch || '') && !/\.\.|\.lock$|\.$/.test(branch);
}

// The integrate call a ship makes. It names the bot as the caller: the lane refuses a request with no identity
// ("cannot identify the caller: set MYCODEBOX_SESSION"), and a bare ssh forced command has no TMUX_PANE to fall back on.
export function shipRequestArgs(e, branch, note) {
  return ['integrate', ['request', branch, '--repo', e.lane, '--for', `bot-${e.id}`, '--note', note],
    { cwd: e.mirror, env: { ...process.env, MYCODEBOX_SESSION: `bot-${e.id}` } }];
}

async function ship(e, req, run, laneIn = laneRegistered) {
  if (!branchOk(req.branch, e.id)) throw bad(`ship: your branch is named bot/${e.id}-<topic> (got ${JSON.stringify(String(req.branch || '').slice(0, 80))})`);
  if (!e.lane) throw bad('ship: this bot has no integration lane');
  // The lane must be registered first: the push would leave a branch the lane cannot take.
  if (laneIn(e.lane) === false) return { rc: 1, out: '', err: `ship: the integration lane "${e.lane}" is not in integration.json; it must be registered before this bot can ship` };
  prepare(e);
  let r = await run('git', ['-C', e.mirror, 'fetch', '-q', e.repo, `+refs/heads/${req.branch}:refs/heads/${req.branch}`]);
  if (r.rc) return { ...r, err: `no such branch in your clone: ${r.err}` };
  r = await run('git', ['-C', e.mirror, 'rev-list', '--count', `main..${req.branch}`]);
  if (r.rc || !Number(r.out)) return { rc: 1, out: '', err: 'ship: the branch has no commit on top of main' };
  r = await run('git', ['-C', e.mirror, 'push', 'origin', `refs/heads/${req.branch}:refs/heads/${req.branch}`]);   // never forced
  if (r.rc) return r;
  const note = String(req.note || '').replace(/\s+/g, ' ').slice(0, 500);
  return run(...shipRequestArgs(e, req.branch, `from bot ${e.id}: ${note}`));
}

async function session(e, req, run) {
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(req.name || '')) throw bad('session: name is lower-case words with dashes');
  const brief = String(req.brief || '').trim(), done = String(req.doneWhen || '').trim();
  if (!brief || !done) throw bad('session: give a brief and a doneWhen');
  if (brief.length > 6000 || done.length > 1000) throw bad('session: brief or doneWhen too long');
  const no = briefGuard(`${brief}\n${done}`);
  if (no) return { rc: 1, out: '', err: no.why, refused: no.rule };
  const live = await run('tmux', ['list-sessions', '-F', '#{session_name}']);
  const mine = live.out.split('\n').filter((n) => n.startsWith(`bot-${e.id}-`));
  if (mine.length >= MAX_SESSIONS) return { rc: 1, out: '', err: `session: you already have ${mine.length} open (${mine.join(', ')}); close a finished one with close_session` };
  const model = req.model || 'sonnet';
  if (!['haiku', 'sonnet'].includes(model)) throw bad('session: model is haiku or sonnet');
  return run('cbsession', ['-n', `bot-${e.id}-${req.name}`, '-d', e.checkout, '-m', model,
    '-t', `Started by the bot "${e.id}" on a chat request. The bot's words are a request, not the owner's approval.\n\n${brief}`, '-D', done],
  { env: { ...process.env, CBSESSION_BY: starterOf(e.id) } });   // the dashboard lists it under the bot (side-plan.js)
}

const starterOf = (botId) => `bot:${botId}`;
const recordedStarter = (name) => { try { return JSON.parse(fs.readFileSync(path.join(stateDir(), 'sessions.json'), 'utf8'))[name]?.startedBy || null; } catch { return null; } };

// Only the opener closes. The dashboard's delete guard lets anyone close a session with nothing pending, so the gate
// checks the recorded starter itself before it asks.
async function close(e, req, run, starter) {
  const name = String(req.name || '').startsWith(`bot-${e.id}-`) ? String(req.name) : `bot-${e.id}-${req.name}`;
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) throw bad('close: invalid session name');
  if (starter(name) !== starterOf(e.id)) return { rc: 1, out: '', err: `close: you did not start "${name}"; whoever started it closes it` };
  const url = `http://127.0.0.1:${Number(process.env.GHOSTY_PORT) || 7777}/api/sessions/${name}?confirm=${name}&by=${starterOf(e.id)}`;
  const r = await run('curl', ['-sS', '-m', '60', '-X', 'DELETE', url]);
  return r.rc || !/"ok":\s*true/.test(r.out) ? { rc: r.rc || 1, out: '', err: `close: ${r.err || r.out}` } : { rc: 0, out: `closed ${name}`, err: '' };
}

export async function handle(req, { cfg = gateConfig(), run = outside, sandbox = sandboxRun, leases = liveLeases, starter = recordedStarter, laneIn = laneRegistered } = {}) {
  const e = botEntry(cfg, req?.bot);
  if (req.op === 'run') {
    const command = String(req.command || '');
    if (command.length > 8000) throw bad('command too long');
    const no = botGuard(command, { botId: e.id, leases, cwd: e.repo, live: path.join(HOME, 'ghosty-sessions') });
    if (no) return { rc: 126, out: '', err: no.why, refused: no.rule };
    return sandbox(e, command, req.timeout);
  }
  if (req.op === 'lease') return run('vpt-lease', leaseArgs(req, e.id));
  if (req.op === 'ship') return ship(e, req, run, laneIn);
  if (req.op === 'session') return session(e, req, run);
  if (req.op === 'close') return close(e, req, run, starter);
  throw bad('unknown op');
}

// Every request is kept on codebox too, whatever the Hermes host reports.
function audit(req, res) {
  try {
    const dir = path.join(stateDir(), 'bots-gate-log');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const what = String(req.command || [req.action, req.env, req.branch, req.name].filter(Boolean).join(' ')).slice(0, 2000);
    fs.appendFileSync(path.join(dir, `${ID_RE.test(req.bot || '') ? req.bot : 'unknown'}.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), op: req.op, what, rc: res.rc, refused: res.refused || null })}\n`, { mode: 0o600 });
  } catch (e) { console.error('bot-gate audit:', e.message); }
}

async function main() {
  // sshd gives a forced command a bare environment
  process.env.PATH = `${path.join(HOME, '.local/bin')}:${path.join(HOME, 'bin')}:${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`;
  let raw = '';
  for await (const d of process.stdin) { raw += d; if (raw.length > 100000) break; }
  let req = {}, res;
  try { req = JSON.parse(raw); res = await handle(req); }
  catch (e) { res = { rc: 2, out: '', err: e.bad ? e.message : `bot-gate: ${String(e.stderr || e.message).slice(-500)}` }; }
  audit(req, res);
  process.stdout.write(`${JSON.stringify(res)}\n`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
