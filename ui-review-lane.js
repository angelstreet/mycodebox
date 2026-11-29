// The UI review gate of the integration lane (owner / manager, 2026-11-25): sessions deliver graphical work nobody opened, and the
// owner finds the problems. So the lane reviews it itself. Before the merge, a request whose diff touches a visual path is previewed
// from the merged tree and reviewed; a fail returns the request (nothing merges, deploys or asks anybody). After a frontend deploy the
// live pages are reviewed again, and once a night the key pages. The reviewer lives in the product repo (scripts/review/ui_review_gate.py)
// and is exported from ITS target branch, never from the branch under review: a session cannot skip, edit or grade it.
// The export is EXPORT plus every product file scripts/review/*.py imports, transitively (scripts/ui-review-closure.py).
// A repo opts in with, in <state>/integration.json:
//   "uiReview": { "paths": ["^frontend/src/"], "from": "/abs/lane/clone/of/the/product", "ref": "origin/main", "repo": "virtualpytest",
//                 "liveScopes": ["frontend", "full"], "timeoutMin": 15 }
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPORT = ['scripts/review', 'scripts/agent', 'docs', 'frontend/src/i18n', 'scripts/promo/concepts', 'README.md'];
export const GATE = 'scripts/review/ui_review_gate.py';
// One lock covers every review on the machine, hand-run ones too, and the reviewer gives up after 10 min (not first come, first
// served). That judged nothing, so the lane asks again itself instead of returning the request (bug-0d71ebd1).
export const BUSY_TRIES = 3;
const BUSY = /^another UI review held this machine/;
// The lane's own order for the machine (manager 2026-11-29, `uiReviewLockOrder: 'priority'` per repo): the lane's reviews go
// one at a time through this queue before they ask the machine lock, so they no longer race each other for it. In-turn pre-merge
// first (a merge waits on it), then queued pre-merge (a merge will), then the post-deploy live review; a live review that waited
// LIVE_WAIT_MAX goes next whatever waits. A review that holds the slot is never interrupted. A queued review is no longer given
// up after BUSY_TRIES: it asks again while its request still wants it (`wanted`), and stops cleanly once it does not.
export const KIND_ORDER = { turn: 0, queued: 1, live: 2 };
export const LIVE_WAIT_MAX = 20 * 60_000;
export function createReviewOrder({ now = () => Date.now(), liveWaitMax = LIVE_WAIT_MAX, pollMs = 5_000 } = {}) {
  const waiting = [];   // { kind, since, seq, go, wanted }
  let holder = null, seq = 0;
  const next = () => {
    if (holder) return;
    for (let i = waiting.length - 1; i >= 0; i--) if (!waiting[i].wanted()) waiting.splice(i, 1)[0].go(false);
    if (!waiting.length) return;
    const t = now();
    const late = waiting.filter((w) => w.kind === 'live' && t - w.since >= liveWaitMax).sort((a, b) => a.seq - b.seq)[0];
    const pick = late || [...waiting].sort((a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || (a.seq - b.seq))[0];
    waiting.splice(waiting.indexOf(pick), 1);
    holder = pick;
    pick.go(true);
  };
  // -> a release function, or null when `wanted()` turned false while it waited (nothing was taken)
  async function take(kind, wanted = () => true) {
    const w = { kind: kind in KIND_ORDER ? kind : 'live', since: now(), seq: seq++, wanted };
    const got = await new Promise((resolve) => {
      w.go = resolve;
      waiting.push(w);
      next();
      // a request that left the queue while it waits is dropped without the slot ever freeing
      const timer = setInterval(() => { if (!waiting.includes(w)) clearInterval(timer); else if (!w.wanted()) { waiting.splice(waiting.indexOf(w), 1); clearInterval(timer); resolve(false); } }, pollMs);
      timer.unref?.();
    });
    if (!got) return null;
    let done = false;
    return () => { if (done) return; done = true; holder = null; next(); };
  }
  const state = () => ({ holder: holder?.kind || null, waiting: waiting.map((w) => ({ kind: w.kind, waitedMs: now() - w.since })) });
  return { take, state };
}
const CLOSURE = fileURLToPath(new URL('./scripts/ui-review-closure.py', import.meta.url));
// The reviewer's own clock (`ui-review-gate-timings: {...}`), added up over the lock-busy retries. An older reviewer prints none.
export function addTimings(sum, out) {
  const line = /^ui-review-gate-timings: (\{.*\})$/m.exec(out || '');
  let t = null;
  try { t = line && JSON.parse(line[1]); } catch { /* not the reviewer's line */ }
  if (!t || ![t.lock_wait_s, t.look_s, t.total_s].every(Number.isFinite)) return sum;
  const add = (a, b) => Math.round((a + b) * 10) / 10;
  return { lockWaitS: add(sum?.lockWaitS || 0, t.lock_wait_s), lookS: add(sum?.lookS || 0, t.look_s), totalS: add(sum?.totalS || 0, t.total_s), runs: (sum?.runs || 0) + 1 };
}
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// -> the validated block, null when absent, or { error }.
export function parseUiReview(raw) {
  if (raw == null) return null;
  const bad = (m) => ({ error: `uiReview: ${m}` });
  if (!Array.isArray(raw.paths) || !raw.paths.length) return bad('paths must be a list of regular expressions');
  try { raw.paths.forEach((p) => new RegExp(p)); } catch (e) { return bad(`invalid path pattern (${e.message})`); }
  if (typeof raw.from !== 'string' || !path.isAbsolute(raw.from)) return bad('from must be the absolute path of a clone that holds the reviewer');
  const ref = raw.ref ?? 'origin/main';
  if (!/^[A-Za-z0-9._\/-]{1,200}$/.test(ref)) return bad('invalid ref');
  const repo = raw.repo ?? 'virtualpytest';
  if (!/^[a-z0-9_-]{1,40}$/.test(repo)) return bad('invalid repo name');
  const liveScopes = Array.isArray(raw.liveScopes) ? raw.liveScopes.filter((s) => typeof s === 'string') : [];
  const timeoutMin = Number(raw.timeoutMin) > 0 ? Number(raw.timeoutMin) : 15;
  return { paths: raw.paths, from: raw.from, ref, repo, liveScopes, timeoutMin };
}

export const touchesVisual = (cfg, files) => files.some((f) => cfg.paths.some((p) => new RegExp(p).test(f)) && !/\.(test|spec)\.[jt]sx?$|\.md$/.test(f));

// Process groups of a review still running on paths under `prefixes` (its --out folder, or a preview serving one of its trees).
export function leftoverGroups(prefixes, proc = '/proc') {
  const pgrpOf = (pid) => { try { const t = fs.readFileSync(path.join(proc, pid, 'stat'), 'utf8'); return Number(t.slice(t.lastIndexOf(')') + 2).split(' ')[2]); } catch { return 0; } };
  const own = pgrpOf('self');
  const found = new Set();
  let pids = []; try { pids = fs.readdirSync(proc).filter((n) => /^\d+$/.test(n)); } catch { return []; }
  for (const pid of pids) {
    let a; try { a = fs.readFileSync(path.join(proc, pid, 'cmdline'), 'utf8').split('\0'); } catch { continue; }
    if (!a.some((v, i) => (v === '--out' || v === '--config') && prefixes.some((p) => a[i + 1]?.startsWith(p)))) continue;
    const g = pgrpOf(pid);
    if (g > 1 && g !== own) found.add(g);
  }
  return [...found];
}

// Process groups a lane run started and recorded (integration-lane.js createDefaultRun groupsDir: <pid>.json with the leader's
// start time) whose leader is still that process and still leads its group. Only these may be stopped: a group found by its
// command line alone can be an agent's shell running the same vite or gate by hand (an outside killer of a parent ended the tmux
// server and 27 sessions, 2026-11-29). -> Set of process group ids
export function recordedGroups(dirs, proc = '/proc') {
  const found = new Set();
  for (const dir of dirs) {
    let names = []; try { names = fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n)); } catch { continue; }
    for (const n of names) {
      const pid = Number(n.slice(0, -5));
      let rec, st; try { rec = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); st = fs.readFileSync(path.join(proc, String(pid), 'stat'), 'utf8'); } catch { continue; }
      const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
      if (pid > 1 && Number(f[2]) === pid && String(f[19]) === String(rec?.start)) found.add(pid);
    }
  }
  return found;
}

