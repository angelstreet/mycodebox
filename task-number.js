// Task numbers (owner 2026-12-03, AGENTS.md "Tasks have numbers"): a task document is docs/tasks/TASK-<number>-<slug>.md and the
// number is unique. Two sessions picking "highest + 1" by hand got the same number (two TASK-285 files reached main within minutes),
// so the lane refuses a branch that ADDS a task file whose number another file already holds on the target, or that adds two
// files with one number. Numbers that are already doubled on main are not the branch's doing and never block it.
// `reserveNumber` (scripts/task-new.js) hands out the next number and writes its stub under a lock, so the duplicate is not made.
export const TASK_DIR = 'docs/tasks';
const FILE_RE = /^docs\/tasks\/TASK-(\d+)-[^/]+\.md$/;
export const taskNumberOf = (p) => { const m = FILE_RE.exec(String(p || '')); return m ? Number(m[1]) : null; };

// added: files the branch adds; targetFiles: every path on the target -> [{ number, files: [...] }] (one per clashing number)
export function duplicateTaskNumbers({ added = [], targetFiles = [] } = {}) {
  const held = new Map();
  for (const f of targetFiles) { const n = taskNumberOf(f); if (n != null) held.set(n, [...(held.get(n) || []), f]); }
  const mine = new Map();
  for (const f of added) {
    const n = taskNumberOf(f);
    if (n == null || held.get(n)?.includes(f)) continue;   // not a task file, or the same file the target already has
    mine.set(n, [...new Set([...(mine.get(n) || []), f])]);
  }
  const out = [];
  for (const [number, files] of mine) {
    const others = [...(held.get(number) || []), ...files.slice(1)];
    if (held.get(number)?.length || files.length > 1) out.push({ number, files, others: [...new Set([...(held.get(number) || []), ...files])] });
  }
  return out.sort((a, b) => a.number - b.number);
}

export const nextTaskNumber = (files = []) => files.reduce((m, f) => Math.max(m, taskNumberOf(f) || 0), 0) + 1;

export function duplicateReason(dups) {
  return `duplicate task number: ${dups.map((d) => `TASK-${d.number} (${d.others.join(', ')})`).join('; ')}; take the next unused number with \`task new <slug>\` (scripts/task-new.js), rename your file and its heading, and request again`;
}

// ---- reservation (task new) ----
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const gitOut = (cwd, args) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
export const slugOk = (s) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(String(s || ''));
const titleOf = (slug) => slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

// Every number already taken as the repo sees it: this tree, origin/main (after a fetch when asked), every worktree's docs/tasks
// (a sibling branch's unmerged file counts), and the numbers already reserved in the state file.
export function takenFiles(repo, { fetch = true } = {}) {
  if (fetch) gitOut(repo, ['fetch', '-q', 'origin', 'main']);
  const out = [];
  const tree = (ref) => gitOut(repo, ['ls-tree', '-r', '--name-only', ref, `${TASK_DIR}/`]).split('\n').filter(Boolean);
  out.push(...tree('origin/main'), ...tree('HEAD'));
  for (const l of gitOut(repo, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (!l.startsWith('worktree ')) continue;
    const d = join(l.slice(9), TASK_DIR);
    try { out.push(...readdirSync(d).map((f) => `${TASK_DIR}/${f}`)); } catch { /* none */ }
  }
  return [...new Set(out)];
}

// Reserve the next number under a lock (mkdir is atomic) and write the stub document; -> { number, file }.
export function reserveNumber({ repo, slug, stateDir, now = () => new Date(), fetch = true }) {
  if (!slugOk(slug)) throw new Error('slug: lowercase words joined by "-" (a-z, 0-9)');
  mkdirSync(stateDir, { recursive: true });
  const lock = join(stateDir, 'task-number.lock');
  const t0 = Date.now();
  for (;;) {
    try { mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (Date.now() - t0 > 15000) { rmSync(lock, { recursive: true, force: true }); continue; }   // a crashed holder: after 15 s the lock is stale
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    const top = gitOut(repo, ['rev-parse', '--git-common-dir']).trim();
    const key = top ? join(repo, top) : repo;
    const file = join(stateDir, 'task-numbers.json');
    let book = {}; try { book = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first reservation */ }
    const mine = book[key] || [];
    const number = Math.max(nextTaskNumber(takenFiles(repo, { fetch })), ...mine.map((m) => m.number + 1));
    const rel = `${TASK_DIR}/TASK-${number}-${slug}.md`;
    mkdirSync(join(repo, TASK_DIR), { recursive: true });
    const day = now().toISOString().slice(0, 10);
    writeFileSync(join(repo, rel), `# TASK-${number} — ${titleOf(slug)}\n\nStatus: reserved ${day} by \`task new\`.\n\n## Goal\n\n## Done when\n\n1. \n`, { flag: 'wx' });
    book[key] = [...mine, { number, slug, at: now().toISOString() }].slice(-200);
    writeFileSync(`${file}.tmp`, JSON.stringify(book, null, 1)); renameSync(`${file}.tmp`, file);
    return { number, file: rel };
  } finally { rmSync(lock, { recursive: true, force: true }); }
}
