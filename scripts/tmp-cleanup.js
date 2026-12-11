// Old temporary files, trash and agent task logs for scripts/disk-cleanup.js (owner 2026-11-30: they filled the coding VM and
// were cleared by hand). Any doubt keeps the entry. A temp entry goes only when it is ours, nothing in it changed for minAgeH,
// no process uses it, no recent or parked conversation names it, and any git repository in it is clean and fully pushed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const link = (f) => { try { return fs.readlinkSync(f); } catch { return ''; } };
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesRe = (dir) => new RegExp(`${reEsc(dir)}/([^/\\s\\0"'\`:;,=<>(){}\\[\\]\\\\|*?]+)`, 'g');
const collect = (text, re, into) => { for (const m of text.matchAll(re)) into.add(m[1].replace(/\.+$/, '')); };

// Top-level names under dir that a process holds (cwd, root, program, open or mapped file, argument, environment), listens on, or mounts.
// Without root only our own processes are readable; entries of other users are never removed anyway.
export function usedNames(dir, { procDir = '/proc' } = {}) {
  const out = new Set(), re = namesRe(dir);
  for (const pid of ls(procDir).filter((n) => /^\d+$/.test(n))) {
    const p = path.join(procDir, pid);
    const text = [link(`${p}/cwd`), link(`${p}/root`), link(`${p}/exe`), ...ls(`${p}/fd`).map((f) => link(`${p}/fd/${f}`)),
      read(`${p}/maps`), read(`${p}/cmdline`), read(`${p}/environ`)].join('\n').replace(/\0/g, '\n');
    collect(text, re, out);
  }
  collect(read(path.join(procDir, 'net', 'unix')), re, out);
  collect(read(path.join(procDir, 'self', 'mountinfo')), re, out);
  return out;
}

// Conversation logs that are recent, or belong to a parked session: a temp file they name may be needed when they continue.
export function transcriptFiles({ home = os.homedir(), state, now = Date.now(), refHours = 72 }) {
  const parked = new Set(ls(state).filter((f) => /^parked.*\.json$/.test(f)).flatMap((f) => read(path.join(state, f)).match(/[0-9a-f]{8}-[0-9a-f-]{27}/g) || []));
  const roots = [...ls(home).filter((n) => /^\.claude(-|$)/.test(n)).map((n) => path.join(home, n, 'projects')), path.join(home, '.codex', 'sessions')];
  const out = [];
  const walk = (d) => {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        let m = 0; try { m = fs.statSync(p).mtimeMs; } catch { continue; }
        if (now - m < refHours * 36e5 || [...parked].some((id) => p.includes(id))) out.push(p);
      }
    }
  };
  roots.forEach(walk);
  return out;
}

export function namedInFiles(dir, files, { chunk = 1 << 22 } = {}) {
  const out = new Set(), re = namesRe(dir), buf = Buffer.alloc(chunk);
  for (const f of files) {
    let fd; try { fd = fs.openSync(f, 'r'); } catch { continue; }
    try {
      let carry = '';
      for (let n; (n = fs.readSync(fd, buf, 0, chunk, null)) > 0;) {
        const text = carry + buf.toString('latin1', 0, n);
        // A name cut at the chunk edge is read whole with the next chunk.
        const cut = n === chunk ? Math.max(0, text.length - 512) : text.length;
        collect(text.slice(0, Math.min(text.length, cut + 256)), re, out);
        carry = text.slice(cut);
      }
    } finally { fs.closeSync(fd); }
  }
  return out;
}

