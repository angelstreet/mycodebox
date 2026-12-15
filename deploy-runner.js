// Deploy runner (TASK-44 phase 7). The registry (`vpt-lease deploy ...` on proxmox) holds the queue; this module polls
// it, and, only when `deployRunner` is on in manager.json, starts the oldest approved request whose resources are free
// and runs update_core.sh for it over ssh. Agents never run update_core themselves; they request and wait.
//
// Env map: $GHOSTY_STATE_DIR/deploy-envs.json (not in the repo), created with defaults on first run:
//   { "<env>": { "ssh": "<host>", "cmd": "bash update_core.sh", "health": "<optional remote command, exit 0 = healthy>" } }
// Local entry shape: { "argv": ["bash", "/path/script.sh"] } runs on this machine instead of over ssh; the ref, scope, kind and id
// come as env vars VPT_DEPLOY_REF / VPT_DEPLOY_SCOPE / VPT_DEPLOY_KIND / VPT_DEPLOY_ID (no positional args, no extra flags). Used by
// tests and by m175q-qualiai: QualiAI's Docker stack on the box vpt-m175q-1 is deployed from codebox (setup/docker/public/update_box.sh
// in virtualpytest); node3 (node3-qualiai, proxmox3) was decommissioned on 2026-12-09.
// Registry: ssh proxmox '~/bin/vpt-lease ...' by default; DEPLOY_REGISTRY='["python3","/path/vpt-lease"]' runs it locally.
import { spawn, execFile } from 'node:child_process';
import { planCatchUps, gitContains, deployRepoDir, newerDeployedRef, ledgerDeploys } from './catchup-supersede.js';
import { recordSkipped } from './deploy-live.js';   // live truth: which hosts this deploy left on old code
import { hostTargetsHit } from './lease-service.js';   // the registry's own overlap rule for host targets
import { mkdir, readFile, writeFile, appendFile, stat, open } from 'node:fs/promises';
import { createWriteStream, openSync, closeSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { registryRefused, customRegistry } from './leases.js';
import { autoApproveClients } from './lease-routes.js';
export { registryRefused, LIVE_STATE_DIR } from './leases.js';

export const DEFAULT_ENVS = {
  'node1-vpt': { ssh: 'proxmox', cmd: 'bash update_core.sh' },
  // a fixed copy installed by hand from the repo (like update_core.sh on proxmox): the shared ~/virtualpytest checkout lags main
  'm175q-qualiai': { argv: ['env', 'REPO_URL=git@github.com:AngelStreetCorp/virtualpytest-internal.git', 'bash', '/home/jndoye/bin/update_box.sh'] },
};
export const RUNNER_AGENT = 'manager:deploy';
export const DEFAULT_ORPHAN_IDLE_MS = 10 * 60 * 1000;
const SCOPE_FLAGS = { frontend: ['--frontend'], host: ['--host'], server: ['--server'], 'server+frontend': ['--server', '--frontend'], full: [] };   // update_core.sh: none = everything
const SAFE = /^[A-Za-z0-9_.\/:@=+-]+$/;
const shq = (s) => (SAFE.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
// What a finished deploy of scope A already deployed: a full deploy contains every part; the others only themselves.
export const covers = (a, b) => a === 'full' || a === b || (a === 'server+frontend' && (b === 'server' || b === 'frontend'));
const restartsServer = (scope) => scope === 'server' || scope === 'server+frontend' || scope === 'full';
export const flagsFor = (scope) => SCOPE_FLAGS[scope] || null;
// Queue keys (TASK-276 G1). One key per target instead of two per env: `<env>#server`, `<env>#frontend`, `<env>#host:<name>`.
// A host deploy naming several hosts takes each of their keys; a host deploy naming none means every host (`<env>#host:*`, which
// overlaps every host key); `full` takes every key of the env. Two deploys run at the same time only when no key overlaps.
// perTarget=false restores the old keys exactly: `<env>` for host/server/full and `<env>#frontend` for frontend.
// Secondary-server boxes (TASK-276 G1 follow-up): update_core.sh syncs the whole tree (`rsync --delete`, one TARGET_DIR) to a Pi that
// runs a secondary server, for a `--server` run and for a `--host` run alike, and restarts vpt-server or vpt-host there. So the two share
// the tree: a server deploy also takes `<env>#host:<box>` for every box, and a host deploy reaching a box (or every host) also takes `<env>#server`.
// `boxes` = the lowercase box names of d.env (config `serverBoxes`, default DEFAULT_SERVER_BOXES).
export const DEFAULT_SERVER_BOXES = { 'node1-vpt': ['vpt-pi1', 'vpt-pi4'] };
export function deployKeys(d, perTarget = true, boxes = []) {
  if (!perTarget) return [d.scope === 'frontend' ? `${d.env}#frontend` : d.env];
  const bx = (boxes || []).map((b) => String(b).toLowerCase());
  if (d.scope === 'frontend') return [`${d.env}#frontend`];
  if (d.scope === 'server') return [`${d.env}#server`, ...bx.map((b) => `${d.env}#host:${b}`)];
  if (d.scope === 'server+frontend') return [`${d.env}#server`, `${d.env}#frontend`, ...bx.map((b) => `${d.env}#host:${b}`)];
  if (d.scope === 'host') {
    // a RUNNING rolling deploy frees the hosts it reported done (doneHosts, from release-hosts): `#host:*!a,b` = every host but a, b,
    // and `#server` is dropped once every secondary-server box it reaches is done (same rule as lease-service.js deployTargets)
    const done = d.state === 'running' && d.doneHosts?.length ? [...new Set(d.doneHosts.map((h) => String(h).toLowerCase()))].sort() : [];
    const hs = d.hosts?.length ? [...new Set(d.hosts.map((h) => String(h).toLowerCase()))] : null;
    const reach = hs ? bx.filter((b) => hs.includes(b)) : bx;
    const hostK = hs ? hs.filter((h) => !done.includes(h)).map((h) => `${d.env}#host:${h}`) : [`${d.env}#host:*${done.length ? `!${done.join(',')}` : ''}`];
    return [...hostK, ...(reach.some((b) => !done.includes(b)) ? [`${d.env}#server`] : [])];
  }
  return [`${d.env}#server`, `${d.env}#frontend`, `${d.env}#host:*`];     // full (and any scope with no flags): the whole env
}
const keyHit = (a, b) => {
  if (a === b) return true;
  const [ea, ta] = a.split('#'), [eb, tb] = b.split('#');
  return ea === eb && !!ta && !!tb && hostTargetsHit(ta, tb);
};
export const keysOverlap = (as, bs) => as.some((a) => bs.some((b) => keyHit(a, b)));
// full and host deploys never wait for a leased host: update_core.sh drops it (--skip-leased) and reports
// SKIPPED_HOSTS=a,b, which becomes a catch-up request. A request with `hosts` (the catch-up) deploys only those.
const skipsLeased = (d) => d.scope === 'host' || restartsServer(d.scope);   // server: a Pi's own server is skipped when that Pi is leased (TASK-129)
const HOST_NAME = /^[A-Za-z0-9_.-]+$/;
// update_core.sh's --host is the Linux hosts only: without --host-windows a host deploy left the Windows host on an old build for
// days (2026-11-29). Only the VirtualPyTest env: other envs' update_core need not know the flag. --hosts and --skip-leased
// filter the Windows list too, and an unreachable PC is dropped by the script's own probe.
const WINDOWS_HOST_ENVS = new Set(['node1-vpt']);
export const extraFlagsFor = (d) => [
  ...(d.scope === 'host' && WINDOWS_HOST_ENVS.has(d.env) ? ['--host-windows'] : []),
  ...(skipsLeased(d) ? ['--skip-leased'] : []),
  ...(d.scope === 'host' && d.hosts?.length ? ['--hosts', d.hosts.join(',')] : []),
];
export const SKIPPED_RE = /^SKIPPED_HOSTS=(\S*)\s*$/;
export const parseSkipped = (lines) => {
  const hit = [...lines].reverse().map((l) => l.match(SKIPPED_RE)).find(Boolean);
  return hit ? hit[1].split(',').map((h) => h.trim()).filter((h) => HOST_NAME.test(h)) : [];
};
// Which queued requests does finishing `d` also finish? Same env + ref and a covered scope; a request limited to
// `hosts` is only covered when d is unrestricted or lists all of them.
export const mergeable = (d, x) => x.id !== d.id && x.env === d.env && x.state === 'queued' && !x.coveredBy && x.ref === d.ref && covers(d.scope, x.scope)
  && (!d.hosts?.length || (x.scope === 'host' && !!x.hosts?.length && x.hosts.every((h) => d.hosts.includes(h))));

// A catch-up: the runner's own request for hosts a leased deploy skipped ("catch-up: hosts skipped by <id> (leased): ...").
// The central lease service words its own the same way ("catch-up for <id>: skipped ..."), so both count.
const GENERIC_HOSTS = ['server', 'frontend', 'hosts'];
export const isCatchUp = (d) => /^catch-up[ :]/.test(String(d.purpose || ''));
// Catch-ups the queue already holds for `hosts` in `env`: one catch-up per (env, host set), never a chain of them.
// The host SET decides, not an overlap: the wanted hosts must be inside the catch-up's host set, so a catch-up for {A}
// never swallows a wanted {B} (that would leave B without a catch-up).
export const coveringCatchUps = (deploys, env, hosts) => {
  const want = [...new Set(hosts || [])];
  if (!want.length) return [];
  return (deploys || []).filter((x) => x.env === env && isCatchUp(x) && (x.state === 'queued' || x.state === 'running')
    && (x.hosts || []).length > 0 && want.every((h) => x.hosts.includes(h)));
};
// What a finished deploy does with them. `held` (same ref, queued or running) already deploys these hosts, so nothing new is
// queued. A queued one at another ref is an older deploy's request: the newer deploy produced this catch-up, so it replaces
// them (`deploy cancel`) instead of piling up behind them.
// Only a catch-up at the SAME ref covers this one: a running catch-up at an older ref must not stop the newer ref from being
// queued (the hosts would stay on the older code). Running ones are never cancelled; queued ones at another ref are.
// Only a catch-up at the SAME ref (or a ref that contains this one) covers it. A queued one is cancelled only when this ref
// CONTAINS its ref (it is older); an older or diverged one is left alone, and a cancelled one's hosts are carried (`hosts`).
// `contains(newer, older)` is git ancestry (true|false|null); unknown never cancels. See catchup-supersede.js.
export const catchUpPlan = (existing, d, contains = () => null, want = []) => planCatchUps(existing, d, want, contains);
// A catch-up for the same (env, ref, host) is tried at most CATCHUP_CAP times; each skip again backs that host off
// (BACKOFF_BASE_MS doubling, capped) so a host held by something the lease registry does not show (a running execution)
// is not re-dispatched every poll. Counted from the in-memory tries and from the finished catch-ups the registry still lists.
export const CATCHUP_CAP = 3;
export const BACKOFF_BASE_MS = 60000, BACKOFF_MAX_MS = 30 * 60000;
export const backoffMs = (tries, base = BACKOFF_BASE_MS) => Math.min(BACKOFF_MAX_MS, base * 2 ** Math.max(0, tries - 1));
export const finishedCatchUps = (deploys, d, host) => (deploys || []).filter((x) => x.id !== d.id && x.env === d.env && x.ref === d.ref && isCatchUp(x)
  && (x.state === 'done' || x.state === 'failed') && (x.skippedHosts || []).includes(host)).length;
export const VERSION_RE = /\bversion\s*[:=]?\s*(v?\d+\.\d+\.\d+[\w.+-]*)/i;

// Central lease service: approving a deploy needs an OWNER client (E_AUTH "approving a deploy needs an owner client",
// exit 1), the normal token is refused. Runner on = the owner's standing approval, so approve (only approve) runs with
// the owner token file on proxmox. Legacy mode ignores the token. Never the owner token for anything else.
export const OWNER_TOKEN_FILE = '~/.config/vpt-lease/owner-token';
export const remoteLeaseCmd = (args) => `${args[0] === 'deploy' && args[1] === 'approve' ? `VPT_LEASE_TOKEN_FILE=${OWNER_TOKEN_FILE} ` : ''}~/bin/vpt-lease ${args.map(shq).join(' ')}`;

export function defaultRegistry() {
  const refuse = (why) => async () => ({ code: 1, stdout: '', stderr: why });
  const refused = registryRefused();
  if (refused) return refuse(refused);
  let argvPrefix;   // null = not set. "null", "0" and other non-commands refuse: they must not read as "use ssh"
  try { argvPrefix = customRegistry(); } catch (e) { return refuse(e.message); }
  // returns {code, stdout, stderr}
  return (args, { stdin, timeout = 15000 } = {}) => new Promise((resolve) => {
    const [cmd, ...pre] = argvPrefix || ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'proxmox'];
    const argv = argvPrefix ? [...pre, ...args] : [...pre, remoteLeaseCmd(args)];
    const child = execFile(cmd, argv, { timeout, maxBuffer: 4 << 20 }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 255) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }));
    if (stdin != null) child.stdin.end(stdin); else child.stdin.end();
  });
}

