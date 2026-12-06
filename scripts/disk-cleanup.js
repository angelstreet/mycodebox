#!/usr/bin/env node
// Daily disk cleanup (owner task 2026-11-11; the disk froze the host on 10-18, 10-20, 11-01 and 11-07).
//   node scripts/disk-cleanup.js [--dry-run] [--no-fetch] [--policy FILE] [--help]
// --help prints usage and exits; an unknown argument is refused (exit 2). Neither ever starts a cleanup.
// DRY RUN unless $GHOSTY_STATE_DIR/disk-cleanup.json says {"live": true} (the owner's switch); --dry-run always wins.
// Reuses scripts/worktree-prune.js (plan + apply, no --force) and the lane's merge-worktree layout. Steps:
//   a) worktrees merged to origin/main, clean, unused, idle > 24 h: git worktree remove + git branch -d
//   b) node_modules / .vite / .playwright of worktrees idle > 3 days (gitignored dirs only; `npm ci` brings them back)
//   c) own logs over a size cap: keep the tail
//   d) lane merge worktrees (<state>/integration/wt/<id>) of finished requests, idle > 24 h
//   e) UI reviewer exports (<state>/integration/ui-review/reviewer/<id>) a killed review left behind, idle > 24 h
//   f) our own /tmp entries unchanged > tmp.minAgeH that no process or recent / parked conversation uses and that hold no unsaved git work
//   g) trash entries older than trash.maxAgeDays; h) agent task log folders idle > maxAgeDays (taskLogs)
//   i) ESP-IDF installer archives whose extracted copy is already in the tools directory
// Never touched: the policy's `never` paths (live checkouts, vpt-private, vpt-backups ...), the paths named in the parked-worktree
// review file, a worktree holding non-cache ignored files (.env, keystores) or unpushed commits, state files other than the listed logs.
// A parked session's own worktree is not a veto: when it qualifies like any other (clean, merged, idle, unused) it goes, and the
// parked session is closed with it (the conversation file stays).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRequests } from '../integration-log.js';
import { SAFE_IGNORED_FILE } from '../worktree-cleanup.js';
import { usedNames, planTmp, stillUnused, planTrash, planTaskLogs } from './tmp-cleanup.js';
import { plan, apply, writePlan, listWorktrees, inUse, usedCwds, liveRefs, lastChangeMs, fetchOrigin } from './worktree-prune.js';
import { maybeStartDiskAgent, quotaPctOf } from './disk-agent.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GB = (b) => `${(b / 2 ** 30).toFixed(2)}G`, MB = (b) => `${(b / 2 ** 20).toFixed(0)}M`;
const SAFE_IGNORED = /(^|\/)(node_modules|\.cache|\.vite|\.playwright|coverage|dist|build|__pycache__|\.pytest_cache|\.ruff_cache|\.mypy_cache|\.turbo|\.next)(\/|$)/;
const stateDir = () => process.env.GHOSTY_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'ghosty');
const expand = (p) => path.resolve(String(p).replace(/^~(?=\/|$)/, os.homedir()));
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const within = (child, parent) => child === parent || child.startsWith(parent + path.sep);
const git = (cwd, ...a) => { try { return execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }).trim(); } catch { return null; } };
const du = (p) => { try { return Number(execFileSync('du', ['-sb', p], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\t')[0]); } catch { return 0; } };

// Delete the rows older than the policy age in the named tables. This is the retention step's apply path: it only runs
// when the policy says apply:true (the owner has to say yes), and never on the live database until then.
// -> { deleted, tables: [{ table, deleted }] } | { skipped } | { error }
export async function sqliteDeleteOlder(file, { tables = [], minAgeDays = 30, now = Date.now() } = {}) {
  const cut = now - minAgeDays * 864e5;
  const r = await withDb(file, (db) => {
    const out = [];
    db.exec('BEGIN');
    try {
      for (const t of tables) {
        const col = t.timeColumn || 'created_at_ms';
        try {
          const res = db.prepare(`DELETE FROM "${t.table}" WHERE "${col}" < ?`).run(cut);
          out.push({ table: t.table, deleted: Number(res?.changes || 0) });
        } catch (e) { out.push({ table: t.table, error: String(e.message).split('\n')[0] }); }
      }
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* nothing to roll back */ } throw e; }
    return { tables: out };
  });
  if (r.skipped || r.error) return r;
  return { deleted: r.tables.reduce((n, t) => n + (t.deleted || 0), 0), tables: r.tables };
}

// The policy's sqlite entries -> the items the plan holds. The checkpoint item frees the write-ahead log; the retention
// item is a dry run unless the policy allows the delete.
export async function planSqlite(policy, { now = Date.now() } = {}) {
  const items = [], skipped = [];
  for (const s of policy.sqlite || []) {
    const file = expand(s.file);
    if (!fs.existsSync(file)) { skipped.push({ step: 'sqlite', path: file, why: 'no such file' }); continue; }
    const wal = fileBytes(walPath(file));
    if (s.checkpoint && wal > 0) items.push({ step: 'sqlite', path: file, bytes: wal, why: `write-ahead log ${MB(wal)} not checkpointed` });
    const ret = s.retention;
    if (ret?.tables?.length) {
      const age = ret.minAgeDays ?? 30;
      const est = await sqliteRetention(file, { tables: ret.tables, minAgeDays: age, now });
      if (est.skipped) skipped.push({ step: 'sqlite-retention', path: file, why: est.skipped });
      else if (est.error) skipped.push({ step: 'sqlite-retention', path: file, why: est.error });
      else if (est.rows > 0) {
        items.push({ step: 'sqlite-retention', path: file, bytes: est.bytes, rows: est.rows, dryRun: ret.apply !== true,
          why: `${est.rows} rows older than ${age} d in ${est.tables.map((t) => t.table).join(', ')}${ret.apply === true ? '' : ' (dry run: not deleted, the owner has not said yes)'}` });
      }
    }
  }
  return { items, skipped };
}

export function loadPolicy(file = path.join(HERE, 'disk-cleanup-policy.json')) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

// The MiniMax Code runtime's own SQLite state (TASK-287, owner + manager 2026-12-03). Two steps, both in the policy:
//   - checkpoint: PRAGMA wal_checkpoint(TRUNCATE) moves the write-ahead log into the database and empties it. It deletes
//     nothing, and SQLite answers BUSY instead of waiting forever when a reader holds the log.
//   - retention: rows older than N days in the named tables (the runtime keeps every transcript twice: the session file
//     and the row). DELETED only when the policy says apply:true; until the owner says yes, the step counts the rows and
//     reports what it would reclaim, and deletes nothing.
export const SQLITE_STEPS = ['sqlite', 'sqlite-retention'];
const WAL_SUFFIX = '-wal';

const walPath = (file) => `${file}${WAL_SUFFIX}`;
const fileBytes = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };

// Open the database, run one statement, close. node:sqlite needs Node 22.5+; an older runtime reports the step as skipped.
async function withDb(file, fn) {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch (e) { return { skipped: `node:sqlite unavailable (${e.message})` }; }
  let db;
  try { db = new DatabaseSync(file); } catch (e) { return { error: `cannot open ${file}: ${e.message}` }; }
  try { return await fn(db); } finally { try { db.close(); } catch { /* already closed */ } }
}

// Move the write-ahead log into the database and empty it. Nothing is deleted.
// -> { ok, before, after, reclaimed, busy? }
export async function sqliteCheckpoint(file, { timeoutMs = 5000 } = {}) {
  const before = fileBytes(walPath(file));
  const r = await withDb(file, (db) => {
    db.exec(`PRAGMA busy_timeout = ${timeoutMs}`);
    const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    return { row: row ? Object.values(row) : null };
  });
  if (r.skipped || r.error) return { ...r, before, after: fileBytes(walPath(file)) };
  const after = fileBytes(walPath(file));
  const busy = Array.isArray(r.row) && Number(r.row[0]) === 1;   // 1 = busy: a reader held the log, nothing was moved
  return { ok: !busy, before, after, reclaimed: Math.max(0, before - after), busy, row: r.row };
}

// How much the named tables would give back if their rows older than minAgeDays were deleted. Nothing is deleted here.
// -> { rows, bytes, tables: [{ table, rows, bytes }] } | { skipped } | { error }
export async function sqliteRetention(file, { tables = [], minAgeDays = 30, now = Date.now() } = {}) {
  if (!tables.length) return { rows: 0, bytes: 0, tables: [] };
  const cut = now - minAgeDays * 864e5;
  const r = await withDb(file, (db) => {
    const out = [];
    for (const t of tables) {
      const col = t.timeColumn || 'created_at_ms';
      const bytesExpr = (t.bytes || []).map((c) => `COALESCE(LENGTH("${c}"),0)`).join(' + ') || '0';
      try {
        const row = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${bytesExpr}),0) AS b FROM "${t.table}" WHERE "${col}" < ?`).get(cut);
        out.push({ table: t.table, rows: Number(row?.n || 0), bytes: Number(row?.b || 0) });
      } catch (e) { out.push({ table: t.table, error: String(e.message).split('\n')[0] }); }
    }
    return { tables: out };
  });
  if (r.skipped || r.error) return r;
  const rows = r.tables.reduce((n, t) => n + (t.rows || 0), 0);
  const bytes = r.tables.reduce((n, t) => n + (t.bytes || 0), 0);
  return { rows, bytes, tables: r.tables };
}

// The owner's switch. Anything but an explicit true is a dry run.
export function isLive(state = stateDir()) {
  try { return JSON.parse(fs.readFileSync(path.join(state, 'disk-cleanup.json'), 'utf8')).live === true; } catch { return false; }
}

const PARKED_SESSIONS = 'parked-sessions.json';

// The paths each parked file names (a text scan). Kept per file: the review list is the owner's and never gives way,
// while the parked sessions' records name their own worktree, which the cleanup may remove (and close the session).
export function parkedPathsByFile(policy, state = stateDir()) {
  const out = new Map();
  for (const f of policy.parkedFiles || []) {
    let t = ''; try { t = fs.readFileSync(path.join(state, f), 'utf8'); } catch { continue; }
    const set = new Set();
    for (const m of t.matchAll(/(\/[\w.@-]+\/[\w.@-]+\/[\w./@-]+)/g)) set.add(m[1].replace(/[.,/]+$/, ''));
    out.set(f, set);
  }
  return out;
}

// Absolute paths named in the parked-worktree review files: never touched.
export function parkedPaths(policy, state = stateDir()) {
  const out = new Set();
  for (const s of parkedPathsByFile(policy, state).values()) for (const p of s) out.add(p);
  return out;
}

// The parked sessions' own worktrees, parsed from the records (not a text scan): worktree -> the session names on it.
export function parkedSessionWorktrees(state = stateDir()) {
  const out = new Map();
  let j = null;
  try { j = JSON.parse(fs.readFileSync(path.join(state, PARKED_SESSIONS), 'utf8')); } catch { return out; }
  for (const [name, rec] of Object.entries(j?.parked || {})) {
    const cwd = typeof rec?.cwd === 'string' ? rec.cwd.trim() : '';
    if (!cwd) continue;
    const k = path.resolve(cwd);
    out.set(k, [...(out.get(k) || []), name]);
  }
  return out;
}

// `allow` (on the guard, not on the factory) names the paths the caller vouches for: a parked session's own worktree is
// not a veto on its removal (the session is closed once the worktree is gone), but the review list and the never list still
// protect it.
export function protector(policy, state = stateDir()) {
  const never = (policy.never || []).map((p) => real(expand(p)));
  const byFile = parkedPathsByFile(policy, state);
  return (p, { allow = [] } = {}) => {
    const r = real(p);
    if (never.some((n) => r === n)) return 'protected: live checkout or owner data';
    if (never.some((n) => within(n, r) && n !== r)) return 'protected: contains an owner-only path';
    if (never.some((n) => within(r, n) && !/^(~|\/home\/[^/]+)$/.test(n) && fs.existsSync(path.join(n, '.git')) === false)) return 'protected: inside an owner-only path';
    const allowed = new Set(allow.map((x) => real(x)));
    const parked = [];
    for (const [file, paths] of byFile) {
      for (const q of paths) {
        const rq = real(q);
        if (allowed.has(rq) && file === PARKED_SESSIONS) continue;
        parked.push(rq);
      }
    }
    if (parked.some((q) => r === q || within(r, q) || within(q, r))) return 'protected: named in the parked-worktrees review';
    return null;
  };
}

// Why a worktree is busy right now (null = free): pane/process cwd, open request, lease, live session.
export function busy(wt, { cwds, refs }) {
  const name = path.basename(wt.path);
  const c = inUse(wt.path, cwds); if (c) return `in use: cwd ${c}`;
  if (refs.worktrees.has(wt.path) || (wt.branch && refs.branches.has(wt.branch))) return 'named by an open integration request';
  if (wt.branch && refs.leaseText.includes(`"${wt.branch}"`)) return 'named in the lease registry';
  const s = [...refs.sessions].find((x) => x.length > 2 && (name === x || name.endsWith(`-${x}`) || wt.branch === x));
  return s ? `live session ${s}` : null;
}

// Ignored entries that are not regenerable caches (.env, keystores, notes): git worktree remove would delete them silently.
export function precious(wtPath) {
  const out = git(wtPath, 'status', '--porcelain', '--ignored', '--untracked-files=all');
  if (out == null) return '<git status failed>';
  return out.split('\n').find((l) => l.startsWith('!! ') && !SAFE_IGNORED.test(l.slice(3)) && !SAFE_IGNORED_FILE.test(l.slice(3))) ?.slice(3) || null;
}

// Close a parked session: its worktree is gone, so the record that lets Resume find the conversation goes with it (the
// conversation file stays). The dashboard owns that file and closes the session itself when it answers; when it does not
// answer, the record is dropped here, in the same shape the dashboard writes.
export async function closeParkedSession(name, { state = stateDir(), url = process.env.GHOSTY_URL || 'http://127.0.0.1:7777', fetchImpl = fetch } = {}) {
  const file = path.join(state, PARKED_SESSIONS);
  try {
    const r = await fetchImpl(`${url}/api/sessions/${encodeURIComponent(name)}/forget-parked`, { method: 'POST', signal: AbortSignal.timeout(5000) });
    if (r.status === 404) return { closed: false, why: 'the session is not parked any more' };
    if (!r.ok) return { closed: false, why: `the dashboard refused (${r.status})` };
    return { closed: true, how: 'dashboard' };
  } catch {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const parked = j?.parked;
      if (!parked || !Object.hasOwn(parked, name)) return { closed: false, why: 'the session is not parked any more' };
      delete parked[name];
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`);
      fs.renameSync(tmp, file);
      return { closed: true, how: 'file' };
    } catch (e) { return { closed: false, why: String(e?.message || e).split('\n')[0] }; }
  }
}

// The ESP-IDF installer downloads its toolchain archives into ~/.espressif/dist and leaves them there: the archive is the
// by-product of the extraction, the toolchain itself lives under ~/.espressif/tools/<family>/<version>. The archive name
// carries the tool name and the build date, the tools directory the family and the version: both have to match.
const ESP_ARCHIVE_EXT = ['.tar.gz', '.tar.xz', '.tar.bz2', '.tar.zst', '.tgz', '.txz', '.tar', '.zip'];
const ESP_NOISE = new Set(['esp', 'elf', 'gnu', 'linux', 'amd64', 'x86_64', 'x86', 'arm', 'none', 'toolchain', 'tools', 'dist', 'bin']);
const espTokens = (s) => [...new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && !ESP_NOISE.has(t) && !/^\d+$/.test(t)))];
const espDates = (s) => [...s.matchAll(/\d{8}/g)].map((m) => m[0]);