// newest = latest content or metadata change (ctime too: an archive extracted today keeps old modification times)
export function scanTree(top, { uid = process.getuid(), maxEntries = 500_000 } = {}) {
  const r = { newest: 0, bytes: 0, why: null, repos: [] };
  const stack = [top];
  let n = 0;
  while (stack.length) {
    const p = stack.pop();
    let st; try { st = fs.lstatSync(p); } catch { r.why = 'unreadable entry'; return r; }
    if (++n > maxEntries) { r.why = 'too many files to check'; return r; }
    if (st.uid !== uid) { r.why = 'holds files of another user'; return r; }
    if (st.isSocket() || st.isFIFO()) { r.why = 'holds a socket or pipe'; return r; }
    r.newest = Math.max(r.newest, st.mtimeMs, st.ctimeMs);
    if (!st.isDirectory()) { r.bytes += st.size; continue; }
    let names; try { names = fs.readdirSync(p); } catch { r.why = 'unreadable folder'; return r; }
    if (!/\/(node_modules|managed_components)(\/|$)/.test(p.slice(top.length))) {
      if (names.includes('.git')) r.repos.push({ at: p, gitDir: null });
      else if (path.basename(p) !== '.git' && ['HEAD', 'objects', 'refs'].every((x) => names.includes(x))) r.repos.push({ at: p, gitDir: p });
    }
    for (const x of names) stack.push(path.join(p, x));
  }
  return r;
}

// Why a repository must stay (null: nothing in it would be lost). Its config is read first: git must not run commands it names.
export function repoKeeps({ at, gitDir }) {
  const dotGit = path.join(at, '.git');
  let linked = false;
  if (!gitDir) {
    let st; try { st = fs.lstatSync(dotGit); } catch { return 'unreadable git repository'; }
    linked = !st.isDirectory();
  }
  const cfg = gitDir ? read(path.join(gitDir, 'config')) : linked ? '' : read(path.join(dotGit, 'config'));
  if (/\[\s*(filter|include|includeif)\b|fsmonitor|hookspath|sshcommand/i.test(cfg)) return 'git repository with a config that runs commands';
  const git = (...a) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...(gitDir ? ['--git-dir', gitDir] : ['-C', at]), ...a],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000, maxBuffer: 64 << 20 }).trim();
  try {
    if (!gitDir && git('status', '--porcelain')) return 'git repository with unsaved changes';
    // a linked worktree's branches live in its main repository: only its own HEAD can be lost
    const refs = linked ? ['HEAD'] : ['--branches', '--tags'];
    if (!linked && !gitDir) { try { git('rev-parse', '--verify', '-q', 'HEAD'); refs.push('HEAD'); } catch { /* no commit yet */ } }
    if (git('rev-list', '--count', ...refs, '--not', '--remotes') !== '0') return 'git repository with unpushed commits';
    if (!linked && git('for-each-ref', 'refs/stash')) return 'git repository with a stash';
  } catch { return 'git repository that cannot be checked'; }
  return null;
}

export function planTmp({ dir, minAgeH = 48, refHours = 72, keep = [], state, home, now = Date.now(), uid = process.getuid(), used, named }) {
  const items = [], skipped = [];
  const root = path.resolve(dir);
  used ||= usedNames(root);
  named ||= namedInFiles(root, transcriptFiles({ home, state, now, refHours }));
  const old = (t) => now - t >= minAgeH * 36e5;
  for (const name of ls(root)) {
    const p = path.join(root, name);
    if (name.startsWith('.') || keep.some((k) => name.startsWith(k))) continue;
    let st; try { st = fs.lstatSync(p); } catch { continue; }
    if (st.uid !== uid || !(st.isFile() || st.isDirectory())) continue;
    if (!old(st.mtimeMs)) continue;   // the common young entry: no tree walk
    const t = scanTree(p, { uid });
    const why = t.why || (!old(t.newest) && 'changed recently') || (used.has(name) && 'used by a process') || (named.has(name) && 'named in a recent or parked conversation')
      || t.repos.map(repoKeeps).find(Boolean);
    if (why) skipped.push({ step: 'tmp', path: p, why });
    else items.push({ step: 'tmp', path: p, bytes: t.bytes, newest: t.newest, why: `unused, unchanged > ${minAgeH} h` });
  }
  return { items, skipped };
}

// Checked again right before the delete.
export function stillUnused(item, used) {
  if (used.has(path.basename(item.path))) return 'used by a process';
  const t = scanTree(item.path);
  return t.why || (t.newest > item.newest ? 'changed since the plan' : null);
}

