// A session the dashboard starts opens in its own worktree when its folder is the main checkout of a git repository (owner
// 2026-12-03: owner sessions started in the live checkout and the first edit landed there). Same rule and naming as
// scripts/cbsession ("Own worktree before the first prompt"): ~/<repo>-<name> on <type>/<name> from origin/main (else main), the
// checkout's node_modules copied, never linked, else `npm ci`. Any doubt keeps the folder the caller gave: nothing here refuses a start.
import fs from 'node:fs';
import path from 'node:path';

// -> { dir, worktree, branch, created, packages } ; worktree is null when the session keeps the folder it was given
// git: (args, cwd) => Promise<{ stdout }> that rejects on a non-zero exit. exec: (cmd, args, { cwd, timeout }) of the same kind.
export async function sessionWorktree({ dir, name, home, git, exec = null, log = () => {} }) {
  const keep = { dir, worktree: null, branch: null, created: false, packages: 'none' };
  let top;
  try {
    top = (await git(['rev-parse', '--show-toplevel'], dir)).stdout.trim();
    if (!top) return keep;
    const own = (await git(['rev-parse', '--absolute-git-dir'], top)).stdout.trim();
    const common = (await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], top)).stdout.trim();
    if (own !== common) return keep;   // a linked worktree already: the session works in it
  } catch { return keep; }
  try {   // the list of live checkouts that start in place (~/.config/cbsession/no-worktree, one path per line)
    const list = path.join(home, '.config', 'cbsession', 'no-worktree');
    if (fs.existsSync(list) && fs.readFileSync(list, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).includes(fs.realpathSync(top))) return keep;
  } catch { /* unreadable list: the worktree is made */ }
  const branch = `feat/${String(name).toLowerCase().replace(/[.:/\\]/g, '-')}`;
  const worktree = path.join(home, `${path.basename(top)}-${name}`);
  const ok = (args, cwd) => git(args, cwd).then((r) => r.stdout.trim(), () => null);
  let created = false;
  try {
    if (!fs.existsSync(worktree)) {
      const base = (await ok(['rev-parse', '-q', '--verify', 'origin/main'], top)) ? 'origin/main' : 'main';
      const args = (await ok(['rev-parse', '-q', '--verify', `refs/heads/${branch}`], top)) != null ? ['worktree', 'add', worktree, branch] : ['worktree', 'add', worktree, '-b', branch, base];
      await git(args, top);
      created = true;
    }
    if (!(await ok(['rev-parse', '--git-dir'], worktree))) return keep;   // a plain folder of that name: not a worktree
  } catch (e) { log(`not made: ${String(e?.message || e).slice(0, 160)}`); return keep; }
  let packages = 'none';
  if (fs.existsSync(path.join(worktree, 'package-lock.json')) && !fs.existsSync(path.join(worktree, 'node_modules'))) {
    const from = path.join(top, 'node_modules'), to = path.join(worktree, 'node_modules');
    // the checkout's own install is copied (a symlink would let a later `npm ci` empty the checkout's, 2026-11-28); no install to
    // copy and an npm to run: the lockfile installs
    if (fs.existsSync(from)) {
      try { fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }); packages = 'copied'; }
      catch { try { fs.rmSync(to, { recursive: true, force: true }); } catch { /* best effort */ } }
    }
    if (packages === 'none' && exec) {
      await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: worktree, timeout: 180_000 }).then(() => { packages = 'installed'; }, () => {});
    }
  }
  return { dir: worktree + dir.slice(top.length), worktree, branch, created, packages };
}
