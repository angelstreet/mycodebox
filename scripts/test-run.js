#!/usr/bin/env node
// `npm test`. Owner 2026-10-20: every run tests only what its change touches, the integration lane included (it sets
// V2_BASE_SHA to the target before the merge); the full suite runs once a day on main (scripts/full-suite-check.js,
// a daily check). At most TEST_SLOTS (default 2) big runs share the host at once. Five full suites at once
// on 6 cores made each 3-5x slower and timed tests out, so the extra runs bought nothing.
//   npm test                         changed-only vs V2_BASE_SHA, else the main commit being merged, else merge-base with
//                                    origin/main (falls back to full)
//   TEST_SCOPE=full npm test         the whole suite (npm run test:full)
//   npm test -- test/a.test.js ...   exactly these files
// A change under claude-plugin/<name>/ also runs that plugin's own tests (`claude plugin test`), which node cannot run; the
// full suite runs every plugin's, so a break with no plugin change (a Claude Code upgrade) shows the same day.
// A run of BIG_RUN files or more waits for a ticket: a slot file in TEST_SLOT_DIR holding the owner's pid, freed on
// exit, taken over when that pid is dead. Waiting runs other than the lane's take turns in the order they came. The last ticket is the integration lane's (TEST_LANE=1, set by the lane for the
// run of a request's turn): every other run shares the first TEST_SLOTS-1, so the lane never waits behind one (2026-11-30:
// it waited up to 481 s a run). The cap on big runs is unchanged.
// Each run gets its own TMPDIR, removed on exit: the tests' temp dirs were never cleaned and ~99k piled up in /tmp.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync, writeFileSync, openSync, closeSync, readSync, unlinkSync, mkdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeTmp } from './tmp-mark.js';
import { isEntry } from './is-entry.js';

export const BIG_RUN = 40;
// How many test files run at once. Node's default is cores - 1 (5 on the codebox): two big runs started 10 files and their servers
// on 6 cores on 2026-11-26 and the timing-sensitive tests timed out, so the default here is 3. TEST_CONCURRENCY sets it for one run.
// Measured on 2026-12-03 on the same tree (79 changed-only test files): 3 files at once took 201.8 s with no failure, 5 took 147.8 s
// (-27%) but two timing-sensitive tests failed (a 400 ms flock wait, a 30 s UI-review wait). Faster and flaky is not faster: the
// default stays 3, and the knob is there for a host with more cores.
export const DEFAULT_CONCURRENCY = 3;
export const MAX_CONCURRENCY = 12;
export const concurrencyOf = (env = process.env) => {
  const n = Number(env.TEST_CONCURRENCY);
  return Number.isFinite(n) && n >= 1 && n <= MAX_CONCURRENCY ? Math.floor(n) : DEFAULT_CONCURRENCY;
};
// A change to these can break any test: run everything.
const FULL_IF = [/^package(?:-lock)?\.json$/, /^test\/(?!.*\.test\.js$)/];

const tests = (root) => readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.js')).sort().map((f) => `test/${f}`);
const browserFiles = (root) => { try { return readdirSync(path.join(root, 'test/browser')).filter((f) => f.endsWith('.py')).map((f) => `test/browser/${f}`); } catch { return []; } };

// The Python files of the browser tests are the exception (2026-11-28: one edit there cost a full run of about 8 minutes).
const BROWSER_PY = /^test\/browser\/\w+\.py$/;

// Checks that read every test file but name none of them: any added or changed test runs them too (2026-11-30: new tests with a temp
// folder prefix missing from health-watch.js passed their own lane run and turned main red for the next branch).
const WITH_ANY_TEST = ['test/health-watch.test.js'];

// A test reaches a browser file directly or through another browser file that imports it. -> the file names a test may name (the changed
// file and every browser file that mentions it, followed upwards; a mention covers any import form), or null = run everything: the file is
// gone, or a script at the top of that chain is named by no test.
function browserNames(file, browser, all, read) {
  if (!browser.includes(file)) return null;
  const users = (f) => { const word = new RegExp(`\\b${path.basename(f, '.py')}\\b`); return browser.filter((o) => o !== f && word.test(read(o))); };
  const chain = new Set([file]);
  for (const f of chain) for (const u of users(f)) chain.add(u);   // a Set also visits what it gains here
  const named = (f) => { const name = new RegExp(`\\b${path.basename(f, '.py')}\\.py\\b`); return all.some((t) => name.test(read(t))); };
  const tops = [...chain].filter((f) => !users(f).length);
  return tops.length && tops.every(named) ? [...chain].map((f) => path.basename(f)) : null;
}

