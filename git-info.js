// Git facts of a session's folder for the status list (repo / branch / dirty / project). Display data: nothing that deploys,
// merges, closes or deletes may decide on it; those read Git themselves.
import { stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

// Git's own answer that there is nothing to read. Any other error (timeout, spawn failure, a broken read) says nothing about the project.
export const gitSaidNo = (e) => typeof e?.code === 'number' && /not a git repository|ambiguous argument 'HEAD'|no such remote/i.test(e.stderr || '');

const configStamp = (commonDir) => stat(join(commonDir, 'config')).then((s) => `${s.mtimeMs}:${s.size}:${s.ino}`, () => null);

// run(cwd, args) -> trimmed stdout, rejects as execFile does.
export function createGitInfo({ run, stamp = configStamp }) {
  // One origin read per repository (its worktrees share it), reused until the repo's config file changes (git remote set-url).
  const origins = new Map(); // common git dir -> { stamp, url: Promise<string|null> }

  async function originOf(cwd, commonDir) {
    const now = await stamp(commonDir);
    const hit = origins.get(commonDir);
    if (now && hit?.stamp === now) return hit.url;
    const url = run(cwd, ['remote', 'get-url', 'origin']).catch((e) => {
      if (!gitSaidNo(e)) throw e;   // a failed read must not pass for "no remote"
      return null;
    });
    if (now) {
      const entry = { stamp: now, url };
      origins.set(commonDir, entry);
      url.catch(() => { if (origins.get(commonDir) === entry) origins.delete(commonDir); });   // never keep a failure
    }
    return url;
  }

  return async function gitInfoAt(cwd) {
    try {
      const [top, gitDir, commonDir, branch] = (await run(cwd, ['rev-parse', '--path-format=absolute',
        '--show-toplevel', '--git-dir', '--git-common-dir', '--abbrev-ref', 'HEAD'])).split('\n');
      let dirty = false;
      try { dirty = (await run(cwd, ['status', '--porcelain', '-uno'])).length > 0; } catch {}
      // project = GitHub repo name from origin (owner/name), else the main checkout's folder
      let project = null, github = false;
      const url = await originOf(cwd, commonDir);
      if (url) {
        const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/);
        if (m) { project = m[2]; github = true; }
        else project = basename(url.replace(/\.git\/?$/, ''));
      }
      // linked worktree: its git dir lives under the main repo's .git/worktrees/
      const worktree = gitDir && commonDir && gitDir !== commonDir ? basename(top) : null;
      if (!project) project = basename(worktree ? dirname(commonDir) : top);
      return { repo: basename(top), project, github, worktree, branch: branch === 'HEAD' ? null : branch, dirty, failed: false };
    } catch (e) {
      return { repo: null, project: null, github: false, worktree: null, branch: null, dirty: null, failed: !gitSaidNo(e) };
    }
  };
}