// A deploy must survive a restart of this process, so the deploy child is detached: own session (setsid), output to
// `<deploys>/<id>.run` through a file descriptor, never a pipe through ghosty. A tiny sh wrapper writes its exit code
// to `<id>.exit` (atomic mv); we write the wrapper pid to `<id>.pid`. A restarted runner re-adopts from these files:
// they must not be deleted. systemd must also leave the child alone on stop: the unit needs KillMode=process.
// update_core prints one of these once it holds its lease (or when it needs none): from then on the hold clock runs.
const HOLD_RE = /^(holding lease \S+ on |restart of .* only: no lease needed|Windows-only deploy: nothing to claim|every requested host is leased by another agent)/;
const DEFAULT_MAX_MS = 25 * 60 * 1000;   // a lane deploy must never take longer (owner 2026-12-08: real runs take 7 min at most)
// Progress, not wall time (owner 2026-11-01): the hold clock (timeoutMs) restarts every time a host reports health ok|skipped, so a
// long rollout of healthy hosts is not killed at 11 min; a stuck host still is. HOLD_CEILING_MS is the hard limit for the whole hold.
export const RESTART_WAIT_MARGIN_MS = 5 * 60 * 1000;
export const DEFAULT_HOLD_CEILING_MS = 20 * 60 * 1000;
const PROGRESS_DONE_RE = /^VPT_PROGRESS (\{.*"phase":"health".*\})\s*$/;
export const isHostDone = (line) => {
  const m = PROGRESS_DONE_RE.exec(String(line || '')); if (!m) return null;
  let j; try { j = JSON.parse(m[1]); } catch { return null; }
  return (j.state === 'ok' || j.state === 'skipped') && j.host ? { host: String(j.host).trim().toLowerCase(), role: j.role } : null;
};
// "=== Lease check (<env>: a b c) [..] ===": the hosts update_core means to walk
// Only real host names: update_core.sh also prints `=== Lease check (vpt-windows: *) ===`, and a '*' taken as a host never finished,
// went into a catch-up and from there into the ledger, where it crashed every later host deploy start (2026-12-08).
const HOST_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const leaseCheckHosts = (line) => { const m = /^=== Lease check \([^:)]*: ([^)]*)\)/.exec(String(line || '')); return m ? m[1].trim().split(/\s+/).filter(Boolean).map((x) => x.toLowerCase()).filter((x) => HOST_NAME_RE.test(x)) : []; };
const WRAP = '"$@"; rc=$?; echo $rc > "$0.tmp" && mv "$0.tmp" "$0"; exit $rc';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const pidFile = (dir, id) => join(dir, `${id}.pid`);
const exitFile = (dir, id) => join(dir, `${id}.exit`);
const readInt = async (f) => { try { const n = parseInt(await readFile(f, 'utf8'), 10); return Number.isFinite(n) ? n : null; } catch { return null; } };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

