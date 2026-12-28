#!/usr/bin/env node
// Root daemon: sorts everything the tmux server spawns into three systemd slices, so a test burst or a leak can no
// longer starve the manager. Before it, all panes shared the tmux server's unit and its default TasksMax (1027): leaked
// dev stacks plus 3-4 parallel `npm test` runs hit the cap, thread creation failed and claude died with "Aborted".
//   core     (CGROUP_CORE, default manager,mycodebox-v2,mm-manager)  codebox-core.slice      no cap, CPU first
//   sessions (every other tmux session, one scope each)               codebox-sessions.slice  6144 tasks
//   tests    (npm test/ci, node --test, pytest, vitest, jest, ...)   codebox-tests.slice     2048 tasks, CPU last, 400% cap
//            and any job of one agent command that burns 2+ cores for 3 passes (findHogs), until it is quiet for a minute
//   renders  (blender -b, remotion render: cb-heavy.scope)           codebox-tests.slice     weight 10, its own 200% cap
// A process whose parent died (ppid 1) goes to cb-orphans.scope in the sessions slice: it still counts, and
// `systemd-cgtop` names it. Scopes are created by systemd (StartTransientUnit), later pids join through cgroup.procs.
//   scripts/cgroup-placer.js            (systemd/ghosty-cgroup-placer.service, as root, polls every 2 s)
//   scripts/cgroup-placer.js --dry-run  (print one pass of decisions, move nothing)
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { isEntry } from './is-entry.js';

