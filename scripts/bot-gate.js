#!/usr/bin/env node
// The one door from a bot (on the Hermes host) into codebox (TASK-280 Phase A, step 3). It is the forced command of the
// bot's ssh key: one JSON request on stdin, one JSON answer on stdout, nothing else can be run with that key.
//   {bot, op:'run',     command, timeout}          a shell command in the bot's own worktree, as a session runs it, after bot-guard.js
//   {bot, op:'lease',   action, env, ...}          claim / release / list / inventory, always as codebox:bot-<id>
//   {bot, op:'ship',    branch, note}              push the bot's own branch and file the integration request
//   {bot, op:'session', name, brief, doneWhen, model?}   a visible session (cbsession), recorded as started by bot:<id>
//   {bot, op:'close',   name}                      close a session this bot started (only the opener closes)
//   {bot, op:'propose', project, kind, title, summary, goal, artifact, estimate, idempotencyKey}
//                                                  a Discovery proposal, as this bot (Hermes); loopback to the live Discovery core
//   {bot, op:'propose_status', id?, limit?}        this bot's own Discovery proposals
// A bot has this door only when <state>/bots-gate.json lists it:
//   {"bots": {"<id>": {"checkout": "~/<repo>", "lane": "<integrate repo key>"}}}
// A bot is a session (owner 2026-12-06 "same everything", again 2026-12-08): no sandbox. A command runs as the owner, with
// the owner's home, GitHub login, ssh keys and agent-home secrets, in the bot's own worktree of the shared checkout
// (~/<repo>-bot-<id>, made like a session's by session-worktree.js). What it may not do is bot-guard.js: the owner's floor
// and the session guard, the same rules a session has.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { botGuard, briefGuard, leaseAgent } from '../bot-guard.js';
import { sessionWorktree } from '../session-worktree.js';

const HOME = os.homedir();
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,80}$/;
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
  const checkout = expand(e.checkout).replace(/\/+$/, '');
  // the same name a session called bot-<id> gets: ~/<repo>-bot-<id>
  return { id, checkout, lane: e.lane || null, repo: path.join(HOME, `${path.basename(checkout)}-bot-${id}`) };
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

// ---- the bot's shell: a session's ----------------------------------------------------------------------------------
const gitIn = (args, cwd) => new Promise((resolve, reject) => execFile('git', args, { cwd, encoding: 'utf8', timeout: 60000 },
  (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout }))));
const execIn = (cmd, args, { cwd, timeout }) => new Promise((resolve, reject) => execFile(cmd, args, { cwd, timeout, encoding: 'utf8' },
  (err, stdout) => (err ? reject(err) : resolve({ stdout }))));

// The bot's worktree, made or reused exactly as a session's. Never the checkout itself: that may be a live service.
export async function prepare(e, make = sessionWorktree) {
  const w = await make({ dir: e.checkout, name: `bot-${e.id}`, home: HOME, git: gitIn, exec: execIn });
  if (!w?.worktree) throw new Error(`cannot make the worktree ${e.repo} of ${e.checkout}; nothing was run in the checkout itself`);
  return w.worktree;
}

// A session's environment (cbsession's launcher): the owner's, plus who is acting. Commits name the bot.
export function shellEnv(e, base = process.env) {
  return { ...base, HOME, TERM: 'dumb', MYCODEBOX_SESSION: `bot-${e.id}`, VPT_LEASE_AGENT: leaseAgent(e.id), VPT_AGENT_NAME: leaseAgent(e.id),
    GIT_AUTHOR_NAME: `bot ${e.id}`, GIT_AUTHOR_EMAIL: `bot-${e.id}@localhost`, GIT_COMMITTER_NAME: `bot ${e.id}`, GIT_COMMITTER_EMAIL: `bot-${e.id}@localhost` };
}
// cbsession sources the agent-home secrets before a session starts; the bot's shell does the same.
export const shellScript = (t) => `[ -r "$HOME/.config/agent-home/secrets.env" ] && . "$HOME/.config/agent-home/secrets.env"; exec timeout -k 5 ${t} bash -c "$1"`;

