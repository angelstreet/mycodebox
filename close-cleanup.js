// Worktree cleanup when a session is closed (owner 2026-11-30). The lane removes a merged request's worktree, but not while the
// requesting session still sits in it, and nothing tried again at close. Every guard of cleanupWorktree applies (linked worktree,
// clean, merged into origin/main, never forced); on top: no pane or process cwd inside, no parked session or protected path,
// no open integration request, no user unit naming it. Parking is not a close: a parked session resumes in its worktree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupWorktree } from './worktree-cleanup.js';
import { readRequests } from './integration-log.js';
import { usedCwds, inUse, liveRefs } from './scripts/worktree-prune.js';
import { protector, loadPolicy } from './scripts/disk-cleanup.js';

// The worktrees a closed session leaves behind: the one it sat in, and those it sent to the lane during its life
// (a later request from another session for the same path takes it away from this one).
export function sessionWorktrees({ session, cwdRoot = null, startedAt = null, stateDir }) {
  const out = new Set(cwdRoot ? [cwdRoot] : []);
  if (startedAt) {
    const last = new Map();
    try {
      for (const [, j] of readRequests(fs.readFileSync(path.join(stateDir, 'integration', 'requests.jsonl'), 'utf8').split('\n'))) {
        const at = Date.parse(j.createdAt || j.at || '');
        if (j.worktree && Number.isFinite(at) && at >= (last.get(j.worktree)?.at ?? 0)) last.set(j.worktree, { at, session: j.session });
      }
    } catch { /* no ledger: only the cwd */ }
    for (const [wt, r] of last) if (r.session === session && r.at >= startedAt) out.add(wt);
  }
  return [...out].filter((p) => fs.existsSync(p));
}

// A timer or service that runs from the worktree would break without it.
export function namedByUnit(wt, dir = path.join(os.homedir(), '.config', 'systemd', 'user')) {
  let names = []; try { names = fs.readdirSync(dir); } catch { return null; }
  const re = new RegExp(`${wt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`);
  return names.find((n) => { try { return /\.(service|timer|conf)$/.test(n) && re.test(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { return false; } }) || null;
}

const rootOf = async (git, dir) => {
  if (!dir || !fs.existsSync(dir)) return null;
  const r = await git(['rev-parse', '--show-toplevel'], { cwd: dir, timeoutMs: 30_000 });
  return r.code === 0 ? r.out.trim() || null : null;
};

export async function cleanupOnClose({ session, cwd, startedAt = null, stateDir, git, liveCheckouts = [], liveCwds = async () => [],
  leaseHeld = async () => false, policy = loadPolicy(), unitDir, refs = null, processCwds = () => usedCwds() }) {
  const results = [];
  const root = await rootOf(git, cwd);
  const prot = protector(policy, stateDir);
  const open = refs || await liveRefs({ state: stateDir, url: 'http://127.0.0.1:0' });   // only the ledger part: session names are not used here
  for (const wt of sessionWorktrees({ session, cwdRoot: root, startedAt, stateDir })) {
    let res;
    try {
      const list = await git(['worktree', 'list', '--porcelain'], { cwd: wt, timeoutMs: 30_000 });
      const primary = list.code === 0 ? list.out.split('\n').find((l) => l.startsWith('worktree '))?.slice(9) : null;
      const head = await git(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: wt, timeoutMs: 30_000 });
      const branch = head.code === 0 ? head.out.trim() : null;
      const busy = inUse(fs.realpathSync(wt), processCwds());
      const unit = namedByUnit(wt, unitDir);
      const why = !primary ? 'not a git worktree' : !branch ? 'checked out a detached HEAD'
        : prot(wt) || (busy && `a process or pane is working in it: ${busy}`)
        || ((open.worktrees.has(wt) || open.branches.has(branch)) && 'named by an open integration request')
        || (unit && `the user unit ${unit} names it`);
      if (why) res = { removed: false, reason: why };
      else {
        const args = { worktree: wt, branch, session, target: 'main', remote: 'origin', laneClone: primary, git, liveCheckouts, liveCwds, leaseHeld, linkedOfLive: true };
        res = await cleanupWorktree(args);
        // Fetch only when origin/main may be stale: the primary can be the lane's own clone, where a needless fetch could collide.
        if (/unpushed|unmerged/.test(res.reason) && (await git(['fetch', '-q', 'origin', 'main'], { cwd: primary, timeoutMs: 120_000 })).code === 0) res = await cleanupWorktree(args);
      }
      results.push({ worktree: wt, branch, ...res });
    } catch (e) { results.push({ worktree: wt, removed: false, reason: `error: ${String(e?.message || e).slice(0, 160)}` }); }
  }
  const dir = path.join(stateDir, 'integration');
  for (const r of results) {
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.appendFileSync(path.join(dir, 'worktree-cleanup.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), on: 'close', session, ...r })}\n`, { mode: 0o600 }); } catch { /* journal is best effort */ }
  }
  return results;
}

// Runs after the kill: the agent's processes need a few seconds to leave. One later retry for those that take longer.
export async function afterClose(opts, { waitMs = 8000, retryMs = 60_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  await sleep(waitMs);
  const first = await cleanupOnClose(opts);
  if (!first.some((r) => /^a process or pane|live tmux session/.test(r.reason))) return first;
  await sleep(retryMs);
  return cleanupOnClose(opts);
}