// groupsDirs: where the runs that start reviews record their groups: the lane's (integration/runs) and the server's own
// reviewer (integration/runs-ui, never read by the lane's stop at start).
export function createUiReview({ stateDir, git, run, log = () => {},
  groupsDirs = [path.join(stateDir, 'integration', 'runs'), path.join(stateDir, 'integration', 'runs-ui')], order = createReviewOrder() }) {
  const root = path.join(stateDir, 'integration', 'ui-review');

  // A service restart (KillMode=process, so deploys survive it) leaves a running review behind, and the resumed request reuses
  // its paths. Its Vite then saw the tree replaced and wrote a real frontend/node_modules/.vite there, so the new review did
  // not link the packages: "Cannot find package '@vitejs/plugin-react'", twice on 2026-11-28. Nobody reads the old verdict:
  // stop that whole process group BEFORE any of those paths is touched; only a group a lane run recorded. -> the groups stopped
  async function stopLeftover(id) {
    const wt = path.join(stateDir, 'integration', 'wt', id);
    const mine = recordedGroups(groupsDirs);
    const groups = leftoverGroups([path.join(root, id) + path.sep, wt + path.sep, `${wt}-live${path.sep}`]).filter((g) => mine.has(g));
    const alive = (g) => { try { process.kill(-g, 0); return true; } catch { return false; } };
    for (const g of groups) { log('ui review', id, `stopping a leftover review (process group ${g})`); try { process.kill(-g, 'SIGKILL'); } catch { /* gone */ } }
    for (let i = 0; i < 200 && groups.some(alive); i++) await new Promise((r) => setTimeout(r, 50));
    return groups;
  }

  // The reviewer as it is on the product's target branch, in its own folder. -> { home } | { missing } (not on that branch yet)
  async function exportReviewer(cfg, id) {
    const home = path.join(root, 'reviewer', id);
    fs.rmSync(home, { recursive: true, force: true });
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    await git(['fetch', '--quiet', 'origin'], { cwd: cfg.from, timeoutMs: 120_000 });
    // one question per path: `ls-tree` given a folder and a file inside it lists the file only, and the folder was left out
    const has = async (p) => (await git(['cat-file', '-e', `${cfg.ref}:${p}`], { cwd: cfg.from })).code === 0;
    if ((await git(['rev-parse', '--verify', '--quiet', `${cfg.ref}^{commit}`], { cwd: cfg.from })).code !== 0) throw new Error(`no ${cfg.ref} in ${cfg.from}`);
    if (!(await has(GATE))) return { home, missing: true };
    const names = [];
    for (const p of EXPORT) if (await has(p)) names.push(p);
    const listed = path.join(home, '.imports');
    const c = await run(`python3 -I -W ignore ${sq(CLOSURE)} ${sq(cfg.from)} ${sq(cfg.ref)} ${sq(listed)}`, { cwd: home, timeoutMs: 300_000 });
    if (c.code !== 0 || !fs.existsSync(listed)) throw new Error(`could not follow the reviewer's imports: ${c.out.slice(-300)}`);
    const covered = (f) => names.some((n) => f === n || f.startsWith(`${n}/`));
    names.push(...fs.readFileSync(listed, 'utf8').split('\0').filter((f) => f && !covered(f)));
    fs.rmSync(listed);
    const tar = path.join(home, '.export.tar');
    const a = await git(['archive', '-o', tar, cfg.ref, '--', ...names], { cwd: cfg.from, timeoutMs: 120_000 });
    if (a.code !== 0) throw new Error(`could not export the reviewer: ${a.err}`);
    const x = await run(`tar -x -f ${sq(tar)} -C ${sq(home)} && rm -f ${sq(tar)}`, { cwd: home, timeoutMs: 120_000 });
    if (x.code !== 0 || !fs.existsSync(path.join(home, GATE))) throw new Error(`could not unpack the reviewer: ${x.out.slice(-300)}`);
    return { home };
  }

  const readText = (f, max) => { try { return fs.readFileSync(f, 'utf8').slice(0, max); } catch { return ''; } };

  // mode 'pre-merge' | 'live' | 'nightly'. -> { verdict: pass|fail|partial|skip|cannot|absent, summary, table, dir }
  // partial: nothing got worse, but part was NOT reviewed (a sign-in the review cannot fix): the request goes on and says so
  // first: a merge waits on this answer, so the reviewer lets it take the machine ahead of hand-run and nightly runs (UI_REVIEW_FIRST).
  // kind ('turn' | 'queued' | 'live'): the lane's order for the machine (createReviewOrder); none = as before, straight to the lock.
  // wanted: false once the caller no longer needs the answer (a queued request that left the queue): a review that waits stops
  // before it ran, one that runs is never stopped by it.
  async function review(cfg, { id, mode, tree = null, base = null, head = null, onData, first = false, kind = null, wanted = () => true }) {
    if (!kind) return reviewNow(cfg, { id, mode, tree, base, head, onData, first });
    const gone = { verdict: 'cannot', stopped: true, summary: 'not reviewed: the request no longer waits for this review', table: '', dir: path.join(root, id, mode) };
    let orderWaitS = 0, timings = null;
    for (let busyTries = 1; ; busyTries++) {
      const asked = Date.now();
      const release = await order.take(kind, wanted);
      orderWaitS += Math.round((Date.now() - asked) / 1000);
      if (!release) return { ...gone, orderWaitS };
      let res;
      try { res = await reviewNow(cfg, { id, mode, tree, base, head, onData, first, kind }); } finally { release(); }
      // the reviewer's own clock, added up over the busy tries as before
      if (res.timings) { const t = res.timings; res.timings = timings = timings ? { lockWaitS: timings.lockWaitS + t.lockWaitS, lookS: timings.lookS + t.lookS, totalS: timings.totalS + t.totalS, runs: timings.runs + t.runs } : t; } else if (timings) res.timings = timings;
      // the lock was held outside the lane (a hand-run or nightly review): the slot is given back first, so a turn's review that
      // came meanwhile goes ahead; a queued review asks again while its request waits for it, the others BUSY_TRIES times as before
      if (res.busy) {
        if (kind === 'queued' ? wanted() : busyTries < BUSY_TRIES) { log('ui review', id, `the machine's review lock is held outside the lane, asking again (${busyTries + 1})`); continue; }
        if (kind === 'queued') return { ...gone, orderWaitS };
        delete res.busy; res.summary = `${res.summary} (${BUSY_TRIES} tries)`;
      }
      return { ...res, orderWaitS };
    }
  }
  async function reviewNow(cfg, { id, mode, tree, base, head, onData, first, kind, wanted }) {
    const dir = path.join(root, id, mode);
    await stopLeftover(id);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let home = null;
    try {
      const e = await exportReviewer(cfg, `${id}-${mode}`);
      home = e.home;
      if (e.missing) return { verdict: 'absent', summary: `the reviewer is not on ${cfg.ref} yet`, table: '', dir };
      const args = [mode, '--out', sq(dir), ...(mode === 'nightly' ? [] : ['--repo', cfg.repo, '--tree', sq(tree), '--base', sq(base), '--head', sq(head || 'HEAD')])];
      let timings = null;
      for (let attempt = 1; ; attempt++) {
        const x = await run(`${first ? 'UI_REVIEW_FIRST=1 ' : ''}python3 ${sq(path.join(home, GATE))} ${args.join(' ')}`, { cwd: dir, timeoutMs: cfg.timeoutMin * 60_000, onData });
        const last = /^ui-review-gate: (\w+) (?:uir-\S+ )?(.*)$/m.exec(x.out.split('\n').reverse().join('\n'));
        // the exit code alone proves nothing (python exits 2 when it cannot open the script): the reviewer's own last line must agree
        timings = addTimings(timings, x.out);
        const said = { 0: 'pass', 1: 'fail', 2: 'skip', 4: 'partial' }[x.code];
        const verdict = !x.timedOut && said && last?.[1] === said ? said : 'cannot';
        let summary = x.timedOut ? `no answer in ${cfg.timeoutMin} min` : (last?.[2] || x.out.trim().split('\n').at(-1) || `exit ${x.code}`).slice(0, 400);
        // broke: no `cannot` of its own, so the reviewer crashed or hung; its own `cannot` may be the branch's doing (no preview)
        const broke = verdict === 'cannot' && (x.timedOut || last?.[1] !== 'cannot');
        if (verdict === 'cannot' && !broke && BUSY.test(summary)) {
          if (kind) return { verdict, busy: true, ...(timings ? { timings } : {}), summary, table: '', dir };   // review() asks again
          if (attempt < BUSY_TRIES) { log('ui review', id, `the machine's review lock is busy, asking again (${attempt + 1}/${BUSY_TRIES})`); continue; }
          summary = `${summary} (${BUSY_TRIES} tries)`;
        }
        return { verdict, ...(broke ? { broke } : {}), ...(timings ? { timings } : {}), summary, table: readText(path.join(dir, 'table.md'), 6000), dir };
      }
    } catch (e) {
      log('ui review', id, e.message);
      return { verdict: 'cannot', broke: true, summary: e.message.slice(0, 300), table: '', dir };
    } finally { if (home) fs.rmSync(home, { recursive: true, force: true }); }
  }
  return { review, exportReviewer, stopLeftover, order };
}