// Follows a detached deploy: copies new bytes of `<id>.run` to onLine, until the exit file appears or the pid is gone.
// Resolves {code, timedOut}. The consumed offset is kept in `<id>.off` so an adopting runner does not repeat lines.
// timeoutMs caps the HOLD (the clock starts when update_core reports it holds the lease, see HOLD_RE); maxMs caps the whole
// deploy including the wait in the registry queue. Resolves timedOut = 'hold' | 'cap' | false.
export function followDetached(dir, id, { onLine: emit, timeoutMs, maxMs = DEFAULT_MAX_MS, holdCeilingMs = DEFAULT_HOLD_CEILING_MS, pollMs = 1000, pid }) {
  return new Promise((resolve) => {
    let off = 0, buf = '', timedOut = false, done = false, busy = false, t = null, holdStart = null, lastProgress = null;
    const started = Date.now();
    const onLine = (l) => { if (holdStart == null && HOLD_RE.test(l)) holdStart = Date.now(); else if (holdStart != null && isHostDone(l)) lastProgress = Date.now(); emit(l); };
    const runFile = join(dir, `${id}.run`), offFile = join(dir, `${id}.off`);
    const drain = async () => {
      let fh;
      try {
        fh = await open(runFile, 'r');
        const size = (await fh.stat()).size;
        if (size > off) {
          const b = Buffer.alloc(size - off); await fh.read(b, 0, b.length, off);
          off = size; buf += b.toString('utf8'); let i;
          while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
          await writeFile(offFile, String(off)).catch(() => {});
        }
      } catch {} finally { await fh?.close().catch(() => {}); }
    };
    const check = async () => {
      if (done || busy) return;
      busy = true;
      try {
        await drain();
        let code = await readInt(exitFile(dir, id));
        if (code == null && !alive(pid)) { await nap(300); code = await readInt(exitFile(dir, id)); if (code == null) code = 255; }
        if (code != null) {
          await drain(); if (buf) { onLine(buf); buf = ''; }
          done = true; clearInterval(t);
          return resolve({ code, timedOut });
        }
        const over = holdStart != null ? (Date.now() - holdStart > holdCeilingMs ? 'ceiling' : Date.now() - Math.max(holdStart, lastProgress || 0) > timeoutMs ? 'hold' : null) : (Date.now() - started > maxMs ? 'cap' : null);
        if (!timedOut && over) {
          timedOut = over;
          try { process.kill(-pid, 'SIGTERM'); } catch {}
          setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch {} }, 5000).unref();
        }
      } finally { busy = false; }
    };
    readInt(offFile).then(async (n) => {
      off = n || 0;
      // re-adopted deploy: the lease may have been granted before the restart; the hold clock then restarts now (at most the downtime too generous)
      if (off > 0) { try { if (HOLD_RE.test(await readFile(runFile, 'utf8'))) holdStart = Date.now(); } catch {} }
      t = setInterval(check, pollMs); check();
    });
  });
}

// Runs the deploy command. Streams every output line to onLine; resolves {code, timedOut}.
// kind 'deploy' is detached (survives a restart, see above); the short health check stays a plain piped child.
function defaultRun(env, { ref, scope, flags, remoteCmd, onLine: emit, timeoutMs, maxMs = DEFAULT_MAX_MS, holdCeilingMs = DEFAULT_HOLD_CEILING_MS, kind = 'deploy', id = '', dir, followPollMs }) {
  let holdTimer = null, capTimer = null, ceilingTimer = null;
  const onLine = kind === 'deploy' ? (l) => {
    if (!holdTimer && HOLD_RE.test(l)) { clearTimeout(capTimer); holdTimer = setTimeout(() => stop('hold'), timeoutMs); ceilingTimer = setTimeout(() => stop('ceiling'), holdCeilingMs); }
    else if (holdTimer && isHostDone(l)) { clearTimeout(holdTimer); holdTimer = setTimeout(() => stop('hold'), timeoutMs); }
    emit(l);
  } : emit;
  let stop = () => {};
  if (kind === 'deploy' && dir) {
    mkdirSync(dir, { recursive: true });
    const argv = env.argv || ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', env.ssh, remoteCmd];
    let fd;
    try { fd = openSync(join(dir, `${id}.run`), 'a'); } catch (e) { onLine(`spawn error: ${e.message}`); return Promise.resolve({ code: 255, timedOut: false }); }
    const child = spawn('sh', ['-c', WRAP, exitFile(dir, id), ...argv], {
      detached: true, stdio: ['ignore', fd, fd],
      env: env.argv ? { ...process.env, VPT_DEPLOY_REF: ref, VPT_DEPLOY_SCOPE: scope, VPT_DEPLOY_KIND: kind, VPT_DEPLOY_ID: id } : process.env,
    });
    closeSync(fd);
    child.unref();
    return new Promise((resolve) => {
      child.on('error', (e) => { onLine(`spawn error: ${e.message}`); resolve({ code: 255, timedOut: false }); });
      if (!child.pid) return;
      writeFile(pidFile(dir, id), String(child.pid)).then(() => followDetached(dir, id, { onLine: emit, timeoutMs, maxMs, holdCeilingMs, pollMs: followPollMs, pid: child.pid })).then(resolve);
    });
  }
  return new Promise((resolve) => {
    let child;
    if (env.argv) {
      child = spawn(env.argv[0], env.argv.slice(1), { env: { ...process.env, VPT_DEPLOY_REF: ref, VPT_DEPLOY_SCOPE: scope, VPT_DEPLOY_KIND: kind, VPT_DEPLOY_ID: id }, stdio: ['ignore', 'pipe', 'pipe'] });
    } else {
      child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', env.ssh, remoteCmd], { stdio: ['ignore', 'pipe', 'pipe'] });
    }
    let timedOut = false;
    stop = (why) => { timedOut = why; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 5000).unref(); };
    // a health check is not a deploy: its timeout is the whole run; a deploy's is armed by the 'holding lease' line
    const timer = kind === 'deploy' ? null : setTimeout(() => stop('hold'), timeoutMs);
    if (kind === 'deploy') capTimer = setTimeout(() => stop('cap'), maxMs);
    let buf = '';
    const feed = (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } };
    child.stdout.on('data', feed); child.stderr.on('data', feed);
    child.on('error', (e) => { clearTimeout(timer); clearTimeout(capTimer); clearTimeout(holdTimer); clearTimeout(ceilingTimer); onLine(`spawn error: ${e.message}`); resolve({ code: 255, timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); clearTimeout(capTimer); clearTimeout(holdTimer); clearTimeout(ceilingTimer); if (buf) onLine(buf); resolve({ code: code ?? 255, timedOut }); });
  });
}

// Rolling release (owner 2026-10-31: a host deploy held ~20 hosts for its whole 10-12 min): update_core.sh deploys hosts one at a
// time and prints `VPT_PROGRESS {"host","role","phase","state"}`. A host is done once it reported health ok|skipped (role host,
// docker or windows) AND the run has moved on to another host: the secondary-server catch-up of that host runs after its health
// line, so the health line alone is too early. Feed every log line; returns the hosts to release now (each once).
export function rollingTracker() {
  let cur = null;
  const healthy = new Set(), sent = new Set();
  return (line) => {
    const m = /^VPT_PROGRESS (\{.*\})\s*$/.exec(String(line || ''));
    if (!m) return [];
    let j; try { j = JSON.parse(m[1]); } catch { return []; }
    const h = String(j.host || '').trim().toLowerCase();
    if (!h) return [];
    const out = [];
    if (cur && h !== cur && healthy.has(cur) && !sent.has(cur)) { sent.add(cur); out.push(cur); }
    cur = h;
    if (j.phase === 'health' && (j.state === 'ok' || j.state === 'skipped') && ['host', 'docker', 'windows'].includes(j.role)) healthy.add(h);
    else if (j.state === 'start' || j.state === 'failed') healthy.delete(h);      // work on it again (or it failed): not done
    return out;
  };
}