// The extracted copy of an archive (null when there is none): a version directory of the tool's family that carries the
// build date of the archive and holds something.
export function espArchiveCopy(base, toolsDir) {
  const dates = [...new Set(espDates(base))];
  if (dates.length !== 1) return { extracted: false, why: 'no build date in the archive name' };
  const want = espTokens(base);
  if (!want.length) return { extracted: false, why: 'no tool name in the archive name' };
  let families = [];
  try { families = fs.readdirSync(toolsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return { extracted: false, why: 'no tools directory' }; }
  for (const family of families) {
    if (!espTokens(family).some((t) => want.includes(t))) continue;
    let versions = [];
    try { versions = fs.readdirSync(path.join(toolsDir, family), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { continue; }
    for (const v of versions) {
      if (!espDates(v).includes(dates[0])) continue;
      const dir = path.join(toolsDir, family, v);
      let n = 0; try { n = fs.readdirSync(dir).length; } catch { n = 0; }
      if (!n) continue;
      return { extracted: true, dir };
    }
  }
  return { extracted: false, why: 'no extracted copy in the tools directory' };
}

function findCaches(root, names, maxDepth, links) {
  const hits = [];
  (function walk(dir, d) {
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (links && e.isSymbolicLink() && names.includes(e.name)) links.push(path.join(dir, e.name));
      if (!e.isDirectory() || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (names.includes(e.name)) { hits.push(p); continue; }   // never descend into a cache
      if (d < maxDepth) walk(p, d + 1);
    }
  })(root, 1);
  return hits;
}

// Caches another checkout reaches through a symlink (<worktree>/node_modules -> elsewhere): deleting the target breaks the user of the link.
function linkTargets(repos, names, maxDepth) {
  const links = [];
  for (const repo of repos) for (const wt of listWorktrees(repo)) findCaches(wt.path, names, maxDepth, links);
  return links.flatMap((link) => { try { return [{ link, target: fs.realpathSync(link) }]; } catch { return []; } });   // dangling: nothing to protect
}

export async function planCleanup({ policy = loadPolicy(), state = stateDir(), now = Date.now(), noFetch = false, cwds, refs, url, minAgeH, worktreesOnly = false, home } = {}) {
  const repos = (policy.repos || []).map(expand).filter((r) => fs.existsSync(path.join(r, '.git')));
  const fetchFailed = noFetch ? [] : fetchOrigin(repos);
  cwds ||= usedCwds(); refs ||= await liveRefs({ state, url });
  const prot = protector(policy, state);
  const items = [];   // { step, path, bytes, action, why }
  const skipped = [];
  // a) merged worktrees
  const p = await plan(repos, { cwds, refs, state, now, minAgeH: minAgeH ?? policy.worktrees?.minAgeH ?? 24 });
  const planned = [];
  const parkedOf = new Map();   // worktree -> the parked sessions on it (closed when the worktree goes)
  const parkedSessions = parkedSessionWorktrees(state);
  for (const i of p.items) {
    if (i.verdict !== 'remove') continue;
    const sessions = parkedSessions.get(path.resolve(i.path)) || [];
    if (sessions.length) parkedOf.set(path.resolve(i.path), sessions);
    // A parked session's own worktree is not a veto: it qualifies like any other (clean, merged, idle, unused), and the
    // session is closed once the worktree is gone. The review list and the never list still protect it.
    const why = prot(i.path, { allow: sessions.length ? [i.path] : [] }) || (!i.missing && precious(i.path) && `ignored non-cache file: ${precious(i.path)}`);
    if (why) { skipped.push({ step: 'worktree', path: i.path, why }); continue; }
    planned.push(i);
    items.push({ step: 'worktree', path: i.path, branch: i.branch, bytes: i.bytes, why: sessions.length ? `${i.why}; parked session ${sessions.join(', ')} closed with it` : i.why });
  }
  if (worktreesOnly) return { items, skipped, repos, fetchFailed, planned, parkedOf, sessionsOk: p.sessionsOk, cwds, refs };
  // b) caches of idle worktrees (also of worktrees that stay: only the regenerable dirs go)
  const removing = new Set(planned.map((i) => i.path));
  const idleMs = (policy.caches?.idleDays ?? 3) * 864e5;
  const linked = linkTargets(repos, policy.caches?.names || [], policy.caches?.maxDepth ?? 3);
  for (const repo of repos) {
    for (const wt of listWorktrees(repo)) {
      if (removing.has(wt.path) || path.resolve(wt.path) === path.resolve(repo) || !fs.existsSync(wt.path)) continue;
      if (prot(wt.path) || busy(wt, { cwds, refs })) continue;
      const found = findCaches(wt.path, policy.caches?.names || [], policy.caches?.maxDepth ?? 3);
      if (!found.length) continue;
      if (now - lastChangeMs(wt.path) < idleMs) continue;
      for (const c of found) {
        const user = linked.find((l) => within(l.target, real(c)));
        if (user) { skipped.push({ step: 'cache', path: c, why: `symlink target of ${user.link}` }); continue; }
        if (git(wt.path, 'check-ignore', '-q', c) === null || git(wt.path, 'ls-files', '--', c)) { skipped.push({ step: 'cache', path: c, why: 'tracked or not gitignored' }); continue; }
        items.push({ step: 'cache', path: c, bytes: du(c), why: `worktree idle > ${policy.caches?.idleDays ?? 3} d` });
      }
    }
  }
  // c) logs over the cap
  for (const l of policy.logs || []) {
    const f = path.join(state, l.file);
    if (path.dirname(path.resolve(f)) !== path.resolve(state)) continue;   // a policy entry can only name a file directly in the state dir
    let st; try { st = fs.statSync(f); } catch { continue; }
    if (st.size > l.maxMB * 2 ** 20) items.push({ step: 'log', path: f, bytes: Math.max(0, st.size - l.keepMB * 2 ** 20), keepBytes: Math.floor(l.keepMB * 2 ** 20), why: `${MB(st.size)} > ${l.maxMB}M cap` });
  }
  // d) lane merge worktrees of finished requests
  const wtDir = path.join(state, 'integration', 'wt');
  let ids = []; try { ids = fs.readdirSync(wtDir); } catch { /* none */ }
  const last = new Map();
  try { for (const [id, j] of readRequests(fs.readFileSync(path.join(state, 'integration', 'requests.jsonl'), 'utf8').split('\n'))) last.set(id, j); } catch { /* none */ }
  for (const id of ids) {
    // the lane names its trees <id>-q / -a / -l / -live / -base too (2026-12-06: 21 of them, 5.2 GB, all finished, were skipped as "unknown")
    const d = path.join(wtDir, id), st = (last.get(id) || last.get(id.replace(/-(q|a|l|live|base)$/, '')))?.state;
    if (!['deployed', 'merged', 'failed', 'returned', 'returned_after_deploy', 'cancelled', 'done', 'rejected'].includes(st)) { skipped.push({ step: 'lane', path: d, why: `request state ${st || 'unknown'}` }); continue; }
    if (inUse(d, cwds)) { skipped.push({ step: 'lane', path: d, why: 'in use' }); continue; }
    let age = 0; try { age = (now - fs.statSync(d).mtimeMs) / 36e5; } catch { continue; }
    if (age < (policy.laneWorktrees?.minAgeH ?? 24)) { skipped.push({ step: 'lane', path: d, why: `changed ${age.toFixed(1)} h ago` }); continue; }
    items.push({ step: 'lane', path: d, bytes: du(d), why: `request ${st}, idle ${age.toFixed(0)} h` });
  }
  // e) reviewer exports: ui-review-lane.js removes its own when a review ends; a restart that kills one leaves ~170M (git archive, rebuilt on demand)
  const revDir = path.join(state, 'integration', 'ui-review', 'reviewer');
  let exports_ = []; try { exports_ = fs.readdirSync(revDir); } catch { /* none */ }
  for (const id of exports_) {
    const d = path.join(revDir, id);
    if (inUse(d, cwds)) { skipped.push({ step: 'review', path: d, why: 'in use' }); continue; }
    let age = 0; try { age = (now - fs.statSync(d).mtimeMs) / 36e5; } catch { continue; }
    if (age < (policy.reviewExports?.minAgeH ?? 24)) { skipped.push({ step: 'review', path: d, why: `changed ${age.toFixed(1)} h ago` }); continue; }
    items.push({ step: 'review', path: d, bytes: du(d), why: `left-over reviewer export, idle ${age.toFixed(0)} h` });
  }
  // i) ESP-IDF installer archives: the by-product of the extraction (the toolchain itself is under the tools directory)
  if (policy.espArchives) {
    const cfg = policy.espArchives;
    const dist = expand(cfg.dist), tools = expand(cfg.tools);
    let names = []; try { names = fs.readdirSync(dist); } catch { names = []; }
    for (const name of names) {
      const file = path.join(dist, name);
      let st; try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile()) continue;
      const ext = ESP_ARCHIVE_EXT.find((e) => name.toLowerCase().endsWith(e));
      if (!ext) continue;
      const copy = espArchiveCopy(name.slice(0, -ext.length), tools);
      if (!copy.extracted) { skipped.push({ step: 'espdist', path: file, why: copy.why }); continue; }
      const ageH = (now - st.mtimeMs) / 36e5;
      if (ageH < (cfg.minAgeH ?? 24)) { skipped.push({ step: 'espdist', path: file, why: `downloaded ${ageH.toFixed(1)} h ago (< ${cfg.minAgeH ?? 24} h)` }); continue; }
      const why = prot(file);
      if (why) { skipped.push({ step: 'espdist', path: file, why }); continue; }
      items.push({ step: 'espdist', path: file, bytes: st.size, why: `extracted copy: ${copy.dir}` });
    }
  }
  // f-h) temporary files, trash, task logs (only what the policy names)
  const add = (r) => { items.push(...r.items); skipped.push(...r.skipped); };
  if (policy.tmp) add(planTmp({ ...policy.tmp, dir: expand(policy.tmp.dir), state, home, now }));
  if (policy.trash) { const dir = expand(policy.trash.dir); add(planTrash({ ...policy.trash, dir, now, used: usedNames(path.join(dir, 'files')) })); }
  for (const t of policy.taskLogs || []) { const dir = expand(t.dir); add(planTaskLogs({ ...t, dir, now, used: usedNames(dir) })); }
  if (policy.sqlite) add(await planSqlite(policy, { now }));
  return { items, skipped, repos, fetchFailed, planned, parkedOf, sessionsOk: p.sessionsOk, cwds, refs };
}

// Keep the last keepBytes of a log, cut at a line boundary; atomic rename (appenders open per write).
export function truncateLog(file, keepBytes) {
  keepBytes = Math.floor(keepBytes);
  const size = fs.statSync(file).size; if (size <= keepBytes) return 0;
  const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(keepBytes);
  fs.readSync(fd, buf, 0, keepBytes, size - keepBytes); fs.closeSync(fd);
  const nl = buf.indexOf(10), tail = nl >= 0 ? buf.subarray(nl + 1) : buf;
  const tmp = `${file}.trim-${process.pid}`;
  fs.writeFileSync(tmp, tail, { mode: fs.statSync(file).mode & 0o777 }); fs.renameSync(tmp, file);
  return size - tail.length;
}

export async function runCleanup({ live = false, ...opts } = {}) {
  const state = opts.state || stateDir();
  const P = await planCleanup({ ...opts, state });
  const res = { live, freed: 0, done: [], refused: [], parkedClosed: [] };
  const logFile = path.join(state, 'disk-cleanup.jsonl');
  const log = (e) => { try { fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...e })}\n`); } catch { /* best effort */ } };
  if (live) {
    // a) through the reviewed-plan path of worktree-prune: it re-checks every item and never forces
    const wts = P.items.filter((i) => i.step === 'worktree');
    if (wts.length) {
      const sub = { items: P.planned, sessionsOk: P.sessionsOk };
      const file = path.join(state, 'worktree-prune', `plan-cleanup-${Date.now()}.json`);
      const sha = writePlan(P.repos, sub, file);
      try {
        const r = await apply(file, sha, { state, cwds: P.cwds, refs: P.refs, minAgeH: opts.minAgeH ?? opts.policy?.worktrees?.minAgeH ?? loadPolicy().worktrees?.minAgeH ?? 24 });
        for (const x of r.removed) {
          res.done.push({ step: 'worktree', path: x });
          // The parked session on that worktree is closed with it: its folder is gone, so the record that lets Resume
          // find the conversation goes too. Only a worktree that really went closes a session.
          for (const name of P.parkedOf?.get(path.resolve(x)) || []) {
            const c = await closeParkedSession(name, { state, url: opts.url, fetchImpl: opts.fetchImpl });
            res.parkedClosed.push({ name, path: x, ...c });
            log({ step: 'parked-session', name, path: x, closed: c.closed, how: c.how, why: c.why });
          }
        }
        res.freed += r.bytes; res.refused.push(...r.refused.map((x) => ({ step: 'worktree', ...x })));
      } catch (e) { res.refused.push({ step: 'worktree', error: e.message }); }
    }
    let tmpUsed;
    for (const i of P.items.filter((x) => x.step !== 'worktree')) {
      try {
        if (!fs.existsSync(i.path)) continue;   // already gone (removed by an earlier step)
        if (i.step === 'cache' || i.step === 'review') fs.rmSync(i.path, { recursive: true, force: true });
        else if (i.step === 'tmp') {
          tmpUsed ||= usedNames(path.dirname(i.path));   // one fresh scan right before the deletes
          const why = stillUnused(i, tmpUsed);
          if (why) throw new Error(why);
          fs.rmSync(i.path, { recursive: true, force: true });
        } else if (i.step === 'trash') { fs.rmSync(i.path, { recursive: true, force: true }); fs.rmSync(i.info, { force: true }); }
        else if (i.step === 'tasklogs') { for (const x of i.paths) fs.rmSync(x, { recursive: true, force: true }); }
        else if (i.step === 'espdist') fs.rmSync(i.path, { force: true });
        else if (i.step === 'log') i.bytes = truncateLog(i.path, i.keepBytes);
        else if (i.step === 'sqlite') {
          const r = await sqliteCheckpoint(i.path);
          if (r.skipped) throw new Error(r.skipped);
          if (r.error) throw new Error(r.error);
          if (r.busy) throw new Error('a reader holds the write-ahead log: busy, nothing was moved');
          i.bytes = r.reclaimed;
        }
        else if (i.step === 'sqlite-retention') {
          if (i.dryRun) throw new Error('dry run only: the owner has not approved deleting stored history');
          const s = opts.policy?.sqlite?.find((x) => expand(x.file) === i.path);
          const ret = s?.retention || {};
          const r = await sqliteDeleteOlder(i.path, { tables: ret.tables || [], minAgeDays: ret.minAgeDays ?? 30, now: Date.now() });
          if (r.skipped) throw new Error(r.skipped);
          if (r.error) throw new Error(r.error);
          i.rows = r.deleted;
        }
        else if (i.step === 'lane') {
          const c = git(i.path, 'rev-parse', '--git-common-dir');
          if (!c) throw new Error('not a git worktree');
          const common = path.resolve(i.path, c);
          execFileSync('git', ['--git-dir', common, 'worktree', 'remove', i.path], { stdio: 'pipe' });   // no --force
        }
        res.done.push({ step: i.step, path: i.path }); res.freed += i.bytes; log({ ...i, ...(i.paths ? { paths: i.paths.length } : {}), removed: true });
      } catch (e) { res.refused.push({ step: i.step, path: i.path, error: String(e.stderr || e.message).trim().split('\n')[0] }); }
    }
  }
  return { ...res, plan: P };
}

export function report(P, res) {
  const short = (p) => p.replace(os.homedir(), '~');
  const L = [`# disk cleanup ${res.live ? 'LIVE' : 'DRY RUN (nothing is deleted)'}`];
  let total = 0;
  for (const step of ['worktree', 'cache', 'lane', 'review', 'log', 'tmp', 'trash', 'tasklogs', 'espdist', 'sqlite', 'sqlite-retention']) {
    const it = P.items.filter((i) => i.step === step).sort((a, b) => b.bytes - a.bytes);
    const sum = it.reduce((n, i) => n + (i.dryRun ? 0 : i.bytes), 0); total += sum;
    L.push(`${step}: ${it.length} item(s), ${GB(sum)}${step === 'sqlite-retention' ? ' (dry run: nothing deleted)' : ''}`);
    for (const i of it) L.push(`  ${short(i.path).padEnd(70)} ${MB(i.bytes).padStart(6)}  ${i.why}`);
  }
  L.push(`skipped (protected or busy): ${P.skipped.length}`);
  for (const s of P.skipped.slice(0, 15)) L.push(`  [${s.step}] ${short(s.path)}: ${s.why}`);
  if (P.fetchFailed.length) L.push(`WARNING: git fetch failed in ${P.fetchFailed.join(' ')}; origin/main may be stale (safe: fewer removals)`);
  if (!P.sessionsOk) L.push('WARNING: dashboard sessions API unreachable; pane/process cwd checks still ran');
  L.push(res.live ? `=> freed ${GB(res.freed)}, refused ${res.refused.length}` : `=> WOULD free ${GB(total)}`);
  for (const r of res.refused) L.push(`  refused ${short(r.path || '')}: ${r.error}`);
  return L.join('\n');
}

// Percent of `/` (or `p`) in use; null when unreadable. The sweep mode acts only above its threshold.
export function diskUsedPct(p = '/', statfs = fs.statfsSync) {
  try { const s = statfs(p); return s.blocks ? Math.round(((s.blocks - s.bavail) / s.blocks) * 100) : null; } catch { return null; }
}

// One journal line per removed worktree (path, branch, size) plus before / after disk use: the owner-visible record of a sweep.
export function journalText({ res, before, after, at = new Date() }) {
  const L = [`# disk sweep ${at.toISOString()} / before: ${before}% after: ${after}%`];
  for (const d of res.done.filter((x) => x.step === 'worktree')) L.push(`removed ${d.path}`);
  for (const r of res.refused) L.push(`refused ${r.path || ''}: ${r.error || r.why || ''}`);
  return `${L.join('\n')}\n`;
}

export const USAGE = `usage: node scripts/disk-cleanup.js [--dry-run] [--no-fetch] [--policy FILE]
       node scripts/disk-cleanup.js --sweep [--above PCT] [--min-age-h H] [--journal FILE] [--dry-run]
       node scripts/disk-cleanup.js --help
Deletes only when $GHOSTY_STATE_DIR/disk-cleanup.json says {"live": true} and --dry-run is absent (docs/DISK-CLEANUP.md).`;
const FLAGS = new Set(['--dry-run', '--no-fetch', '--sweep']), VALUE_FLAGS = new Set(['--policy', '--above', '--min-age-h', '--journal']);

// A typo or a --help must never reach the live run: -> { help } | { error } | {}
export function checkArgs(args) {
  if (args.some((a) => a === '--help' || a === '-h')) return { help: true };
  for (let i = 0; i < args.length; i++) {
    if (FLAGS.has(args[i])) continue;
    if (!VALUE_FLAGS.has(args[i])) return { error: `unknown argument: ${args[i]}` };
    if (args[i + 1] === undefined || args[i + 1].startsWith('--')) return { error: `${args[i]} needs a value` };
    i++;
  }
  return {};
}

// node scripts/disk-cleanup.js --sweep [--above 85] [--min-age-h 2] [--journal FILE]
// Sweep = worktrees only (merged, clean, unused, idle > min-age-h; no caches, logs or lane trees), and only when the disk is above
// --above percent. Same guards as the daily run (never dirty, never a live session / lease / open request), still dry unless live.
async function main() {
  const argv = process.argv, arg = (k) => { const i = argv.indexOf(k); return i > 0 ? argv[i + 1] : undefined; };
  const checked = checkArgs(argv.slice(2));
  if (checked.help) { console.log(USAGE); return; }
  if (checked.error) { console.error(`${checked.error}\n${USAGE}`); process.exitCode = 2; return; }
  const sweep = argv.includes('--sweep');
  const live = isLive() && !argv.includes('--dry-run');
  const policy = loadPolicy(arg('--policy') && expand(arg('--policy')));
  const before = diskUsedPct();
  // A sweep also starts the disk agent (scripts/disk-agent.js) once / reaches policy.agent.atPct: one MiniMax session, cooldown, same live switch.
  const agent = async () => { if (sweep && policy.agent) { const r = maybeStartDiskAgent({ pct: diskUsedPct(), cfg: policy.agent, live, quotaPct: await quotaPctOf(policy.agent.provider || 'minimax') }); console.log(`disk agent: ${r.start ? `started ${r.session}` : 'not started'}: ${r.error || r.why}`); } };
  if (sweep && arg('--above') != null && before != null && before <= Number(arg('--above'))) {
    console.log(`disk sweep: / at ${before}%, not above ${arg('--above')}%: nothing to do`); await agent(); return;
  }
  const minAgeH = arg('--min-age-h') != null ? Number(arg('--min-age-h')) : undefined;
  const res = await runCleanup({ live, policy, noFetch: argv.includes('--no-fetch'), minAgeH, worktreesOnly: sweep });
  const text = report(res.plan, res);
  console.log(text);
  try { const d = path.join(stateDir(), 'disk-cleanup'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, sweep ? 'last-sweep.txt' : 'last.txt'), `${text}\n`); } catch { /* report only */ }
  if (sweep && arg('--journal') && live) {
    try { fs.mkdirSync(path.dirname(expand(arg('--journal'))), { recursive: true }); fs.appendFileSync(expand(arg('--journal')), journalText({ res, before, after: diskUsedPct() })); } catch { /* report only */ }
  }
  await agent();
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
