#!/usr/bin/env node
// Daily disk cleanup (owner task 2026-11-11; the disk froze the host on 10-18, 10-20, 11-01 and 11-07).
//   node scripts/disk-cleanup.js [--dry-run] [--no-fetch] [--policy FILE] [--help]
// --help prints usage and exits; an unknown argument is refused (exit 2). Neither ever starts a cleanup.
// DRY RUN unless $GHOSTY_STATE_DIR/disk-cleanup.json says {"live": true} (the owner's switch); --dry-run always wins.
// Reuses scripts/worktree-prune.js (plan + apply, no --force) and the lane's merge-worktree layout. Steps:
//   a) finished parked work first, then worktrees merged to origin/main, clean, unused, idle > 24 h: git worktree remove + git branch -d;
//      a parked session's own finished worktree is released and its parked record closed (suggestions 2026-12-29)
//   b) node_modules / .vite / .playwright of worktrees idle > 3 days, also under parked sessions (gitignored dirs only; `npm ci` brings them back)
//   c) own logs over a size cap: keep the tail
//   d) lane merge worktrees (<state>/integration/wt/<id>) of finished requests, idle > 24 h
//   e) UI reviewer exports (<state>/integration/ui-review/reviewer/<id>) a killed review left behind, idle > 24 h
//   f) our own /tmp entries unchanged > tmp.minAgeH that no process or recent / parked conversation uses and that hold no unsaved git work
//   g) trash entries older than trash.maxAgeDays; h) agent task log folders idle > maxAgeDays (taskLogs)
// Never touched: the policy's `never` paths (live checkouts, vpt-private, vpt-backups ...), anything named in parked-worktrees-review.md
// or parked.json, a worktree holding non-cache ignored files (.env, keystores) or unpushed commits, state files other than the listed logs.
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
const PARKED_SESSIONS = 'parked-sessions.json';
const stateDir = () => process.env.GHOSTY_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'ghosty');
const expand = (p) => path.resolve(String(p).replace(/^~(?=\/|$)/, os.homedir()));
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const within = (child, parent) => child === parent || child.startsWith(parent + path.sep);
// A linked worktree under a protected /tmp prefix (claude-*, cc-* ... or a dot entry) follows the /tmp rule: the timer leaves it alone.
export function protectedTmpPath(policy, p) {
  const r = real(p);
  if (!within(r, '/tmp')) return false;
  const top = path.relative('/tmp', r).split(path.sep)[0];
  return !top || top.startsWith('.') || (policy.tmp?.keep || []).some((k) => top.startsWith(k));
}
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

// Absolute paths named in the parked-worktree review files: never touched.
// maxAgeDays (owner 2026-12-17): a parked-sessions.json entry older than this no longer counts, because the registry only drops an
// entry on resume and so protected every merged worktree forever. An entry without a valid parkedAt still counts.
function dropOldParked(text, maxAgeDays, now) {
  let j; try { j = JSON.parse(text); } catch { return text; }
  if (!j?.parked || typeof j.parked !== 'object') return text;
  const keep = Object.values(j.parked).filter((e) => !(Number.isFinite(e?.parkedAt) && e.parkedAt > 0 && now - e.parkedAt > maxAgeDays * 864e5));
  return JSON.stringify({ ...j, parked: keep });
}

export function parkedPathsByFile(policy, state = stateDir(), { maxAgeDays = null, now = Date.now() } = {}, skipFiles = []) {
  const out = new Map();
  for (const f of policy.parkedFiles || []) {
    if (skipFiles.includes(f)) continue;
    let t = ''; try { t = fs.readFileSync(path.join(state, f), 'utf8'); } catch { continue; }
    if (maxAgeDays != null && f === PARKED_SESSIONS) t = dropOldParked(t, maxAgeDays, now);
    const set = new Set();
    for (const m of t.matchAll(/(\/[\w.@-]+\/[\w.@-]+\/[\w./@-]+)/g)) set.add(m[1].replace(/[.,/]+$/, ''));
    if (set.size) out.set(f, set);
  }
  return out;
}

export function parkedPaths(policy, state = stateDir(), opts = {}) {
  return new Set([...parkedPathsByFile(policy, state, opts).values()].flatMap((s) => [...s]));
}