// Trash entries (freedesktop layout) deleted more than maxAgeDays ago. An entry without a readable date stays.
export function planTrash({ dir, maxAgeDays = 14, now = Date.now(), used = new Set() }) {
  const items = [];
  for (const f of ls(path.join(dir, 'info'))) {
    if (!f.endsWith('.trashinfo')) continue;
    const info = path.join(dir, 'info', f), name = f.slice(0, -'.trashinfo'.length);
    if (['', '.', '..'].includes(name)) continue;   // would name the trash itself
    const at = Date.parse(/^DeletionDate=(.+)$/m.exec(read(info))?.[1] || '');
    if (!Number.isFinite(at) || now - at < maxAgeDays * 864e5 || used.has(name)) continue;
    const p = path.join(dir, 'files', name);
    let st; try { st = fs.lstatSync(p); } catch { continue; }
    items.push({ step: 'trash', path: p, info, bytes: st.isDirectory() ? scanTree(p).bytes : st.size, why: `in the trash > ${maxAgeDays} d` });
  }
  return { items, skipped: [] };
}

// The newest file time in a tree (mtime only: a metadata change does not make the content new).
function newestMtime(top, { maxEntries = 500_000 } = {}) {
  let newest = 0, n = 0;
  const stack = [top];
  while (stack.length) {
    const p = stack.pop();
    let st; try { st = fs.lstatSync(p); } catch { continue; }
    if (++n > maxEntries) break;
    newest = Math.max(newest, st.mtimeMs);
    if (st.isDirectory()) for (const x of ls(p)) stack.push(path.join(p, x));
  }
  return newest;
}

// Finished agent session transcripts (owner 2026-12-11: "let the daily timer prune the MiniMax history"). The MiniMax
// runtime keeps every session's messages in <dir>/YYYY/MM/DD/<session-id>/: a day folder older than maxAgeDays goes whole.
// A day that changed recently stays (the runtime writes into it), and the caller keeps the parked sessions (their folder is
// named in the parked files).
export function planSessionLogs({ dir, maxAgeDays = 14, now = Date.now(), uid = process.getuid() } = {}) {
  const items = [], skipped = [];
  const root = path.resolve(dir);
  for (const year of ls(root)) {
    if (!/^\d{4}$/.test(year)) continue;
    const yp = path.join(root, year);
    for (const month of ls(yp)) {
      if (!/^\d{2}$/.test(month)) continue;
      const mp = path.join(yp, month);
      for (const day of ls(mp)) {
        if (!/^\d{2}$/.test(day)) continue;
        const dp = path.join(mp, day);
        let st; try { st = fs.lstatSync(dp); } catch { continue; }
        if (!st.isDirectory()) continue;
        const t = scanTree(dp, { uid });
        if (t.why) { skipped.push({ step: 'sessionlogs', path: dp, why: t.why }); continue; }
        if (now - newestMtime(dp) < maxAgeDays * 864e5) continue;   // the runtime still writes into it
        items.push({ step: 'sessionlogs', path: dp, bytes: t.bytes, why: `session transcripts idle > ${maxAgeDays} d` });
      }
    }
  }
  return { items, skipped };
}

// Per-task log folders an agent CLI never removes (MiniMax: about 100,000 a month). One item for all of them.
export function planTaskLogs({ dir, prefix = 'bg_', maxAgeDays = 30, now = Date.now(), used = new Set() }) {
  const paths = [];
  let bytes = 0;
  for (const name of ls(dir)) {
    if (!name.startsWith(prefix) || used.has(name)) continue;
    const p = path.join(dir, name);
    let st; try { st = fs.lstatSync(p); } catch { continue; }
    if (!st.isDirectory() || now - st.mtimeMs < maxAgeDays * 864e5) continue;
    const t = scanTree(p);
    if (t.why) continue;
    // modification times only: these folders are ordered by when the task wrote, and ctime moves on any permission change
    const files = ls(p).map((x) => { try { return fs.lstatSync(path.join(p, x)).mtimeMs; } catch { return now; } });
    if (files.some((m) => now - m < maxAgeDays * 864e5)) continue;
    paths.push(p); bytes += t.bytes;
  }
  return { items: paths.length ? [{ step: 'tasklogs', path: path.resolve(dir), paths, bytes, why: `${paths.length} task folders idle > ${maxAgeDays} d` }] : [], skipped: [] };
}