// Runs a server restart would cut (2026-11-24: a deploy restarted the server under a `vpt-lease run ... vpt_run.py`; its task was lost and the
// lease sat until the hold cap). A `vpt-lease run` lease = exclusive-looking, heartbeating (heartbeat_s), on a host/device, not a platform lease.
// `progressing`: heartbeat fresh and the run's own progress file not stalled (the heartbeat carries `stalled`).
const resOf = (l) => (Array.isArray(l.resources) && l.resources.length ? l.resources : l.resource ? [l.resource] : []);
export function runsAtRisk(leases, d, { runnerAgent = 'manager:deploy', nowMs = Date.now() } = {}) {
  if (!restartsServer(d.scope)) return [];     // hosts-only / frontend deploys never restart the server
  return (leases || []).filter((l) => l.env === d.env && l.agent && l.agent !== runnerAgent && !String(l.agent).startsWith('update_core:')
    && !/^(manager:|deployment:)/.test(l.agent) && !l.system && !l.deploy_id && Number(l.heartbeat_s) > 0 && resOf(l).length && !resOf(l).some((r) => ['*', 'server', 'frontend'].includes(r)))
    .map((l) => {
      const hb = Date.parse(l.lastHeartbeatAt || l.last_heartbeat_at || '');
      const fresh = Number.isFinite(hb) ? nowMs - hb < 2 * Number(l.heartbeat_s) * 1000 : true;
      return { id: l.id, agent: l.agent, resource: resOf(l).join(','), progressing: fresh && !l.stalled, stalled: l.stalled || null };
    });
}
export const riskLine = (runs) => `server restart will lose ${runs.length} running task(s): ${runs.map((r) => `${r.id} (${r.agent} on ${r.resource}${r.stalled ? `, stalled: ${r.stalled}` : r.progressing ? ', progressing' : ', no heartbeat'})`).join(', ')}`;