// The parked session registry (parked-sessions.json) -> Map(resolved cwd -> [session names]). Only an exact own worktree path can
// release the parked protection for finished work; the review list and parked.json are matched by path and never released.
export function parkedSessionWorktrees(state = stateDir()) {
  const out = new Map();
  let j; try { j = JSON.parse(fs.readFileSync(path.join(state, PARKED_SESSIONS), 'utf8')); } catch { return out; }
  if (!j?.parked || typeof j.parked !== 'object') return out;
  for (const [name, e] of Object.entries(j.parked)) {
    if (!e || typeof e.cwd !== 'string' || !path.isAbsolute(e.cwd)) continue;
    const k = path.resolve(e.cwd);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(name);
  }
  return out;
}

export function protector(policy, state = stateDir(), parkedOpts = {}, { skipFiles = [] } = {}) {
  const never = (policy.never || []).map((p) => real(expand(p)));
  const parked = [...parkedPathsByFile(policy, state, parkedOpts, skipFiles)]
    .flatMap(([file, set]) => [...set].map((p) => ({ file, q: real(p) })));
  return (p, { allow = [] } = {}) => {
    const r = real(p);
    if (never.some((n) => r === n)) return 'protected: live checkout or owner data';
    if (never.some((n) => within(n, r) && n !== r)) return 'protected: contains an owner-only path';
    if (never.some((n) => within(r, n) && !/^(~|\/home\/[^/]+)$/.test(n) && fs.existsSync(path.join(n, '.git')) === false)) return 'protected: inside an owner-only path';
    const allowed = new Set(allow.map((a) => real(a)));
    for (const { file, q } of parked) {
      if (file === PARKED_SESSIONS && allowed.has(q)) continue;
      if (r === q || within(r, q) || within(q, r)) return 'protected: named in the parked-worktrees review';
    }
    return null;
  };
}