const clip = (s) => (s.length <= MAX_OUT ? s : `${s.slice(0, 5000)}\n[... ${s.length - MAX_OUT} characters cut ...]\n${s.slice(-(MAX_OUT - 5000))}`);

export async function shellRun(e, command, timeoutS = 120) {
  const cwd = await prepare(e);
  const t = Math.min(MAX_TIMEOUT_S, Math.max(1, Math.round(Number(timeoutS) || 120)));
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', shellScript(t), 'bot', command], { cwd, env: shellEnv(e), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '', err = '';
    child.stdout.on('data', (d) => { if (out.length < 200000) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 200000) err += d; });
    const kill = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, (t + 30) * 1000);
    child.on('error', (x) => { clearTimeout(kill); resolve({ rc: 127, out: '', err: `shell: ${x.message}` }); });
    child.on('close', (rc) => { clearTimeout(kill); resolve({ rc: rc ?? 124, out: clip(out), err: clip(err) }); });
  });
}

// ---- the gate's own tools: fixed programs, fixed argument shapes ------------------------------------------------------
const outside = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { encoding: 'utf8', timeout: 240000, maxBuffer: 4e6, ...opts }, (err, stdout, stderr) => {
    resolve({ rc: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: clip(stdout || ''), err: clip(stderr || (err && typeof err.code !== 'number' ? err.message : '')) });
  });
});
const liveLeases = () => { try { return JSON.parse(execFileSync('vpt-lease', ['list', '--json'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] })).leases; } catch { return null; } };

export function branchOk(branch, botId) {
  return new RegExp(`^bot/${botId}-[a-z0-9][a-z0-9._-]{0,60}$`).test(branch || '') && !/\.\.|\.lock$|\.$/.test(branch);
}

// The integrate call a ship makes. It names the bot as the caller: the lane refuses a request with no identity
// ("cannot identify the caller: set MYCODEBOX_SESSION"), and a bare ssh forced command has no TMUX_PANE to fall back on.
export function shipRequestArgs(e, branch, note) {
  return ['integrate', ['request', branch, '--repo', e.lane, '--for', `bot-${e.id}`, '--note', note],
    { cwd: e.repo, env: { ...process.env, MYCODEBOX_SESSION: `bot-${e.id}` } }];
}

async function ship(e, req, run, laneIn = laneRegistered, ready = prepare) {
  if (!branchOk(req.branch, e.id)) throw bad(`ship: your branch is named bot/${e.id}-<topic> (got ${JSON.stringify(String(req.branch || '').slice(0, 80))})`);
  if (!e.lane) throw bad('ship: this bot has no integration lane');
  // The lane must be registered first: the push would leave a branch the lane cannot take.
  if (laneIn(e.lane) === false) return { rc: 1, out: '', err: `ship: the integration lane "${e.lane}" is not in integration.json; it must be registered before this bot can ship` };
  const wt = await ready(e);
  let r = await run('git', ['-C', wt, 'rev-parse', '-q', '--verify', `refs/heads/${req.branch}`]);
  if (r.rc) return { rc: 1, out: '', err: `ship: no branch ${req.branch} in your worktree ${wt}` };
  await run('git', ['-C', wt, 'fetch', '-q', 'origin', 'main']);
  r = await run('git', ['-C', wt, 'rev-list', '--count', `origin/main..${req.branch}`]);
  if (r.rc || !Number(r.out)) return { rc: 1, out: '', err: 'ship: the branch has no commit on top of main' };
  r = await run('git', ['-C', wt, 'push', 'origin', `refs/heads/${req.branch}:refs/heads/${req.branch}`]);   // never forced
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

// ---- Discovery proposals: the live in-process API on loopback, never a payload-supplied proposer ------------------------
const PROPOSE_FIELDS = ['project', 'kind', 'title', 'summary', 'goal', 'artifact', 'estimate', 'idempotencyKey'];

// One JSON call to the running server's loopback bridge (discovery-routes.js). The bot id is always the gate's own
// validated entry, never the payload's; the proposer is forced there as Hermes (proposeAsBot).
export async function discoveryBridge(pathname, payload) {
  const url = `http://127.0.0.1:${Number(process.env.GHOSTY_PORT) || 7777}${pathname}`;
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(60000) });
  } catch (e) {
    return { status: 0, body: { ok: false, code: 'UNREACHABLE', error: `discovery core unreachable: ${e?.message || e}` } };
  }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!body || typeof body !== 'object') return { status: res.status, body: { ok: false, code: 'BAD_GATEWAY', error: `discovery bridge answered ${res.status} without JSON` } };
  return { status: res.status, body };
}

