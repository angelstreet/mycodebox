// /files/<absolute path>: a picture, video, PDF or HTML mockup an agent made, shown in the reader or opened in a tab from any device
// on the tailnet (owner 2026-11-22). The path is in the URL (not a query) so a mockup's relative CSS / JS / images resolve beside it.
// Only media and page types, only under the home folder or this user's Claude scratchpads, never through a dot folder (keys, .env,
// state) except the dashboard's own uploads; and media this user owns under /tmp (agents save screenshots there). HTML and SVG are served sandboxed (opaque origin): a mockup's script cannot call the
// dashboard's API.
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';

export const FILE_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const SANDBOXED = new Set(['.html', '.htm', '.svg']);

// file: a real (symlink-free) absolute path -> null when it may be served, else { status, error }. Under the home folder or this
// user's Claude scratchpads, never through a dot folder (keys, .env, state) except the dashboard's own uploads.
export function placeError(file, { home, uid = process.getuid?.() ?? 0 }) {
  const uploads = join(home, '.ghosty', 'uploads') + sep, scratch = `/tmp/claude-${uid}${sep}`;
  const inHome = file.startsWith(home + sep), inScratch = file.startsWith(scratch);
  if (!inHome && !inScratch) return { status: 403, error: 'outside the home folder and the scratchpads' };
  const rest = file.startsWith(uploads) ? '' : file.slice(inHome ? home.length : scratch.length);
  if (rest.split(sep).some((s) => s.startsWith('.'))) return { status: 403, error: 'hidden folder' };
  return null;
}

// A file this user owns under /tmp, outside every dot folder (agents save what they hand over there)
export const isOwnTmpFile = (file, st, { uid, tmpDir = '/tmp' }) => file.startsWith(`${tmpDir}${sep}`) && st.uid === uid
  && !file.slice(tmpDir.length).split(sep).some((s) => s.startsWith('.'));

// urlPath: the part after /files (decoded or not) -> { file, type, sandbox, size } or { status, error }
export function resolveServedFile(urlPath, { home, uid = process.getuid?.() ?? 0, real = realpathSync, stat = statSync, tmpDir = '/tmp' } = {}) {
  let p; try { p = decodeURIComponent(String(urlPath || '')); } catch { return { status: 400, error: 'bad path' }; }
  if (p.startsWith('/~/')) p = join(home, p.slice(3));
  if (!p.startsWith('/') || p.includes('\0')) return { status: 400, error: 'absolute path only' };
  const ext = extname(p).toLowerCase();
  if (!FILE_TYPES[ext]) return { status: 403, error: 'not a picture, video, PDF or page' };
  let file; try { file = real(resolve(p)); } catch { return { status: 404, error: 'no such file' }; }
  let st; try { st = stat(file); } catch { return { status: 404, error: 'no such file' }; }
  // a picture an agent saved in /tmp (a screenshot folder such as /tmp/vpt-shots) is served when this user owns it (owner 2026-11-26: the reader link was a 403)
  const tmpOwned = isOwnTmpFile(file, st, { uid, tmpDir });
  const bad = tmpOwned ? null : placeError(file, { home, uid }); if (bad) return bad;
  if (!st.isFile()) return { status: 404, error: 'not a file' };
  return { file, type: FILE_TYPES[ext], sandbox: SANDBOXED.has(ext), size: st.size };
}

// A relative path inside an open document -> the file beside that document, or null (then the session's folder is searched).
// /files/ applies the place rules to the answer, as for any absolute path.
export function besideFile(base, rel, { stat = statSync } = {}) {
  if (!base || !isAbsolute(base) || !rel || isAbsolute(rel) || (base + rel).includes('\0') || !FILE_TYPES[extname(rel).toLowerCase()]) return null;
  const file = resolve(base, rel);
  try { return stat(file).isFile() ? file : null; } catch { return null; }
}

// A relative path an agent printed ("out/ep01.mp4" in a terminal, owner 2026-11-23: the phone shows the terminal, where only URLs
// were links) -> the absolute file inside the session's folder, or null. The agent names a path from wherever its shell stood, so
// when <cwd>/<rel> does not exist the folder is searched for a file ending in /<rel>: breadth first, dot folders and node_modules
// skipped, bounded (depth, entries) so a big tree cannot stall the server. The caller redirects to /files/<abs>, whose checks apply.
const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'venv']);
export function findInFolder(cwd, rel, { maxDepth = 6, maxEntries = 20000, readdir = readdirSync, stat = statSync, accept = (r) => !!FILE_TYPES[extname(r).toLowerCase()] } = {}) {
  if (!cwd || !isAbsolute(cwd) || !rel || isAbsolute(rel) || rel.includes('\0')) return null;
  const r = normalize(rel).replace(/^\.\//, '');
  if (r.split(sep).includes('..') || !accept(r)) return null;
  const isFile = (p) => { try { return stat(p).isFile(); } catch { return false; } };
  const direct = join(cwd, r);
  if (isFile(direct)) return direct;
  const tail = sep + r;
  let level = [cwd], seen = 0;
  for (let d = 0; d < maxDepth && level.length; d++) {
    const next = [];
    for (const dir of level) {
      let ents; try { ents = readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (++seen > maxEntries) return null;
        if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
        const sub = join(dir, e.name);
        if (isFile(sub + tail)) return sub + tail;
        next.push(sub);
      }
    }
    level = next;
  }
  return null;
}

// The same search, but the newest match wins and the whole tree is walked (bounded): a file the agent made outside the
// session's folder ("panel-questions-after.png" written in a proof folder beside the repo) is not under the session's
// folder at all (owner 2026-12-03: the blue .png in the terminal could not be clicked). Dot folders and node_modules
// are skipped, so a name is never taken out of a hidden folder.
// A match this fresh is the file the agent just made, so the walk stops there: the home folder is big and the server
// must not block on it (a reader page asking for several pictures at once).
const RECENT_MS = 60 * 60 * 1000;
export function findNewestInTree(root, rel, { maxDepth = 3, maxEntries = 30000, recentMs = RECENT_MS, now = Date.now(), readdir = readdirSync, stat = statSync, accept = (r) => !!FILE_TYPES[extname(r).toLowerCase()] } = {}) {
  if (!root || !isAbsolute(root) || !rel || isAbsolute(rel) || rel.includes('\0')) return null;
  const r = normalize(rel).replace(/^\.\//, '');
  if (r.split(sep).includes('..') || !accept(r)) return null;
  if (r.split(sep).some((s) => s.startsWith('.'))) return null;   // never through a dot folder
  const statOf = (p) => { try { const st = stat(p); return st.isFile() ? st : null; } catch { return null; } };
  const tail = sep + r;
  let best = null, bestMs = -1;
  const keep = (p) => { const st = statOf(p); if (st && st.mtimeMs > bestMs) { best = p; bestMs = st.mtimeMs; } };
  const fresh = () => best && now - bestMs < recentMs;
  keep(join(root, r));                       // the file right in the root
  if (fresh()) return best;
  let level = [root], seen = 0;
  for (let d = 0; d < maxDepth && level.length; d++) {
    const next = [];
    for (const dir of level) {
      let ents; try { ents = readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (++seen > maxEntries) return best;
        if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
        const sub = join(dir, e.name);
        keep(sub + tail);
        next.push(sub);
      }
    }
    level = next;
    if (fresh()) return best;
  }
  return best;
}