export function createDeployRunner({
  stateDir, alert = () => {}, managerItem = null, onChange = () => {}, isEnabled = () => false,
  registry = defaultRegistry(), run = defaultRun, timeoutMs = 6 * 60 * 1000, maxMs = DEFAULT_MAX_MS, holdCeilingMs = DEFAULT_HOLD_CEILING_MS, pollMs = 30000, restartWaitMs = 10 * 60 * 1000, restartPollMs = 30000,
  orphanIdleMs = DEFAULT_ORPHAN_IDLE_MS, followPollMs = 1000, catchUp = true, follow = followDetached, log = console,
  isAncestor = gitContains(deployRepoDir()),   // (newer, older) => true|false|null: does ref `newer` contain `older`
  backoffBaseMs = BACKOFF_BASE_MS,      // the per-host back-off between two catch-up tries (tests shorten it)
  rolling = process.env.GHOSTY_DEPLOY_ROLLING !== 'off',   // release each finished host of a host deploy at once (rollingTracker)
  // 'registry' is the central client every agent's `vpt-lease deploy request` arrives through (codebox -> registry host); the env replaces the list.
  approveClients = autoApproveClients(),
  serverBoxes = DEFAULT_SERVER_BOXES,   // { env: [box, ...] } or () => that: boxes that run a secondary server (share the tree with the host there)
  perTargetQueues = true,      // boolean or () => boolean: one queue per target (deployKeys); false = the old two lanes per env
} = {}) {
  const perTarget = () => (typeof perTargetQueues === 'function' ? perTargetQueues() !== false : perTargetQueues !== false);
  const envsFile = join(stateDir, 'deploy-envs.json');
  const logDir = join(stateDir, 'deploys');
  let envs = {};
  let snap = { ok: false, error: 'not polled yet', deploys: [], lastRef: {}, deployed: {}, at: 0 };
  const running = new Map();          // queue key (deployKeys) -> deploy id this process is running; a deploy holds one entry per key
  const boxesOf = (env) => ((typeof serverBoxes === 'function' ? serverBoxes() : serverBoxes) || {})[env] || [];
  const keysOf = (d) => deployKeys(d, perTarget(), boxesOf(d.env));
  const hold = (d) => { for (const k of keysOf(d)) running.set(k, d.id); };
  const release = (id) => { for (const [k, v] of [...running]) if (v === id) running.delete(k); };
  const tracked = (d) => [...running.values()].includes(d.id);
  const heldKeys = () => [...running.keys()];
  const catchUpTries = new Map();     // `${env}|${ref}|${host}` -> { n, until }: catch-ups that skipped the host again
  const triesOf = (d, h, deploys) => Math.max(catchUpTries.get(`${d.env}|${d.ref}|${h}`)?.n || 0, finishedCatchUps(deploys, d, h));
  const seenAwaiting = new Set();
  let liveLeases = null;                // leases of the last good poll (`deploy list --json` carries them)
  const everBlocked = new Set();        // deploy ids that were ever held back by a lease: their start/done are worth a manager event
  const blockedBy = new Map();          // deploy id -> Map(lease id -> {env, resources[], agent}) that blocked its start
  const blockedIds = new Set();         // ids whose last start attempt was refused (lease or ticket); `blocked` in the snapshot
  const leaseIds = new Map();         // deploy id -> lease id the service granted at `deploy start` (central); the child joins it through VPT_LEASE_ID
  const handledOrphans = new Set();   // ids already finished as orphaned (alert once per id)
  const capReported = new Set();      // catch-up ids already reported as blocked at the cap (alert once per id)
  let first = true, ticking = false, timer = null, lastJson = '';

  async function loadEnvs() {
    try { envs = JSON.parse(await readFile(envsFile, 'utf8')); }
    catch {
      envs = DEFAULT_ENVS;
      try { await mkdir(stateDir, { recursive: true }); await writeFile(envsFile, JSON.stringify(DEFAULT_ENVS, null, 2)); } catch {}
    }
  }
  const reg = async (args, opts) => registry(args, opts);

  function lastRefs(deploys) {
    const out = {};
    for (const d of deploys.filter((x) => x.state === 'done').sort((a, b) => (a.finished || 0) - (b.finished || 0))) out[d.env] = { ref: d.ref, version: d.version || '', at: d.finished || 0 };
    return out;
  }

  async function poll() {
    const r = await reg(['deploy', 'list', '--json']);
    if (r.code !== 0) { snap = { ...snap, ok: false, error: (r.stderr || `exit ${r.code}`).trim().slice(0, 200), at: Date.now() }; return null; }
    let j; try { j = JSON.parse(r.stdout); } catch { snap = { ...snap, ok: false, error: 'bad registry output', at: Date.now() }; return null; }
    const deploys = j.deploys || [];
    liveLeases = Array.isArray(j.leases) ? j.leases : null;
    snap = { ok: true, error: '', deploys, lastRef: lastRefs(deploys), deployed: await pollDeployed(), at: Date.now() };
    return deploys;
  }

  // "Deployed now": per env, per target {version, ref, commit, at, agent, lastAttempt?} from `vpt-lease deploy last --json`.
  // Best effort: an old registry without the ledger keeps the previous value instead of failing the poll.
  async function pollDeployed() {
    try {
      const r = await reg(['deploy', 'last', '--json']);
      if (r.code !== 0) return snap.deployed || {};
      return JSON.parse(r.stdout).envs || {};
    } catch { return snap.deployed || {}; }
  }

  // The registry is the queue: read it fresh where the poll's list is too old (the poll predates this deploy's finish).
  // Unreadable: the caller's list is better than guessing.
  async function listDeploys(fallback = []) {
    try {
      const r = await reg(['deploy', 'list', '--json']);
      if (r.code !== 0) return fallback;
      const j = JSON.parse(r.stdout);
      return Array.isArray(j.deploys) ? j.deploys : fallback;
    } catch { return fallback; }
  }

  // Which leases keep `d` from starting (same rule as vpt-lease: with --skip-leased only env-wide leases, plus server
  // leases for a full deploy, block; otherwise every lease that overlaps the scope). Our own and update_core's never count.
  function blockersOf(d) {
    const out = new Map();
    for (const l of liveLeases || []) {
      if (l.env !== d.env || l.agent === RUNNER_AGENT || String(l.agent || '').startsWith('update_core:')) continue;
      const res = l.resource || '*';
      const blocks = skipsLeased(d) ? (res === '*' || (d.scope === 'full' && (l.kind || 'server') === 'server') || (d.scope === 'server+frontend' && res === 'frontend')) : (res === '*' || d.scope === 'server' || (d.scope === 'frontend' ? res === 'frontend' : res !== 'frontend'));
      if (!blocks) continue;
      const e = out.get(l.id) || { env: l.env, resources: [], agent: l.agent || '?' };
      e.resources.push(res); out.set(l.id, e);
    }
    return out;
  }

  // One manager event + push per blocking lease that disappears (released or expired) while the deploy still waits.
  function checkFreed(deploys) {
    for (const id of [...blockedIds]) if (!deploys.some((d) => d.id === id && d.state === 'queued')) blockedIds.delete(id);
    if (!liveLeases) return;
    const present = new Set(liveLeases.map((l) => l.id));
    for (const [id, m] of [...blockedBy]) {
      if (!deploys.some((d) => d.id === id && d.state === 'queued')) { blockedBy.delete(id); continue; }
      for (const [lid, e] of [...m]) {
        if (present.has(lid)) continue;
        m.delete(lid);
        alert(`deploy:${id}:lease-freed:${lid}`, { title: `lease freed: ${e.env}/${e.resources.join(',')} (${e.agent}) — deploy ${id} can start`, body: `lease ${lid} is gone; ${m.size ? `${m.size} other lease(s) still block it` : 'the runner starts it on its next poll'}`, priority: 'default', ntfyTags: 'unlock', tag: `ghosty-deploy-${id}`, url: '/?deploys=1' }, 0);
      }
      if (!m.size) blockedBy.delete(id);
    }
  }

  // A line for the deploy log from outside the run (the lease service says this deploy overrode a pin). Once per distinct line; the log is what the
  // Deploys view and GET /api/deploys/:id/log show.
  const noted = new Set();
  async function note(id, line) {
    if (!/^[0-9a-f]{1,16}$/.test(String(id)) || noted.has(`${id}|${line}`)) return false;
    noted.add(`${id}|${line}`); if (noted.size > 500) noted.delete(noted.values().next().value);
    try { await mkdir(logDir, { recursive: true }); await appendFile(join(logDir, `${id}.log`), `# ${String(line).replace(/\s+/g, ' ').slice(0, 300)}\n`); return true; } catch (e) { log.error?.('[deploy] note', e.message); return false; }
  }

  async function logTail(id, n = 200) {
    try { return (await readFile(join(logDir, `${id}.log`), 'utf8')).split('\n').slice(-n - 1).join('\n').trimEnd(); } catch { return ''; }
  }

  // If the runner process restarts mid-deploy, the in-memory `running` map is lost but the registry entry stays
  // "running" until its 90 min expiry, blocking the env queue. Finish it as failed once the log has been idle for
  // `orphanIdleMs` (its newest local file). No local file: left alone (the registry's own expiry ends it). Once per id.
  // Only a deploy this runner has local evidence of (its log, run, pid or exit file in its own logDir): a runner that never ran it
  // (another state dir, another machine with the same agent name) must not finish it (2026-11-29: live deploys closed at 600 s).
  async function finishOrphan(d) {
    if (handledOrphans.has(d.id)) return;
    const logFile = join(logDir, `${d.id}.log`);
    let idleSince = null;
    for (const f of [logFile, join(logDir, `${d.id}.run`), pidFile(logDir, d.id), exitFile(logDir, d.id)]) {
      try { const m = (await stat(f)).mtimeMs; if (idleSince == null || m > idleSince) idleSince = m; } catch {}
    }
    if (idleSince == null) return;
    if (!Number.isFinite(idleSince)) return;
    if (idleSince < 1e12) idleSince *= 1000;                 // registry `started` is unix seconds
    if (Date.now() - idleSince < orphanIdleMs) return;
    handledOrphans.add(d.id);
    const tail = await logTail(d.id, 40);
    const note = '# orphaned: runner restarted mid-deploy, finished by the runner';
    const stdin = `${note}\n${tail}`;
    try { await mkdir(logDir, { recursive: true }); await appendFile(logFile, note + '\n'); } catch (e) { log.error?.('[deploy] orphan log append', e.message); }
    const fin = await reg(['deploy', 'finish', d.id, '--status', 'failed', '--tail-stdin'], { stdin });
    if (fin.code !== 0) log.error?.(`[deploy] finish orphan ${d.id} failed: ${fin.stderr}`);
    alert(`deploy:${d.id}:orphan`, {
      title: `deploy ${d.env} ${d.scope} orphaned`,
      body: `runner restarted mid-deploy; finished as failed`,
      priority: 'high', ntfyTags: 'warning', tag: `ghosty-deploy-${d.id}`, url: '/?deploys=1',
    }, 0);
  }

  // A start that errored but still left the deploy `running` in the registry (the service committed the start, then failed) has no
  // run, no lease and no local file, so finishOrphan never sees it and the lane waited on it for hours (2026-12-08, 12f0092e).
  // It is finished as failed at once: the lane hears the failure in seconds and the next request of that env can start.
  async function failStartedNotRun(d, r) {
    if (running.has(d.id)) return;
    let cur = null;
    try { cur = (JSON.parse((await reg(['deploy', 'list', '--json'])).stdout).deploys || []).find((x) => x.id === d.id); } catch { return; }
    if (!cur || cur.state !== 'running' || cur.runner !== RUNNER_AGENT) return;
    const why = String(r.stderr || r.stdout || `exit ${r.code}`).trim().slice(0, 300);
    const line = `# start failed after the registry marked it running, nothing was run: ${why}`;
    await note(d.id, line);
    const fin = await reg(['deploy', 'finish', d.id, '--status', 'failed', '--tail-stdin'], { stdin: line });
    if (fin.code !== 0) { log.error?.(`[deploy] finish never-run ${d.id} failed: ${fin.stderr}`); return; }
    handledOrphans.add(d.id);
    alert(`deploy:${d.id}:start-failed`, { title: `deploy ${d.env} ${d.scope} failed to start`, body: why, priority: 'high', ntfyTags: 'warning', tag: `ghosty-deploy-${d.id}`, url: '/?deploys=1' }, 0);
  }

  async function runDeploy(d, deploys, adopt = null) {
    const flags = flagsFor(d.scope);
    const envCfg = envs[d.env];
    await mkdir(logDir, { recursive: true });
    const out = createWriteStream(join(logDir, `${d.id}.log`), { flags: 'a' });
    const lines = [];
    if (adopt) { try { lines.push(...(await readFile(join(logDir, `${d.id}.log`), 'utf8')).split('\n').filter(Boolean).slice(-400)); } catch {} }
    const track = rolling && d.scope === 'host' ? rollingTracker() : null;
    const planned = [], doneRoles = new Set();   // hosts the run means to walk (lease check line) / hosts that reported health ok|skipped (host role)
    let renewing = false;
    const doneNow = new Set();                   // hosts the registry accepted as done (release-hosts): their queue keys are free
    const onLine = (l) => {
      lines.push(l); if (lines.length > 400) lines.shift(); out.write(l + '\n');
      planned.push(...leaseCheckHosts(l));
      const hd = isHostDone(l);
      if (hd) {
        if (hd.role === 'host' || hd.role === 'docker' || hd.role === 'windows') doneRoles.add(hd.host);
        // progress renews the deploy's lease (the registry caps it at the ceiling); rolling already does it with release-hosts
        if (!(track && hd.role === 'host') && !renewing) { renewing = true; reg(['deploy', 'progress', d.id]).catch(() => {}).finally(() => { renewing = false; }); }
      }
      for (const h of track ? track(l) : []) {
        reg(['deploy', 'release-hosts', d.id, '--hosts', h]).then((r) => {
          // the queue keys shrink with the hosts done (deployKeys): a server deploy waits only until the secondary-server boxes are done
          if (r.code === 0 && tracked(d)) { doneNow.add(h); release(d.id); hold({ ...d, state: 'running', doneHosts: [...new Set([...(d.doneHosts || []), ...doneNow])] }); }
          if (!out.writableEnded) out.write(`# rolling: ${r.code === 0 ? `released ${h} (done)` : `could not release ${h}: ${String(r.stderr || `exit ${r.code}`).trim().slice(0, 160)}`}\n`);
        })
          .catch((e) => log.error?.('[deploy] release-hosts', e.message));
      }
    };
    // Requests for the same env + ref that this deploy covers are finished with its result.
    let merged = deploys.filter((x) => mergeable(d, x));
    if (adopt) onLine(`# runner restarted: re-adopted running deploy (wrapper pid ${adopt.pid})`);
    else onLine(`# deploy ${d.id} ${d.env} scope=${d.scope} ref=${d.ref}${d.hosts?.length ? ` hosts=${d.hosts.join(',')}` : ''} requested by ${d.agent}${merged.length ? ` (+${merged.length} merged)` : ''}`);
    if (!adopt) alert(`deploy:${d.id}:start`, { title: `deploy ${d.env} ${d.scope} started`, body: `${d.ref} for ${d.agent}`, priority: 'default', ntfyTags: 'rocket', tag: `ghosty-deploy-${d.id}`, url: '/?deploys=1', blockedBy: everBlocked.has(d.id) ? ['lease'] : null }, 0);
    let status = 'failed', rc = null, timedOut = false;
    if (!adopt && restartsServer(d.scope)) {
      // Before the server restarts: name the runs it would cut and give a progressing one up to restartWaitMs to end (never forever, never forced).
      const read = async () => { const r = await reg(['deploy', 'list', '--json']); try { return runsAtRisk(JSON.parse(r.stdout).leases, d, { runnerAgent: RUNNER_AGENT }); } catch { return runsAtRisk(liveLeases, d, { runnerAgent: RUNNER_AGENT }); } };
      const warn = (runs, phase) => { onLine(`# ${riskLine(runs)}${phase}`); alert(`deploy:${d.id}:warning`, { title: `deploy ${d.env} ${d.scope}: ${riskLine(runs)}`, body: `holders: ${runs.map((r) => r.agent).join(', ')}${phase}`, priority: 'high', ntfyTags: 'warning', tag: `ghosty-deploy-${d.id}`, url: '/?deploys=1' }, 0); };
      let runs = await read();
      if (runs.length) {
        // The wait runs inside the deploy's lease: it must leave RESTART_WAIT_MARGIN_MS of the hold ceiling for update_core itself
        // (deploy c232ce31 waited the whole 10 min ceiling, the registry closed the lease, update_core found it gone), and each poll renews it.
        const waitMs = Math.max(0, Math.min(restartWaitMs, holdCeilingMs - RESTART_WAIT_MARGIN_MS));
        warn(runs, runs.some((r) => r.progressing) ? ` — waiting up to ${Math.round(waitMs / 60000)} min for them to end` : '');
        const until = Date.now() + waitMs;
        while (runs.some((r) => r.progressing) && Date.now() < until) { await nap(Math.min(restartPollMs, Math.max(1, until - Date.now()))); await reg(['deploy', 'progress', d.id]).catch(() => {}); runs = await read(); }
        if (runs.length) warn(runs, ' — restarting now');
        else onLine('# the runs ended: restarting the server');
      }
    }
    try {
      const remoteCmd = `VPT_LEASE_AGENT=${RUNNER_AGENT} VPT_DEPLOY_ID=${d.id}${leaseIds.get(d.id) ? ` DEPLOY_LEASE_TTL_MIN=${Math.round(holdCeilingMs / 60000)}` : ''}${leaseIds.get(d.id) ? ` VPT_LEASE_ID=${shq(leaseIds.get(d.id))}` : ''} ${envCfg.cmd || 'bash update_core.sh'} ${[d.ref, ...flags, ...extraFlagsFor(d)].map(shq).join(' ')}`;
      if (adopt) ({ code: rc, timedOut } = await follow(logDir, d.id, { onLine, timeoutMs, maxMs, holdCeilingMs, pollMs: followPollMs, pid: adopt.pid }));
      else ({ code: rc, timedOut } = await run(envCfg, { dir: logDir, followPollMs, id: d.id, ref: d.ref, scope: d.scope, flags, remoteCmd, onLine, timeoutMs, maxMs, holdCeilingMs }));
      if (timedOut === 'cap') onLine(`# TIMEOUT: still not finished ${Math.round(maxMs / 60000)} min after start (queue wait included), killed`);
      else if (timedOut === 'ceiling') onLine(`# TIMEOUT: hold ceiling of ${Math.round(holdCeilingMs / 60000)} min reached, killed`);
      else if (timedOut) onLine(`# TIMEOUT after ${Math.round(timeoutMs / 60000)} min holding the lease without a host finishing, killed`);
      else onLine(`# update_core exit ${rc}`);
      status = rc === 0 && !timedOut ? 'done' : 'failed';
      if (status === 'done') {
        if (envCfg.health) {
          const h = await run(envCfg, { ref: d.ref, scope: d.scope, flags: [], remoteCmd: envCfg.health, onLine, timeoutMs: 120000, kind: 'health' });
          onLine(`# health check exit ${h.code}`);
          if (h.code !== 0) status = 'failed';
        } else onLine('# health check: none configured for this env (update_core exit code only)');
      }
    } catch (e) { onLine(`# runner error: ${e.message}`); }
    const skipped = parseSkipped(lines);
    // killed by the hold clock / ceiling, or update_core's own lease guard (exit 6): the hosts it had not finished get a catch-up, like leased ones
    if (timedOut || rc === 6) {
      const left = [...new Set(planned)].filter((h) => !GENERIC_HOSTS.includes(h) && !doneRoles.has(h) && !skipped.includes(h));
      if (left.length) { onLine(`# deploy cut short (${timedOut ? `timeout ${timedOut}` : 'lease guard'}): ${left.length} host(s) not finished, catch-up: ${left.join(',')}`); skipped.push(...left); }
    }
    if (skipped.length) {
      onLine(`# skipped (leased): ${skipped.join(',')}`);
      // a queued request for a skipped host (or any unrestricted host request) must not be closed by this run
      merged = merged.filter((m) => m.scope !== 'host' || (m.hosts?.length && !m.hosts.some((h) => skipped.includes(h))));
    }
    const version = [...lines].reverse().map((l) => l.match(VERSION_RE)?.[1]).find(Boolean) || '';
    await new Promise((r) => out.end(r));
    const tail = lines.slice(-40).join('\n');
    if (skipped.length) recordSkipped(logDir, [d.id, ...merged.map((m) => m.id)], { env: d.env, ref: d.ref, hosts: skipped });   // before finish: the lane reads it the moment the deploy is done
    const fin = await reg(['deploy', 'finish', d.id, '--status', status, ...(version ? ['--version', version] : []),
      // always: the registry arms the strict re-arm for a catch-up that skipped again (it waits for the lease to be released).
      // Without it the skipped host is abandoned: nothing is queued for it any more.
      ...(skipped.length ? ['--skipped-hosts', skipped.join(',')] : []), '--tail-stdin'], { stdin: tail });
    if (fin.code !== 0) log.error?.(`[deploy] finish ${d.id} failed: ${fin.stderr}`);
    for (const m of merged) await reg(['deploy', 'finish', m.id, '--status', status, '--coalesced-into', d.id, ...(version ? ['--version', version] : []), '--tail-stdin'], { stdin: tail });
    if (isCatchUp(d)) {
      for (const h of d.hosts || []) {
        const k = `${d.env}|${d.ref}|${h}`;
        if (skipped.includes(h)) { const n = (catchUpTries.get(k)?.n || 0) + 1; catchUpTries.set(k, { n, until: Date.now() + backoffMs(n, backoffBaseMs) }); }
        else catchUpTries.delete(k);
      }
    }
    if (skipped.length && catchUp) {
      const say = async (l) => { onLine(l); await note(d.id, l); };   // the run's log stream is closed by now: note() appends
      const capped = skipped.filter((h) => triesOf(d, h, deploys) >= CATCHUP_CAP);
      if (capped.length) await say(`# catch-up for ${capped.join(',')} not requested: ${CATCHUP_CAP} catch-ups at ${d.ref} already skipped it`);
      const want = skipped.filter((h) => !capped.includes(h));
      if (capped.length) recordSkipped(logDir, [d.id, ...merged.map((m) => m.id)], { env: d.env, ref: d.ref, hosts: skipped, capped });   // the lane reads these as NOT live, never as live
      // what the queue already holds for these hosts decides: several deploys that skip the same leased hosts cannot pile up
      // duplicates (or an older ref that would roll the hosts back). The registry arms the re-arm itself (for a catch-up that
      // skipped again: the strict one, which waits for the lease), so the runner only asks when nothing covers the hosts.
      const covering = want.length ? coveringCatchUps(await listDeploys(deploys), d.env, want) : [];
      const plan = want.length ? catchUpPlan(covering, d, isAncestor, want) : { queue: false, held: [], cancel: [], hosts: [] };
      for (const x of plan.cancel) {
        const c = await reg(['deploy', 'cancel', x.id]);
        if (c.code !== 0) log.error?.(`[deploy] catch-up replace: cancel ${x.id} failed: ${c.stderr}`);
        else await say(`# catch-up ${x.id} (ref ${x.ref}, hosts ${(x.hosts || []).join(',')}) cancelled: superseded by ${d.id} at ${d.ref} (contains it); its hosts are carried into the survivor`);
      }
      if (!want.length) { /* all capped */ }
      else if (!plan.queue) await say(`# catch-up for ${want.join(',')} already covered by ${plan.held.map((x) => `${x.id} (${x.state}, ${x.ref})`).join(', ')}: no new request${isCatchUp(d) ? ' (the re-arm waits for the lease)' : ''}`);
      else {
        const q = await reg(['deploy', 'request', d.env, '--scope', 'host', '--ref', d.ref, '--agent', RUNNER_AGENT, '--approved',
          '--hosts', plan.hosts.join(','), '--purpose', `catch-up: hosts skipped by ${d.id} (leased): ${plan.hosts.join(',')}`]);
        if (q.code !== 0) log.error?.(`[deploy] catch-up request for ${d.id} failed: ${q.stderr}`);
        else await say(`# catch-up request ${q.stdout.trim()} for ${plan.hosts.join(',')}${plan.cancel.length ? ` (carries ${plan.cancel.map((x) => `${x.id}@${x.ref}`).join(', ')})` : ''}`);
      }
    }
    release(d.id);
    alert(`deploy:${d.id}:${status}`, {
      title: `deploy ${d.env} ${d.scope} ${status}${version ? ` (${version})` : ''}${skipped.length ? `, ${skipped.length} host(s) skipped` : ''}`,
      body: status === 'done' ? `${d.ref} for ${d.agent}; waiters released${skipped.length ? `; skipped (leased): ${skipped.join(',')}` : ''}` : lines.slice(-4).join('\n'),
      priority: status === 'done' ? 'default' : 'high', ntfyTags: status === 'done' ? 'white_check_mark' : 'x', tag: `ghosty-deploy-${d.id}`, url: '/?deploys=1', blockedBy: everBlocked.has(d.id) ? ['lease'] : null,
    }, 0);
    everBlocked.delete(d.id); leaseIds.delete(d.id);
    await tick();      // next queued one, without waiting for the poll
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      await loadEnvs();
      const deploys = await poll();
      if (deploys) {
        for (const d of deploys) {
          // Runner ON is the owner's standing approval (2026-10-04: "if no lease, deploy all"):
          // an unapproved request is approved here and then waits only for its leases.
          // Only the in-process requester (the integration lane, which has run the merge evaluation; the manager) or a named client
          // (DEPLOY_AUTO_APPROVE_CLIENTS, default 'registry': agent requests through the central client) is covered: a request any other bearer token made goes to the manager item below. No recorded
          // client (the legacy registry has no identity) keeps the old behaviour.
          const trusted = typeof d.client !== 'string' || d.client === 'internal:process' || approveClients.includes(d.client);
          if (d.state === 'awaiting-approval' && isEnabled() && trusted) {
            const r = await reg(['deploy', 'approve', d.id]);
            if (r.code === 0) { d.state = 'queued'; log.info?.(`[deploy] auto-approved ${d.id} (runner on)`); continue; }
            log.error?.(`[deploy] auto-approve ${d.id} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
          }
          if (d.state === 'awaiting-approval' && !seenAwaiting.has(d.id)) {
            seenAwaiting.add(d.id);
            // OWNER_DECISIONS §19: an approval is never an owner tap. With a managerItem hook the request goes to the manager's feed
            // (the manager evaluates and approves it); without one the old owner alert stays.
            if (!first && managerItem) managerItem({ key: `deploy:${d.id}:manager-item`, title: `deploy awaiting approval (runner off): ${d.env} ${d.scope}`, body: `${d.ref} requested by ${d.agent}${d.purpose ? ` — ${d.purpose}` : ''}; manager: evaluate and approve`, url: '/?deploys=1', priority: 'default' });
            else if (!first) alert(`deploy:${d.id}:approve`, { title: `deploy needs approval: ${d.env} ${d.scope}`, body: `${d.ref} requested by ${d.agent}${d.purpose ? ` — ${d.purpose}` : ''}`, priority: 'high', ntfyTags: 'warning', tag: `ghosty-deploy-${d.id}`, url: '/?deploys=1' }, 0);
          }
        }
        first = false;
        // Re-adopt: registry says running + runner == us + this process lost it (restart), but the detached wrapper is
        // still alive or left an exit file: follow it to the end (same finish path). Neither file = the orphan sweep.
        for (const d of deploys) {
          if (d.state !== 'running' || d.runner !== RUNNER_AGENT || tracked(d) || !envs[d.env]) continue;
          const pid = await readInt(pidFile(logDir, d.id));
          const exited = (await readInt(exitFile(logDir, d.id))) != null;
          if (pid == null || !(exited || alive(pid))) continue;
          hold(d);
          log.info?.(`[deploy] re-adopted ${d.id} (pid ${pid}${exited ? ', already exited' : ''})`);
          runDeploy(d, deploys, { pid }).catch((e) => { release(d.id); log.error?.('[deploy] adopt', e.message); });
        }
        // Detect orphans: registry says running + runner == us, but this process no longer tracks it. Skip ones
        // owned by `running`. Gated by `if (deploys)` above so a poll failure does nothing.
        for (const d of deploys) {
          if (d.state !== 'running' || d.runner !== RUNNER_AGENT) continue;
          if (tracked(d)) continue;
          if (!envs[d.env]) continue;                 // not an env this runner owns (another runner's log is not here)
          try { await finishOrphan(d); } catch (e) { log.error?.('[deploy] orphan', e.message); }
        }
        checkFreed(deploys);
        if (isEnabled()) {
          // one queue per target (deployKeys): a deploy starts when no key it needs is held by a deploy this runner runs or the registry lists as running
          for (const env of Object.keys(envs)) {
            const queue = deploys.filter((d) => d.env === env && d.state === 'queued' && flagsFor(d.scope)).sort((a, b) => a.created - b.created);
            const waitingFull = [];     // older queued `full` deploys held back by a running one: nothing that overlaps them may start before them
            for (const d of queue) {
              const keys = keysOf(d);
              if (keysOverlap(keys, heldKeys()) || deploys.some((x) => x.env === env && x.state === 'running' && x.id !== d.id && keysOverlap(keys, keysOf(x)))) { if (d.scope === 'full') waitingFull.push(keys); continue; }
              if (waitingFull.some((k) => keysOverlap(keys, k))) continue;
              // a strict catch-up (re-armed after a skip) is not capped or backed off: `deploy start` refuses it while a lease is in the
              // way (cheap), the registry gives it a cooldown, and once ready it blocks new claims (bug-ceb52215), so it must get its turn
              if (isCatchUp(d) && d.hosts?.length && !d.strict) {
                const ent = d.hosts.map((h) => ({ h, e: catchUpTries.get(`${d.env}|${d.ref}|${h}`), n: triesOf(d, h, deploys) }));
                const capped = ent.filter((x) => x.n >= CATCHUP_CAP);
                if (capped.length) {
                  // tried enough: report the host as blocked and keep the request queued. Cancelling it would drop the host
                  // (nothing would deploy it any more); the strict re-arm in the queue is what waits for the lease.
                  const hosts = capped.map((x) => x.h).join(',');
                  blockedIds.add(d.id);
                  await note(d.id, `# catch-up blocked: ${hosts} skipped ${CATCHUP_CAP} times at ${d.ref}; the request stays queued (not cancelled) and is reported as blocked`);
                  if (!capReported.has(d.id)) {
                    capReported.add(d.id);
                    alert(`deploy:${d.id}:blocked`, { title: `deploy ${d.env} catch-up blocked: ${hosts}`, body: `${CATCHUP_CAP} catch-ups at ${d.ref} skipped ${hosts}; the request stays queued, the host is not deployed`, priority: 'high', ntfyTags: 'warning', tag: `ghosty-deploy-${d.id}`, url: '/?deploys=1' }, 0);
                  }
                  continue;
                }
                if (ent.every((x) => x.e && x.e.until > Date.now())) continue;   // back off: wait for the host's hold to clear
              }
              // bug-680c10a6: a catch-up at a ref older than one already deployed here would roll its hosts back: retarget it
              if (isCatchUp(d) && d.scope === 'host' && d.hosts?.length) {
                const newer = newerDeployedRef(d, ledgerDeploys(d, snap.deployed), isAncestor);
                if (newer) {
                  const held = coveringCatchUps(deploys, env, d.hosts).filter((x) => x.id !== d.id && (x.ref === newer.ref || isAncestor(x.ref, newer.ref) === true));
                  const c = await reg(['deploy', 'cancel', d.id]);
                  if (c.code !== 0) { log.error?.(`[deploy] stale catch-up ${d.id}: cancel failed: ${c.stderr}`); continue; }
                  if (held.length) { await note(d.id, `# catch-up ${d.id} at ${d.ref} cancelled: ${newer.id} already deployed the newer ${newer.ref} and ${held.map((x) => x.id).join(',')} covers ${d.hosts.join(',')}`); continue; }
                  const q = await reg(['deploy', 'request', d.env, '--scope', 'host', '--ref', newer.ref, '--agent', RUNNER_AGENT, '--approved',
                    '--hosts', d.hosts.join(','), '--purpose', `catch-up: ${d.id} retargeted from ${d.ref} to ${newer.ref} (deployed by ${newer.id}): ${d.hosts.join(',')}`]);
                  if (q.code !== 0) log.error?.(`[deploy] stale catch-up ${d.id}: retarget request failed: ${q.stderr}`);
                  else await note(d.id, `# catch-up ${d.id} at ${d.ref} cancelled: ${newer.id} already deployed the newer ${newer.ref}; retargeted as ${q.stdout.trim()}`);
                  continue;
                }
              }
              const r = await reg(['deploy', 'start', d.id, ...(skipsLeased(d) ? ['--skip-leased'] : [])]);
              if (r.code === 3) {
                const b = blockersOf(d);
                blockedIds.add(d.id);                    // leases or a ticket hold it: not pending work (safe-restart reads this)
                if (b.size) { everBlocked.add(d.id); const m = blockedBy.get(d.id) || new Map(); for (const [k, v] of b) if (!m.has(k)) m.set(k, v); blockedBy.set(d.id, m); }
                continue;
              }                 // resources busy: try a narrower request behind it
              if (r.code !== 0) { log.error?.(`[deploy] start ${d.id}: ${r.stderr}`); await failStartedNotRun(d, r); continue; }
              blockedIds.delete(d.id);                    // it starts now: no longer waiting on anything
              // `vpt-lease deploy start` prints the single word "running", never the lease id: read the deploy's own lease
              // (system lease, deploy_id == d.id) back from `deploy list --json`, so the child can join it (VPT_LEASE_ID)
              try { const j = JSON.parse(r.stdout); const lid = j?.lease?.id ?? j?.lease_id; if (lid != null) leaseIds.set(d.id, String(lid)); } catch { /* text output */ }
              // One `deploy list --json` read after a start gives the lease id and the deploy's current scope/hosts: the registry
              // widens the scope when it folds queued commits (deploy train, combined run) and narrows hosts when it splits a host
              // request (some hosts leased, the rest is a new queued request). Run with that, never the stale tick snapshot.
              let dd = d;
              try {
                const l = JSON.parse((await reg(['deploy', 'list', '--json'])).stdout);
                if (!leaseIds.has(d.id)) {
                  const own = (l.leases || []).find((x) => x.deploy_id === d.id && x.id != null);
                  if (own) leaseIds.set(d.id, String(own.id));
                }
                // requests the registry folded into this run are finished by the registry on finish: don't finish them again
                for (const y of l.deploys || []) if (y.coveredBy) { const o = deploys.find((x) => x.id === y.id); if (o) o.coveredBy = y.coveredBy; }
                const cur = (l.deploys || []).find((x) => x.id === d.id);
                if (cur?.scope && cur.scope !== d.scope) {
                  dd = { ...dd, scope: cur.scope };
                  await note(d.id, `# combined deploy: scope ${d.scope} -> ${cur.scope} (folded queued commits it covers)`);
                }
                if (d.scope === 'host' && cur?.hosts?.length && d.hosts?.length > 1 && cur.hosts.join(',') !== d.hosts.join(',')) {
                  dd = { ...dd, hosts: cur.hosts };
                  await note(d.id, `# split per host: running on ${cur.hosts.join(',')}; ${d.hosts.filter((h) => !cur.hosts.includes(h)).join(',')} re-queued${cur.splitTo ? ` as ${cur.splitTo}` : ''} (leased or covered by a newer ref)`);
                }
              } catch { /* no lease id: the child claims by deploy_id (service-side join); keep the tick snapshot */ }
              hold(dd);
              runDeploy(dd, deploys).catch((e) => { release(d.id); log.error?.('[deploy] run', e.message); });
            }
          }
        }
      }
    } catch (e) { log.error?.('[deploy] tick', e.message); }
    finally { ticking = false; }
    const j = JSON.stringify([snap.ok, snap.error, snap.deploys.map((d) => [d.id, d.state, blockedIds.has(d.id)]), snap.deployed, [...running]]);
    if (j !== lastJson) { lastJson = j; onChange(snapshot()); }
  }

  // `blocked`: the runner's last start attempt for this deploy was refused (lease or ticket held it), so it is not
  // pending work a restart must wait for (safe-restart reads it). Strictly boolean; false for every other deploy.
  function snapshot() { return { ...snap, deploys: snap.deploys.map((d) => ({ ...d, blocked: blockedIds.has(d.id) })), enabled: !!isEnabled(), running: Object.fromEntries(running), envs: Object.keys(envs) }; }

  async function act(id, what) {          // approve | cancel
    if (!/^[0-9a-f]{1,16}$/.test(id)) return { ok: false, status: 400, error: 'bad id' };
    const r = await reg(['deploy', what, id]);
    if (r.code !== 0) return { ok: false, status: r.code === 1 ? 409 : 502, error: (r.stderr || r.stdout).trim() || `exit ${r.code}` };
    tick();
    return { ok: true };
  }

  return {
    tick, snapshot, act, logTail, note,
    start() { tick(); timer = setInterval(tick, pollMs); timer.unref?.(); },
    stop() { clearInterval(timer); },
    _running: running,
  };
}