const CG = '/sys/fs/cgroup';
// The cgroup of the tmux server's unit (every pane lives in it). Read from the tmux server's own cgroup, so a unit rename or a boot race between
// two units that start tmux cannot silence the placer (2026-11-26: it watched mm-manager-session.service while ghosty-base-session.service held
// every pane, so the slices stayed empty for 5 days). CGROUP_SOURCE still overrides it.
export const DEFAULT_SOURCE = 'system.slice/mm-manager-session.service';
export function sourceOf(tmuxPids, readCgOf = (pid) => { try { return readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('::')[1] || ''; } catch { return ''; } }) {
  if (process.env.CGROUP_SOURCE) return process.env.CGROUP_SOURCE;
  // Never the dashboard's own service: the lane's test runs start private tmux servers there, and after a pid wrap they come first; taking that
  // unit as the source dropped the lane mark, so the dashboard server (ppid 1) and its UI review went to cb-orphans and stayed (2026-11-29).
  for (const pid of tmuxPids) { const cg = readCgOf(pid).replace(/^\//, ''); if (cg && !cg.startsWith('codebox.slice') && cg !== 'init.scope' && cg !== LANE_SOURCE) return cg; }
  return DEFAULT_SOURCE;
}
// The service that runs the dashboard and the integration lane's test runs: only its test-shaped processes move (cb-lane.scope, a heavier weight than session tests: every session waits on the lane).
export const LANE_SOURCE = process.env.CGROUP_LANE_SOURCE || 'system.slice/ghosty-sessions.service';
export const LANE_SCOPE = 'cb-lane.scope', LANE_WEIGHT = 400;
// Batch renders (2026-11-29: a Blender product render ran ~1.9 cores for 10+ min at load 25; nice 19 alone did not keep it out of the
// dashboard's way, its session slice competes at equal weight): cb-heavy.scope in the tests slice, below session tests (weight 10 vs
// 100, the lane 400) and capped at 2 cores of the slice's 4. Undo: revert this, then systemctl set-property --runtime cb-heavy.scope CPUWeight=100 CPUQuota=.
export const HEAVY_SCOPE = 'cb-heavy.scope', HEAVY_WEIGHT = 10, HEAVY_QUOTA_USEC = 2000000;
export const SLICES = { core: 'codebox-core.slice', sessions: 'codebox-sessions.slice', tests: 'codebox-tests.slice' };
const CORE = new Set((process.env.CGROUP_CORE || 'manager,mycodebox-v2,mm-manager,ghosty').split(',').map((s) => s.trim()).filter(Boolean));
const TMUX_SOCKET = process.env.CGROUP_TMUX_SOCKET || '/tmp/tmux-1000/default';
const SH_TEST_RE = /(?:^|[\s;&|(/])(?:npm(?:\s+run)?\s+(?:test|ci)\b|node\s+--test\b|pnpm\s+(?:run\s+)?test\b|npx\s+(?:vitest|jest|playwright\s+test)\b|pytest\b)/;
const base = (t = '') => t.slice(t.lastIndexOf('/') + 1);
// Judged on argv shape, not on any substring: an agent's prompt in its own argv may mention "npm test".
export function isTest(cmd) {
  const t = cmd.trim().split(/\s+/); const b = base(t[0]);
  const runner = (i) => ['npm', 'pnpm', 'yarn'].includes(base(t[i])) && ['test', 'ci', 'run'].includes(t[i + 1]) && (t[i + 1] !== 'run' || t[i + 2] === 'test');
  if (['npm', 'pnpm', 'yarn'].includes(b)) return runner(0);
  if (b === 'npx') return ['vitest', 'jest'].includes(t[1]) || (t[1] === 'playwright' && t[2] === 'test');
  if (['pytest', 'vitest', 'jest', 'tsc', 'vpt-tsc', 'tesseract'].includes(b)) return true;   // a type check and an OCR run are test-type work: capped like a suite
  if (/^python3?(?:\.\d+)?$/.test(b)) return t[1] === '-m' && t[2] === 'pytest';
  if (b === 'node' && base(t.slice(1).find((a) => !a.startsWith('-')) || '') === 'tsc') return true;   // node node_modules/.bin/tsc --noEmit
  if (b === 'node') {   // node --test and its per-file children carry --test* flags before the script
    for (const a of t.slice(1)) { if (!a.startsWith('-')) break; if (/^--test(?:$|-|=)/.test(a)) return true; }
    return runner(1);
  }
  if (['sh', 'bash', 'dash'].includes(b) && t[1] === '-c') return SH_TEST_RE.test(t.slice(2).join(' '));
  return false;
}
// The lane's UI review gate (and a frontend e2e) starts a vite dev server, esbuild and a headless Chrome inside ghosty-sessions.service: heavy, short-lived, not test-shaped
// (2026-11-26: 1.7 cores uncapped while the tests slice stayed empty). The dashboard server itself runs none of them.
export const isLaneHeavy = (cmd = '') => /(?:^|[\s/])(?:vite|esbuild|chrome-headless-shell|chromium|chrome)(?:\s|$)|\/\.bin\/vite\b|@esbuild\/|\/ms-playwright\//.test(cmd);
// The lane's own review programs run from its merge worktrees, its exported reviewer or the gate's temp folder (suggestion 6, 2026-11-29: the
// reviewer's python stayed uncapped beside the dashboard). The program or its script decides, never any argument: `git -C <lane worktree>` is not one.
const LANE_WORK_RE = /\/integration\/(?:wt|ui-review)\/|ui-review-gate/;
const SH_LANE_RE = /(?:^|[\s;&|(/])(?:python3?(?:\.\d+)?|node|bash|sh)\s+(?:-\S+\s+)*['"]?[^\s'";|&]*(?:\/integration\/(?:wt|ui-review)\/|ui-review-gate)/;
export function isLaneWork(cmd = '') {
  const t = cmd.trim().split(/\s+/); const b = base(t[0]);
  if (LANE_WORK_RE.test(t[0])) return true;
  if (['sh', 'bash', 'dash'].includes(b) && t[1] === '-c') return SH_LANE_RE.test(t.slice(2).join(' '));
  if (!/^(?:python3?(?:\.\d+)?|node|bash|sh|dash)$/.test(b)) return false;
  return LANE_WORK_RE.test(t.slice(1).find((a) => !a.startsWith('-')) || '');
}
// A render with no window: `blender -b` / `--background`, a Remotion render (`remotion render`, `npx remotion render`). Argv shape, not prompt text.
export function isBatchRender(cmd = '') {
  const t = cmd.trim().split(/\s+/); const b = base(t[0]);
  if (b === 'blender') return t.includes('-b') || t.includes('--background');
  const i = t.findIndex((a, k) => base(a) === 'remotion' && (k === 0 || ['npx', 'node', 'pnpm', 'yarn'].includes(base(t[0])) || /\/remotion\/|\.bin\/remotion$/.test(a)));
  return i >= 0 && t[i + 1] === 'render';
}
// CPU hogs by behaviour (2026-12-28: a python script with one Pool worker per core held 3 of 6 cores from a session scope; its name says nothing and its
// tesseract children end before a pass sees them). A job is everything one agent command started; one that burns HOG_CORES for HOG_PASSES passes in a row
// goes to cb-tests.scope and comes back after HOG_QUIET_PASSES passes under HOG_IDLE_CORES.
export const HOG_CORES = 2, HOG_PASSES = 3, HOG_IDLE_CORES = 0.5, HOG_QUIET_PASSES = 30;
const AGENT_RE = /^(?:claude|codex|opencode|mcode|minimax|gemini|grok)(?:$|[-_.])/;
const isAgent = (cmd = '') => {   // the program, or the script an interpreter runs: by its name or its npm package, never by a folder such as /tmp/claude-1000/
  const t = cmd.trim().split(/\s+/); if (AGENT_RE.test(base(t[0]))) return true;
  if (!/^(?:node|bun|python3?(?:\.\d+)?)$/.test(base(t[0]))) return false;
  const script = t.slice(1).find((a) => !a.startsWith('-')) || '';
  return AGENT_RE.test(base(script)) || /\/node_modules\/(?:@[^/]+\/)?(?:claude|codex|opencode|mcode|minimax)[^/]*\//.test(script);
};
// The topmost process of pid's job, or null when pid is an agent, a pane, or what a pane runs directly (that may be an agent under any name).
export function jobRoot(pid, procs, panes, tmuxPids = new Set()) {
  const edge = (p) => { const e = procs.get(p); return !e || e.outside || e.lane || tmuxPids.has(p) || panes.has(p) || panes.has(e.ppid) || isAgent(e.cmd); };
  if (edge(pid)) return null;
  let p = pid;
  for (let i = 0; i < 64 && !edge(procs.get(p).ppid); i++) p = procs.get(p).ppid;
  return p;
}
// state: Map root -> { start, ticks, at, hot, quiet, hog }, kept between passes. Returns the Set of pids whose job is a hog now.
// ticks (/proc stat, 100 per second) counts reaped children too, so a stream of short runs is measured on its parent.
export function findHogs(procs, panes, tmuxPids, state, now = Date.now()) {
  const jobs = new Map();
  for (const pid of procs.keys()) {
    const root = jobRoot(pid, procs, panes, tmuxPids); if (root == null) continue;
    const j = jobs.get(root) || { pids: [], ticks: 0 }; j.pids.push(pid); j.ticks += procs.get(pid).ticks || 0; jobs.set(root, j);
  }
  for (const root of state.keys()) if (!jobs.has(root)) state.delete(root);
  const out = new Set();
  for (const [root, j] of jobs) {
    const start = procs.get(root).start; let s = state.get(root);
    if (!s || s.start !== start) { state.set(root, { start, ticks: j.ticks, at: now, hot: 0, quiet: 0, hog: false }); continue; }
    if (now > s.at) {
      const cores = Math.max(0, j.ticks - s.ticks) / 100 / ((now - s.at) / 1000);
      s.hot = cores >= HOG_CORES ? s.hot + 1 : 0; s.quiet = cores < HOG_IDLE_CORES ? s.quiet + 1 : 0;
      s.ticks = j.ticks; s.at = now;
      if (!s.hog && s.hot >= HOG_PASSES) { s.hog = true; s.cores = cores; s.isNew = true; } else if (s.hog && s.quiet >= HOG_QUIET_PASSES) s.hog = false;
    }
    if (s.hog) for (const pid of j.pids) out.add(pid);
  }
  return out;
}
export const scopeName = (session) => `cb-${String(session).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 60)}.scope`;

// procs: Map pid -> { ppid, cmd, cg }. panes: Map panePid -> session name. tmuxPids: the tmux server(s), never moved.
// Returns [{ pid, slice, scope }] for every process not already where it belongs.
export function plan(procs, panes, tmuxPids = new Set(), hogs = new Set()) {
  const out = [];
  const owner = (pid) => {
    for (let p = pid, i = 0; p && i < 64; i++) {
      if (panes.has(p)) return panes.get(p);
      const e = procs.get(p); if (!e) return null;
      if (e.ppid <= 1) return null;
      p = e.ppid;
    }
    return null;
  };
  const testRoot = (pid) => {   // a process under a test runner is a test too (npm -> sh -> node --test -> node file.test.js)
    for (let p = pid, i = 0; p && i < 64; i++) {
      const e = procs.get(p); if (!e) return false;
      if (isTest(e.cmd)) return true;
      if (panes.has(p)) return false;
      p = e.ppid;
    }
    return false;
  };
  const renderRoot = (pid) => {   // a render's own children (blender's python, remotion's chrome) are the render too
    for (let p = pid, i = 0; p && i < 64; i++) {
      const e = procs.get(p); if (!e) return false;
      if (isBatchRender(e.cmd)) return true;
      if (panes.has(p)) return false;
      p = e.ppid;
    }
    return false;
  };
  const laneRoot = (pid) => {   // what the review starts (its OCR, ffmpeg, preview server) is the review too
    for (let p = pid, i = 0; p && i < 64; i++) {
      const e = procs.get(p); if (!e) return false;
      if (isLaneWork(e.cmd)) return true;
      p = e.ppid;
    }
    return false;
  };
  for (const [pid, e] of procs) {
    if (tmuxPids.has(pid) || e.outside) continue;
    let slice, scope;
    if (e.lane) {   // the dashboard service: its server and helpers stay; only test-shaped processes (the lane's runs) move
      if (!testRoot(pid) && !isLaneHeavy(e.cmd) && !laneRoot(pid)) continue;
      slice = SLICES.tests; scope = LANE_SCOPE;
    } else if (renderRoot(pid)) { slice = SLICES.tests; scope = HEAVY_SCOPE; }
    else if (testRoot(pid) || hogs.has(pid)) { slice = SLICES.tests; scope = 'cb-tests.scope'; }
    else {
      const s = owner(pid);
      if (s == null) { slice = SLICES.sessions; scope = 'cb-orphans.scope'; }
      else { slice = CORE.has(s) ? SLICES.core : SLICES.sessions; scope = scopeName(s); }
    }
    if (e.cg !== `/${slice}/${scope}`) out.push({ pid, slice, scope });
  }
  return out;
}

const readCg = (pid) => { try { return readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('::')[1] || ''; } catch { return null; } };
function stat(pid) {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8'); const r = s.slice(s.lastIndexOf(')') + 2).split(' ');
    const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
    return { ppid: Number(r[1]), cmd, start: r[19], ticks: Number(r[11]) + Number(r[12]) + Number(r[13]) + Number(r[14]) };
  } catch { return null; }
}
// Every process in the source unit and in our three slices (a session's test runs start inside its scope).
function collect(source, laneSource = LANE_SOURCE) {
  const dirs = [`${CG}/${source}`];
  for (const sl of Object.values(SLICES)) {
    const d = `${CG}/codebox.slice/${sl}`;
    if (existsSync(d)) for (const f of readdirSync(d)) if (f.endsWith('.scope')) dirs.push(`${d}/${f}`);
  }
  const procs = new Map();
  const lanePids = (() => { try { return readFileSync(`${CG}/${laneSource}/cgroup.procs`, 'utf8').split('\n').filter(Boolean).map(Number); } catch { return []; } })();
  for (const pid of lanePids) { const s = stat(pid); const cg = readCg(pid); if (s && cg != null) procs.set(pid, { ...s, cg: cg.replace(/^\/codebox\.slice/, ''), lane: true }); }
  for (const d of dirs) {
    let pids = []; try { pids = readFileSync(`${d}/cgroup.procs`, 'utf8').split('\n').filter(Boolean).map(Number); } catch {}
    for (const pid of pids) { const s = stat(pid); const cg = readCg(pid); if (s && cg != null) procs.set(pid, { ...s, cg: cg.replace(/^\/codebox\.slice/, ''), ...(d.endsWith(`/${LANE_SCOPE}`) || procs.get(pid)?.lane ? { lane: true } : {}) }); }
  }
  // Ancestors outside these cgroups still decide ownership (a pane's claude may have been placed already).
  for (const [, e] of [...procs]) for (let p = e.ppid, i = 0; p > 1 && !procs.has(p) && i < 64; i++) {
    const s = stat(p); if (!s) break; procs.set(p, { ...s, cg: null, outside: true }); p = s.ppid;
  }
  return procs;
}
function panes() {
  const m = new Map();
  try {
    const out = execFileSync('tmux', ['-S', TMUX_SOCKET, 'list-panes', '-a', '-F', '#{pane_pid} #{session_name}'], { encoding: 'utf8' });
    for (const l of out.split('\n')) { const i = l.indexOf(' '); if (i > 0) m.set(Number(l.slice(0, i)), l.slice(i + 1)); }
  } catch {}
  return m;
}
const tmuxServers = () => { try { return new Set(execFileSync('pgrep', ['-x', 'tmux: server'], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number)); } catch { return new Set(); } };
const MGR = ['org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager'];
export const isStaleScopeError = (e) => /already loaded|fragment file/i.test(String(e?.stderr || e?.message || e));
// Extra transient-unit properties of a scope, as busctl (name, signature, value) triples.
export const scopeProps = (scope) => scope === LANE_SCOPE ? ['CPUWeight', 't', String(LANE_WEIGHT)]
  : scope === HEAVY_SCOPE ? ['CPUWeight', 't', String(HEAVY_WEIGHT), 'CPUQuotaPerSecUSec', 't', String(HEAVY_QUOTA_USEC)] : [];
// New scope: systemd creates it (no per-scope cap, the slice's TasksMax governs). Existing scope: write the pid into its
// cgroup.procs; AttachProcessesToUnit would need Delegate=yes, which a transient scope cannot gain later.
function move(scope, slice, pids) {
  const dir = `${CG}/codebox.slice/${slice}/${scope}`;
  if (existsSync(dir)) { for (const pid of pids) writeFileSync(`${dir}/cgroup.procs`, String(pid)); return; }
  const props = scopeProps(scope);
  const start = () => execFileSync('busctl', ['call', ...MGR, 'StartTransientUnit', 'ssa(sv)a(sa(sv))', scope, 'fail', String(3 + props.length / 3),
    'PIDs', 'au', String(pids.length), ...pids.map(String), 'Slice', 's', slice, 'TasksMax', 't', '18446744073709551615', ...props, '0'], { stdio: 'pipe' });
  try { start(); } catch (e) {
    // a scope created with a pid that had already exited ends `failed` and stays loaded: every later start answers "already loaded" and nothing of that class is placed
    // (2026-11-26: cb-tests.scope and cb-lane.scope stayed failed for an hour, so the test cap did nothing). Clear it and start once more.
    if (!isStaleScopeError(e)) throw e;
    execFileSync('systemctl', ['reset-failed', scope], { stdio: 'pipe' });
    start();
  }
}
// True when tmux has panes but none of their processes sits in the source cgroup or a placed scope: the placer is looking at the wrong unit.
export function blind(paneMap, procs) { if (!paneMap.size) return false; for (const pid of paneMap.keys()) if (procs.has(pid)) return false; return true; }
let blindWarnedAt = 0;
const hogState = new Map();
export function pass(dry = false) {
  const tm = tmuxServers(); const source = sourceOf(tm);
  const procs = collect(source); const pn = panes();
  if (blind(pn, procs) && Date.now() - blindWarnedAt > 600000) { blindWarnedAt = Date.now(); console.error(`[placer] WARNING: tmux has ${pn.size} panes but none of their processes is in ${source}: nothing can be placed (set CGROUP_SOURCE)`); }
  const hogs = findHogs(procs, pn, tm, hogState);
  for (const [root, s] of hogState) if (s.isNew) { s.isNew = false; console.log(`[placer] cpu hog: job ${root} at ${s.cores.toFixed(1)} cores -> cb-tests.scope: ${procs.get(root).cmd.slice(0, 80)}`); }
  const moves = plan(procs, pn, tm, hogs);
  const byScope = new Map();
  for (const m of moves) { const k = `${m.slice} ${m.scope}`; byScope.set(k, [...(byScope.get(k) || []), m.pid]); }
  for (const [k, pids] of byScope) {
    const [slice, scope] = k.split(' ');
    if (dry) { console.log(`would move ${pids.length} -> ${slice}/${scope}: ${pids.slice(0, 8).join(' ')}`); continue; }
    try { move(scope, slice, pids); continue; } catch {}
    // One pid that exited since the scan fails the whole call (test files come and go fast): retry the rest one by one.
    for (const pid of pids.filter((p) => existsSync(`/proc/${p}`))) {
      try { move(scope, slice, [pid]); } catch (e) { console.error(`[placer] ${scope} ${pid}: ${String(e.stderr || e.message).trim().slice(0, 160)}`); }
    }
  }
  return moves.length;
}
if (isEntry(import.meta.url, process.argv[1])) {
  if (process.argv.includes('--dry-run')) { pass(true); process.exit(0); }
  console.log(`[placer] core=${[...CORE].join(',')} source=${sourceOf(tmuxServers())} lane=${LANE_SOURCE}`);
  const tick = () => { try { const n = pass(); if (n) console.log(`[placer] placed ${n}`); } catch (e) { console.error(`[placer] ${e.message}`); } };
  tick(); setInterval(tick, Number(process.env.CGROUP_INTERVAL_MS) || 2000);
}