// What the session reads: the verdict, where the full table and frames are, and the failing rows.
export function uiReviewLines(u, lines = 14) {
  if (!u) return '';
  const rows = String(u.table || '').split('\n').filter((l) => /^### |\| FAIL \||\| NOT REVIEWED \||^Model advice|^NOT REVIEWED/.test(l)).slice(0, lines).map((l) => l.slice(0, 420));
  return [`UI review: ${u.verdict}. ${u.summary}`, ...rows, u.dir ? `Full table and frames: ${u.dir}` : ''].filter(Boolean).join('\n');
}

// Once a night, after `hourUtc`, review the key pages; only a change versus the night before reaches anybody (the manager).
export function createNightlyUiReview({ stateDir, config, review, event, now = () => Date.now(), hourUtc = 3, everyMs = 15 * 60_000, log = () => {} }) {
  const stamp = path.join(stateDir, 'integration', 'ui-review', 'nightly.day');
  let busy = false, timer = null;
  async function tick() {
    const d = new Date(now());
    const day = d.toISOString().slice(0, 10);
    const cfg = Object.values(config().repos || {}).find((r) => r.uiReview?.repo === 'virtualpytest')?.uiReview;
    if (busy || !cfg || d.getUTCHours() < hourUtc) return null;
    try { if (fs.readFileSync(stamp, 'utf8').trim() === day) return null; } catch { /* never ran */ }
    busy = true;
    try {
      const u = await review(cfg, { id: `nightly-${day}`, mode: 'nightly' });
      if (u.verdict === 'fail' || u.verdict === 'cannot') {
        await event({ key: `ui-review:nightly:${day}`, title: u.verdict === 'fail' ? `Nightly UI review: new problems on key pages` : 'Nightly UI review could not run',
          body: uiReviewLines(u).slice(0, 1500), url: '/?integration=1', priority: 'default' });
      }
      return u;
    } catch (e) { log('nightly ui review', e.message); return null; } finally {
      // stamped once it ended, however it ended: one try a day, but a run that a restart killed is run again, not lost
      try { fs.mkdirSync(path.dirname(stamp), { recursive: true, mode: 0o700 }); fs.writeFileSync(stamp, day); } catch (e) { log('nightly stamp', e.message); }
      busy = false;
    }
  }
  return { tick, start() { timer = setInterval(() => { tick().catch((e) => log('nightly ui review', e.message)); }, everyMs); timer.unref?.(); }, stop() { clearInterval(timer); } };
}