async function propose(e, req, bridge) {
  const payload = { bot: e.id };
  for (const k of PROPOSE_FIELDS) if (req[k] !== undefined) payload[k] = req[k];
  const r = await bridge('/api/discovery/bot/propose', payload);
  const b = r.body || {};
  if (b.ok && b.proposal) {
    return { rc: 0, out: JSON.stringify({ id: b.proposal.id, status: b.proposal.status, seat: b.proposal.seat ?? null }), err: '' };
  }
  if (b.status === 'gated_out') {
    return { rc: 3, out: JSON.stringify({ id: b.id, status: 'gated_out', code: b.code, stage: b.stage }), err: String(b.error || '') };
  }
  if (r.status === 400 || b.code === 'BAD_REQUEST') return { rc: 2, out: '', err: String(b.error || 'invalid proposal') };
  return { rc: 1, out: '', err: `propose: ${b.error || `discovery bridge answered ${r.status}`}` };
}

async function proposeStatus(e, req, bridge) {
  const payload = { bot: e.id };
  if (req.id !== undefined && req.id !== null) {
    if (typeof req.id !== 'string' || !req.id.trim() || req.id.length > 100) throw bad('propose_status: invalid id');
    payload.id = req.id.trim();
  }
  if (req.limit !== undefined && req.limit !== null) {
    if (!Number.isInteger(req.limit) || req.limit < 1) throw bad('propose_status: limit must be a positive integer');
    payload.limit = Math.min(200, req.limit);
  }
  const r = await bridge('/api/discovery/bot/propose-status', payload);
  const b = r.body || {};
  if (r.status === 200 && b.ok) return { rc: 0, out: JSON.stringify({ proposals: Array.isArray(b.proposals) ? b.proposals : [] }), err: '' };
  if (r.status === 400 || b.code === 'BAD_REQUEST') return { rc: 2, out: '', err: String(b.error || 'invalid request') };
  return { rc: 1, out: '', err: `propose_status: ${b.error || `discovery bridge answered ${r.status}`}` };
}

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

export async function handle(req, { cfg = gateConfig(), run = outside, shell = shellRun, leases = liveLeases, starter = recordedStarter, laneIn = laneRegistered, ready = prepare, bridge = discoveryBridge } = {}) {
  const e = botEntry(cfg, req?.bot);
  if (req.op === 'run') {
    const command = String(req.command || '');
    if (command.length > 8000) throw bad('command too long');
    const no = botGuard(command, { botId: e.id, leases, cwd: e.repo, live: path.join(HOME, 'ghosty-sessions') });
    if (no) return { rc: 126, out: '', err: no.why, refused: no.rule };
    return shell(e, command, req.timeout);
  }
  if (req.op === 'lease') return run('vpt-lease', leaseArgs(req, e.id));
  if (req.op === 'ship') return ship(e, req, run, laneIn, ready);
  if (req.op === 'session') return session(e, req, run);
  if (req.op === 'close') return close(e, req, run, starter);
  if (req.op === 'propose') return propose(e, req, bridge);
  if (req.op === 'propose_status') return proposeStatus(e, req, bridge);
  throw bad('unknown op');
}

// Every request is kept on codebox too, whatever the Hermes host reports.
function audit(req, res) {
  try {
    const dir = path.join(stateDir(), 'bots-gate-log');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const what = String(req.command || [req.action, req.env, req.branch, req.name, req.title].filter(Boolean).join(' ')).slice(0, 2000);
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
