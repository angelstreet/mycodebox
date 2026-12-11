// Old Claude Code binaries (scripts/disk-cleanup.js; owner 2026-12-11: "let the daily timer prune the old Claude Code
// binaries"). The installer drops every new version into ~/.local/share/claude/versions/<version> (about 300 MB each) and
// never removes an old one, so the folder grows without bound (1.24 GB for four versions on the codebox).
// A version goes only when all of these say so:
//   - it is not the version the `claude` link points at (the one the shell runs),
//   - it is not one of the newest `keep` versions (a rollback target),
//   - no running process executes it (2026-12-11: two live sessions were running 2.1.336 and 2.1.339; deleting a binary
//     under a running session leaves that session alive but unable to start again, so the plan reads /proc/<pid>/exe),
//   - it is older than `minAgeDays` (a fresh version may still be rolled back to).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const link = (p) => { try { return fs.readlinkSync(p); } catch { return ''; } };

// The versions in the folder: name, path, size, mtime. A symlink is not a version (it is the `current` pointer of another
// layout); it is skipped, but the target it names is still read as the running version.
export function versionFiles(dir) {
  const out = [];
  for (const name of ls(dir)) {
    if (name.startsWith('.')) continue;
    const p = path.join(dir, name);
    let st; try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    out.push({ name, path: p, bytes: st.isDirectory() ? 0 : st.size, mtimeMs: st.mtimeMs, isDir: st.isDirectory() });
  }
  return out;
}

// Version numbers, newest first: "2.1.346" is newer than "2.1.9" (a plain string sort gets that wrong).
export function versionOrder(a, b) {
  const pa = String(a).split('.').map((n) => Number(n) || 0), pb = String(b).split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// The versions a running process executes (/proc/<pid>/exe). A session runs its own binary: the file must stay until that
// process is gone.
export function versionsInUse(dir, { procDir = '/proc' } = {}) {
  const out = new Set(), root = path.resolve(dir);
  for (const pid of ls(procDir).filter((n) => /^\d+$/.test(n))) {
    const target = link(path.join(procDir, pid, 'exe'));
    if (!target) continue;
    const real = target.replace(/\s*\(deleted\)$/, '');
    if (!real.startsWith(root + path.sep)) continue;
    out.add(path.basename(real));
  }
  return out;
}

// The version the shell runs: the `claude` link (~/.local/bin/claude) points at one file in the folder.
export function currentVersion({ dir, linkPath = path.join(os.homedir(), '.local', 'bin', 'claude') } = {}) {
  let real = '';
  try { real = fs.realpathSync(linkPath); } catch { real = ''; }
  if (!real) return null;
  const root = path.resolve(dir);
  if (!real.startsWith(root + path.sep)) return null;
  return path.basename(real);
}

// The plan: one item per version that may go, one skip line per version that stays (with the reason).
// -> { items, skipped }
export function planClaudeVersions({ dir, keep = 2, minAgeDays = 7, now = Date.now(), current, inUse, procDir = '/proc', linkPath } = {}) {
  const items = [], skipped = [];
  const files = versionFiles(dir);
  if (!files.length) return { items, skipped };
  const cur = current === undefined ? currentVersion({ dir, linkPath }) : current;
  const used = inUse instanceof Set ? inUse : versionsInUse(dir, { procDir });
  const newest = [...files].sort((a, b) => versionOrder(b.name, a.name)).slice(0, Math.max(0, keep)).map((f) => f.name);
  for (const f of files) {
    const why = f.name === cur ? 'the version the claude link points at'
      : newest.includes(f.name) ? `one of the newest ${keep} versions`
      : used.has(f.name) ? 'a running process executes it'
      : now - f.mtimeMs < minAgeDays * 864e5 ? `changed less than ${minAgeDays} d ago`
      : null;
    if (why) { skipped.push({ step: 'claude-versions', path: f.path, why }); continue; }
    items.push({ step: 'claude-versions', path: f.path, bytes: f.bytes, name: f.name, why: `older than the ${keep} versions kept` });
  }
  return { items, skipped };
}
