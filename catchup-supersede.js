import { join } from 'node:path';
import { existsSync } from 'node:fs';
// Catch-up supersede planning (bug: a catch-up was cancelled by an OLDER or diverged ref and its hosts were dropped).
// Pure: `contains(newer, older)` says whether ref `newer` contains ref `older` (git merge-base --is-ancestor older newer):
// true | false | null (unknown). Only `true` ever cancels; false/unknown leave the queued request alone.
import { execFileSync } from 'node:child_process';

const uniq = (a) => [...new Set(a)];
const subset = (a, b) => (a || []).every((h) => (b || []).includes(h));

// existing: queued/running catch-ups of the env whose host set holds all of `want` (coveringCatchUps); d: the finished deploy
// (its ref is the ref of the new catch-up); want: hosts that need a catch-up at d.ref.
// Returns { queue, hosts, held, cancel, kept }:
//  held    - catch-ups that already deploy `want` at d.ref or at a ref that contains it (nothing new is queued)
//  cancel  - queued catch-ups whose ref d.ref contains, and whose hosts the survivor carries (union): never dropped
//  kept    - queued catch-ups at another ref that d.ref does not contain (older or diverged): left alone
//  hosts   - hosts of the new request (want + the hosts of every cancelled one) when queue is true
export function planCatchUps(existing, d, want, contains) {
  const ex = existing || [];
  const held = ex.filter((x) => x.ref === d.ref || contains(x.ref, d.ref) === true);
  const others = ex.filter((x) => !held.includes(x));
  const supers = others.filter((x) => x.state === 'queued' && contains(d.ref, x.ref) === true);
  const kept = others.filter((x) => !supers.includes(x));
  if (held.length) {
    // the survivor is a held one: a superseded request is cancelled only when its hosts are all inside a held host set
    const cancel = supers.filter((x) => held.some((h) => subset(x.hosts, h.hosts)));
    return { queue: false, hosts: [], held, cancel, kept: [...kept, ...supers.filter((x) => !cancel.includes(x))] };
  }
  return { queue: true, hosts: uniq([...(want || []), ...supers.flatMap((x) => x.hosts || [])]), held: [], cancel: supers, kept };
}

// git containment in `dir`; null when it cannot be decided (no repo, unknown ref).
export function gitContains(dir) {
  return (newer, older) => {
    if (!dir || !newer || !older) return null;
    if (newer === older) return true;
    try { execFileSync('git', ['-C', dir, 'merge-base', '--is-ancestor', older, newer], { stdio: 'ignore', timeout: 10000 }); return true; }
    catch (e) { return e.status === 1 ? false : null; }
  };
}

// A queued catch-up at an OLDER ref than a deploy that already ran in its env would roll its hosts back (bug-680c10a6: the
// registry re-armed vpt-mf1 at 3d915d3 at 23:57, a deploy of 8a1d196 synced vpt-mf1 at 00:36, then the re-arm ran at 01:11
// and put the older code back). Returns the newest started deploy of the env whose ref strictly contains d.ref, or null:
// the catch-up is then retargeted to that ref (never just dropped: its hosts may still need the deferred restart).
export function newerDeployedRef(d, deploys, contains) {
  const started = (deploys || []).filter((x) => x.id !== d.id && x.env === d.env && x.ref && x.ref !== d.ref
    && ['running', 'done', 'failed'].includes(x.state) && contains(x.ref, d.ref) === true);
  if (!started.length) return null;
  // the newest: a ref no other candidate contains
  return started.find((x) => !started.some((y) => y.ref !== x.ref && contains(y.ref, x.ref) === true)) || started[0];
}

// The started deploys that touched d's hosts, from the per-host ledger (`vpt-lease deploy last --json` envs[env][host]):
// both the last done one and the last attempt (a failed deploy may still have synced the host's code: bug-680c10a6).
export function ledgerDeploys(d, ledger) {
  const per = (ledger || {})[d.env] || {};
  return (d.hosts || []).flatMap((h) => [per[h], per[h]?.lastAttempt]).filter((e) => e && e.ref)
    .map((e) => ({ id: e.deployId || '?', env: d.env, ref: e.ref, state: e.status === 'failed' ? 'failed' : 'done' }));
}

// The repo the containment checks read. DEPLOY_REPO_DIR was never set on codebox, so every check answered "unknown" and
// neither the supersede nor the stale catch-up check ever ran (bug-680c10a6): fall back to the shared VPT checkout.
// A ref it does not have yet still answers null (unknown), which never cancels anything.
export function deployRepoDir(env = process.env) {
  if (env.DEPLOY_REPO_DIR) return env.DEPLOY_REPO_DIR;
  const dir = join(env.HOME || '', 'virtualpytest');
  return env.HOME && existsSync(join(dir, '.git')) ? dir : '';
}