// In every changed-only run, whatever changed: a test that starts a private tmux server without reapTmuxWhenGone leaves it running after
// a cut-off run (2026-12-01: one such file stayed unseen until a full run). Reads the test files only, under a second.
const EVERY_RUN = ['test/tmux-reap-guard.test.js'];

// The same for command-line scripts: a new one is named by no test, and the forced-exit check reads them all.
const WITH_ANY_SCRIPT = { re: /^(scripts|agent|usage)\//, tests: ['test/forced-exit.test.js'] };

// The modules a file imports, and the paths it names that resolve to a file of the repo. ESM imports carry the extension, so a
// specifier resolves exactly; a path is a server a test starts or a file it reads.
const IMPORT_RE = /(?:^|[\n;{}])\s*(?:import|export)\s+(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const STRING_RE = /'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`$\n]*)`/g;

const importSpecifiers = (src) => {
  const out = []; let m;
  IMPORT_RE.lastIndex = 0; while ((m = IMPORT_RE.exec(src))) out.push(m[1]);
  DYNAMIC_IMPORT_RE.lastIndex = 0; while ((m = DYNAMIC_IMPORT_RE.exec(src))) out.push(m[1]);
  return out;
};
const quotedStrings = (src) => {
  const out = []; let m;
  STRING_RE.lastIndex = 0; while ((m = STRING_RE.exec(src))) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
};
// The files a name can be: relative to the file that names it (an import is always relative to its file), then to the repo root.
const candidatesOf = (from, name) => {
  if (!name || /[\s;|&$><*?'"`]/.test(name)) return [];
  const dir = path.posix.dirname(from);
  if (name.startsWith('/')) return [path.posix.normalize(name)];
  return [path.posix.normalize(path.posix.join(dir, name)), path.posix.normalize(name)].filter((c) => !c.startsWith('..'));
};

// The files a test depends on: itself, the modules it imports (transitively, through its helpers) and the paths it names (a server it
// starts, a file it reads) with the modules those import. Matching a plain substring was too wide: a change to server.js picked 104
// test files and 66 of them only carried the name - a fixture path, a comment, wait-server.js, manager.json carrying manager.js
// (owner 2026-12-03).
export function dependenciesOf(test, read, has = (f) => { try { read(f); return true; } catch { return false; } }, cache = new Map()) {
  // The modules a file imports, transitively. Cached: the server's own module graph is read once for the whole run. The walk stops at
  // the product's modules: a test's helpers are part of the test, but the modules behind a product module are that module's own
  // business (the daily full suite covers them).
  const imported = (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    const set = new Set([rel]);
    cache.set(rel, set);   // a cycle sees the set while it grows
    if (!rel.startsWith('test/')) return set;
    let src = ''; try { src = read(rel) || ''; } catch { return set; }
    for (const spec of importSpecifiers(src)) {
      for (const c of candidatesOf(rel, spec)) if (has(c)) { for (const d of imported(c)) set.add(d); break; }
    }
    return set;
  };
  const out = new Set(imported(test));
  let src = ''; try { src = read(test) || ''; } catch { /* no file */ }
  // A path a test names is a file it uses: a server it starts or a file it reads. What that file imports directly comes with it (the
  // server that reads manager.json is a test of the manager), but not the whole graph behind it: that would drag in every test that
  // starts the server for a change to one module of it.
  for (const s of quotedStrings(src)) {
    for (const c of candidatesOf(test, s)) if (has(c)) {
      out.add(c);
      let csrc = ''; try { csrc = read(c) || ''; } catch { csrc = ''; }
      for (const spec of importSpecifiers(csrc)) {
        for (const d of candidatesOf(c, spec)) if (has(d)) { out.add(d); break; }
      }
      break;
    }
  }
  return out;
}

// changed: repo-relative paths; read(file) -> source; browser: the test/browser/*.py files that exist. -> { full: reason } | { files: [...] }
export function select(changed, all, read, browser = [], has = (f) => { try { read(f); return true; } catch { return false; } }) {
  if (!changed) return { full: 'changed paths unknown' };
  const through = [];
  for (const f of changed) {
    if (BROWSER_PY.test(f)) {
      const names = browserNames(f, browser, all, read);
      if (!names) return { full: `${f} changed` };
      through.push(...names);
    } else if (FULL_IF.some((re) => re.test(f))) return { full: `${f} changed` };
  }
  const picked = new Set(changed.filter((f) => all.includes(f)));
  if (picked.size) for (const t of WITH_ANY_TEST) picked.add(t);
  for (const t of EVERY_RUN) if (all.includes(t)) picked.add(t);
  if (changed.some((f) => WITH_ANY_SCRIPT.re.test(f))) for (const t of WITH_ANY_SCRIPT.tests) picked.add(t);
  // A test covers a file when it uses it: it imports it, or it names the path of a file it starts or reads.
  const targets = changed.filter((f) => !all.includes(f));
  if (targets.length) {
    const cache = new Map();
    const deps = new Map(all.map((t) => [t, dependenciesOf(t, read, has, cache)]));
    for (const t of all) if (!picked.has(t) && targets.some((f) => deps.get(t).has(f))) picked.add(t);
  }
  // The browser files are Python: a test names them, it does not import them.
  if (through.length) for (const t of all) if (!picked.has(t)) { const s = read(t); if (through.some((n) => s.includes(n))) picked.add(t); }
  return { files: all.filter((t) => picked.has(t)) };
}

// While a merge of main is not committed yet, HEAD's merge-base is still the old one, so everything new on main counted as the
// branch's change (2026-11-30: 316 test files instead of 137). The commit being merged is the base then. A merge of anything that is
// not on origin/main keeps the old base: what it brings in still has to be tested.
export function changedPaths(root, env = process.env) {
  const g = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const mergingMain = () => {
    try {
      const head = g('rev-parse', '-q', '--verify', 'MERGE_HEAD');
      g('merge-base', '--is-ancestor', head, 'origin/main');
      return head;
    } catch { return null; }   // no merge in progress, or not one of main
  };
  try {
    const base = env.V2_BASE_SHA || mergingMain() || g('merge-base', 'HEAD', 'origin/main');
    const out = [g('diff', '--name-only', '--no-renames', base), g('ls-files', '--others', '--exclude-standard')].join('\n');
    return { base: base.slice(0, 8), changed: [...new Set(out.split('\n').filter(Boolean))] };
  } catch { return { base: null, changed: null }; }
}

// The plugin folders a change touches that have tests of their own. 2026-11-30: nothing ran them, so a test that times out reached main.
export function pluginsOf(changed, root) {
  const hasTests = (d) => { try { return readdirSync(path.join(root, d)).some((f) => /\.test\.tsx?$/.test(f)); } catch { return false; } };
  const dirs = (changed || []).map((f) => /^claude-plugin\/[^/]+(?=\/)/.exec(f)?.[0]).filter(Boolean);
  return [...new Set(dirs)].sort().filter(hasTests);
}
export function allPlugins(root) {
  let names = [];
  try { names = readdirSync(path.join(root, 'claude-plugin')); } catch { /* no plugins */ }
  return pluginsOf(names.map((n) => `claude-plugin/${n}/`), root);
}
// CLAUDE_BIN, else PATH, else ~/.local/bin: the lane's service PATH does not have the folder Claude Code installs into.
export function findClaude(env) {
  if (env.CLAUDE_BIN) return existsSync(env.CLAUDE_BIN) ? env.CLAUDE_BIN : null;
  const dirs = [...String(env.PATH || '').split(path.delimiter), env.HOME && path.join(env.HOME, '.local/bin')];
  return dirs.filter(Boolean).map((d) => path.join(d, 'claude')).find((f) => existsSync(f)) || null;
}
export const PLUGIN_TIMEOUT_MS = 180000;
// -> exit code. Without Claude Code (a cloud VM, another machine) the tests are skipped and said so; in the lane that is a failure.
export const PLUGIN_DRAIN_MS = 5000;
export async function runPlugins(root, dirs, { env, lane = false, out = process.stdout, timeoutMs = PLUGIN_TIMEOUT_MS, drainMs = PLUGIN_DRAIN_MS, signal: cut } = {}) {
  const bin = findClaude(env);
  let code = 0;
  for (const dir of dirs) {
    if (cut?.aborted) return 1;
    if (!bin) {
      out.write(`test-run: plugin tests of ${dir} ${lane ? 'cannot run' : 'SKIPPED, not checked'}: no claude command (CLAUDE_BIN, PATH, ~/.local/bin)\n`);
      if (lane) code = 1;
      continue;
    }
    out.write(`test-run: claude plugin test ${dir}\n`);
    const child = spawn(bin, ['plugin', 'test', dir], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs });
    // handled while it runs: the node phase's handlers are still on, so a signal would otherwise be swallowed
    const stops = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((sig) => [sig, () => child.kill(sig)]);
    for (const [sig, stop] of stops) process.on(sig, stop);
    let force, drain;
    const stopCut = () => { child.kill('SIGTERM'); force = setTimeout(() => child.kill('SIGKILL'), drainMs); };
    cut?.addEventListener('abort', stopCut, { once: true });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => out.write(d));
    // 'close' waits for the pipes, and a process the tests left behind can hold them for good, so the sweep after this run would never
    // start: what has not arrived drainMs after the exit is dropped, and the sweep ends the holder
    child.on('exit', () => { drain = setTimeout(() => { for (const stream of [child.stdout, child.stderr]) stream.destroy(); }, drainMs); });
    const [c, signal] = await new Promise((r) => { child.on('error', (e) => { out.write(`${e.message}\n`); r([1, null]); }); child.on('close', (...a) => r(a)); });
    clearTimeout(force);
    clearTimeout(drain);
    for (const [sig, stop] of stops) process.off(sig, stop);
    cut?.removeEventListener('abort', stopCut);
    if (c !== 0) { out.write(`test-run: plugin tests of ${dir} FAILED (${signal ? `ended by ${signal}` : `exit ${c}`})\n`); code = 1; }
  }
  return code;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// The slot numbers a run may take, in the order it tries them. The lane tries its own first (the shared one stays free for
// sessions) and may take any. With one slot there is nothing to reserve.
// The turn test's state dir is the second sign: the lane's server sets TEST_LANE only once it has restarted onto this change,
// and restarts are held for a long time; without this its runs would count as a session's until then. A queued run ends in -t.
export const laneRun = (env) => env.TEST_LANE === '1' || /\/integration\/tmp\/int-[0-9a-f]+(-b\d+)?$/.test(env.GHOSTY_STATE_DIR || '');
// What a lane run leaves in the kept ticket when it ends. A checkout older than the reservation reads it as a holder with no pid,
// so it never takes it over (2026-11-30: one did, and the lane waited behind a session again). Only a lane run takes it.
export const KEPT = 'lane-reserved';

export const slotsFor = (slots, lane) => lane
  ? Array.from({ length: slots }, (_, i) => slots - 1 - i)
  : Array.from({ length: Math.max(1, slots - 1) }, (_, i) => i);

// The sessions' queue: one file per waiting run, `wait-<arrival ms>-<pid>`, rewritten on every poll. With no order, whoever polled
// first after a slot was freed took it, and a run waited 2 h while later ones got in (2026-11-30).
const WAIT_RE = /^wait-\d+-(\d+)$/;
export const STALE_WAIT_MS = 60000;   // a place not rewritten for this long is given up: its pid may belong to someone else by now
// -> true when a live run came before `mine` (null = not queued yet, so every waiter came before it). Drops abandoned places.
function behind(dir, mine) {
  for (const name of readdirSync(dir).sort()) {
    const m = WAIT_RE.exec(name);
    if (!m) continue;
    if (name === mine) return false;
    const f = path.join(dir, name);
    try {
      if (alive(Number(m[1])) && Date.now() - statSync(f).mtimeMs < STALE_WAIT_MS) return true;
      unlinkSync(f);
    } catch {}   // gone since the listing
  }
  return false;
}

// -> release(). Polls every 2 s, the lane every 250 ms: a checkout older than the reservation can still hold its ticket, and
// the lane then gets the next free one ahead of the runs already waiting. Prints once why it waits, then how long it did.
export async function ticket({ dir = process.env.TEST_SLOT_DIR || path.join(os.tmpdir(), 'mycodebox-test-slots'),
  slots = Number(process.env.TEST_SLOTS) || 2, lane = false, pid = process.pid, log = console.log, pollMs = lane ? 250 : 2000 } = {}) {
  mkdirSync(dir, { recursive: true });
  const mine = slotsFor(slots, lane);
  let told = 0;
  const arrived = `wait-${String(Date.now()).padStart(15, '0')}-${pid}`;
  let queued = null;   // the lane takes no place: it has its own slot
  const got = (f, i) => {
    if (queued) try { unlinkSync(path.join(dir, queued)); } catch {}
    if (told) log(`test-run: got a ticket after ${Math.round((Date.now() - told) / 1000)} s`);
    const kept = lane && slots > 1 ? path.join(dir, `slot-${slots - 1}`) : '';
    return () => {
      try { if (readFileSync(f, 'utf8') === String(pid)) { if (f === kept) writeFileSync(f, KEPT); else unlinkSync(f); } } catch {}
      // a lane run that had the shared slot marks the kept one too, if nobody holds it
      if (kept && f !== kept) try { writeFileSync(kept, KEPT, { flag: 'wx' }); } catch {}
    };
  };
  for (;;) {
    const turn = lane || !behind(dir, queued);
    for (let k = 0; turn && k < mine.length; k++) {
      const i = mine[k];
      const f = path.join(dir, `slot-${i}`);
      try { closeSync(openSync(f, 'wx')); writeFileSync(f, String(pid)); return got(f, i); }
      catch {}
      let owner = 0;
      let text = '';
      try { text = readFileSync(f, 'utf8'); owner = Number(text) || 0; } catch {}   // freed since the open failed
      if (lane && text === KEPT) { writeFileSync(f, String(pid)); return got(f, i); }
      if (owner && !alive(owner)) { try { unlinkSync(f); } catch {} k--; }   // dead holder: take the slot over
    }
    if (!lane) { queued = arrived; writeFileSync(path.join(dir, queued), ''); }
    if (!told) {
      log(`test-run: waiting for a ticket: the ${mine.length} of ${slots} this ${lane ? 'lane ' : ''}run may take ${mine.length > 1 ? 'are' : 'is'} in use`
        + (!lane && slots > 1 ? " (one is kept for the integration lane)" : ''));
      told = Date.now();
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

export const ALSO_LINE = 'test-run: asked to run too:';   // lane-red-run.js reads it
export const scopeLine = (scope) => `ℹ scope ${scope}`;

// Copies what is appended to `file` onto `out` until end(), which resolves once everything is handed over.
export function follow(file, out, { everyMs = 300 } = {}) {
  const fd = openSync(file, 'r'), buf = Buffer.alloc(65536);
  let pos = 0;
  const pump = () => { for (let n; (n = readSync(fd, buf, 0, buf.length, pos)) > 0; pos += n) out.write(Buffer.from(buf.subarray(0, n))); };
  const timer = setInterval(pump, everyMs);
  return { end: () => { clearInterval(timer); pump(); closeSync(fd); return new Promise((r) => out.write('', () => r())); } };
}

// A test that is killed or force-exited never runs its after(): its private tmux servers and stand-in agents then live on for
// days (2026-11-30). When the run ends, whatever it started and left is ended here. Only this run's: a process whose TMPDIR or
// working folder is the run's own temp folder (or inside it). A command line that merely names the folder is not enough.
export function leftoversOf(dir, proc = '/proc') {
  const inside = (p) => p === dir || p.startsWith(dir + '/');
  const out = [];
  let pids = [];
  try { pids = readdirSync(proc).filter((n) => /^\d+$/.test(n)).map(Number); } catch { return out; }
  for (const pid of pids) {
    if (pid === process.pid) continue;
    let own = false;
    try { own = readFileSync(`${proc}/${pid}/environ`, 'utf8').split('\0').some((v) => v.startsWith('TMPDIR=') && inside(v.slice(7))); } catch { /* not ours to read, or gone */ }
    if (!own) { try { own = inside(readlinkSync(`${proc}/${pid}/cwd`).replace(/ \(deleted\)$/, '')); } catch { /* same */ } }
    if (own) out.push(pid);
  }
  return out;
}
export async function endLeftovers(dir, { graceMs = 1000 } = {}) {
  const found = leftoversOf(dir);
  if (!found.length) return 0;
  const signal = (pids, sig) => { for (const p of pids) { try { process.kill(p, sig); } catch { /* gone */ } } };
  signal(found, 'SIGTERM');
  await new Promise((r) => setTimeout(r, graceMs));
  signal(leftoversOf(dir), 'SIGKILL');
  return found.length;
}

// Whoever read our output can go first: a dashboard restart takes the pipes of a lane run with it. Unhandled, the next write (EPIPE)
// ended this process at once: no leftover sweep, and the tests ran on with nothing left to stop them, as the next server no longer
// found the run's leader (2026-11-30). So it counts as an order to stop: end the tests, then clean up as after any run.
export function readerGone(streams) {
  const gone = new AbortController();
  for (const s of streams) s.on('error', (e) => { if (e.code !== 'EPIPE') throw e; gone.abort(); });
  return gone.signal;
}

// The durations of the test files (owner 2026-12-03): "why is the test slow" was answered by hand, reading the lane's log. Node's own
// reporters do not name the file a test belongs to, so a run that is asked for the durations asks node for the junit report (every
// case carries its file) and sums the times per file. The ten slowest are printed on one line.
export const SLOWEST_LINE = 'test-run: slowest test files:';
export function slowestFiles(xml, n = 10) {
  const times = new Map();
  for (const m of String(xml || '').matchAll(/<testcase\b([^>]*)\/?>/g)) {
    const time = /time="([\d.]+)"/.exec(m[1])?.[1];
    const file = /file="([^"]+)"/.exec(m[1])?.[1];
    if (!time || !file) continue;
    const rel = file.replace(/\\/g, '/').split('/').slice(-2).join('/');
    times.set(rel, (times.get(rel) || 0) + Number(time) * 1000);
  }
  return [...times.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([file, ms]) => ({ file, ms: Math.round(ms) }));
}
export const slowestLine = (files) => files.length
  ? `${SLOWEST_LINE} ${files.map((f) => `${f.file} (${(f.ms / 1000).toFixed(1)} s)`).join(', ')}`
  : '';

async function runNode(root, files, env, tmp, cut) {
  // node writes to a file, which we forward: with --test-force-exit its writes still queued on a pipe are lost at exit, and with them
  // the failure list and the totals (2026-11-29: a red lane run named no failing test). Each file's own results: test-blocking-stdio.js
  const outFile = path.join(tmp, 'test-run.out');
  const outFd = openSync(outFile, 'w');
  const forward = follow(outFile, process.stdout);
  // the durations of the files (TEST_DURATIONS=1): the junit report is the only node report that names the file of a test
  const junit = env.TEST_DURATIONS ? path.join(tmp, 'durations.xml') : '';
  const reporters = junit ? ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=junit', `--test-reporter-destination=${junit}`] : [];
  const child = spawn(process.execPath, ['--import', new URL('./test-blocking-stdio.js', import.meta.url).href, '--test', `--test-concurrency=${concurrencyOf(env)}`, '--test-timeout=300000', '--test-force-exit', ...reporters, ...files],   // 3 files at once (Node's default is cores - 1 = 5: two big runs started 10 files and their servers, 2026-11-26)

    { cwd: root, stdio: ['inherit', outFd, outFd], env });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
  cut.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
  let killedBy = null;
  const code = await new Promise((r) => child.on('exit', (c, s) => { killedBy = s; r(c ?? (s ? 1 : 0)); }));
  closeSync(outFd);
  await forward.end();
  if (killedBy) console.log(`test-run: the test runner was ended by ${killedBy}: its output stops where it was`);
  if (junit) {
    let xml = ''; try { xml = readFileSync(junit, 'utf8'); } catch { /* no report: no durations */ }
    const slow = slowestFiles(xml);
    if (slow.length) console.log(slowestLine(slow));
  }
  return code;
}

// suggestion 16 (2026-12-03): a checkout without its packages (a worktree made by hand, not by cbsession) failed every server
// test on "Cannot find package 'ws'", one by one, which read like real failures. The run stops first with the fix instead.
// A package counts when node_modules/<name>/package.json is there (a dangling symlink to another checkout's does not).
export function missingPackages(root) {
  let pkg; try { pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return []; }
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => !existsSync(path.join(root, 'node_modules', n, 'package.json')));
}
export const missingLine = (root, names) => `test-run: packages not installed in ${root} (${names.join(', ')}): run \`npm ci\` there first `
  + "(never symlink another checkout's node_modules: npm ci empties the link's target); no test was run";

async function main() {
  const cut = readerGone([process.stdout, process.stderr]);
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const all = tests(root);
  const args = process.argv.slice(2).filter((a) => a !== '--');
  let files, why, plugins = [];
  if (args.length) { files = args; why = 'files given'; }
  else if (process.env.TEST_SCOPE === 'full') { files = all; why = 'TEST_SCOPE=full'; plugins = allPlugins(root); }
  else {
    const { base, changed } = changedPaths(root);
    plugins = pluginsOf(changed, root);
    const s = select(changed, all, (t) => readFileSync(path.join(root, t), 'utf8'), browserFiles(root),
      (f) => { try { return statSync(path.join(root, f)).isFile(); } catch { return false; } });   // what exists, without reading it
    if (s.full) { files = all; why = `full: ${s.full}`; }
    else { files = s.files; why = `changed-only vs ${base}; the full suite runs daily on main`; }
  }
  // TEST_ALSO: the lane asks the run after a deploy to prove the files an earlier one failed (lane-red-run.js reads the line)
  const also = args.length ? [] : (process.env.TEST_ALSO || '').split(/\s+/).filter((f) => all.includes(f));
  if (also.length) files = [...new Set([...files, ...also])].sort();
  const scope = `${files.length} of ${all.length} test files (${why})${plugins.length ? ` + plugin tests of ${plugins.join(', ')}` : ''}`;
  console.log(`test-run: ${scope}`);
  if (!files.length && !plugins.length) return 0;
  const missing = missingPackages(root);
  if (missing.length) { console.log(missingLine(root, missing)); return 1; }
  // not handed on: a run started from inside a test is not the lane's turn
  const { TEST_LANE, TEST_ALSO, ...env } = process.env;
  const release = files.length >= BIG_RUN ? await ticket({ lane: laneRun(process.env) }) : () => {};
  const tmp = makeTmp('r-');   // short: unix socket paths under it must stay < 104 chars; marked, so health-watch sweeps a leftover
  let code = files.length && !cut.aborted ? await runNode(root, files, { ...env, TMPDIR: tmp }, tmp, cut) : 0;
  if (plugins.length && await runPlugins(root, plugins, { env: { ...env, TMPDIR: tmp }, lane: laneRun(process.env), signal: cut })) code ||= 1;
  const left = await endLeftovers(tmp);
  if (left) console.log(`test-run: ended ${left} process(es) the tests left running`);
  release();
  rmSync(tmp, { recursive: true, force: true });
  // again under node's totals, in their "ℹ" form: a `tail` or `grep ℹ` of the run shows what the pass count covers (2026-11-28:
  // changed-only totals of 1346, 1218 and 50 read as a shrinking full suite)
  if (also.length) console.log(`${ALSO_LINE} ${also.join(' ')}`);
  console.log(scopeLine(scope));
  return cut.aborted ? code || 1 : code;   // a cut run never passed
}
// exitCode, not exit(): our own writes to a pipe must drain too
if (isEntry(import.meta.url, process.argv[1])) process.exitCode = await main();
