// The project list's scan (GET /api/dirs): repos and their worktrees under $HOME, plus live pane cwds. It runs about once a
// minute while a dashboard is in use, over hundreds of folders, so it starts as few git processes as it can (2026-11-30: 1319
// per scan, 12-14 s of CPU; now 257 and about 2 s): `worktree list` once per repository that has linked worktrees, and one
// rev-parse per listed folder for the branch, the only git fact the list shows.
import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pickableProject } from './new-session.js';

const SKIP_DIRS = new Set(['node_modules', 'snap', 'venv', '.venv', '__pycache__', 'dist', 'build', 'target']);

async function walkRepos(dir, depth, out) {
  let ents;
  try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
  if (ents.some((e) => e.name === '.git')) { out.push(dir); return; }
  if (depth >= 3) return;
  for (const e of ents) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    await walkRepos(join(dir, e.name), depth + 1, out);
  }
}

// The git dir a checkout shares with its sibling worktrees, read from its files: `.git` is that dir, or a file naming the
// checkout's own git dir, whose `commondir` file points at the shared one.
export async function commonGitDir(repo) {
  const dot = join(repo, '.git');
  let own;
  try { own = /^gitdir: (.+)$/m.exec(await readFile(dot, 'utf8'))?.[1]; } catch (e) { return e.code === 'EISDIR' ? dot : null; }
  if (!own) return null;
  own = resolve(repo, own.trim());
  try { return resolve(own, (await readFile(join(own, 'commondir'), 'utf8')).trim()); } catch { return own; }
}

// git: (args) -> stdout, throws when git fails. pool: (items, n, fn).
export async function scanDirs({ home, paneCwds = async () => [], git, pool }) {
  const repos = [];
  // depth counted from $HOME: ~/a (1), ~/a/b (2), ~/a/b/c (3)
  let top = [];
  try { top = await readdir(home, { withFileTypes: true }); } catch {}
  await pool(top.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)), 6, (e) => walkRepos(join(home, e.name), 1, repos));
  const paths = new Set(repos);
  // A repository with no linked worktree has no `worktrees` folder and its list is itself, already found. One that has them
  // is asked once, whichever of its checkouts the walk met first (all of them when its files cannot be read).
  const shared = new Map();
  await pool(repos, 6, async (repo) => {
    const common = await commonGitDir(repo);
    if (!common) shared.set(repo, [repo]);
    else if (existsSync(join(common, 'worktrees'))) shared.set(common, [...(shared.get(common) || []), repo]);
  });
  await pool([...shared.values()], 6, async (checkouts) => {
    for (const repo of checkouts) {
      try {
        for (const l of (await git(['-C', repo, 'worktree', 'list', '--porcelain'])).split('\n')) {
          // Skip Claude's ephemeral agent worktrees; they only show up if a pane is actually in one.
          if (l.startsWith('worktree ') && !l.includes('/.claude/worktrees/')) paths.add(l.slice(9));
        }
        return;
      } catch { /* a broken checkout: ask through the next one */ }
    }
  });
  for (const cwd of await paneCwds()) if (cwd) paths.add(cwd);
  for (const p of [...paths]) if (!pickableProject(p, home)) paths.delete(p);   // no tmp, scratchpad, lane or hidden-folder repos
  const list = [];
  await pool([...paths], 8, async (path) => {
    let mtime = 0;
    for (const f of ['.git/index', '.git/HEAD', '.git', '']) {
      try { mtime = Math.max(mtime, (await stat(join(path, f))).mtimeMs); } catch {}
      if (mtime) break;
    }
    if (!mtime) return;   // vanished
    let branch = null;
    try { const b = (await git(['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'])).trim(); if (b !== 'HEAD') branch = b; } catch { /* not a repo, or no commit yet */ }
    let wt = false;   // a linked worktree has a .git file, a main checkout a .git folder
    try { wt = (await stat(join(path, '.git'))).isFile(); } catch { /* no .git */ }
    // the product's checkout still has its old folder name; the picker says the product (a folder named so is the lane's, hidden)
    const name = basename(path) === 'ghosty-sessions' && !wt ? 'mycodebox' : basename(path);
    list.push({ path, name, branch, mtime, git: existsSync(join(path, '.git')), worktree: wt });
  });
  list.sort((a, b) => b.mtime - a.mtime);
  return list.map(({ path, name, branch, git: isGit, worktree }) => ({ path, name, branch, git: isGit, worktree }));
}
