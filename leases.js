// Lease registry reader for ghosty: `vpt-lease list --json` (leases with ttlLeftMin, active deploys, waiters), cached 15 s.
// `run(args)` is injected (default: DEPLOY_REGISTRY, else ssh proxmox); returns {code, stdout, stderr}.
import { execFile, execFileSync } from 'node:child_process';
import { join, resolve as resolvePath } from 'node:path';
import { userInfo } from 'node:os';

// The live state dir: the one place whose server may reach the real registry on proxmox without DEPLOY_REGISTRY.
// From the account (passwd), not $HOME: ssh reads ~/.ssh from the account too, so a temp HOME must not count as live.
const accountHome = () => { try { return userInfo().homedir; } catch { return null; } };
export const LIVE_STATE_DIR = join(accountHome() || '/nonexistent', '.local', 'state', 'ghosty');
// A server or script on any other state dir (a test's temp GHOSTY_STATE_DIR, a branch's tests) and no DEPLOY_REGISTRY gets a
// registry that refuses every call: 2026-11-29 test servers (temp state, DEFAULT_ENVS, agent manager:deploy) ssh'd to proxmox and
// finished live VPT deploys as "orphaned". No switch lifts this (owner 2026-11-30: only the live dashboard reaches the lab lease host).
// GHOSTY_NOT_LIVE=1 is set by markCopy for a server that is not the service, also on the live state dir.
const onLiveStateDir = (env) => {
  // the server's own default: GHOSTY_STATE_DIR, else $HOME/.local/state/ghosty (server.js uses homedir(), i.e. $HOME)
  const dir = env.GHOSTY_STATE_DIR || (env.HOME ? join(env.HOME, '.local', 'state', 'ghosty') : LIVE_STATE_DIR);
  return { dir, live: resolvePath(dir) === LIVE_STATE_DIR };
};
export function registryRefused(env = process.env) {
  if (env.DEPLOY_REGISTRY) return null;
  if (env.GHOSTY_NOT_LIVE === '1') return 'no deploy registry: this server is a copy, the running ghosty-sessions service is another process (set DEPLOY_REGISTRY to a fake)';
  const { dir, live } = onLiveStateDir(env);
  return live ? null : `no deploy registry for state dir ${dir}: only ${LIVE_STATE_DIR} reaches proxmox (set DEPLOY_REGISTRY)`;
}

// The pid of the running dashboard service, or null when systemd cannot say (no unit, not running).
export function serviceMainPid(exec = execFileSync) {
  try { const n = Number(String(exec('systemctl', ['show', '-p', 'MainPID', '--value', 'ghosty-sessions'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })).trim()); return n > 0 ? n : null; } catch { return null; }
}
// server.js calls this at start. Only a positive answer marks a copy: when systemd cannot say, the state dir rule stands, so a
// failed systemctl never cuts the live dashboard off. The mark is an env var so the scripts a copy spawns are refused too.
export function markCopy({ env = process.env, pid = process.pid, mainPid = serviceMainPid() } = {}) {
  if (mainPid && mainPid !== pid) env.GHOSTY_NOT_LIVE = '1'; else delete env.GHOSTY_NOT_LIVE;
}
// Installing or replacing the lease client needs proof, not the benefit of the doubt: this process IS the service, on the live state dir.
export function isLiveDashboard({ env = process.env, pid = process.pid, mainPid = serviceMainPid() } = {}) {
  return !env.DEPLOY_REGISTRY && env.GHOSTY_NOT_LIVE !== '1' && onLiveStateDir(env).live && mainPid === pid;
}

// DEPLOY_REGISTRY is the registry whenever it is set: it lifts the refusal above, so a reader that still ran ssh would reach the
// real one from a test. null = not set. A value that is no command throws: never fall back to ssh.
export function customRegistry(env = process.env) {
  if (!env.DEPLOY_REGISTRY) return null;
  let a = null;
  try { a = JSON.parse(env.DEPLOY_REGISTRY); } catch {}
  if (!Array.isArray(a) || !a[0] || !a.every((s) => typeof s === 'string')) throw new Error('DEPLOY_REGISTRY is not a JSON command array');
  return a;
}

// The command in place of the installed `vpt-lease` client, which reaches the real registry: the fake one when set, the client only
// where the real registry is allowed. Throws otherwise. Every script that would run the client for the dashboard goes through this.
export function leaseClientArgv(env = process.env) {
  const custom = customRegistry(env);
  if (custom) return custom;
  const refused = registryRefused(env);
  if (refused) throw new Error(refused);
  return ['vpt-lease'];
}

const SAFE = /^[A-Za-z0-9_.\/:@=+-]+$/;
export function sshRun(args) {
  const refused = registryRefused();
  if (refused) return Promise.resolve({ code: 1, stdout: '', stderr: refused });
  let custom;
  try { custom = customRegistry(); } catch (e) { return Promise.resolve({ code: 1, stdout: '', stderr: e.message }); }
  const cmd = `~/bin/vpt-lease ${args.map((s) => (SAFE.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`)).join(' ')}`;
  const [bin, ...argv] = custom ? [...custom, ...args.map(String)] : ['ssh', '-o', 'ConnectTimeout=3', '-o', 'BatchMode=yes', 'proxmox', cmd];
  return new Promise((resolve) => execFile(bin, argv, { timeout: 8000, maxBuffer: 4 << 20 },
    (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 255) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })));
}

export function createLeaseStore({ run = sshRun, ttlMs = 15000, now = Date.now } = {}) {
  let cache = { at: 0, value: null };
  async function get(force = false) {
    if (!force && cache.value && now() - cache.at < ttlMs) return cache.value;
    let value;
    const r = await run(['list', '--json']);
    try {
      if (r.code !== 0) throw new Error((r.stderr || `exit ${r.code}`).trim().slice(0, 200));
      const j = JSON.parse(r.stdout);
      value = { ok: true, leases: (j.leases || []).map((l) => ({ id: l.id, env: l.env, resource: l.resource || '*', agent: l.agent || '', purpose: l.purpose || '', kind: l.kind || 'run', ttlLeftMin: l.ttlLeftMin,
        // rich fields the client passes through from the central service (mode, idle, hold time, session): feed the Leases view, lease-ask and lease-nudge
        ...(l.mode ? { mode: l.mode } : {}), ...(l.session ? { session: l.session } : {}), ...(l.since ? { since: l.since } : {}), idleMin: l.idleMin ?? null, expect_min: l.expect_min ?? null,
        heartbeat_s: l.heartbeat_s ?? null, lastHeartbeatAt: l.lastHeartbeatAt ?? l.last_heartbeat_at ?? null, deploy_id: l.deploy_id ?? null })),
        waiters: j.waiters || [], tickets: Array.isArray(j.tickets) ? j.tickets : [] };
    } catch (e) { value = { ok: false, error: String(e.message || e).slice(0, 200) }; }
    cache = { at: now(), value };
    return value;
  }
  return { get, peek: () => cache.value };
}
