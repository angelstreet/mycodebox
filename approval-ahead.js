// Said at queue time (suggestion 4, 2026-11-30): a branch that touches a path only a manager approval clears (CI/deploy/infra,
// lane-control, guard/auth) was queued with the plain "queued, keep working" reply and came back 2 s later "needs manager approval";
// the session had already ended its turn waiting on the lane. The first reply now says it, from the same rules the lane's floor uses
// (merge-policy.js sensitivePath + laneControlPath, APPROVABLE kinds only). A hint, never a gate: the lane's own evaluation decides.
import { execFile } from 'node:child_process';
import { sensitivePath, laneControlPath, APPROVABLE } from './merge-policy.js';

// Pure: the changed files that need a manager approval. -> [{ file, why }]
export function approvalPaths(files, names = []) {
  const out = [];
  for (const f of files || []) {
    const why = sensitivePath(f) || laneControlPath(f, names);
    if (why && APPROVABLE.has(why)) out.push({ file: f, why });
  }
  return out;
}

const git = (cwd, args) => new Promise((resolve) => execFile('git', ['-C', cwd, ...args], { timeout: 10_000, maxBuffer: 4 << 20 }, (e, out) => resolve(e ? null : String(out))));

// { worktree, branch, target, remote, names } -> [{ file, why }]; [] when it cannot tell (no worktree, git error).
export async function approvalAheadOf({ worktree, branch, target, remote = 'origin', names = [] } = {}) {
  if (!worktree || !branch || !target) return [];
  const tip = (await git(worktree, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) ? `refs/heads/${branch}` : 'HEAD';
  const out = await git(worktree, ['diff', '--name-only', `${remote}/${target}...${tip}`]);
  return out == null ? [] : approvalPaths(out.split('\n').map((x) => x.trim()).filter(Boolean), names);
}

// The line of the first reply. -> '' when nothing needs an approval
export function approvalAheadText(paths, { branch, repo } = {}) {
  if (!paths?.length) return '';
  return `Needs manager approval: it touches ${paths.map((p) => p.file).join(', ')}. The lane returns it unless a manager session approves it `
    + `(integrate request ${branch} --repo ${repo} --approved-by manager --sha <commit>, from its own session): ask the manager now with STATUS: needs-manager, do not wait on the lane.`;
}