// Close a parked session record after its finished own worktree was removed. The dashboard route is the same one the parking UI
// uses; when the dashboard is unreachable, edit parked-sessions.json atomically in the same 2-space + newline shape parking.js writes.
// The conversation file is untouched (parking.forget keeps it too).
export async function closeParkedSession(name, { state = stateDir(), url = process.env.GHOSTY_URL || `http://127.0.0.1:${process.env.PORT || 7777}`, fetchImpl = fetch } = {}) {
  try {
    const r = await fetchImpl(`${url}/api/sessions/${encodeURIComponent(name)}/forget-parked`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000),
    });
    if (r.ok) return { ok: true, via: 'dashboard' };
  } catch { /* fall back to the state file */ }
  const file = path.join(state, PARKED_SESSIONS);
  try {
    let j; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { ok: false, error: 'no parked-sessions.json' }; }
    if (!j?.parked || typeof j.parked !== 'object' || !(name in j.parked)) return { ok: false, error: 'not parked' };
    delete j.parked[name];
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`);
    fs.renameSync(tmp, file);
    return { ok: true, via: 'file' };
  } catch (e) { return { ok: false, error: e.message }; }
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
// A skill linked into the worktree (.claude/skills/<name> -> the shared skills folder) holds nothing: only the link goes. A real one stays.
const skillLink = (wtPath, rel) => { try { return /^\.claude\/skills\/[^/]+$/.test(rel) && fs.lstatSync(path.join(wtPath, rel)).isSymbolicLink(); } catch { return false; } };
export function precious(wtPath) {
  const out = git(wtPath, 'status', '--porcelain', '--ignored', '--untracked-files=all');
  if (out == null) return '<git status failed>';
  return out.split('\n').find((l) => l.startsWith('!! ') && !SAFE_IGNORED.test(l.slice(3)) && !SAFE_IGNORED_FILE.test(l.slice(3)) && !skillLink(wtPath, l.slice(3))) ?.slice(3) || null;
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
  // Only merged, clean worktrees lose the parked protection with age: a resume recreates the folder (cwd-gone.js restoreGoneCwd).
  const protMerged = protector(policy, state, { maxAgeDays: policy.worktrees?.parkedMaxAgeDays ?? null, now });
  // Regenerable caches are judged independently of parked sessions (suggestion 2026-12-29): the review list and parked.json still protect.
  const protCache = protector(policy, state, {}, { skipFiles: [PARKED_SESSIONS] });
  const parkedSessions = parkedSessionWorktrees(state);
  const items = [];   // { step, path, bytes, action, why }
  const skipped = [];
  // a) finished parked work first, then merged worktrees
  const p = await plan(repos, { cwds, refs, state, now, minAgeH: minAgeH ?? policy.worktrees?.minAgeH ?? 24 });
  const planned = [];
  const parkedOf = new Map();   // removed worktree path -> parked session names to close with it
  for (const i of p.items) {
    if (i.verdict !== 'remove') continue;
    if (protectedTmpPath(policy, i.path)) { skipped.push({ step: 'worktree', path: i.path, why: 'under a protected /tmp prefix' }); continue; }
    const sessions = parkedSessions.get(path.resolve(i.path)) || [];
    // A parked session's own finished (clean, merged, idle, unused) worktree is released like any other; allow only skips that exact
    // parked-sessions.json entry, not the review list, parked.json, the never list, precious ignored files or any busy check.
    const why = (sessions.length ? prot(i.path, { allow: [i.path] }) : protMerged(i.path))
      || (!i.missing && precious(i.path) && `ignored non-cache file: ${precious(i.path)}`);
    if (why) { skipped.push({ step: 'worktree', path: i.path, why }); continue; }
    planned.push(i);
    if (sessions.length) {
      parkedOf.set(i.path, sessions);
      items.push({ step: 'parked-worktree', path: i.path, branch: i.branch, bytes: i.bytes, sessions,
        why: `${i.why}; finished parked work closes parked session(s) ${sessions.join(', ')}` });
    } else {
      items.push({ step: 'worktree', path: i.path, branch: i.branch, bytes: i.bytes, why: i.why });
    }
  }
  if (worktreesOnly) return { items, skipped, repos, fetchFailed, planned, parkedOf, sessionsOk: p.sessionsOk, cwds, refs };
  // b) caches of idle worktrees (also of worktrees that stay: only the regenerable dirs go)
  const removing = new Set(planned.map((i) => i.path));
  const idleMs = (policy.caches?.idleDays ?? 3) * 864e5;
  const linked = linkTargets(repos, policy.caches?.names || [], policy.caches?.maxDepth ?? 3);
  for (const repo of repos) {
    for (const wt of listWorktrees(repo)) {
      if (removing.has(wt.path) || path.resolve(wt.path) === path.resolve(repo) || !fs.existsSync(wt.path) || protectedTmpPath(policy, wt.path)) continue;
      if (protCache(wt.path) || busy(wt, { cwds, refs })) continue;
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
    const wts = P.items.filter((i) => i.step === 'worktree' || i.step === 'parked-worktree');
    if (wts.length) {
      const sub = { items: P.planned, sessionsOk: P.sessionsOk };
      const file = path.join(state, 'worktree-prune', `plan-cleanup-${Date.now()}.json`);
      const sha = writePlan(P.repos, sub, file);
      try {
        const r = await apply(file, sha, { state, cwds: P.cwds, refs: P.refs, minAgeH: opts.minAgeH ?? opts.policy?.worktrees?.minAgeH ?? loadPolicy().worktrees?.minAgeH ?? 24 });
        for (const x of r.removed) {
          const step = P.parkedOf?.has(x) ? 'parked-worktree' : 'worktree';
          res.done.push({ step, path: x });
          // Close only the parked sessions whose own finished worktree was really removed; a refused removal keeps its record.
          for (const name of P.parkedOf?.get(x) || []) {
            const c = await closeParkedSession(name, { state, url: opts.url, fetchImpl: opts.fetchImpl });
            res.parkedClosed.push({ path: x, name, ...c });
            log({ step: 'parked-session', path: x, name, closed: !!c.ok, via: c.via, error: c.error });
          }
        }
        res.freed += r.bytes; res.refused.push(...r.refused.map((x) => ({ step: 'worktree', ...x })));
      } catch (e) { res.refused.push({ step: 'worktree', error: e.message }); }
    }
    let tmpUsed;
    for (const i of P.items.filter((x) => x.step !== 'worktree' && x.step !== 'parked-worktree')) {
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
  for (const step of ['parked-worktree', 'worktree', 'cache', 'lane', 'review', 'log', 'tmp', 'trash', 'tasklogs', 'sqlite', 'sqlite-retention']) {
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
  if (res.live && res.parkedClosed?.length) L.push(`parked sessions closed: ${res.parkedClosed.filter((c) => c.ok).length}/${res.parkedClosed.length}`);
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
  for (const d of res.done.filter((x) => x.step === 'worktree' || x.step === 'parked-worktree')) L.push(`removed ${d.path}`);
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
