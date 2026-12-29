// The integration lane (round 13, docs/v2/INTEGRATION-LANE.md): sessions hand a pushed branch to the server; one worker per
// repository merges it into the current remote target in a fresh worktree of the lane's OWN clone, runs the repo's tests,
// pushes with a compare-and-swap, waits for CI on that exact commit and queues the deploy when asked. Every transition goes
// to notify(request, event). Everything outside (git, the shell, CI, the deploy queue, the merge floor) is injected.
//
// Final states: merged | deployed | returned (reason + tail) | returned_after_deploy (live UI review failed) | merged_ci_red | merged_ci_superseded | deploy_failed | cancelled.
// A merge that reached the target is never reverted here: CI red / deploy failed are reported and the manager decides.
// merged_ci_superseded is the other half of "CI red": the run was CANCELLED because a newer commit landed on the target, so
// CI runs on that newer tip and this commit was never verified on its own. Nothing to fix, and the session must not branch again.
// Durable: <state>/integration/requests.jsonl, full requests and change lines (format: integration-log.js). A request found `running` at start is
// resumed from its recorded progress: fetch / merge / test are idempotent (fresh worktree), the push is re-checked by reading
// the remote, CI and the deploy continue where they were.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { readRequests, createRequestWriter, compactRequests } from './integration-log.js';
import { startDetached, waitDetached } from './lane-detached-run.js';
import { spawn, execFile, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reportVerdict, reportCandidates, fingerprintGate, parseFingerprintPaths, FINGERPRINT_PATHS_FILE, FINGERPRINT_PATHS_PLACEHOLDER, gitFacts, mergeFloor, isConvention, matchesAny, isDocFile, isDocsIndexManifest, migrationReasons, APPROVABLE, sensitivePath, CRITICAL_PATHS_FILE, parseCriticalPaths, criticalTouched } from './merge-policy.js';
import { mergeReleaseNote } from './release-note-merge.js';
import { bumpManifests } from './release-version.js';
import { dedupeList, mergeUnionList } from './union-list-merge.js';
import { cleanupWorktree } from './worktree-cleanup.js';
import { isTaskId } from './tasks.js';
import { duplicateTaskNumbers, duplicateReason, TASK_DIR } from './task-number.js';
import { attribute, createLedgerTailReader, rowCwdMatchesWorktree } from './usage-window.js';
import { createUiReview, parseUiReview, touchesVisual, uiReviewLines } from './ui-review-lane.js';
import { deployFlag, isFinal } from './integration-notify.js';
import { STUCK_AFTER_MS, ownerOf, redReturn, anyRedReturn, provableFailures, ranAsAsked, filesToProve, mayClear, openFixFor, pickFixer } from './lane-red-run.js';
import { resolveConflicts, createCheapChain, MAX_FILES as MAX_CHEAP_FILES } from './conflict-resolver.js';
import { isFrontendFile } from './proof-risk.js';
import { approverPrompt, splitDiff, exclusionOf, buildApproverDiff, redactSecrets } from './ai-approver.js';

export const FINAL = Object.freeze(['merged', 'deployed', 'returned', 'merged_ci_red', 'merged_ci_superseded', 'deploy_failed', 'returned_after_deploy', 'cancelled']);

// A test run never calls a model: it would cost tokens and make the suite slow and flaky. The node test runner sets
// NODE_TEST_CONTEXT in the child that runs the file; the file name covers a test run started without the runner.
const inTest = () => !!process.env.NODE_TEST_CONTEXT || /[\\/][^\\/]*\.test\.[cm]?js$/.test(String(process.argv[1] || ''));
// A request is settled when it is final AND the lane has no work left for it: a request that is deployed but whose test
// after the deploy has not run yet is not settled (owner 2026-12-02: `integrate wait` returned at the deploy, so the
// session read the status again for the result of that test).
// A repo with `waitForTestAfter: false` (mycodebox: "ship first, test after") settles at the deploy: the session is free at once, and a red
// test after the deploy still reaches it as a message (owner 2026-12-03: every session waited a median 7.5 min, up to 20, for that test).
export const requestSettled = (r, repoCfg) => FINAL.includes(r?.state) && (r?.testAfter !== 'pending' || repoCfg?.waitForTestAfter === false);
export const STATES = Object.freeze(['queued', 'running', ...FINAL]);
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCOPES = new Set(['frontend', 'server', 'server+frontend', 'host', 'full']);   // the deploy queue's scopes
// What a deploy scope reaches: sets, not a width order. frontend, server and host are independent targets; `server+frontend` covers two, only `full` all three
// (bug-51061123: a host deploy ended a frontend request as "deployed" though the frontend target never moved).
const SCOPE_REACH = Object.freeze({ frontend: ['frontend'], server: ['server'], 'server+frontend': ['frontend', 'server'], host: ['host'], full: ['frontend', 'server', 'host'] });
export const scopeCovers = (a, b) => !!SCOPE_REACH[a] && !!SCOPE_REACH[b] && SCOPE_REACH[b].every((t) => SCOPE_REACH[a].includes(t));
// The one scope that deploys both: the one that covers the other, else the narrowest that reaches both.
export const scopeUnion = (a, b) => scopeCovers(a, b) ? a : scopeCovers(b, a) ? b
  : ['server+frontend', 'full'].find((s) => scopeCovers(s, a) && scopeCovers(s, b)) || 'full';
// Does a push to the target branch start a GitHub workflow? Only two answers are a sure "no": the file has no `push` event, or
// its push has a tag filter and no branch filter. Branch and path filters are not evaluated, and anything unread is a yes.
export function pushStartsRun(yaml) {
  const lines = String(yaml || '').split('\n').map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd());
  const at = lines.findIndex((l) => /^(on|"on"|'on'):/.test(l));
  if (at < 0) return true;
  const inline = lines[at].slice(lines[at].indexOf(':') + 1).trim();
  if (inline) return /\bpush\b|[{&*|>]/.test(inline) || (inline.startsWith('[') && !inline.endsWith(']'));
  const block = [];
  for (const l of lines.slice(at + 1)) { if (/^[^\s-]/.test(l)) break; if (l) block.push(l); }
  if (!block.length) return true;
  const depth = (l) => l.length - l.trimStart().length;
  const top = depth(block[0]);
  for (let i = 0; i < block.length; i++) {
    if (depth(block[i]) > top) continue;
    const m = /^(?:- +)?([a-z_]+)(:.*)?$/.exec(block[i].trim());
    if (!m || depth(block[i]) < top) return true;
    if (m[1] !== 'push') continue;
    if ((m[2] || '').slice(1).trim()) return true;
    const sub = [];
    for (const l of block.slice(i + 1)) { if (depth(l) <= top) break; sub.push(l.trim()); }
    const has = (re) => sub.some((l) => re.test(l));
    if (!has(/^tags(-ignore)?:/) || has(/^branches(-ignore)?:/)) return true;
  }
  return false;
}
// A queued request waits this long without changing before the lane picks it: a session that pushes commit after commit and
// re-requests must not restart the target's CI once per commit (2026-10-20: three merges of one branch in three minutes).
export const DEFAULT_SETTLE_MS = 60_000;
// A branch with no request of its own in this long is not mid-burst: its first request skips the settle window (2026-11-03,
// median queue wait was exactly the 60 s settle). A re-request inside the window still settles, so the CI-per-commit guard holds.
export const DEFAULT_SETTLE_QUIET_MS = 10 * 60_000;
// The identity the lane commits as (both author and committer) unless the lane config overrides it: Vercel Hobby refuses
// deploys of commits whose author is not a project member. A no-reply address, never a personal email.
export const DEFAULT_LANE_IDENTITY = Object.freeze({ name: "Joachim N'DOYE", email: '405908+angelstreet@users.noreply.github.com' });
// Accepts "Name <email>" or { name, email }; invalid input is reported, never silently used. -> { identity } | { identity: null } | { error }
export function parseLaneIdentity(raw) {
  if (raw == null) return { identity: null };
  let name, email;
  if (typeof raw === 'string') {
    const m = /^\s*([^<>\r\n]+?)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/.exec(raw);
    if (!m) return { error: 'must be "Name <email>" or { name, email }' };
    name = m[1].trim(); email = m[2].trim();
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    if (typeof raw.name !== 'string' || typeof raw.email !== 'string') return { error: 'must be "Name <email>" or { name, email }' };
    name = raw.name.trim(); email = raw.email.trim();
  } else return { error: 'must be "Name <email>" or { name, email }' };
  if (!name || /[<>\0\r\n]/.test(name)) return { error: 'invalid name' };
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(email)) return { error: 'invalid email' };
  return { identity: { name, email } };
}
const MAX_SETTLE_MS = 3_600_000;
const MAX_PUSH_TRIES = 3;
// Pushes rejected because only docs no test opens landed meanwhile (the docs side lane) re-merge without a test: at most this many more.
const MAX_ABSORBED = 5;
// The doc-read recorder (scripts/doc-reads.py, inotify): Linux with python3 only; elsewhere every move re-tests as before.
const DOC_READS_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'scripts', 'doc-reads.py');
export function defaultDocReads() {
  if (process.platform !== 'linux' || !fs.existsSync(DOC_READS_SCRIPT)) return null;
  try { return spawnSync('python3', ['-c', ''], { timeout: 10_000 }).status === 0 ? `python3 ${sq(DOC_READS_SCRIPT)}` : null; } catch { return null; }
}
const MIGRATION_REASON = /^touches a migration: /;   // the path-based floor line the effect-based migration reasons replace
// suggestion 2 (2026-12-03): a request whose only floor reasons are destructive migrations is held for the owner, not returned
export const DESTRUCTIVE_MIGRATION_REASON = /^migration is destructive: /;
// A request queued for a cloud session (`--mac cloud-<label>`). Its install and tests run sandboxed. It is not an approval by
// itself (owner 2026-12-05): a cloud branch is one queued with a cloud-* label, or one the cloud session log names (r.cloudLog).
export const isCloudRequest = (r) => !!r?.cloudLog || (r?.origin === 'external' && /^cloud-/i.test(String(r.externalLabel || '')));
const cloudLabel = (r) => (r?.origin === 'external' && /^cloud-/i.test(String(r.externalLabel || '')) ? r.externalLabel : `cloud-${r?.cloudLog}`);
// Fail-closed reading of a reviewer's answer (the AI approver, and formerly the cloud-branch reviewer). A cut diff, a dependency
// or lock file, any flag, an unreadable answer or no answer is not a pass.
export const CLOUD_REVIEW_DEPS_RE = /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|\.npmrc|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|Pipfile(?:\.lock)?|setup\.(?:py|cfg)|go\.(?:mod|sum)|Cargo\.(?:toml|lock)|Gemfile(?:\.lock)?)$/;
export function cloudVerdict(answer, { truncated = false, files = [] } = {}) {
  const text = String(answer?.ok ? answer.text || '' : '');
  const line = (k) => (text.match(new RegExp(`^\\s*${k}:\\s*(.*)$`, 'im')) || [])[1]?.trim() || '';
  const verdict = line('VERDICT').toLowerCase().replace(/[^a-z]/g, '');
  const flagsRaw = line('FLAGS');
  const flags = /^(?:none\.?)?$/i.test(flagsRaw) ? [] : flagsRaw.split(/\s*,\s*/).filter(Boolean).slice(0, 12);
  const summary = line('SUMMARY').slice(0, 600);
  const ask = /^(?:none\.?)?$/i.test(line('ASK')) ? '' : line('ASK').slice(0, 800);
  const deps = files.filter((f) => CLOUD_REVIEW_DEPS_RE.test(f));
  const why = !answer?.ok ? `no answer from the reviewer${answer?.error ? ` (${String(answer.error).slice(0, 80)})` : ''}`
    : truncated ? 'the diff was cut: the reviewer did not read all of it'
    : deps.length ? `dependency or lock file changed: ${deps.slice(0, 5).join(', ')}`
    : !['pass', 'return'].includes(verdict) || !/^\s*FLAGS:/im.test(text) ? 'unreadable answer (no VERDICT / FLAGS line)'
    : flags.length ? `flags: ${flags.join(', ')}`
    : verdict !== 'pass' ? `the reviewer returned it${summary ? `: ${summary}` : ''}`
    : null;
  // a refusal about the change itself (a flag or a return), which its author can fix or explain; not a cut, a lock file or an unreadable answer
  const refused = !!why && (why.startsWith('flags: ') || why.startsWith('the reviewer returned it'));
  return { pass: !why, why: why || 'pass', flags, summary, ask, refused, verdict: verdict || null };
}
export const INSTALL_CMD = 'npm ci --no-audit --no-fund';
// A cloud branch's code runs sandboxed on codebox (Fable review of the cloud merge flow, 2026-11-30, change 1): bubblewrap, the
// home dir and /tmp hidden, node and the repo's git dir read-only, only the worktree, its temp state and the test slots
// writable, no network for the tests, and the install with --ignore-scripts. Host pids are kept so test-run.js tickets hold.
export const CLOUD_INSTALL_CMD = `${INSTALL_CMD} --ignore-scripts`;
// The python user site (pip --user packages: pytest 9 / pluggy 1.6 on codebox) lives under the hidden /home: without it the sandboxed
// `python3 -m pytest` fell back to the system pytest 7.2 / pluggy 1.0 and tests/conftest.py failed on `hookimpl(wrapper=True)`
// (int-1a23c899fe83a9899, 2026-12-03). Bound read-only and put on PYTHONPATH; the real HOME stays hidden. -> path | null
export function pythonUserSite() {
  try {
    const r = spawnSync('python3', ['-c', 'import site;print(site.getusersitepackages())'], { timeout: 10_000, encoding: 'utf8' });
    const p = r.status === 0 ? r.stdout.trim() : '';
    return p && path.isAbsolute(p) && fs.existsSync(p) ? p : null;
  } catch { return null; }
}
export function sandboxCmd(cmd, { bin = 'bwrap', cwd, rw = [], ro = [], home, net = false, nodeDir, pySite } = {}) {
  const a = [bin, '--die-with-parent', '--new-session', '--unshare-user', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try', ...(net ? [] : ['--unshare-net']),
    '--ro-bind', '/', '/', '--tmpfs', '/home', '--tmpfs', '/tmp', '--proc', '/proc', '--dev', '/dev'];
  for (const p of ['/root', '/run/user']) if (fs.existsSync(p)) a.push('--tmpfs', p);
  for (const p of [nodeDir, pySite, ...ro].filter(Boolean)) a.push('--ro-bind', p, p);
  for (const p of rw.filter(Boolean)) a.push('--bind', p, p);
  a.push('--setenv', 'HOME', home, ...(pySite ? ['--setenv', 'PYTHONPATH', pySite] : []), '--setenv', 'PATH', `${nodeDir ? `${nodeDir}/bin:` : ''}/usr/local/bin:/usr/bin:/bin`, '--chdir', cwd, 'sh', '-c', cmd);
  return a.map((x) => `'${String(x).replace(/'/g, "'\\''")}'`).join(' ');
}
// -> true when the sandbox starts here (bwrap present and user namespaces allowed); a cloud branch never runs without it.
export function sandboxWorks(bin = 'bwrap') {
  try { return spawnSync(bin, ['--unshare-user', '--ro-bind', '/', '/', 'true'], { timeout: 10_000 }).status === 0; } catch { return false; }
}
const coded = (code, message, extra) => Object.assign(new Error(message), { code, ...extra });
// Remote URLs may carry credentials: never let them into a tail, a reason or a notice.
const redact = (t) => String(t ?? '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/gi, '$1***@');
export const tailOf = (text, lines = 60, chars = 6000) => redact(String(text ?? '')).split('\n').slice(-lines).join('\n').slice(-chars).trim();
// Red tests: the node test runner's `✖ failing tests:` block (names, assertions, own stack frames) matters more than the
// last lines, which a long block or trailing npm noise pushes out. -> { tail, failing: [names] }; plain tail without one.
// pytest's failures: the FAILED / ERROR lines under its last "short test summary info" header -> [{ id, file }]. Any such line
// that does not name a test file of the tree gives [] (never guess). A script's own FAILED lines carry no header (VirtualPyTest
// lane_guards.py, which already compares with the target itself).
export function pytestFailures(text) {
  const lines = String(text ?? '').split('\n');
  const i = lines.findLastIndex((l) => /^=+ short test summary info =+\s*$/.test(l));
  if (i < 0) return [];
  const found = new Map();
  for (const l of lines.slice(i + 1)) {
    const m = /^(?:FAILED|ERROR) (.+?)(?: - .*)?\s*$/.exec(l);
    if (!m) continue;
    const file = m[1].split('::')[0];
    if (!file.endsWith('.py') || /\s/.test(file) || path.isAbsolute(file) || file.startsWith('-') || file.split('/').includes('..')) return [];
    found.set(m[1], { id: m[1], file });
  }
  return [...found.values()];
}
// The test files of node's "✖ failing tests:" block ("test at <file>:<line>:<col>"), relative to `root` when absolute.
export function failingFiles(text, root = '') {
  const t = String(text ?? ''); const i = t.lastIndexOf('✖ failing tests:');
  if (i < 0) return [...new Set(pytestFailures(t).map((f) => f.file))];
  const pre = root ? `${root.replace(/\/+$/, '')}/` : null;
  return [...new Set(t.slice(i).split('\n').map((l) => /^test at (.+?):\d+:\d+\s*$/.exec(l.trim())?.[1]).filter(Boolean)
    .map((f) => (pre && f.startsWith(pre) ? f.slice(pre.length) : f)).filter((f) => !path.isAbsolute(f) && !f.split('/').includes('..')))];
}
// The command that re-runs some test files on the target alone: `baseTest` from the config, else `<test> --` for a test command
// that ends in npm test, else plain pytest for a test command that runs `python3 -m pytest` (VirtualPyTest, 2026-11-30).
// A repo that tests only after the deploy (ship first, test after) has no `test` of its own: the command it runs there is the one
// that re-runs the failing test files on the target alone (mycodebox, 2026-12-03: without this the main red check could not run
// there at all, so a red main always came back as the branch's fault).
export function baseTestCmd(c) {
  if (c.baseTest === false) return null;
  if (c.baseTest) return c.baseTest;
  const cmd = c.test || c.testAfter || '';
  if (/(^|&&\s*)npm (run )?test$/.test(cmd)) return `${cmd} --`;
  const py = /(?:^|&&\s*)(python3?) -m pytest(?=\s|$)/.exec(cmd)?.[1];
  return py ? `${py} -m pytest -q -p no:cacheprovider` : null;
}
// A main_red chain is retried on every move of the target for this long after its first return, then stopped with a notice
// (2026-11-30: a count of 3 was spent by unrelated merges while main stayed red, and the branch was never merged).
export const MAIN_RED_MAX_MS = 24 * 3600e3;
// With no failing test files to name (a test command that is not node's), the whole test command runs on the target instead, only
// when the repo sets its own `baseTest` (a command that always fails cannot be told from a red main). -> command | null (off)
export const baseWholeCmd = (c) => (typeof c.baseTest === 'string' && c.baseTest ? c.baseTest : null);
// Which step of a whole command failed (2026-11-30: a branch's own fault was "main is red" because another step was broken there).
// A plain `a && b && c` chain prints a marker before each step; the last one printed is the step that failed. A command with quotes,
// `;`, `||`, a pipe or any other shell grouping runs as written: splitting it could change what it does.
export function steppedCmd(cmd) {
  const parts = String(cmd ?? '').split('&&').map((p) => p.trim());
  if (parts.length < 2 || parts.some((p) => !p || /['"`\\;|&(){}<>#\n]|\$\(/.test(p))) return cmd;
  return parts.map((p, i) => `echo '[lane step ${i + 1}]' && ${p}`).join(' && ');
}
export const failedStep = (text) => Number([...String(text ?? '').matchAll(/^\[lane step (\d+)\]$/gm)].at(-1)?.[1]) || null;
// The test command the lane runs: marked when the repo's whole-command baseTest is that same command, so both runs name their step.
export const testCmd = (c) => (c.baseTest && c.baseTest === c.test ? steppedCmd(c.test) : c.test);

// The ten slowest test files of a run (owner 2026-12-03): the runner prints them on one line (scripts/test-run.js), because node's own
// reporters do not name the file of a test and "why is the test slow" was answered by hand, reading the log.
export const slowFilesOf = (out) => {
  const m = /test-run: slowest test files: ([^\n]+)/.exec(String(out || ''));
  return m ? m[1].trim() : '';
};

export function testFailure(text, chars = 6000) {
  const t = redact(String(text ?? ''));
  const i = t.lastIndexOf('✖ failing tests:');
  if (i < 0) return { tail: tailOf(t), failing: pytestFailures(t).map((f) => f.id) };
  const block = t.slice(i).split('\n').filter((l) => !/^\s+at .*\bnode:/.test(l));   // runtime-internal frames say nothing
  const failing = [...new Set(block.map((l) => /^\s*✖ (.+?) \([\d.]+m?s\)\s*$/.exec(l)?.[1]).filter(Boolean))];
  const summary = t.slice(0, i).split('\n').filter((l) => /^ℹ (tests|pass|fail|cancelled) /.test(l)).slice(-4);
  let body = block.join('\n').trim();
  const room = chars - summary.join('\n').length - 4;
  if (body.length > room) body = `${body.slice(0, room - 1)}…`;
  return { tail: [body, ...summary].join('\n'), failing };
}

// The whole output of a lane test run, on disk: a step keeps only its last 200k chars and a return only a tail, so a red run
// could name no failure (2026-11-29). Whole lines are redacted before they are written. Best effort: never fails a run.
export const TEST_LOG_KEEP = 60;
export const AFTER_TRIES = 3;   // runs of a test after the deploy that may time out with no failed test before its merges are left untested
export function createTestLog(file, { keep = TEST_LOG_KEEP, max = 20 * 1024 * 1024 } = {}) {
  let carry = '', size = 0, got = false, cut = false, ok = true;
  const attempt = (fn) => { if (ok) try { fn(); } catch { ok = false; } };
  const put = (text) => { if (!text || cut) return; const t = redact(text); attempt(() => fs.appendFileSync(file, t)); size += t.length; cut = size > max; };
  attempt(() => {
    const d = path.dirname(file);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(file, '', { mode: 0o600 });
    const old = fs.readdirSync(d).filter((n) => n.endsWith('.log') && path.join(d, n) !== file)
      .map((n) => ({ p: path.join(d, n), at: fs.statSync(path.join(d, n)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const o of old.slice(Math.max(0, keep - 1))) fs.rmSync(o.p, { force: true });
  });
  return {
    write(chunk) { got = true; const t = carry + chunk; const i = t.lastIndexOf('\n'); carry = t.slice(i + 1); put(t.slice(0, i + 1)); if (carry.length > 1_000_000) { put(carry); carry = ''; } },
    // -> the file, or null when it could not be written. `out`: the result's own output, for a run that streamed nothing.
    end({ out = '', code, timedOut } = {}) {
      if (!got) put(String(out)); else put(carry);
      if (cut) attempt(() => fs.appendFileSync(file, `\n[cut at ${max} bytes; the end of the run follows]\n${redact(out)}`));
      carry = '';
      attempt(() => fs.appendFileSync(file, `\n[lane: exit ${code}${timedOut ? ', timed out' : ''}]\n`));
      return ok ? file : null;
    },
  };
}

// ---- config ------------------------------------------------------------------------------------------------------------
// `settleMs`: whole milliseconds from 0 to an hour, or null when absent/invalid. 0 means "pick a queued request at once".
export function parseSettleMs(v) {
  if (v == null) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= MAX_SETTLE_MS ? n : null;
}
// -> { repos: {key: normalized}, settleMs, laneIdentity, errors: [] }. Unknown keys are ignored; an invalid repo is dropped and reported.
// The global settleMs (top level) is the fallback for every repo without its own; so is the top-level laneIdentity.
export function validateConfig(raw) {
  const repos = {}, errors = [];
  const globalSettle = parseSettleMs(raw?.settleMs);
  if (raw?.settleMs != null && globalSettle == null) errors.push(`settleMs: must be an integer from 0 to ${MAX_SETTLE_MS} ms`);
  const globalLane = parseLaneIdentity(raw?.laneIdentity);
  if (globalLane.error) errors.push(`laneIdentity: ${globalLane.error}`);
  const laneIdentity = globalLane.identity || DEFAULT_LANE_IDENTITY;
  for (const [key, c] of Object.entries(raw?.repos && typeof raw.repos === 'object' ? raw.repos : {})) {
    const bad = (m) => errors.push(`${key}: ${m}`);
    if (!KEY_RE.test(key)) { bad('invalid repo key'); continue; }
    if (!c || typeof c !== 'object') { bad('not an object'); continue; }
    if (typeof c.clone !== 'string' || !path.isAbsolute(c.clone)) { bad('clone must be an absolute path'); continue; }
    const remote = c.remote ?? 'origin', target = c.target ?? 'main';
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(remote)) { bad('invalid remote'); continue; }
    if (!BRANCH_RE.test(target)) { bad('invalid target'); continue; }
    if (c.test != null && (typeof c.test !== 'string' || !c.test.trim())) { bad('test must be a command string or null'); continue; }
    if (c.testAfter != null && (typeof c.testAfter !== 'string' || !c.testAfter.trim())) { bad('testAfter must be a command string or null'); continue; }
    if (c.ci != null && c.ci !== 'github') { bad("ci must be 'github' or null"); continue; }
    const conventionResolver = c.conventionResolver ?? 'take-target';
    if (!['take-target', 'max-plus-one'].includes(conventionResolver)) { bad('invalid conventionResolver'); continue; }
    let deploy = null;
    if (c.deploy?.kind === 'self') {
      // the repo of this very service: pull its live checkout and restart it (selfDeploy below), after every merge
      const raw = typeof c.deploy.liveCheckout === 'string' ? c.deploy.liveCheckout.trim() : '';
      const live = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
      if (!path.isAbsolute(live) || /[#'\n\r]/.test(live)) { bad('deploy.liveCheckout must be an absolute or ~/ path without # or quotes'); continue; }
      const w = c.deploy.restartWaitMin ?? 10;
      if (!Number.isInteger(w) || w < 0 || w > 60) { bad('deploy.restartWaitMin must be an integer from 0 to 60'); continue; }
      deploy = { kind: 'self', liveCheckout: path.normalize(live).replace(/\/+$/, ''), restartWaitMin: w };
    } else if (c.deploy != null) {
      if (typeof c.deploy !== 'object' || typeof c.deploy.env !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(c.deploy.env)) { bad('deploy.env required'); continue; }
      const defaultScope = c.deploy.defaultScope ?? 'full';
      if (!SCOPES.has(defaultScope)) { bad(`deploy.defaultScope must be one of ${[...SCOPES].join(', ')}`); continue; }
      deploy = { env: c.deploy.env, defaultScope };
    }
    const repoLane = c.laneIdentity == null ? { identity: null } : parseLaneIdentity(c.laneIdentity);
    if (repoLane.error) bad(`laneIdentity: ${repoLane.error}`);
    // A convention file is a real path the lane restamps (VERSION.txt): it takes no pattern, because the restamp rule reads
    // one file by name. A pattern here is dropped, so the file behaves like any other conflict and nothing is skipped silently
    // (owner 2026-12-04, TASK-288). A pattern belongs to a regenerate or union group.
    const conventions = (Array.isArray(c.conventions) ? c.conventions : ['VERSION.txt']).filter((x) => typeof x === 'string' && x && !x.includes('*'));
    // Shared files that every merge edits collide on: `unionFiles` keeps both sides' added lines, `regenerate` takes the
    // target's file and lets the repo's own generator rewrite it. Absent = today (only VERSION.txt resolves).
    const safePath = (x) => typeof x === 'string' && !!x.trim() && !path.isAbsolute(x) && !x.split('/').includes('..') && !/[\0\n\r]/.test(x);
    const unionFiles = [];
    if (c.unionFiles != null) {
      if (!Array.isArray(c.unionFiles)) bad('unionFiles must be an array of paths');
      else for (const f of c.unionFiles) { if (safePath(f)) unionFiles.push(f.trim()); else bad(`unionFiles: invalid path ${JSON.stringify(f)}`); }
    }
    const regenerate = [];
    if (c.regenerate != null) {
      if (!Array.isArray(c.regenerate)) bad('regenerate must be an array of { files, cmd }');
      else for (const g of c.regenerate) {
        const files = Array.isArray(g?.files) ? g.files.filter(safePath).map((f) => f.trim()) : [];
        const cmd = typeof g?.cmd === 'string' ? g.cmd.trim() : '';
        // a malformed entry is dropped, not fatal: the file then behaves like any other conflict (the request returns)
        if (!files.length || !cmd || /[\0\n\r]/.test(cmd)) bad('regenerate entries need files: [...] and a non-empty cmd');
        else regenerate.push({ files, cmd });
      }
    }
    const mins = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
    let settle = null;
    if (c.settleMs != null) {
      settle = parseSettleMs(c.settleMs);
      if (settle == null) { bad(`settleMs must be an integer from 0 to ${MAX_SETTLE_MS} ms`); continue; }
    }
    repos[key] = { key, clone: c.clone, remote, target, test: c.test ? c.test.trim() : null, ...(c.testAfter ? { testAfter: c.testAfter.trim() } : {}), ...(typeof c.baseTest === 'string' && c.baseTest.trim() ? { baseTest: c.baseTest.trim() } : c.baseTest === false ? { baseTest: false } : {}), testTimeoutMin: mins(c.testTimeoutMin, 30),
      ci: c.ci ?? null, ciTimeoutMin: mins(c.ciTimeoutMin, 60), deploy, conventions, conventionResolver, unionFiles, regenerate,
      ...(repoLane.identity ? { laneIdentity: repoLane.identity } : {}),
      ...(settle == null ? {} : { settleMs: settle }),
      ...(c.fastLane === false ? { fastLane: false } : {}),
      ...(c.docsSide === false ? { docsSide: false } : {}),
      ...(c.criticalGate === false ? { criticalGate: false } : {}),   // owner 2026-12-04: turns the critical-paths gate off for this repo
      ...(c.testWhileQueued === true ? { testWhileQueued: true } : {}),
      ...(['stacked', 'target', 'off'].includes(c.uiReviewWhileQueued) ? { uiReviewWhileQueued: c.uiReviewWhileQueued } : {}),
      ...(['priority', 'off'].includes(c.uiReviewLockOrder) ? { uiReviewLockOrder: c.uiReviewLockOrder } : {}),
      ...(c.uiReviewKeepOnDocs === false ? { uiReviewKeepOnDocs: false } : {}),
      ...(['wait', 'never'].includes(c.uiReviewInTurn) ? { uiReviewInTurn: c.uiReviewInTurn } : {}),
      // TASK-276 G2. uiReviewOffTurn: a visual request whose verdict is not ready is skipped at its turn (never reviewed inside it);
      // uiReviewMaxSkips: after that many skips it reviews inline as before. batchMax: merge up to N ready requests in one tree, one
      // test, one push (default 5, 1 = off)
      ...(c.uiReviewOffTurn === true ? { uiReviewOffTurn: true } : {}),
      ...(Number.isInteger(c.uiReviewMaxSkips) && c.uiReviewMaxSkips >= 0 && c.uiReviewMaxSkips <= 100 ? { uiReviewMaxSkips: c.uiReviewMaxSkips } : {}),
      ...(Number.isInteger(c.batchMax) && c.batchMax >= 1 && c.batchMax <= 20 ? { batchMax: c.batchMax } : {}),
      ...(c.waitForTestAfter === false ? { waitForTestAfter: false } : {}),   // `integrate wait` returns at the deploy, not after the test after it
      // testAfterDelaySec: how long the lane waits after a deploy before the test after the deploy starts (the default is below).
      // A burst of merges that lands inside it is covered by one run; a longer window means fewer runs, a shorter one less waiting.
      ...(Number.isFinite(Number(c.testAfterDelaySec)) && Number(c.testAfterDelaySec) >= 0 ? { testAfterDelaySec: Number(c.testAfterDelaySec) } : {}),
      ...(Array.isArray(c.uiReviewKeepAlso) ? { uiReviewKeepAlso: c.uiReviewKeepAlso.filter((x) => typeof x === 'string' && x && !x.includes('*')) } : {}),
      ...uiReviewOf(c.uiReview, bad) };
  }
  return { repos, settleMs: globalSettle, laneIdentity, errors };
}
// An invalid uiReview block is reported and dropped: it must not take the whole repo out of the lane.
function uiReviewOf(raw, bad) {
  const u = parseUiReview(raw);
  if (u?.error) { bad(u.error); return {}; }
  return u ? { uiReview: u } : {};
}
export function loadConfig(stateDir) {
  try { return validateConfig(JSON.parse(fs.readFileSync(path.join(stateDir, 'integration.json'), 'utf8'))); } catch { return { repos: {}, settleMs: null, errors: [] }; }
}

const isReleaseNote = (f) => /(^|\/)(?:release_note\/README|RELEASE-NOTES)\.md$/.test(f);
const isFlatNote = (f) => /(^|\/)RELEASE-NOTES\.md$/.test(f);
const RN_SHIPPED = /release note: "## build \d+" (differs from what tag|did not exist at tag)/;

// ---- convention files: the build number -----------------------------------------------------------------------------------
// A convention file (VERSION.txt and friends) carries a build number: the last number of its build line. The build
// line is the file's `current:` / `version:` marker line, else its first bare version line (1, 1.2.3, v2). A
// convention file without a build number (a lockfile, a changelog) has none: the lane leaves such a file alone.
// -> { value, index, len } | null   (the number's value and its position in the text)
export function buildNumber(text) {
  const s = String(text ?? '');
  let off = 0, start = -1, end = -1;
  for (const line of s.split('\n')) {
    const at = off; off += line.length + 1;
    if (/^(current|version)\s*[:=]/i.test(line.trim())) { start = at; end = at + line.length; break; }   // the marker line wins
    if (start < 0 && /^\s*v?\d[\d.+_-]*\s*$/i.test(line)) { start = at; end = at + line.length; }          // else a bare version line
  }
  if (start < 0) return null;
  const nums = [...s.slice(start, end).matchAll(/\d+/g)];
  if (!nums.length) return null;
  const m = nums.at(-1);
  return { value: Number(m[0]), index: start + m.index, len: m[0].length };
}

// The take-target resolution of a convention file: the target's side (main's label), with a build number above
// every number either side used. The merge must never reuse a build number: the deployed version has to move on
// (take-target used to copy main's number into the merge, so the merge deployed as its parent's build). The rest
// of the file (the label, the repo's own history line) stays the target's: the repo's own stamp tool owns that.
// -> the new content | null   (no build number: the caller keeps the file as it is)
// branch: the target branch. A `current:<label>-<YYYY.MM.DD>-<n>` line whose label is not the branch gets the branch
// as its label: a merge made outside the lane (a GitHub pull request, 2026-11-29 virtualpytest #101) left main
// labelled with a feature branch, and take-target then copied that label into every later merge (bug-06b27913).
export function restamp(target, sides = [], branch = null) {
  const mine = buildNumber(target);
  if (!mine) return null;
  let next = mine.value;
  for (const s of sides) { const b = buildNumber(s); if (b && b.value > next) next = b.value; }
  next += 1;
  const t = String(target);
  const out = t.slice(0, mine.index) + String(next) + t.slice(mine.index + mine.len);
  if (!branch) return out;
  return out.replace(/^(current\s*[:=]\s*)(\S+)-(\d{4}\.\d{2}\.\d{2}-\d+)[ \t]*$/m,
    (line, head, label, tail) => (label === branch ? line : `${head}${branch}-${tail}`));
}

// Normalized remote identity so https/ssh/credentialed spellings of one repository compare equal.
export function normalizeRemoteUrl(u) {
  let s = String(u || '').trim();
  if (!s) return '';
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(s);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `${scp[1]}/${scp[2]}`;
  else s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]*@/, '');
  return s.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}

// ---- default injected pieces -------------------------------------------------------------------------------------------
// git(args, { cwd, timeoutMs, env }) -> { code, out, err, timedOut? }; never throws on a non-zero exit. The environment is an
// allowlist (never inherited GIT_AUTHOR_* / GIT_COMMITTER_*); per-call env overrides it.
export function createDefaultGit() {
  const base = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C', GIT_TERMINAL_PROMPT: '0' };   // own runner: orchestration/ must not load at server startup
  return (args, { cwd, timeoutMs = 120_000, env } = {}) => new Promise((resolve) => {
    const child = spawn('git', ['-c', 'pack.threads=2', ...args], { cwd, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });   // few pack threads: the box is memory- and pid-tight
    let out = '', err = '', timedOut = false;
    const t = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    // decoded as a stream, never chunk by chunk: a character split over two pipe chunks became U+FFFD, so the union merge of a
    // 1.8 MB release note changed shipped lines (8 "release note conflict" returns on 2026-11-28, and damaged text on the target)
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
    child.on('close', (code) => { clearTimeout(t); resolve(timedOut ? { code: -1, out, err: 'git timed out', timedOut: true } : { code: code ?? -1, out, err }); });
  });
}
// A branch's tests must not see the service's environment (Langfuse / Jev keys, tokens): an allowlist, not a denylist.
const ENV_KEEP = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TERM', 'TZ', 'TMPDIR', 'CI', 'GHOSTY_STATE_DIR',
  'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME']);
// NODE_TEST_CONTEXT would turn a nested `node --test` into a child reporter of ours (exit 0 on red): never pass it on.
export const scrubEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k, v]) => v != null && k !== 'NODE_TEST_CONTEXT' && (ENV_KEEP.has(k) || /^(LC_|NODE_)/.test(k))));
// A process's start time in clock ticks since boot (/proc/<pid>/stat field 22) and its process group (field 5): with the
// pid they name one process, never a later one that reused the pid. null when the process is gone or there is no /proc.
export function procIdentity(pid) {
  try {
    const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^[^]*\) /, '').split(' ');
    return { ppid: Number(f[1]), pgid: Number(f[2]), start: f[19] };
  } catch { return null; }
}
// run(cmd, { cwd, timeoutMs, env, onData }) -> { code, out, timedOut }. `sh -c`, own process group so a timeout kills the tree.
// groupsDir: every group this run starts is recorded there (<pid>.json: leader start time, server pid) until it ends, so a
// later server stops only groups a lane run started (stopOwnLeftRuns), never a process found by where it runs.
export function createDefaultRun({ groupsDir = null } = {}) {
  return (cmd, { cwd, timeoutMs = 30 * 60_000, env, onData, signal } = {}) => new Promise((resolve) => {
    const child = spawn('sh', ['-c', cmd], { cwd, env: { ...scrubEnv(), ...(env || {}) }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const rec = groupsDir && child.pid ? path.join(groupsDir, `${child.pid}.json`) : null;
    if (rec) {
      const id = procIdentity(child.pid);
      // recorded only while the leader leads its own group: the group is then exactly what this spawn made
      if (id && id.pgid === child.pid) { try { fs.mkdirSync(groupsDir, { recursive: true }); fs.writeFileSync(rec, JSON.stringify({ start: id.start, server: process.pid })); } catch { /* not recorded: never stopped later */ } }
    }
    child.on('close', () => { if (rec) try { fs.rmSync(rec, { force: true }); } catch { /* gone */ } });
    let out = '', timedOut = false;
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    const take = (s) => { out = (out + s).slice(-200_000); try { onData?.(s); } catch { /* observer */ } };
    child.stdout.on('data', take); child.stderr.on('data', take);
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } } };
    const t = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    if (signal) { if (signal.aborted) kill(); else signal.addEventListener('abort', kill, { once: true }); }   // a test run while queued that is no longer wanted
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: `${out}\n${e.message}`, timedOut }); });
    child.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? -1, out, timedOut }); });
  });
}
// 'github' CI: check-runs of the exact commit through `gh api`. status(sha, { clone, remote }) -> success|failure|cancelled|pending|missing|unknown
export function createGithubCi({ exec = (argv, o) => new Promise((resolve) => {
  const c = spawn(argv[0], argv.slice(1), { cwd: o?.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = ''; c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8'); c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
  const t = setTimeout(() => c.kill('SIGKILL'), 30_000);
  c.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
  c.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? -1, out, err }); });
}), git = createDefaultGit() } = {}) {
  return {
    async status(sha, { clone, remote = 'origin' } = {}) {
      const u = await git(['remote', 'get-url', remote], { cwd: clone });
      const slug = /[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/.exec(u.out.trim())?.[1];
      if (u.code !== 0 || !slug || !/^[0-9a-f]{40,64}$/.test(sha)) return 'unknown';
      const r = await exec(['gh', 'api', `repos/${slug}/commits/${sha}/check-runs?per_page=100`], { cwd: clone });
      if (r.code !== 0) return 'unknown';
      let j; try { j = JSON.parse(r.out); } catch { return 'unknown'; }
      const runs = Array.isArray(j.check_runs) ? j.check_runs : [];
      if (!runs.length) return 'missing';
      if (runs.some((x) => ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(x.conclusion))) return 'failure';
      if (runs.some((x) => x.status !== 'completed')) return 'pending';   // a re-run in flight: the conclusion is not final yet
      // GitHub cancels the running check when a newer push lands on the same ref: that is a supersede, not a failure.
      if (runs.some((x) => x.conclusion === 'cancelled')) return 'cancelled';
      return 'success';
    },
  };
}
// Stop the process groups recorded in groupsDir by an earlier server's runs; drop records that no longer name a live leader.
// A group is signalled only when its leader has the recorded start time and is still its group's leader. -> groups stopped.
export function stopOwnLeftRuns(groupsDir, { log = () => {}, self = process.pid, kill = (g, s) => process.kill(-g, s) } = {}) {
  let names; try { names = fs.readdirSync(groupsDir).filter((n) => /^\d+\.json$/.test(n)); } catch { return 0; }
  let n = 0;
  // never this server, its own group or any ancestor (a parent that leads its own group, e.g. the tmux server or `node --test`),
  // whatever a record says: the pgid+start check alone let a record naming the parent through when the parent leads a group
  const spare = new Set([self]);
  for (let p = self, i = 0; p > 1 && i < 64; i += 1) { const id = procIdentity(p); if (!id) break; if (i === 0) spare.add(id.pgid); spare.add(id.ppid); p = id.ppid; }
  for (const name of names) {
    const pid = Number(name.slice(0, -5)), file = path.join(groupsDir, name);
    let rec; try { rec = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { rec = null; }
    if (rec && rec.server === self) continue;   // this server's own run
    const id = procIdentity(pid);
    if (rec && id && pid > 1 && !spare.has(pid) && id.pgid === pid && String(id.start) === String(rec.start)) {
      try { kill(pid, 'SIGTERM'); n += 1; log('stopped a lane run left by the previous server', pid); } catch { /* already gone */ }
    }
    try { fs.rmSync(file, { force: true }); } catch { /* gone */ }
  }
  return n;
}
export const RESTART_RETRIES = 3;
// Files of the lease registry (it runs on its own host, outside the ghosty deploy); a change to one installs via scripts/registry-install.sh.
const REGISTRY_FILES = ['lease-service.js', 'lease-routes.js', 'catchup-supersede.js', 'lease-equivalence.js', 'scripts/lease-serve.js'];
// The installed client script (a plain COPY, e.g. ~/.local/bin/integrate) after a self deploy (2026-11-30: it stayed a version
// behind and told a main_red return to fix and re-request). Only a plain file that differs is replaced: a missing one is not
// installed, a link is left alone. Checked with `sh -n`, previous copy kept as <dest>.bak, installed by rename (a running one
// keeps its old file). -> 'updated' | null (nothing to do); throws on failure, leaving the installed copy as it was.
export function refreshCopy(src, dest) {
  let st; try { st = fs.lstatSync(dest); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (!st.isFile() || !fs.existsSync(src)) return null;
  const want = fs.readFileSync(src);
  if (want.equals(fs.readFileSync(dest))) return null;
  const syn = spawnSync('sh', ['-n', src], { encoding: 'utf8', timeout: 30_000 });
  if (syn.status !== 0) throw new Error(`sh -n ${src} failed: ${String(syn.stderr || syn.error?.message || '').trim().slice(0, 200)}`);
  const next = `${dest}.new.${process.pid}`;
  try {
    fs.copyFileSync(dest, `${dest}.bak`);
    fs.writeFileSync(next, want); fs.chmodSync(next, 0o755);
    fs.renameSync(next, dest);
  } finally { fs.rmSync(next, { force: true }); }
  return 'updated';
}
// Self-deploy restart. ONLY scripts/safe-restart.sh restarts anything (it restarts the systemd service and waits for idle);
// tmux is used solely to launch that script outside our cgroup, never to kill or respawn a session or process.
// The lane runs inside the service that scripts/safe-restart.sh restarts, and the unit sets
// NoNewPrivileges, so the script's `sudo systemctl restart` cannot run from a child of ours. The tmux server lives outside
// the service (its own unit and cgroup, no NoNewPrivileges) and is where sessions already run safe-restart: `run-shell -b`
// runs it there, so it outlives our stop and may sudo. Output goes to `log`, the exit code to `exit` (atomic rename).
// restart({ cwd, waitMin, log, exit, pid }) -> { ok, error? }
const sq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
export function restartCommand({ cwd, waitMin, log, exit, pid }) {
  // `pid`: the shell's own pid is written first, so a later self deploy can tell a waiter that is still waiting from a dead one
  return `cd ${sq(cwd)} && ${pid ? `echo $$ >${sq(pid)} && ` : ''}./scripts/safe-restart.sh --wait ${Number(waitMin) || 0} >${sq(log)} 2>&1; echo $? >${sq(`${exit}.tmp`)} && mv ${sq(`${exit}.tmp`)} ${sq(exit)}`;
}
export function createTmuxRestart({ tmux = process.env.TMUX_BIN || 'tmux' } = {}) {
  return (o) => new Promise((resolve) => {
    const cmd = restartCommand(o);
    if (cmd.includes('#')) { resolve({ ok: false, error: 'a path contains #, which tmux would expand' }); return; }
    execFile(tmux, ['run-shell', '-b', cmd], { timeout: 15_000 }, (e, _o, err) => resolve(e ? { ok: false, error: String(err || e.message).trim().slice(0, 300) } : { ok: true }));
  });
}
// A launched waiter is alive while its pid file names a live process whose command line is still the safe-restart shell
// (a recycled pid is another command). Unreadable /proc (not Linux): the signal-0 probe alone.
export function waiterAlive(pidFile) {
  let pid; try { pid = parseInt(fs.readFileSync(pidFile, 'utf8'), 10); } catch { return false; }
  if (!Number.isInteger(pid) || pid < 2) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('safe-restart'); } catch { return true; }
}
// The restarted service answers. -> boolean
export const defaultHealth = (base = `http://127.0.0.1:${Number(process.env.PORT || 7777)}`) => async () => {
  try { const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) }); return r.ok; } catch { return false; }
};

// Round 7 merge floor with the lane as the tester (its own test run replaces the session's test report).
// `approveInfra` (a manager approval on the request) drops ONLY the CI/deploy/infra-path reason; `infra` tells the lane when that
// was the floor's only reason, so it can ask the manager instead of bouncing the branch.
// Q199: a migration merges by EFFECT. An additive-only migration (CREATE TABLE / CREATE INDEX / ADD COLUMN) merges with the manager's
// approval AND the --migration-applied attestation (the lane cannot read the target DB, so the manager says the objects are there);
// a destructive one is held for the owner's approval with the construct that makes it so (suggestion 2: no longer only returned).
export async function defaultMergeEval({ cwd, branch, branchSha, target, remote, conventionFiles, listMerges = null, approveInfra = false, migrationApplied = false, optOut = [], resolveConflicts = false }) {
  const found = await gitFacts({ cwd, branch, branchSha, target, remote, conventionFiles });
  // a conflict inside a marked list is no floor reason (the file is still scanned: it is not a convention file)
  const listed = listMerges && found.ok && found.conflicts.length ? await listMerges(found.conflicts, found.targetSha, found.branchSha) : [];
  const facts = listed.length ? { ...found, conflicts: found.conflicts.filter((f) => !listed.includes(f)) } : found;
  const files = (facts.sensitive || []).filter((s) => APPROVABLE.has(s.why)).map((s) => s.file);
  const rest = mergeFloor(facts, { state: 'green' }, { conventionFiles, approveInfra: true, optOut, resolveConflicts });
  // image/video files (facts.media) are no floor reason since 2026-11-17; other binaries never merge
  const base = approveInfra ? mergeFloor(facts, { state: 'green' }, { conventionFiles, approveInfra: true, optOut, resolveConflicts }) : mergeFloor(facts, { state: 'green' }, { conventionFiles, optOut, resolveConflicts });
  // the path-based migration reasons become the effect-based ones (or vanish when the attestation allows the merge)
  const mig = migrationReasons(facts, { approvedBy: approveInfra, migrationApplied });
  const reasons = base.filter((x) => !MIGRATION_REASON.test(x)).concat(mig);
  return { verdict: reasons.length ? 'escalate' : 'merge', reasons, facts, infra: { files, only: !approveInfra && files.length > 0 && rest.length === 0 },
    migration: { files: (facts.sensitive || []).filter((s) => s.why === 'migration').map((s) => s.file), allowed: mig.length === 0 && base.length > 0, applied: !!migrationApplied, removed: (facts.migrationDeleted || []).filter((f) => !(facts.migrationAdds || {})[f]) } };
}

// ---- the lane ----------------------------------------------------------------------------------------------------------

// Per-request attribution (Round 14b, docs/v2/SCORING.md): the requesting session's usage-ledger rows labelled with the session
// in (from, to], where from = the session's previous request (any branch) or 24 h before, whichever is later, and to = the request
// time. With the requester's worktree (git toplevel, sent by `integrate`) the rows are those whose cwd is inside it (attribution
// 'worktree', per branch); without it, or when none match, the session-label rows ('session-window', splits by time). Frozen at enqueue.
// Subagent rows match by `workCwd` (the directory the subagent tool actually ran in) before falling back to `cwd` (parent's folder).
const ledgerTail = createLedgerTailReader();   // reads only what was appended since the last request
export function sessionUsage({ stateDir, session, worktree = null, from, to }) {
  if (!session && !worktree) return null;
  const rows = ledgerTail(path.join(stateDir, 'usage-ledger.jsonl'));
  const wt = worktree && path.isAbsolute(worktree) ? worktree.replace(/\/+$/, '') : null;
  let a = wt ? attribute(rows.filter((r) => rowCwdMatchesWorktree(r, wt)), from, to) : null;
  const rule = a ? 'worktree' : 'session-window';
  if (!a && session) a = attribute(rows.filter((r) => r.label === session), from, to);
  return a && { attribution: rule, model: a.model, runtime: a.agent, tokens: a.tokens, tokensIn: a.tokensIn, tokensOut: a.tokensOut, costUsd: a.costUsd, plan: a.plan, from: new Date(from).toISOString(), to: new Date(to).toISOString(), rule: rule === 'worktree' ? 'ledger rows with cwd inside the requester worktree since the session\'s previous request (max 24h)' : 'session ledger rows since its previous request (max 24h)' };
}

const TASK_BRANCH_RE = /^v2\/task\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;

// `git worktree add` writes a placeholder HEAD before the real one, and a fetch running at that moment (a review after the push adds its
// worktree while the next turn fetches) fails on it: "bad object worktrees/<id>/HEAD". It is gone a moment later: run the call again.
const HALF_WORKTREE_RE = /bad object (?:\S*\/)?worktrees\/[^\s/]+\/HEAD/;
// A fetch that lost a race on a ref lock with another fetch of the same clone (2026-11-30, int-1a22d8fedb5a4382a: "cannot lock ref
// 'refs/remotes/origin/main': is at X but expected Y") is tried again: the other fetch already moved the ref, the retry just agrees.
export const REF_LOCK_RE = /cannot lock ref|unable to update local ref|\.lock': File exists/i;
export async function fetchRetryLock(fetch, { tries = 3, waitMs = 1000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let f;
  for (let i = 1; i <= tries; i++) {
    f = await fetch();
    if (f.code === 0 || !REF_LOCK_RE.test(`${f.err || ''}\n${f.out || ''}`) || i === tries) return f;
    await sleep(waitMs * i);
  }
  return f;
}

export async function retryHalfWorktree(run, { tries = 5, waitMs = 300, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let x = await run();
  for (let i = 1; i < tries && x.code !== 0 && HALF_WORKTREE_RE.test(`${x.err}\n${x.out}`); i++) { await sleep(waitMs); x = await run(); }
  return x;
}

export function createIntegrationLane({ stateDir, config = null, git = createDefaultGit(), groupsDir = stateDir ? path.join(stateDir, 'integration', 'runs') : null, run: runGiven = null, ci = null,
  taskGrant = null, taskOf = () => null, staleTask = () => null, deploys = null, mergeEval = defaultMergeEval, usage = sessionUsage, notify = () => {}, managerItem = () => {}, journal = () => {}, mergeOptOut = () => [], now = () => Date.now(), log = () => {},
  // Approval identity (2026-10-20): only a manager session may pass --approved-by / --migration-applied. `managerSessions` is a
  // function returning the current manager session names (server.js passes loadManagerSessions). Absent = older wiring / tests:
  // every caller keeps today's behaviour, so an un-wired lane is never suddenly stricter.
  managerSessions = null,
  // Hold expiry (owner 2026-12-04): () => boolean|Promise<boolean>, false when no manager can answer an approval ask now (paused,
  // no live session). Unwired = a manager is assumed available, so nothing expires. `ownerItem` tells the owner (dashboard + push).
  managerAvailable = null, ownerItem = null, holdExpireMs = 30 * 60e3,   // number or () => number (manager.json holdExpireMinutes)
  sandboxBin = 'bwrap',
  testAfterDelayMs = 15_000,   // a deploy burst settles before the test after the deploy starts (testAfterDeploy): 60 s cost every
  // request 60 s of pure waiting (2026-12-03: the run itself is minutes; the burst is already formed by the batch merge)   // the sandbox a cloud branch's install and tests run in (sandboxCmd); tests pass a missing one
  uiReviewer = null,   // ui-review-lane.js; null: built from this lane's own git / run
  // (2026-11-28) async ({ repo, branch, sha, target, reason, diffStat, diff, truncated }) -> { ok, text }: one model read of a diff held
  // for approval, sent to the manager as advice. It never approves: the gate is the manager's (or the owner's) approval only.
  advise = null,
  // Accepted and ignored (owner 2026-12-05): a cloud branch is no longer held for a separate reviewer. Callers may still pass them.
  cloudReview = null, cloudReviewMode = () => 'shadow',
  // cloudBranch(repo, branch) -> the label scripts/cloud-start logged for that branch, or null (server.js: cloud-sessions.jsonl)
  cloudBranch = () => null,
  settleQuietMs = DEFAULT_SETTLE_QUIET_MS,   // 0 = every request settles (the first of a branch included)
  // The cheap conflict resolver (owner 2026-12-04): conflictSteps() -> [{ name, model, ask(prompt) }]. Absent = the real chain
  // (MiniMax, then Claude Haiku, then OpenCode) is built on the first conflict. The answer is verified by script before it is used.
  conflictSteps = null,
  // The AI approver (owner 2026-12-04, ai-approver.js): aiApproverSteps() -> [{ name, model, ask(prompt) -> { ok, text } }] in the order
  // tried (server.js: manager.json aiApprover.chain, default Opus, Codex, MiniMax, OpenCode DeepSeek); aiApproverMode() -> 'on' | 'off'.
  // Absent = no AI approver (a test injects its steps; a test never calls a model). It acts only while managerAvailable() is false.
  aiApproverSteps = null, aiApproverMode = () => 'on', aiInfraRetryMs = 15 * 60e3, aiClarifyMax = 2, aiClarifyWaitMs = 60 * 60e3,   // no reviewer could run: the read is tried again after this
  // Worktree cleanup (2026-11-10): worktreeCleanup() -> bool (the lane.worktreeCleanup switch, default ON); liveCwds() -> cwds of live tmux sessions;
  // leaseHeld(session, worktree) -> bool; liveCheckouts: paths never removed. Un-wired = nothing known about sessions/leases, so only the git guards apply.
  worktreeCleanup = () => true, liveCwds = async () => [],
  leaseHeld = async () => false, liveCheckouts = [],
  sessionAlive = async () => true,   // may this session be named to fix a shared red test run (lane-red-run.js)
  pollMs = 15_000, mainRedPollMs = 30_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), restart = createTmuxRestart(), pidAlive = waiterAlive,
  cliCopy = null,   // path of the installed `integrate` copy a self deploy keeps current; null = off
  docReads = undefined } = {}) {   // the recorder's command prefix; null = off (undefined: found once, defaultDocReads)
  const run = runGiven || createDefaultRun({ groupsDir });
  if (!stateDir) throw coded('E_CONFIG', 'integration lane: stateDir required');
  const dir = path.join(stateDir, 'integration');
  const ui = uiReviewer || createUiReview({ stateDir, git, run, log });
  const file = path.join(dir, 'requests.jsonl');
  const reqs = new Map();          // id -> request (insertion = enqueue order)
  // Main red (owner 2026-11-30): a red run whose failing tests all fail on the target alone is not the branch's doing. The failing
  // test files run again on a worktree of the target; when every failing test fails there too the request is returned as
  // `main_red` and queued again by itself once the target moves (retryMainRed), instead of its author rebasing and force-pushing.
  // -> a Ret, or null (not main red, no file names to re-run, or the check itself could not run: the plain red return stands).
  // `root`: the tree the run happened in; the failing test files are named relative to it (the post-deploy run uses its own worktree).
  const baseRuns = new Map();      // `${targetSha} ${files}` -> Promise<{ failing } | null>: one base run per red target per batch
  // The failing test files of a red run, run again on `targetSha` alone (one run per sha and file set, cached in baseRuns).
  // -> { base: { red, failing, failedStep } | null, files, whole, text }, or null (no command to run)
  async function failingOn(r, c, targetSha, failing, logFile, tail, root, { filesOnly = false } = {}) {
    failing = failing || [];
    if (!targetSha) return null;
    let text = tail || '';
    try { if (logFile) text = fs.readFileSync(logFile, 'utf8'); } catch { /* the tail stands in */ }
    const files = failing.length ? failingFiles(text, root || wtPath(r)) : [];
    // named node test files: those files alone (the npm test selection on the target alone would pick nothing); else the whole
    // command, except an npm test lane without its own baseTest (the selection on the target would run nothing, or everything)
    // pytest names go only on our own pytest command: a hand-set baseTest of a non-node run may be the whole compound test
    // (the live virtualpytest entry, 2026-11-30), whose last script takes no file arguments
    const fileCmd = c.baseTest && !text.includes('✖ failing tests:') ? null : baseTestCmd(c), whole = !(files.length && fileCmd);
    const wholeCmd = baseWholeCmd(c);
    const cmd = !whole ? `${fileCmd} ${files.map(sq).join(' ')}` : wholeCmd && (wholeCmd === c.test ? testCmd(c) : wholeCmd);
    if (!cmd || (whole && filesOnly)) return null;   // filesOnly: never the whole suite (the check after the deploy stays short)
    const k = `${targetSha} ${whole ? '*' : files.join(' ')}`;
    if (!baseRuns.has(k)) baseRuns.set(k, (async () => {
      const bw = path.join(dir, 'wt', `${r.id}-base`), tmpd = path.join(dir, 'tmp', `${r.id}-base`);
      try {
        const s = await step(r, 'base-test', async (setLive) => {
          fs.rmSync(bw, { recursive: true, force: true }); fs.mkdirSync(path.dirname(bw), { recursive: true });
          const x = await G(r, c, ['worktree', 'add', '--detach', bw, targetSha]);
          if (x.code !== 0) return { ok: false, tail: x.err, info: { skipped: 'worktree' } };
          if (fs.existsSync(path.join(bw, 'package-lock.json'))) {
            const i = await run(INSTALL_CMD, { cwd: bw, timeoutMs: c.testTimeoutMin * 60_000, env: { CI: '1' } });
            if (i.code !== 0 || i.timedOut) return { ok: false, tail: i.out, info: { skipped: 'install' } };
          }
          const res = await run(cmd, { cwd: bw, timeoutMs: c.testTimeoutMin * 60_000, onData: setLive,
            env: { GHOSTY_STATE_DIR: tmpd, CI: '1', V2_BASE_SHA: targetSha, TEST_LANE: '1' } });
          const red = res.code !== 0 && !res.timedOut;
          const base = red ? testFailure(res.out).failing : [];
          return { ok: true, tail: testFailure(res.out).tail, info: { code: res.code, red, green: res.code === 0 && !res.timedOut, failing: base, failedStep: failedStep(res.out) } };
        });
        return s.ok ? { red: !!s.info?.red, green: !!s.info?.green, failing: s.info?.failing || [], failedStep: s.info?.failedStep || null } : null;
      } catch (e) { if (e instanceof Ret) throw e; log('base test failed', r.id, e?.message); return null; }
      finally {
        await G(r, c, ['worktree', 'remove', '--force', bw]).catch(() => {});
        fs.rmSync(bw, { recursive: true, force: true }); fs.rmSync(tmpd, { recursive: true, force: true });
      }
    })());
    const base = await baseRuns.get(k);
    if (baseRuns.size > 20) baseRuns.delete(baseRuns.keys().next().value);
    return { base, files, whole, text };
  }
  async function mainRedRet(r, c, targetSha, failing, logFile, tail, root) {
    failing = failing || [];
    const b = await failingOn(r, c, targetSha, failing, logFile, tail, root);
    if (!b) return null;
    const { base, files, whole, text } = b;
    if (!base?.red) return null;
    // the whole command stopped at another step there: the branch's failure is not the target's
    const own = whole ? failedStep(text) : null;
    if (own && base.failedStep && own !== base.failedStep) return null;
    // names on both sides: every failing one fails on the target too. Names on one side only: the target is red as well, and the
    // retry runs the whole test again once the target moves, so a failure of the branch's own still comes back then.
    // (a named test file the target lacks gives no names there: not main red)
    if (failing.length && (base.failing.length || !whole) && !failing.every((n) => base.failing.includes(n))) return null;
    const shown = failing.slice(0, 3).map((n) => n.slice(0, 80)).join('; ') + (failing.length > 3 ? '; …' : '');
    const what = !failing.length ? 'the test command fails' : failing.length === 1 ? `the failing test (${shown}) fails` : `the ${failing.length} failing tests (${shown}) fail`;
    return new Ret(`main is red: ${what} on ${c.target} ${targetSha.slice(0, 12)} without this branch; nothing to fix on the branch, the lane queues it again when ${c.target} moves`,
      tail, { failing, outcome: 'main_red', mainRed: { targetSha, files, whole, at: iso(), since: r.mainRedSince || iso() } });
  }
  // A request returned `main_red` is queued again, as a new request, each time the target moves past the red commit, for
  // MAIN_RED_MAX_MS after the chain's first return (stopMainRed then says so); never when a later request for the same branch exists
  // (its author re-requested). The approval it carried (a manager's or the owner's, bound to its commit) goes with it: the lane
  // checks it against the branch tip as for any request (approvalStale).
  const redSince = (r) => Date.parse(r.mainRed?.since || r.mainRed?.at || r.endedAt || '') || 0;
  const retrying = new Set();
  async function retryMainRed(repo, tip) {
    for (const r of [...reqs.values()]) {
      if (r.repo !== repo || r.state !== 'returned' || r.outcome !== 'main_red' || r.retriedAs || !r.mainRed || !tip || r.mainRed.targetSha === tip) continue;
      if ([...reqs.values()].some((x) => x.repo === repo && x.branch === r.branch && x.seq > r.seq)) continue;
      if (now() - redSince(r) > MAIN_RED_MAX_MS) continue;   // stopMainRed tells the session
      if (retrying.has(r.id)) continue;
      // A branch that is already in the target is not queued again (owner 2026-12-04: the lane queued a fully merged branch twice and each
      // time the session had to answer a no-op notice).
      const c0 = repoCfg(r.repo);
      if (c0 && r.branchSha) {
        retrying.add(r.id);
        try {
          if ((await G(r, c0, ['merge-base', '--is-ancestor', r.branchSha, tip])).code === 0) { r.retriedAs = 'already-in-target'; persist(r); log('main red: not queued again, already in the target', r.id); continue; }
        } catch (e) { log('main red ancestor check failed', r.id, e?.message); } finally { retrying.delete(r.id); }
        if (r.retriedAs || [...reqs.values()].some((x) => x.repo === repo && x.branch === r.branch && x.seq > r.seq)) continue;
      }
      const n = (r.mainRedRetry || 0) + 1;
      try {
        const again = `again after main moved: ${r.id} was returned because ${r.target} ${r.mainRed.targetSha.slice(0, 12)} was red (retry ${n})`;
        const q = api.enqueue({ repo, branch: r.branch, session: r.session, forSession: r.forSession, worktree: r.worktree,
          deploy: r.deployExplicit ? r.deployScope : undefined, external: r.externalLabel || undefined, by: 'lane', task: r.task,
          note: [r.note, again].filter(Boolean).join('\n').slice(-500),
          mainRedOf: r.id, mainRedRetry: n, mainRedSince: r.mainRed.since || r.mainRed.at });
        const x = reqs.get(q.id);
        if (x && !x.approvedBy && !x.ownerApproval) {
          for (const f of ['approvedBy', 'approvedAt', 'approvedSha', 'ownerApproval', 'migrationApplied', 'migrationAppliedBy', 'migrationAppliedAt']) if (r[f] !== undefined) x[f] = r[f];
          persist(x);
        }
        r.retriedAs = q.id; persist(r);
        log('main red: queued again', r.id, '->', q.id);
      } catch (e) { log('main red retry failed', r.id, e?.message); }
    }
  }

  async function loggedRun(r, name, cmd, opts) {
    const full = createTestLog(path.join(dir, 'test-logs', name));
    const res = await run(cmd, { ...opts, onData: (s) => { full.write(s); opts.onData?.(s); } });
    const file = full.end(res);
    if (name === `${r.id}.log`) r.testLog = file;   // a run while queued is not the verdict: its file is found by its name
    return res;
  }
  const live = new Map();          // id -> { step, tail } (memory only: the running step's output)
  const waiters = new Map();       // id -> Set<fn>
  const workers = new Map();       // repo -> Promise
  const tails = new Set();         // ids of pushed requests finishing CI/deploy outside the lane
  const tailJobs = new Set();      // their promises (idle())
  const settleTimers = new Map();  // repo -> timer that wakes the picker when a settle window ends
  let stopped = false, started = false;

  const cfgAll = () => (config ? validateConfig(typeof config === 'function' ? config() : config) : loadConfig(stateDir));
  const repoCfg = (key) => cfgAll().repos[key] || null;
  // The cheap models the conflict resolver asks (owner 2026-12-04). Built on the first conflict, not at boot.
  const conflictCache = new Map();   // sha1(file + conflict text) -> the resolved text: the same conflict is resolved once (test while queued, then the real merge)
  let cheapChain = null;
  const cheapSteps = () => {
    // A test run never calls a model: it would cost tokens and make the suite slow and flaky. A test injects its own chain with
    // the conflictSteps option; without one, a conflict is a conflict (the request comes back to the session that asked for it).
    if (!cheapChain) cheapChain = inTest() ? [] : createCheapChain({ timeoutMs: Number(process.env.LANE_CONFLICT_TIMEOUT_MS || 60_000) });
    return cheapChain;
  };
  // ---- docs side lane (manager 2026-11-29: docs-only VPT requests waited 46 to 91 min behind code turns for 1 min of work) ----
  // A queued request whose every changed file is a .md doc merges beside a running code turn, in its own clone (no git lock shared
  // with the turn). Only repos that do not deploy themselves; `docsSide: false` (or `fastLane: false`) turns it off.
  const sideOn = (c) => !!c && c.docsSide !== false && c.fastLane !== false && c.deploy?.kind !== 'self';
  const sideCfg = (c) => ({ ...c, clone: `${c.clone}-docs-side` });
  const cfgOf = (r) => { const c = repoCfg(r.repo); return c && r.side ? sideCfg(c) : c; };
  // an injected runner (tests) never runs the command line: the recorder stays off unless asked for
  let docReadsCmd = docReads === undefined && runGiven ? null : docReads;
  const readsCmd = () => { if (docReadsCmd === undefined) docReadsCmd = defaultDocReads(); return docReadsCmd; };
  // The repo's own settleMs, else the global one, else the default. 0 means "no settle window".
  const settleOf = (key) => { const all = cfgAll(); const r = all.repos[key]; return (r && r.settleMs != null ? r.settleMs : (all.settleMs != null ? all.settleMs : DEFAULT_SETTLE_MS)); };
  const iso = () => new Date(now()).toISOString();
  // Per-request milestone times (r.times, ISO): set once, where the state changes. integrate status shows them (integration-notify.js timeline()).
  const stamp = (r, k) => { r.times = r.times || {}; if (!r.times[k]) r.times[k] = iso(); };
  // owner 2026-12-04: an agent's own request that touches an approvable path (CI/deploy/infra, lane-control, guard/auth) merges
  // without a manager. The owner is told once, as information, when the merge lands: nothing waits on this item.
  const tellSelfApproved = (r) => {
    if (!r.selfApproved || r.selfApproved.told || r.alreadyMerged) return;   // nothing was merged: nothing to tell
    r.selfApproved.told = true;
    persist(r);
    try {
      managerItem({ key: `lane:self-approved:${r.id}:${String(r.branchSha || '').slice(0, 12)}`,
        title: `${r.repo}: ${r.branch} merged without a manager (touches ${r.selfApproved.kinds.join(', ')})`,
        body: `Integration ${r.id} merged ${String(r.branchSha || '').slice(0, 12)} without a manager approval (owner 2026-12-04: the agent integrates itself).\nIt touches: ${r.selfApproved.paths.join(', ')}\nNothing waits on this item: it is here so the owner sees it.`,
        priority: 'default', url: '/?integration=1' });
    } catch (e) { log('manager item failed', e?.message); }
  };
  const markPushed = (r) => { r.pushed = true; stamp(r, 'mergedAt'); precheck(r.repo); tellSelfApproved(r); tellAiApproved(r); queueMicrotask(() => { retryMainRed(r.repo, r.sha || r.mergeSha).catch((e) => log('main red retry', e?.message)); closeSuperseded(r).catch((e) => log('close superseded', r.id, e?.message)); }); };   // the target moved: queued ones may conflict now; earlier returns of the branch may be in it
  // suggestion 11 (2026-12-03): an earlier request of the same branch, returned (for an approval, a red test...), whose commit is
  // now in the target through this merge is closed by the lane: cancelled, outcome `superseded`, with the merge that carried it.
  // It said "needs manager approval" for code already live, and a session read that and asked the manager for nothing.
  async function closeSuperseded(r) {
    const into = r.sha || r.mergeSha, c = repoCfg(r.repo);
    if (!into || !c) return;
    for (const x of [...reqs.values()]) {
      if (x === r || x.repo !== r.repo || x.branch !== r.branch || x.target !== r.target || x.state !== 'returned' || !x.branchSha || x.seq > r.seq) continue;
      if ((await G(x, c, ['merge-base', '--is-ancestor', x.branchSha, into])).code !== 0 || x.state !== 'returned') continue;
      transition(x, 'cancelled', { outcome: 'superseded', supersededBy: r.id,
        reason: `closed by the lane: its commit ${x.branchSha.slice(0, 12)} is in ${r.target} through ${r.id}; nothing left to approve or request` });
      log('superseded: closed', x.id, '->', r.id);
      // the owner was asked about this commit (an AI review that failed, an expired hold): say once it no longer needs them
      if (x.ownerEscalated) try { ownerItem?.({ key: `lane:owner-moot:${x.id}`, title: `${x.repo}: ${x.branch} no longer needs you: merged through ${r.id}`,
        body: `The earlier item about ${x.id} (commit ${x.branchSha.slice(0, 12)}) is answered: that commit is in ${r.target} through ${r.id}${r.approvedBy ? `, approved by ${r.approvedBy}` : ''}. Nothing to do.`,
        priority: 'default', url: '/?integration=1', session: x.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
    }
  }
  const writeRequest = createRequestWriter(file);
  const persist = (r) => { try { writeRequest(r); } catch (e) { log('persist failed', e.message); } writeHold(); };
  // ---- restart hold (manager 2026-11-29: five self-deploy restarts in 23 min cut one VirtualPyTest turn's UI review each time) ----
  // scripts/safe-restart.sh reads <state>/integration/restart-hold.json: the in-turn UI reviews running now (also while they wait
  // for the machine lock, which its /proc look cannot see) and the self-deploy requests still queued or running, so close deploys
  // share one restart. Written by this process only (pid): a file whose pid is gone is ignored there. Best effort, never blocks.
  const HOLD_FILE = path.join(dir, 'restart-hold.json');
  const turnReviews = new Map();   // request id -> { repo, since }
  let holdDue = false;
  function writeHold() {
    if (holdDue) return;
    holdDue = true;
    setImmediate(() => {
      holdDue = false;
      try {
        const selfAhead = [...reqs.values()].filter((x) => (x.state === 'queued' || x.state === 'running') && repoCfg(x.repo)?.deploy?.kind === 'self').map((x) => x.id);
        if (!fs.existsSync(dir)) return;   // never recreate a removed state dir
        fs.writeFileSync(`${HOLD_FILE}.tmp`, JSON.stringify({ pid: process.pid, at: now(), turnReviews: [...turnReviews].map(([id, v]) => ({ id, ...v })), selfAhead }));
        fs.renameSync(`${HOLD_FILE}.tmp`, HOLD_FILE);
      } catch (e) { log('restart hold', e.message); }
    });
  }
  let lastTold = Promise.resolve();   // the latest notify call, so a self deploy can let the notice out before its restart
  const emit = (r, event) => {
    try { lastTold = Promise.resolve(notify(view(r), { at: iso(), ...event })).catch((e) => log('notify failed', e?.message)); } catch (e) { log('notify failed', e?.message); lastTold = Promise.resolve(); }
  };
  function view(r) {
    const o = structuredClone(r);
    const l = live.get(r.id); if (l && r.state === 'running') o.live = { ...l };
    if (r.state === 'queued') o.position = ahead(r) + 1;
    const open = awaitsApproval(r);
    // false, not absent: a newer request of the branch superseded this hold, and the page must not keep it
    if (open || (r.state === 'returned' && r.outcome === 'needs_approval' && r.branchSha)) o.ownerApprovable = open;
    if (open && r.ownerEscalated) o.needsOwner = true;
    else if (r.ownerEscalated) o.needsOwner = false;
    // a critical-path hold the AI chain is reading (owner 2026-12-05): the board says so instead of "waits for your approval"
    // only while no verdict exists for this commit: an over-budget skip or a refusal is not "reading it now" (owner 2026-12-09)
    // a "nothing new" result whose branch the same session already asked again for: that newer request's result is the one that counts (integration-notify.js knownResult)
    if (r.alreadyMerged && isFinal(r.state)) { const nx = [...reqs.values()].find((x) => x.seq > r.seq && x.repo === r.repo && x.branch === r.branch && x.target === r.target && (x.forSession || x.session) === (r.forSession || r.session)); if (nx) o.newerRequest = nx.id; }
    if (awaitsApproval(r) && r.aiApprover && (r.criticalPaths || []).length && r.aiReview?.sha !== r.branchSha && !r.ownerEscalated) o.aiReading = true;
    return o;
  }
  // Held for approval: returned as "needs approval" at a known commit, and no later request of the branch replaced it.
  const awaitsApproval = (r) => r.state === 'returned' && r.outcome === 'needs_approval' && !!r.branchSha
    && ![...reqs.values()].some((x) => x.seq > r.seq && x.state !== 'cancelled' && x.repo === r.repo && x.branch === r.branch && x.target === r.target);
  const ahead = (r) => {
    const running = [...reqs.values()].filter((x) => x.repo === r.repo && x.state === 'running' && !tails.has(x.id)).length;
    if (r.state !== 'queued') return running + [...reqs.values()].filter((x) => x.repo === r.repo && x.state === 'queued' && x.seq < r.seq).length;
    return running + Math.max(0, queueOrder(r.repo).indexOf(r));
  };
  // ---- queue order (manager 2026-11-28; a cloud fix waited 6 min at the back of the queue after its approval) -------------
  // Merges stay one at a time per repo; only the order of the queued ones changes:
  //   1. a request approved at the very commit the lane returned it for: once per returned request (r.priority);
  //   2. a request passed over FAST_PASS_MAX times (a deploy is never starved by a stream of fast ones);
  //   3. a "fast" request: no deploy asked, and every changed path (read by the lane, never a label of the requester) is a doc or
  //      a test file. It runs the same tests and floor as any other request;
  //   4. the rest, first come first served.
  const FAST_PASS_MAX = 3;
  const passedOver = new Map();   // id -> how many later requests were picked ahead of it
  const hasPriority = (x) => !!x.priority && !x.priority.used && !x.priority.stale;
  const isFast = (x) => !!x.fast && !x.deployScope && !(isCloudRequest(x) && !x.approvedBy);
  function queueOrder(repo) {
    // a request whose commit is already in the target (a deploy of merged code) takes ~2 s of the lane: it goes with the fast ones,
    // a deploy scope included (int-1a226c8087e4d22cb waited 15 min behind 5 merges, 2026-11-29); the deploy runs in the tail
    const rank = (x) => (hasPriority(x) ? 0 : (passedOver.get(x.id) || 0) >= FAST_PASS_MAX ? 1 : (isFast(x) || x.inTarget) ? 2 : 3);
    return [...reqs.values()].filter((x) => x.repo === repo && x.state === 'queued').sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
  }
  // ---- approval reminders (manager 2026-11-28: a held cloud fix waited 20 min on a busy manager) ---------------------------
  // A request returned for approval and not answered yet (no later request of its branch) is asked again after 2 min, then every
  // 5 min, at most REALERT_MAX times and never for an ask older than a day. Reminders only: nothing is approved by them.
  // Only an ask this code sent (`askedAt`, set by askItem): a return recorded before the feature is never reminded. Before each
  // reminder the remote is read: a branch whose asked commit is already in the target, that moved since the ask, or that is gone
  // stops its reminders for good (`realert.stop`); an unreadable remote skips this round (manager 2026-11-28: a 223 min old,
  // already merged ask was re-sent).
  const REALERT_FIRST_MS = 2 * 60e3, REALERT_EVERY_MS = 5 * 60e3,   // owner 2026-12-03: approvals held 25-45 min; was 5 then 15
     REALERT_MAX = 8, REALERT_WITHIN_MS = 24 * 3600e3;
  const unanswered = (r) => r.state === 'returned' && r.outcome === 'needs_approval' && !!r.branchSha && !!r.askedAt && !r.realert?.stop
    && ![...reqs.values()].some((x) => x.seq > r.seq && x.state !== 'cancelled' && x.repo === r.repo && x.branch === r.branch && x.target === r.target);
  // -> null (still waits), a stop reason, or undefined (cannot tell now)
  async function realertStop(r) {
    const c = repoCfg(r.repo);
    if (!c) return 'repo gone';
    const x = await G(r, c, ['ls-remote', c.remote, `refs/heads/${c.target}`, `refs/heads/${r.branch}`], { timeoutMs: 60_000 });
    if (x.code !== 0) return undefined;
    const at = new Map(x.out.split('\n').map((l) => l.split('\t')).filter((p) => p.length === 2).map(([sha, ref]) => [ref, sha]));
    const target = at.get(`refs/heads/${c.target}`), branch = at.get(`refs/heads/${r.branch}`);
    if (!target) return undefined;
    if (!branch) return 'branch deleted';
    if (branch !== r.branchSha) return `branch moved to ${branch.slice(0, 12)}`;
    const have = async (sha) => (await G(r, c, ['cat-file', '-e', `${sha}^{commit}`])).code === 0;
    if (!(await have(target)) || !(await have(r.branchSha))) {
      // objects only, as in the queued check: no ref of the worker moves
      const f = await G(r, c, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=',
        c.remote, `refs/heads/${c.target}`, `refs/heads/${r.branch}`]);
      if (f.code !== 0 || !(await have(target)) || !(await have(r.branchSha))) return undefined;
    }
    const a = await G(r, c, ['merge-base', '--is-ancestor', r.branchSha, target]);
    return a.code === 0 ? `already in ${c.target}` : a.code === 1 ? null : undefined;
  }
  // ---- stale holds (owner 2026-12-07: 4 of 6 held requests had nothing left to approve) ------------------------------------
  // closeSuperseded only sees a later merge of the same branch. This reads the remote for every open hold, of any age: a held
  // commit already in the target (through any branch), or a branch that is gone, leaves nothing to approve. Closed without a
  // notice to the session. A moved branch whose held commit is not in the target stays.
  const STALE_EVERY_MS = 10 * 60e3, staleSeen = new Map();   // request id -> last read
  async function closeStaleHold(r) {
    if (!awaitsApproval(r) || aiBusy.has(r.id) || now() - (staleSeen.get(r.id) ?? -Infinity) < STALE_EVERY_MS) return;
    const c = repoCfg(r.repo);
    if (!c) return;
    staleSeen.set(r.id, now());
    const x = await G(r, c, ['ls-remote', c.remote, `refs/heads/${c.target}`, `refs/heads/${r.branch}`], { timeoutMs: 60_000 });
    if (x.code !== 0) return;
    const at = new Map(x.out.split('\n').map((l) => l.split('\t')).filter((p) => p.length === 2).map(([sha, ref]) => [ref, sha]));
    const target = at.get(`refs/heads/${c.target}`);
    if (!target) return;
    if ((await G(r, c, ['cat-file', '-e', `${target}^{commit}`])).code !== 0) {
      // objects only: no ref of the worker moves
      const f = await G(r, c, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=', c.remote, `refs/heads/${c.target}`]);
      if (f.code !== 0) return;
    }
    // a commit this clone no longer has makes merge-base fail: it is not in the target, which was just read
    const landed = (await G(r, c, ['merge-base', '--is-ancestor', r.branchSha, target])).code === 0;
    const stop = landed ? `already in ${c.target}` : at.has(`refs/heads/${r.branch}`) ? null : 'branch deleted';
    if (!stop || !awaitsApproval(r) || aiBusy.has(r.id)) return;
    Object.assign(r, { state: 'cancelled', outcome: 'superseded', updatedAt: iso(), endedAt: iso(), realert: { ...(r.realert || { n: 0 }), stop, at: iso() },
      reason: `closed by the lane: ${landed ? `its commit ${r.branchSha.slice(0, 12)} is in ${c.target}` : `its branch ${r.branch} is deleted and ${r.branchSha.slice(0, 12)} is not in ${c.target}`}; nothing left to approve` });
    persist(r);
    log('stale hold closed', r.id, stop);
    if (r.ownerEscalated) try { ownerItem?.({ key: `lane:owner-moot:${r.id}`, title: `${r.repo}: ${r.branch} no longer needs you: ${stop}`,
      body: `The earlier item about ${r.id} is answered: ${r.reason}.`, priority: 'default', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
  }
  let realertBusy = false;
  async function realertApprovals() {
    if (realertBusy) return;
    realertBusy = true;
    try {
      for (const r of [...reqs.values()]) {
        await clarifyExpire(r).catch((e) => log('clarify expiry failed', r.id, e?.message));
        await closeStaleHold(r).catch((e) => log('stale hold check failed', r.id, e?.message));
        if (aiEligible(r)) { const p = aiApproveOne(r).catch((e) => { log('ai approver failed', r.id, e?.message); return null; }); aiJobs.add(p); p.finally(() => aiJobs.delete(p)); }
        await realertOne(r);
      }
    } finally { realertBusy = false; }
  }
  async function realertOne(r) {
    if (!unanswered(r) || aiBusy.has(r.id)) return;   // the AI approver is reading it: no reminder, no expiry meanwhile
    // a critical-path hold the chain reads: no manager reminder (the manager cannot approve it); the expiry below still rescues a
    // hold the chain never read. A critical-path hold the chain does not read keeps the owner's item and no reminder either.
    if ((r.criticalPaths || []).length && !r.aiApprover) return;
    const t = now();
    const asked = Date.parse(r.askedAt) || 0;
    const n = r.realert?.n || 0;
    if (!asked || t - asked > REALERT_WITHIN_MS) return;
    // a hold nobody can approve must not wait forever: past holdExpireMs with the manager paused or gone it becomes the owner's
    if (t - asked >= (Number(typeof holdExpireMs === 'function' ? holdExpireMs() : holdExpireMs) || 30 * 60e3) && managerAvailable && !r.ownerEscalated && await Promise.resolve(managerAvailable()).then((v) => v === false, () => false)) {
      const stop = await realertStop(r).catch(() => undefined);
      if (stop === undefined || !unanswered(r)) return;
      if (stop) { r.realert = { ...(r.realert || { n: 0 }), stop, at: iso() }; persist(r); return; }
      const mins = Math.round((t - asked) / 60e3);
      r.ownerEscalated = { at: iso(), mins, sha: r.branchSha }; r.realert = { ...(r.realert || { n: 0 }), stop: 'expired to owner', at: iso() };
      persist(r); log(`approval hold ${r.id} expired to the owner after ${mins} min: no manager available`);
      try { ownerItem?.({ key: `lane:approval-expired:${r.id}`, title: `${r.repo}: ${r.branch} needs you: no manager can approve it (${mins} min)`,
        body: `${String(r.reason || '').slice(0, 300)}. Held ${mins} min at commit ${r.branchSha.slice(0, 12)} and the manager is paused or not running. Read the diff and approve it on the integration dashboard, or tell the session why not.`,
        priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
      emit(r, { kind: 'owner_needed', final: false, reason: 'approval hold expired: no manager available' });
      return;
    }
    if (n >= REALERT_MAX) return;
    if (t - (n ? Date.parse(r.realert.at) || 0 : asked) < (n ? REALERT_EVERY_MS : REALERT_FIRST_MS)) return;
    const stop = await realertStop(r).catch(() => undefined);
    if (stop === undefined || !unanswered(r)) return;
    if (stop) { r.realert = { ...(r.realert || { n: 0 }), stop, at: iso() }; persist(r); log(`approval reminders for ${r.id} stopped: ${stop}`); return; }
    r.realert = { n: n + 1, at: iso() };
    persist(r);
    const mins = Math.round((t - asked) / 60e3);
    const cmd = `integrate request ${r.branch} --repo ${r.repo}${r.origin === 'external' && r.externalLabel ? ` --mac ${r.externalLabel}` : ''} --approved-by manager --sha ${r.branchSha.slice(0, 12)}${deployFlag(r)}`;
    sendItem({ key: `lane:approval-wait:${r.id}:${n + 1}`, title: `${r.repo}: ${r.branch} still waits for your approval (${mins} min)`,
      body: `Reminder ${n + 1} of ${REALERT_MAX}: ${String(r.reason || '').slice(0, 300)}. Asked ${mins} min ago for commit ${r.branchSha.slice(0, 12)}.`
        + `${r.advice?.sha === r.branchSha ? `\nModel advice (not an approval): ${r.advice.text.slice(0, 600)}` : ''}\nRead the diff, then approve (covers commit ${r.branchSha.slice(0, 12)}): ${cmd}, or tell the session why not.`,
      priority: 'high', url: '/?integration=1', session: r.session || undefined });
  }
  // ---- AI approver (owner 2026-12-04: "the harness must approve on its own or ask a model: Opus first, fallback Codex, then MiniMax,
  // then OpenCode DeepSeek; only when every reviewer fails does it go to the owner") ----
  // A request returned for a manager approval of CI/deploy/infra, lane-control or guard/auth paths, while no manager is available, is
  // read by the chain. The first pass (cloudVerdict: VERDICT pass, no flag, whole diff, no lock file) queues it again approved by
  // `ai-review:<step>`, bound to the commit read. Every step refused or silent: the owner gets it with each reviewer's reason. The
  // Owner floors (destructive migration, other migrations, fingerprint, secrets, sudoers, systemd) are read by this chain too
  // (owner 2026-12-05): the chain decides, and the owner is asked only when no step can pass. Secret values are redacted before
  // the prompt is built. A cloud branch is not a floor by itself.
  const aiBusy = new Set();   // request ids the chain is reading now
  const aiJobs = new Set();   // their promises
  // Every reviewer failed to run (no answer: a missing CLI, a usage limit, a timeout) and none refused (owner 2026-12-04, via the session's
  // starter): an infrastructure failure, not a code refusal. The read is tried again AI_INFRA_TRIES times, aiInfraRetryMs apart, before
  // the owner gets it (said as an infrastructure failure). Any real refusal still goes to the owner at once.
  const AI_INFRA_TRIES = 3, AI_INFRA_STOP = 'ai review: no reviewer could run, retrying';
  const noneRan = (tried) => tried.length > 0 && tried.every((t) => !t.pass && t.ran === false);
  const infraDue = (r) => r.realert?.stop === AI_INFRA_STOP && r.aiInfra?.sha === r.branchSha && now() >= (Date.parse(r.aiInfra.next) || 0);
  const aiOn = () => { if (!aiApproverSteps) return false; let m; try { m = aiApproverMode(); } catch { m = 'on'; } return m !== 'off'; };
  // The AI approver's pass on this exact commit (owner 2026-12-05): the chain read the diff of this commit and passed it. Bound to
  // the commit read, like the owner's tap: a new commit needs a new read. It opens a gate the owner's tap opens (a critical path).
  const aiPassAt = (r) => !!r?.approvedBy && String(r.approvedBy).startsWith('ai-review:') && r.approvedSha === r.branchSha;
  const managerDown = async () => !!managerAvailable && Promise.resolve().then(() => managerAvailable()).then((v) => v === false, () => false);
  // A hold the chain may read: the latest request of its branch, returned for an infra approval only (CI/deploy/infra, lane-control,
  // guard/auth paths) or for a critical path (owner 2026-12-05), asked by this code, not yet read at this commit. An ask already expired
  // to the owner is read too (the owner item stays; a pass makes it moot).
  // A verdict on a cut diff is void, not a refusal: the reviewer did not read the change (owner 2026-12-05: a real change must not
  // be held back for a reason that is not about the change). It is read again once, when the diff budget has grown; with the same
  // budget it stays a refusal (the diff does not fit and never will). A verdict from before this field existed (no `cut`) counts
  // as cut: it is read again once, and the new read records what it saw.
  const cutVoid = (r) => r.aiReview?.cut !== false && (r.aiReview?.cap || 0) < APPROVER_DIFF_MAX;
  // A hold left by the removed cloud-branch gate (before 2026-12-05 22:45): it names no path, so the chain never read it and
  // it sat with the owner. Read whatever its age (owner 2026-12-07); only a refusal stays with the owner.
  const cloudHold = (r) => /^needs manager approval: cloud branch /.test(r.reason || '');
  const aiEligible = (r) => aiOn() && !aiBusy.has(r.id) && r.state === 'returned' && r.outcome === 'needs_approval' && !!r.branchSha && !!r.askedAt
    && (cloudHold(r) || (Array.isArray(r.infraPaths) && r.infraPaths.length > 0) || (Array.isArray(r.criticalPaths) && r.criticalPaths.length > 0))
    && !(r.destructiveMigrations || []).length && !(r.fingerprintPaths || []).length
    && (!r.realert?.stop || r.realert.stop === 'expired to owner' || infraDue(r) || cutVoid(r))
    && (r.aiReview?.sha !== r.branchSha || cutVoid(r))
    && (cloudHold(r) || now() - (Date.parse(r.askedAt) || 0) <= REALERT_WITHIN_MS)
    && ![...reqs.values()].some((x) => x.seq > r.seq && x.state !== 'cancelled' && x.repo === r.repo && x.branch === r.branch && x.target === r.target);
  // A diff over the reviewer budget: no reviewer can pass it (a cut diff fails closed), so the chain is not asked at all and the
  // request is returned with the one action that restores a full read: split the branch into smaller ones.
  const overBudgetReason = (size) => `the diff is ${size} characters, over the ${APPROVER_DIFF_MAX}-character reviewer budget: split the branch into smaller ones, so a reviewer can read the whole diff`;
  const onlyExcludedReason = (excluded) => `the change is only generated, minified or binary files the reviewer does not read (${excluded.map((e) => e.path).slice(0, 8).join(', ')}): it is not approved from an unread diff`;
  // The file's size at this commit, for the excluded-file list. null when the path is gone (a deletion): the patch length is used instead.
  async function blobBytes(r, c, sha, file) {
    const s = await G(r, c, ['cat-file', '-s', `${sha}:${file}`]);
    if ((s.code ?? 1) !== 0) return null;
    const n = Number(String(s.out || '').trim());
    return Number.isFinite(n) ? n : null;
  }
  // The chain reads one commit's diff against the target. Generated, minified, binary and blob files are left out of the text and
  // named (path + size) so a font blob cannot crowd out the source, and cannot hide that the file changed. A cut, when one is still
  // needed, is in what remains, source first. A change that is only those files is not sent to a model: it fails closed.
  // -> { files, tried, passed, truncated, size, overBudget, onlyExcluded, excluded } | null (diff unreadable now, or the lane stopped)
  async function aiRead(r, c, sha, reason, { floor = '', secretFiles = [] } = {}) {
    const range = `${c.remote}/${c.target}...${sha}`;
    const names = await G(r, c, ['diff', '--name-only', range]);
    const d = await G(r, c, ['diff', range], { timeoutMs: 60_000 });
    if ((names.code ?? 0) !== 0) return null;
    const files = String(names.out || '').split('\n').map((x) => x.trim()).filter(Boolean);
    const raw = String(d.out || '');
    const diffFailed = (d.code ?? 0) !== 0;
    let built = { diff: redactSecrets(raw), included: files, excluded: [], onlyExcluded: false };
    if (!diffFailed) {
      const byPath = new Map(splitDiff(raw).filter((p) => p.path).map((p) => [p.path, p.patch]));
      const entries = [];
      for (const file of files) {
        const rawPatch = byPath.get(file) || '';
        const secretFile = secretFiles.includes(file) || sensitivePath(file) === 'secret';
        const patch = redactSecrets(rawPatch, { secretFile });
        let size = Buffer.byteLength(rawPatch);
        if (exclusionOf(file, rawPatch)) { const b = await blobBytes(r, c, sha, file); if (b != null) size = b; }
        entries.push({ path: file, patch, size });
      }
      built = buildApproverDiff(entries);
    }
    const { excluded, onlyExcluded } = built;
    const diff = built.diff;
    const size = diff.length;
    if (onlyExcluded) { log(`ai approver ${r.id}: ${onlyExcludedReason(excluded)}`); return { files, tried: [], passed: null, truncated: false, size, overBudget: false, onlyExcluded: true, excluded }; }
    const overBudget = !diffFailed && size > APPROVER_DIFF_MAX;
    const truncated = diffFailed || overBudget;
    if (overBudget) { log(`ai approver ${r.id}: ${overBudgetReason(size)}`); return { files, tried: [], passed: null, truncated, size, overBudget, onlyExcluded: false, excluded }; }
    let steps = [];
    try { steps = aiApproverSteps() || []; } catch (e) { log('ai approver steps', e?.message); }
    const earlier = clarifyPrior(r).map((x) => x.aiClarify);
    const said = await G(r, c, ['log', '--reverse', '--format=%h %B', `${c.remote}/${c.target}..${sha}`]);
    const author = redactSecrets([(said.code ?? 0) === 0 ? String(said.out || '').trim().slice(-6000) : '', r.note ? `Request note: ${String(r.note).slice(0, 1000)}` : ''].filter(Boolean).join('\n'));
    const prompt = approverPrompt({ earlier, author, repo: r.repo, branch: r.branch, sha, target: c.target, reason, floor, files: built.included, excluded, diffStat: await diffStat(r, c), diff: diff.slice(0, APPROVER_DIFF_MAX), truncated });
    const tried = [];
    let passed = null;
    for (const s of steps) {
      if (stopped) return null;
      let a;
      try { a = await s.ask(prompt); } catch (e) { a = { ok: false, error: e?.message }; }
      if (a && a.ok === undefined) a = a.text ? { ok: true, text: a.text } : { ok: false, error: a.error };   // the cheap chain's { text } | { error }
      const v = cloudVerdict(a, { truncated, files });   // the full name list: a lock file still fails closed, excluded or not
      tried.push({ name: s.name, model: s.model || null, pass: v.pass, why: v.why, ran: !!a?.ok, ...(v.refused ? { refused: true } : {}), ...(v.summary ? { summary: v.summary } : {}), ...(v.ask ? { ask: v.ask } : {}) });
      log(`ai approver ${r.id} ${s.name}: ${v.pass ? 'pass' : v.why}`);
      if (v.pass) { passed = s; break; }
      if (a?.ok) break;   // a reviewer that ran and refused is the answer; the next step is only a fallback for one that could not run (owner 2026-12-15)
    }
    return { files, tried, passed, truncated, size, overBudget: false, onlyExcluded: false, excluded };
  }
  // ---- clarify before the owner (owner 2026-12-27: "it should ask the agent for explanation and guide him to make it clearer or to fix
  // before it comes to me") ---- A reviewer that read the change and refused it sends it back to the branch's own session with what to
  // fix or explain (outcome `ai_clarify`). The answer is a new commit (a fix, or the reason in the commit message) and a new request,
  // read again with the earlier findings. After aiClarifyMax rounds since the branch last merged, or with no answer for
  // aiClarifyWaitMs, the owner gets it as before.
  const sameBranch = (x, r) => x.repo === r.repo && x.branch === r.branch && x.target === r.target;
  // -> the earlier requests of this branch a reviewer sent back, oldest first, since its last merge
  function clarifyPrior(r) {
    const out = [];
    for (const x of [...reqs.values()].filter((y) => y.seq < r.seq && sameBranch(y, r)).sort((a, b) => b.seq - a.seq)) {
      if (x.pushed || ['merged', 'deployed'].includes(x.state)) break;
      if (x.aiClarify) out.unshift(x);
    }
    return out;
  }
  // -> { round, of, sha, at, by, why, summary, ask } when the session gets this refusal, else null (the owner does)
  function clarifyOf(r, sha, tried) {
    const t = tried.find((x) => x.refused);
    if (!t || r.ownerEscalated || r.origin === 'external' || !(r.forSession || r.session)) return null;
    const prior = clarifyPrior(r);
    if (prior.length >= aiClarifyMax) return null;
    if (prior.some((x) => x.aiClarify.sha === sha) && !r.note) return null;   // the same commit again with no word: nothing new to read
    return { round: prior.length + 1, of: aiClarifyMax, sha, at: iso(), by: t.name, why: t.why, summary: t.summary || '', ask: t.ask || '' };
  }
  const refusedList = (tried) => tried.map((t) => ({ name: t.name, why: t.why, ...(t.summary ? { summary: t.summary } : {}) }));
  const clarifyReason = (q) => `${q.by} did not pass it (${q.why}), round ${q.round} of ${q.of} with you before the owner`;
  // The session never answered: the hold becomes the owner's.
  async function clarifyExpire(r) {
    if (r.state !== 'returned' || r.outcome !== 'ai_clarify' || r.aiClarify?.closed || now() - (Date.parse(r.aiClarify?.at) || 0) < aiClarifyWaitMs) return;
    const newer = () => [...reqs.values()].some((x) => x.seq > r.seq && x.state !== 'cancelled' && sameBranch(x, r));
    if (newer()) return;
    const stop = await realertStop(r).catch(() => undefined);
    if (stop === undefined || newer() || r.outcome !== 'ai_clarify') return;
    if (stop) { r.aiClarify.closed = stop; persist(r); return; }   // landed, deleted, or the session pushed and is working on it
    const mins = Math.round((now() - Date.parse(r.aiClarify.at)) / 60e3), sha = r.branchSha;
    Object.assign(r, { outcome: 'needs_approval', askedAt: r.askedAt || iso(), ownerEscalated: { at: iso(), mins, sha }, realert: { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() } });
    persist(r);
    try { ownerItem?.({ key: `lane:ai-review-failed:${r.id}:${sha.slice(0, 12)}`, title: `${r.repo}: ${r.branch} needs you: no AI reviewer passed it and its session did not answer in ${mins} min`,
      body: `Commit ${sha.slice(0, 12)}; nothing was merged. Reviewers:\n${reviewLines(r.aiReview?.steps || [])}\nRead the diff and approve it on the integration dashboard, or tell the session why not.`,
      priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
    emit(r, { kind: 'owner_needed', final: false, reason: 'the session did not answer the AI reviewer' });
  }
  const infraTitle = (r) => `${r.repo}: ${r.branch} needs you: no AI reviewer could run (an infrastructure failure, not a code refusal)`;
  const infraBody = (r) => ` No reviewer read the diff: none could run${r.aiInfra?.tries ? ` in ${r.aiInfra.tries} tries ${Math.round(aiInfraRetryMs / 60e3)} min apart` : ''} (missing CLI, usage limit or no answer, below). Fix the reviewers, or read the diff yourself.`;
  // No reviewer could run at this commit: -> true while a later try is due (state kept, journalled, nothing sent), false once the tries
  // are spent (the caller sends the owner item, worded as an infrastructure failure).
  function infraRetry(r, c, sha, tried, question) {
    const tries = (r.aiInfra?.sha === sha ? r.aiInfra.tries || 0 : 0) + 1;
    const last = tries >= AI_INFRA_TRIES;
    r.aiInfra = { sha, tries, next: last ? null : new Date(now() + aiInfraRetryMs).toISOString(), at: iso(), why: tried.map((t) => `${t.name}: ${t.why}`) };
    if (!last) r.realert = { ...(r.realert || { n: 0 }), stop: AI_INFRA_STOP, at: iso() };
    persist(r);
    jr({ decision_id: `lane-ai-approval-${r.id}-${sha.slice(0, 12)}-try${tries}`, kind: 'ai_approval', ts: iso(), question: `${question} (try ${tries} of ${AI_INFRA_TRIES})`,
      chosen: last ? 'owner' : 'retry', rationale: `no reviewer could run (infrastructure, not a refusal): ${tried.map((t) => `${t.name}: ${t.why}`).join('; ')}`,
      evidence: [`sha: ${sha}`, ...tried.map((t) => `${t.name}: ${t.why}`)], actor: { role: 'ai-approver', runtime: null, model: null }, confidence: null, rollback: 'nothing merged',
      sha, session: r.session, repo: r.repo, branch: r.branch, target: c.target, request: r.id });
    log(`ai approver ${r.id}: no reviewer could run (try ${tries} of ${AI_INFRA_TRIES})${last ? ': to the owner' : ''}`);
    return !last;
  }
  const reviewLines = (tried) => tried.map((t) => `- ${t.name}${t.model ? ` (${t.model})` : ''}: ${t.pass ? 'pass' : t.why}${t.summary ? ` (${t.summary})` : ''}`).join('\n') || '- none configured';
  // -> the queued request ({ id, ... }) on a pass, else null
  async function aiApproveOne(r) {
    if (stopped || !aiEligible(r)) return null;
    aiBusy.add(r.id);
    try {
      const retry = r.aiInfra?.sha === r.branchSha;   // a retry after no reviewer could run: the realert is stopped, no manager is asked
      // A held infra request still waits for a manager who can answer (that path was written for the manager). A critical path does
      // not: the manager cannot approve it, so the chain decides whether or not a manager is up (owner 2026-12-05).
      const criticalHold = (r.criticalPaths || []).length > 0;
      if (!retry && !criticalHold && !(await managerDown())) return null;
      const stop = await realertStop(r).catch(() => undefined);
      if (stop === undefined || r.state !== 'returned') return null;   // cannot tell now: next round
      if (stop) { r.realert = { ...(r.realert || { n: 0 }), stop, at: iso() }; persist(r); return null; }
      const c = repoCfg(r.repo);
      if (!c) return null;
      const sha = r.branchSha;
      const read = await aiRead(r, c, sha, r.reason);
      if (!read) return null;   // the diff cannot be read now, or the lane stopped: next round
      const { files, tried, passed, truncated, size, overBudget, onlyExcluded, excluded } = read;
      if (r.branchSha !== sha || r.state !== 'returned') return null;
      // Nothing a reviewer can read: generated, minified or binary files only. Fail closed. Not a cut (re-reading will not help).
      if (onlyExcluded) {
        const why = onlyExcludedReason(excluded || []);
        r.aiReview = { sha, pass: false, by: null, steps: [], at: iso(), cut: false, cap: APPROVER_DIFF_MAX, onlyExcluded: true };
        r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
        const first = !r.ownerEscalated;
        r.ownerEscalated = r.ownerEscalated || { at: iso(), mins: Math.round((now() - (Date.parse(r.askedAt) || now())) / 60e3), sha };
        persist(r);
        try { ownerItem?.({ key: `lane:ai-review-failed:${r.id}:${sha.slice(0, 12)}`, title: `${r.repo}: ${r.branch} needs you: the change is only generated or binary files`,
          body: `${String(r.reason || '').slice(0, 300)}. Commit ${sha.slice(0, 12)}; nothing was read or merged. ${why}. Approve it on the integration dashboard after reading those files, or change the source.`,
          priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
        if (first) emit(r, { kind: 'owner_needed', final: false, reason: why });
        return null;
      }
      // The diff does not fit any reviewer's budget: asking the chain would fail closed four times on a cut diff. Tell the owner
      // once, with the one action that restores a full read (split the branch); the verdict is a refusal at this budget, not void.
      if (overBudget) {
        r.aiReview = { sha, pass: false, by: null, steps: [], at: iso(), cut: true, cap: APPROVER_DIFF_MAX, size };
        r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
        const first = !r.ownerEscalated;
        r.ownerEscalated = r.ownerEscalated || { at: iso(), mins: Math.round((now() - (Date.parse(r.askedAt) || now())) / 60e3), sha };
        persist(r);
        try { ownerItem?.({ key: `lane:ai-review-failed:${r.id}:${sha.slice(0, 12)}`, title: `${r.repo}: ${r.branch} needs you: the diff is over the reviewer budget, split the branch`,
          body: `${String(r.reason || '').slice(0, 300)}. Commit ${sha.slice(0, 12)}; nothing was read or merged. ${overBudgetReason(size)}. Split the branch into smaller requests, or approve it on the integration dashboard.`,
          priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
        if (first) emit(r, { kind: 'owner_needed', final: false, reason: 'the diff is over the reviewer budget: split the branch' });
        return null;
      }
      if (!passed && noneRan(tried) && infraRetry(r, c, sha, tried, `Approve the held ${r.repo} ${r.branch}@${sha.slice(0, 12)} into ${c.target} with no manager available?`)) return null;
      // A verdict on a cut diff is void, not a refusal: the reviewer did not read the change (owner 2026-12-05: a real change must
      // not be held back for a reason that is not about the change). It is read again once, when the diff budget has grown.
      r.aiReview = { sha, pass: !!passed, by: passed ? passed.name : null, steps: tried, at: iso(), cut: !!truncated, cap: APPROVER_DIFF_MAX };
      const ask = passed ? null : clarifyOf(r, sha, tried);
      persist(r);
      jr({ decision_id: `lane-ai-approval-${r.id}-${sha.slice(0, 12)}`, kind: 'ai_approval', ts: iso(), question: `Approve the held ${r.repo} ${r.branch}@${sha.slice(0, 12)} into ${c.target} with no manager available? (${String(r.reason || '').slice(0, 200)})`,
        chosen: passed ? 'approve' : ask ? 'clarify' : 'owner', rationale: passed ? `${passed.name} passed it${tried.length > 1 ? ` after ${tried.slice(0, -1).map((t) => `${t.name}: ${t.why}`).join('; ')}` : ''}` : `every reviewer failed: ${tried.map((t) => `${t.name}: ${t.why}`).join('; ') || 'no reviewer configured'}`,
        evidence: [`files: ${files.length}`, ...tried.map((t) => `${t.name}: ${t.pass ? 'pass' : t.why}${t.summary ? ` (${t.summary})` : ''}`)],
        actor: { role: 'ai-approver', runtime: passed?.name || null, model: passed?.model || null }, confidence: null, rollback: 'integrate revert of the merge',
        approvedBy: passed ? `ai-review:${passed.name}` : undefined, session: r.session, repo: r.repo, branch: r.branch, target: c.target, request: r.id });
      if (passed) {
        const again = await realertStop(r).catch(() => undefined);   // read the tip once more right before the approval is used
        if (again !== null) { if (again) { r.realert = { ...(r.realert || { n: 0 }), stop: again, at: iso() }; } else delete r.aiReview; persist(r); return null; }
        const out = api.enqueue({ repo: r.repo, branch: r.branch, session: r.session, claimant: null, forSession: r.forSession, external: r.origin === 'external' ? r.externalLabel : null,
          worktree: r.worktree, deploy: r.deployExplicit ? r.deployScope : null, note: r.note, task: r.task, sha, by: `ai-review:${passed.name}` }, null, { by: `ai-review:${passed.name}`, sha, of: r.id, steps: tried });
        r.realert = { ...(r.realert || { n: 0 }), stop: `approved by ai-review:${passed.name} (${out.id})`, at: iso() };
        persist(r);
        log(`ai approver: ${r.id} approved by ${passed.name}, queued as ${out.id}`);
        return out;
      }
      if (ask) {
        Object.assign(r, { outcome: 'ai_clarify', aiClarify: ask, aiRefused: refusedList(tried), reason: clarifyReason(ask), tail: reviewLines(tried) });
        persist(r);
        emit(r, { kind: 'ai_clarify', final: true });
        return null;
      }
      r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
      const first = !r.ownerEscalated;
      r.ownerEscalated = r.ownerEscalated || { at: iso(), mins: Math.round((now() - (Date.parse(r.askedAt) || now())) / 60e3), sha };
      persist(r);
      const infra = noneRan(tried);
      try { ownerItem?.({ key: `lane:ai-review-failed:${r.id}:${sha.slice(0, 12)}`, title: infra ? infraTitle(r) : `${r.repo}: ${r.branch} needs you: no AI reviewer passed it and no manager is available`,
        body: `${String(r.reason || '').slice(0, 300)}. Commit ${sha.slice(0, 12)}.${infra ? infraBody(r) : ''} Reviewers:\n${tried.map((t) => `- ${t.name}: ${t.pass ? 'pass' : t.why}${t.summary ? ` (${t.summary})` : ''}`).join('\n') || '- none configured'}\nRead the diff and approve it on the integration dashboard, or tell the session why not.`,
        priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
      if (first) emit(r, { kind: 'owner_needed', final: false, reason: 'no AI reviewer passed the approval hold' });
      return null;
    } finally { aiBusy.delete(r.id); }
  }
  // Told once, as information, when the merge an AI reviewer approved lands (like tellSelfApproved).
  const tellAiApproved = (r) => {
    if (!r.aiApproved || r.aiApproved.told || r.alreadyMerged) return;
    r.aiApproved.told = true;
    persist(r);
    try {
      managerItem({ key: `lane:ai-approved:${r.id}:${String(r.aiApproved.sha).slice(0, 12)}`,
        title: r.aiApproved.floor ? `${r.repo}: ${r.branch} merged after an AI review of an owner floor (${r.aiApproved.floor}) (${r.aiApproved.by}${r.aiApproved.model ? `, ${r.aiApproved.model}` : ''})`
          : r.aiApproved.own ? `${r.repo}: ${r.branch} merged after an AI review (${r.aiApproved.by}${r.aiApproved.model ? `, ${r.aiApproved.model}` : ''})`
          : `${r.repo}: ${r.branch} merged on an AI approval (${r.aiApproved.by}): no manager was available`,
        body: `${r.aiApproved.floor ? `A floor item (${r.aiApproved.floor}) was approved by AI, not by the owner. Integration ${r.id} merged ${String(r.aiApproved.sha).slice(0, 12)}. ${r.aiApproved.by} read the redacted diff of this commit and passed it. Paths: ${(r.aiApproved.paths || []).join(', ') || '(none named)'}.`
          : r.aiApproved.own ? `Integration ${r.id} merged ${String(r.aiApproved.sha).slice(0, 12)}, an agent's own change to ${(r.aiApproved.paths || []).join(', ')}. ${r.aiApproved.by} read the diff of this commit before the merge and passed it.`
          : `Integration ${r.id} merged ${String(r.aiApproved.sha).slice(0, 12)}, held by ${r.aiApproved.of} for a manager approval. ${r.aiApproved.by} read the diff and passed it.`}\n${reviewLines(r.aiApproved.steps || [])}\nNothing waits on this item: it is here so the owner sees it.`,
        priority: 'default', url: '/?integration=1' });
    } catch (e) { log('manager item failed', e?.message); }
  };
  let realertTimer = null, mainRedTimer = null, redRunTimer = null, retryDeployTimer = null;
  // A picked request: the older queued ones it passed count one more pass; its priority is spent.
  function picked(r) {
    for (const x of reqs.values()) if (x.repo === r.repo && x.state === 'queued' && x !== r && x.seq < r.seq) passedOver.set(x.id, (passedOver.get(x.id) || 0) + 1);
    passedOver.delete(r.id);
    if (r.priority && !r.priority.used) { r.priority.used = iso(); persist(r); }
  }
  // Every changed path is a doc (merge-policy's isDocFile: no runtime doc) or a test file. A repo that deploys itself after every
  // merge has no "no deploy" request, so no fast one; `fastLane: false` in its config turns it off. Convention files (VERSION.txt,
  // which every VirtualPyTest branch bumps) are left out as in docsOnlyRange: no VPT request was ever fast before (2026-11-29).
  // Queue order only: a fast request still runs every step.
  const TEST_FILE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.py$/;
  const fastPaths = (files, c) => {
    const real = files.filter((f) => !isConvention(f, resolvable(c)));
    return real.length > 0 && real.every((f) => isDocFile(f) || TEST_FILE.test(f));
  };
  // Docs side lane: every changed path (convention files aside) is a doc in isDocFile's sense: a .md file, or the generated
  // agent docs index manifest that the docs gate regenerates with INDEX.md (no runtime skill or prompt file).
  const sidePaths = (files, c) => {
    const real = files.filter((f) => !isConvention(f, resolvable(c)));
    return real.length > 0 && real.every((f) => (f.endsWith('.md') || isDocsIndexManifest(f)) && isDocFile(f));
  };
  // The returned request an approval answers: the branch's latest final request, returned for approval at a known commit.
  const heldReturn = (r) => {
    const last = [...reqs.values()].filter((x) => x !== r && !(x.early && x.outcome !== 'needs_approval') && x.repo === r.repo && x.branch === r.branch && x.target === r.target && x.state !== 'queued' && x.state !== 'running')
      .sort((a, b) => (b.seq || 0) - (a.seq || 0))[0];
    return last && last.state === 'returned' && last.outcome === 'needs_approval' && last.branchSha ? last : null;
  };
  // An approval at the returned commit puts the request first, once per returned request. A caller tip that differs (a new push
  // since the ask) waits its turn like any request.
  function prioritise(r, callerSha) {
    const of = heldReturn(r);
    if (!r.approvedBy || !of || r.approvedSha !== of.branchSha) return;
    if (callerSha && !of.branchSha.startsWith(callerSha)) return;
    if ([...reqs.values()].some((x) => x.priority?.of === of.id)) return;
    r.priority = { of: of.id, sha: of.branchSha, at: iso() };
  }
  const wake = (id) => { for (const f of waiters.get(id) || []) f(); };

  // ---- settle window (owner 2026-10-20) ------------------------------------------------------
  // A queued request may only be picked once it has sat unchanged for its repo's settleMs. `settleUntil` is the moment the
  // window ends (ISO), set at enqueue and pushed back by every coalesce. Absent = an older record or settleMs 0: pick at once.
  const settleUntilOf = (repo) => { const ms = settleOf(repo); return ms > 0 ? new Date(now() + ms).toISOString() : null; };
  // First request for the branch within the quiet window (any state, incl. cancelled): no settle, nothing to debounce yet.
  const quietBranch = (repo, branch, target) => {
    const cut = now() - settleQuietMs;
    return settleQuietMs > 0 && ![...reqs.values()].some((x) => x.repo === repo && x.branch === branch && x.target === target && (Date.parse(x.createdAt) || 0) > cut);
  };
  const settleLeft = (r) => (r.settleUntil ? Math.max(0, Date.parse(r.settleUntil) - now()) : 0);
  const settled = (r) => settleLeft(r) <= 0;
  // The lane is serial per repo (one worker), so a queued request behind a running one already waits for it; this is only the
  // mark that says so, and it survives a restart.
  const markBehind = (r) => {
    const run = [...reqs.values()].find((x) => x.repo === r.repo && x.state === 'running' && !tails.has(x.id));
    r.afterId = run ? run.id : null;
  };
  // The hold (2026-11-28) stays only where it can save a run: the lane waits for CI, a window was configured, or a push to
  // the target starts a workflow (read from the clone's tracking ref). Any error keeps it.
  async function holdSavesARun(r, c) {
    if (c.ci || c.settleMs != null || cfgAll().settleMs != null) return true;
    const ref = `refs/remotes/${c.remote}/${c.target}`;
    const ls = await G(r, c, ['ls-tree', '--name-only', ref, '.github/workflows/']);
    if (ls.code !== 0) return true;
    for (const f of String(ls.out).split('\n').filter((x) => /\.ya?ml$/.test(x))) {
      const file = await G(r, c, ['show', `${ref}:${f}`]);
      if (file.code !== 0 || pushStartsRun(file.out)) return true;
    }
    return false;
  }
  function dropIdleHold(r) {
    if (!r.settleUntil || !started || stopped) return;
    const c = repoCfg(r.repo);
    if (!c) return;
    holdSavesARun(r, c).then((saves) => {
      if (saves || stopped || r.state !== 'queued' || !r.settleUntil) return;
      r.settleUntil = null; r.updatedAt = iso(); persist(r);
      armSettle(r.repo, 0);
      kick(r.repo);
    }).catch((e) => log('hold check failed', r.id, e?.message));
  }
  // Wake the picker for a repo in `ms`, replacing any timer already armed for it (a coalesce moves the window).
  function armSettle(repo, ms) {
    const old = settleTimers.get(repo);
    if (old) { clearTimeout(old); settleTimers.delete(repo); }
    if (!(ms > 0) || stopped) return;
    const t = setTimeout(() => { settleTimers.delete(repo); if (!stopped) kick(repo); }, ms);
    t.unref?.();
    settleTimers.set(repo, t);
  }

  function load() {
    reqs.clear();
    let txt = ''; try { txt = fs.readFileSync(file, 'utf8'); } catch { return; }
    const lines = txt.split('\n');
    if (lines[lines.length - 1] === '') lines.pop(); else lines.pop();   // an unterminated last line was never acknowledged
    const latest = readRequests(lines);
    for (const [id, r] of latest) reqs.set(id, r);
    // before any save of this process (the writer then starts each request on a full line); bug-110e0eb6
    try { const c = compactRequests(file, latest, { sizeBefore: Buffer.byteLength(txt) }); if (c) log(`compacted ${path.basename(file)}: ${c.before} -> ${c.after} bytes`); } catch (e) { log('compact failed', e.message); }
  }

  function transition(r, state, patch = {}, event = {}) {
    Object.assign(r, patch, { state, updatedAt: iso() });
    const final = FINAL.includes(state);
    if (final) { r.endedAt = iso(); live.delete(r.id); if (state === 'returned') stamp(r, 'returnedAt'); if (state === 'deployed') stamp(r, 'deployedAt'); }
    if (final && r.uiLateFail) queueMicrotask(() => lateFail(r));   // a late UI fail that came while the deploy ran
    persist(r);
    emit(r, { kind: final ? 'final' : state === 'running' ? 'running' : 'state', state, final, reason: r.reason ?? null, ...event });
    if (final && !r.pushed) { dropQueuedTests(r); dropQueuedReviews(r); }
    if (final) { wake(r.id); const c = cfgOf(r); if (c && !r.early) dropWorktree(r, c).catch(() => {}); }   // a crash or restart mid-merge left <state>/integration/wt/<id> behind (9 trees, 1.7 GB on 2026-11-11); an early return never had one
    if (state === 'merged' || state === 'deployed') cleanup(r);
  }

  // After a merge: drop the requesting worktree + local branch when every guard passes (worktree-cleanup.js); else journal why not.
  // Fire-and-forget and never throws: the request is already final. Once per request (r.worktreeCleanup).
  const cleanups = new Set();
  function cleanup(r) {
    if (r.worktreeCleanup || !r.worktree || !r.pushed) return;
    let on = true; try { on = worktreeCleanup() !== false; } catch { /* default on */ }
    if (!on) return;
    const c = repoCfg(r.repo); if (!c) return;
    r.worktreeCleanup = { pending: true };
    const p = (async () => {
      // linkedOfLive: the requesting session's worktree is a linked worktree whose repository's primary checkout is the live one
      // (the normal case on codebox). It holds none of the live files, so it may go; the live checkout itself is still refused
      // by the guards inside (a live checkout path, the primary checkout, a live tmux cwd, a lease, a dirty or unmerged tree).
      const res = await cleanupWorktree({ worktree: r.worktree, branch: r.branch, session: r.session, target: c.target, remote: c.remote, laneClone: c.clone, git, liveCheckouts, liveCwds, leaseHeld, linkedOfLive: true });
      r.worktreeCleanup = { ...res, at: iso() }; persist(r);
      try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.appendFileSync(path.join(dir, 'worktree-cleanup.jsonl'), `${JSON.stringify({ at: iso(), id: r.id, repo: r.repo, branch: r.branch, worktree: r.worktree, ...res })}\n`, { mode: 0o600 }); } catch (e) { log('cleanup journal failed', e.message); }
    })().catch((e) => log('worktree cleanup failed', e?.message)).finally(() => cleanups.delete(p));
    cleanups.add(p);
  }

  // One recorded step: start/end times, output tail. fn(setLive) -> { ok?, tail?, info? }; a throw is recorded and rethrown.
  async function step(r, name, fn) {
    const s = { name, startedAt: iso(), endedAt: null, ok: null, tail: '' };
    r.steps.push(s); r.step = name; live.set(r.id, { step: name, tail: '' }); r.updatedAt = iso(); persist(r);
    emit(r, { kind: 'step', state: r.state, step: name, final: false });
    const setLive = (chunk) => { const l = live.get(r.id); if (l) l.tail = redact(l.tail + chunk).slice(-4000); };
    try {
      const out = (await fn(setLive)) || {};
      s.ok = out.ok !== false; s.tail = out.bounded ? redact(out.tail) : tailOf(out.tail ?? ''); if (out.info !== undefined) s.info = out.info;
      return out;
    } catch (e) { s.ok = false; s.tail = tailOf(e.message); throw e; } finally { s.endedAt = iso(); persist(r); }
  }
  class Ret extends Error { constructor(reason, tail = '', extra = {}) { super(reason); this.reason = reason; this.tail = tail; this.extra = extra; } }
  // The turn gives the request back to the queue (same position) because its UI verdict is not ready: never a return.
  class Defer extends Error { constructor(reason) { super(reason); this.reason = reason; } }
  // A batch that cannot go on as one (conflict in a subset, timeout, release note collision): the rest merge one at a time.
  class BatchFallback extends Error { constructor(reason) { super(reason); this.reason = reason; } }

  const G = (r, c, args, o) => retryHalfWorktree(() => git(args, { cwd: c.clone, timeoutMs: 120_000, ...o }));
  // Every commit the lane creates (merges, conflict resolutions, amends, reverts, release bumps) is authored AND committed
  // under the lane identity: per command only, never the global git config. GIT_AUTHOR_* / GIT_COMMITTER_* env vars are set
  // explicitly alongside -c so the identity wins over any inherited environment too.
  const identityOf = (c) => c?.laneIdentity || cfgAll().laneIdentity || DEFAULT_LANE_IDENTITY;
  const laneIdentityEnv = (id) => ({ GIT_AUTHOR_NAME: id.name, GIT_AUTHOR_EMAIL: id.email, GIT_COMMITTER_NAME: id.name, GIT_COMMITTER_EMAIL: id.email });
  const gitAs = (c, args, opts = {}) => {
    const id = identityOf(c);
    return git(['-c', `user.name=${id.name}`, '-c', `user.email=${id.email}`, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
      { ...opts, env: { ...opts.env, ...laneIdentityEnv(id) } });
  };

  async function fetch(r, c) {
    const f = await step(r, 'fetch', async () => {
      const x = await G(r, c, ['fetch', '--prune', c.remote]);
      if (x.code !== 0) return { ok: false, tail: x.err || x.out };
      // keep the lane clone's local target in step with the remote so the merge floor compares like with like
      const head = await G(r, c, ['symbolic-ref', '-q', 'HEAD']);
      if (head.code === 0) await G(r, c, ['checkout', '-q', '--detach']);
      await G(r, c, ['update-ref', `refs/heads/${c.target}`, `refs/remotes/${c.remote}/${c.target}`]);
      return { ok: true };
    });
    if (!f.ok) throw new Ret('fetch failed', f.tail);
  }
  const rev = async (r, c, ref, cwd) => { const x = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: cwd || c.clone }); return x.code === 0 ? x.out.trim() : null; };
  const contains = async (r, c, sha) => (await G(r, c, ['merge-base', '--is-ancestor', sha, `${c.remote}/${c.target}`])).code === 0;

  // The remote's target tip read straight from the remote (no fetch needed). -> sha | null (unknown)
  const remoteTip = async (r, c) => {
    const x = await G(r, c, ['ls-remote', c.remote, `refs/heads/${c.target}`], { timeoutMs: 60_000 });
    const m = x.code === 0 ? /^([0-9a-f]{40,64})\s/.exec(x.out) : null;
    return m ? m[1] : null;
  };
  // Retry until the remote answers (a follow-up fetch can fail after a push that landed); a stopped lane leaves the request running.
  const knownTip = async (r, c) => {
    for (;;) {
      const t = await remoteTip(r, c);
      if (t) return t;
      if (stopped) throw new Ret('lane stopped');
      await sleep(pollMs);
    }
  };
  // The target tip when the merge commit was superseded by a newer commit: the merge must still be inside that tip
  // (a rewound or rewritten target is not a supersede). -> sha | null
  const supersedeTip = async (r, c, sha) => {
    const tip = await remoteTip(r, c);
    if (!tip || tip === sha) return null;
    try { await fetch(r, c); } catch { return null; }   // cannot tell: keep the conservative red behaviour
    return (await contains(r, c, sha)) ? tip : null;
  };

  function wtPath(r) { return path.join(dir, 'wt', r.id); }
  async function dropWorktree(r, c) {
    const p = wtPath(r);
    await git(['worktree', 'remove', '--force', p], { cwd: c.clone }).catch(() => {});
    fs.rmSync(p, { recursive: true, force: true });
    await git(['worktree', 'prune'], { cwd: c.clone }).catch(() => {});
  }

  // Convention-file conflict resolution inside the merge worktree. -> true when every file was resolved.
  async function resolveConventions(r, c, wt, files) {
    for (const f of files) {
      let ok = false;
      const ours = await git(['show', `:2:${f}`], { cwd: wt }), theirs = await git(['show', `:3:${f}`], { cwd: wt });
      if (c.conventionResolver === 'max-plus-one') {
        const num = (t) => /(\d+)(\s*)$/.exec(t.out);
        const a = ours.code === 0 ? num(ours) : null, b = theirs.code === 0 ? num(theirs) : null;
        if (a && b) {
          const next = String(Math.max(Number(a[1]), Number(b[1])) + 1);
          fs.writeFileSync(path.join(wt, f), ours.out.slice(0, a.index) + next + a[2]);
          ok = true;
        }
      } else {
        // take-target: the target's side, restamped with a build number above both sides' (the merge must not
        // reuse the target's build number). A file without a build number keeps the target's version as it is.
        const next = ours.code === 0 ? restamp(ours.out, [theirs.out], c.target) : null;
        if (next != null) { fs.writeFileSync(path.join(wt, f), next); ok = true; }
        else ok = (await git(['checkout', '--ours', '--', f], { cwd: wt })).code === 0;
      }
      if (!ok || (await git(['add', '--', f], { cwd: wt })).code !== 0) return false;
    }
    return true;
  }

  // Which resolver owns a conflicting file: a repo-configured union file, a regenerate group, or none. A configured path
  // matches the full repo path, a bare basename or a pattern (`docs/agent/*/README.md`, the generated folder readmes).
  // Regenerate entries sharing a command run once.
  // -> { union, regenerate: [{ cmd, files }], other }
  const classify = (c, files) => {
    const hit = (list, f) => matchesAny(list, f);
    const union = [], groups = new Map(), other = [];
    for (const f of files) {
      const g = (c.regenerate || []).find((e) => hit(e.files, f));
      if (g) {
        const k = groups.get(g.cmd) || { cmd: g.cmd, files: [] };
        k.files.push(f); groups.set(g.cmd, k);
      } else if (hit(c.unionFiles || [], f)) union.push(f);
      else other.push(f);
    }
    return { union, regenerate: [...groups.values()], other };
  };

  // Union files (append-only lists like the release notes): keep both sides' added lines. `git merge-file --union` on the
  // three conflict stages is the same three-way merge git would have run, with conflict markers replaced by both sides.
  // -> true when every file resolved.
  async function resolveUnion(wt, files) {
    const tmp = path.join(dir, 'tmp', `union-${randomBytes(6).toString('hex')}`);
    fs.mkdirSync(tmp, { recursive: true });
    try {
      for (const f of files) {
        const [b, o, t] = await Promise.all([1, 2, 3].map((s) => git(['show', `:${s}:${f}`], { cwd: wt })));
        if (b.code !== 0 || o.code !== 0 || t.code !== 0) return { ok: false };   // a rename/delete side has no content to union
        const [bp, op, tp] = ['base', 'ours', 'theirs'].map((n) => path.join(tmp, n));
        fs.writeFileSync(bp, b.out); fs.writeFileSync(op, o.out); fs.writeFileSync(tp, t.out);
        // a release note (has "## Unreleased"): main's file plus only the branch's added entries, shipped sections untouched
        const rn = isReleaseNote(f) ? mergeReleaseNote(b.out, o.out, t.out, { flat: isFlatNote(f) }) : null;
        if (rn && !rn.ok) return { ok: false, tail: `release note conflict with main: ${rn.error}` };
        const m = rn ? { code: 0, out: rn.text } : await git(['merge-file', '--union', '--stdout', op, bp, tp], { cwd: wt });
        const merged = m.out;
        if (m.code !== 0) return { ok: false };
        fs.writeFileSync(path.join(wt, f), merged);
        if ((await git(['add', '--', f], { cwd: wt })).code !== 0) return { ok: false };
      }
      return { ok: true };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  // Marked lists (union-list-merge.js): which of these conflicting files merge as a list. -> Map file -> merged text
  async function listMerge(r, c, files, targetSha, branchSha) {
    const done = new Map();
    const mb = await G(r, c, ['merge-base', targetSha, branchSha]);
    if (mb.code !== 0) return done;
    for (const f of files) {
      const sides = await Promise.all([mb.out.trim(), targetSha, branchSha].map((s) => G(r, c, ['show', `${s}:${f}`])));
      if (sides.some((x) => x.code !== 0)) continue;
      const text = await mergeUnionList(...sides.map((x) => x.out), async (ours, base, theirs) => {
        fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
        const tmp = fs.mkdtempSync(path.join(dir, 'tmp', 'list-'));
        try {
          const paths = [ours, base, theirs].map((t, i) => { const p = path.join(tmp, String(i)); fs.writeFileSync(p, t); return p; });
          const m = await G(r, c, ['merge-file', '--stdout', ...paths]);
          return m.code === 0 ? m.out : null;
        } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      });
      if (text != null) done.set(f, text);
    }
    return done;
  }

  // Both sides may add the same name at different spots: git merges that cleanly, so repeats are dropped after the merge too.
  async function dedupeLists(r, c, wt, { branchSha, targetSha }) {
    const mb = await git(['merge-base', targetSha, branchSha], { cwd: wt });
    if (mb.code !== 0) return { ok: true, files: [] };
    const changed = async (to) => (await git(['diff', '--name-only', '--diff-filter=M', '-z', mb.out.trim(), to], { cwd: wt })).out.split('\0').filter(Boolean);
    const theirs = new Set(await changed(branchSha));
    const files = [];
    for (const f of (await changed(targetSha)).filter((x) => theirs.has(x))) {
      const at = await git(['show', `${targetSha}:${f}`], { cwd: wt });
      if (at.code !== 0 || dedupeList(at.out) == null) continue;
      const merged = await git(['show', `HEAD:${f}`], { cwd: wt });
      const next = merged.code === 0 ? dedupeList(merged.out) : null;
      if (next == null || next === merged.out) continue;
      fs.writeFileSync(path.join(wt, f), next);
      if ((await git(['add', '--', f], { cwd: wt })).code !== 0) return { ok: false, files, tail: `could not stage ${f}` };
      files.push(f);
    }
    if (!files.length) return { ok: true, files };
    const a = await gitAs(c, ['commit', '--amend', '--no-edit'], { cwd: wt });
    return a.code === 0 ? { ok: true, files } : { ok: false, files, tail: a.err || a.out };
  }

  // Regenerate files (a generated index and its siblings): the target's version wins, then the repo's own generator
  // rewrites the file in the merge worktree and its output is staged. Anything the command adds or rewrites is staged
  // too, so a file the generator owns but the branch never conflicted on still ends up consistent. -> { ok, tail }
  async function resolveRegenerate(c, wt, groups) {
    for (const g of groups) {
      if ((await git(['checkout', '--ours', '--', ...g.files], { cwd: wt })).code !== 0) return { ok: false, tail: `could not take the target's ${g.files.join(', ')}` };
      if ((await git(['add', '--', ...g.files], { cwd: wt })).code !== 0) return { ok: false, tail: `could not stage ${g.files.join(', ')}` };
      const before = new Set((await git(['status', '--porcelain', '-z'], { cwd: wt })).out.split('\0').filter(Boolean));
      const res = await run(g.cmd, { cwd: wt, timeoutMs: c.testTimeoutMin * 60_000 });
      if (res.code !== 0 || res.timedOut) return { ok: false, tail: res.timedOut ? `${g.cmd} timed out` : `${g.cmd} failed (exit ${res.code})\n${tailOf(res.out, 20, 2000)}` };
      const after = (await git(['status', '--porcelain', '-z'], { cwd: wt })).out.split('\0').filter(Boolean);
      const extra = after.filter((l) => !before.has(l) && !/^[RC]/.test(l)).map((l) => l.slice(3));   // what the generator wrote: a new or changed path
      // A regenerate group may only cover files the generator writes: a conflicting file it did not rewrite keeps the target's
      // version and the branch's edit would be lost under a merge that claims the file was resolved. The request comes back
      // instead (owner 2026-12-04, TASK-288: a pattern covers a generated set, never a file the generator does not own).
      const written = new Set(extra);
      const unowned = g.files.filter((f) => !written.has(f));
      if (unowned.length) return { ok: false, tail: `the generator ${g.cmd} did not rewrite ${unowned.join(', ')}: a regenerate group may only cover files the generator writes` };
      const add = [...new Set([...g.files.filter((f) => fs.existsSync(path.join(wt, f))), ...extra])];
      if (add.length && (await git(['add', '--', ...add], { cwd: wt })).code !== 0) return { ok: false, tail: `could not stage the output of ${g.cmd}` };
    }
    return { ok: true };
  }

  // A merge with no conflict in a generated file can still leave it stale: the branch and the target each edited a different
  // doc, each carried an index that was right for its own side, and git merged the two indexes line by line into one that
  // matches neither tree. The repo's check then failed and the request went back to the session, which merged the target,
  // ran the generator and asked again: eleven model calls for one command (2026-12-11, stb-settings-duplicate-menu).
  // So after the merge commit exists, each generator whose files share a top folder with what the branch brought runs once,
  // and what it rewrites of its own files is amended into the merge. Only files of the group are staged; anything else the
  // command touched is put back. A generator that fails changes nothing here: the repo's own check still judges the tree.
  // -> { files } (what was amended in)
  async function refreshGenerated(c, wt, { targetSha }) {
    const groups = c.regenerate || [];
    if (!groups.length) return { files: [] };
    const d = await git(['diff', '--name-only', '-z', targetSha, 'HEAD'], { cwd: wt });
    if (d.code !== 0) return { files: [] };
    const top = (f) => f.split('/')[0];
    const brought = new Set(d.out.split('\0').filter(Boolean).map(top));
    const byCmd = new Map();
    for (const g of groups) if (g.files.some((f) => brought.has(top(f)))) byCmd.set(g.cmd, [...(byCmd.get(g.cmd) || []), ...g.files]);
    const files = [];
    for (const [cmd, patterns] of byCmd) {
      const res = await run(cmd, { cwd: wt, timeoutMs: c.testTimeoutMin * 60_000 });
      const dirty = (await git(['diff', '--name-only', '-z'], { cwd: wt })).out.split('\0').filter(Boolean);
      const own = res.code === 0 && !res.timedOut ? dirty.filter((f) => matchesAny(patterns, f)) : [];
      const rest = dirty.filter((f) => !own.includes(f));
      if (rest.length) await git(['checkout', '--', ...rest], { cwd: wt });
      if (own.length && (await git(['add', '--', ...own], { cwd: wt })).code === 0) files.push(...own);
    }
    if (!files.length) return { files };
    const a = await gitAs(c, ['commit', '--amend', '--no-edit'], { cwd: wt });
    if (a.code !== 0) { await git(['reset', '-q', '--hard', 'HEAD'], { cwd: wt }); return { files: [] }; }
    return { files };
  }

  // A clean merge carries a convention file the branch changed straight into the target, so main ends up with the branch's
  // label (twice on 2026-10-20, virtualpytest); the pre-push hook does not see the lane's push. After the merge commit
  // exists, restore every convention file the branch changed to the target's version, restamp it (a fresh build
  // number: taking the target's file as it is made the merge reuse the target's build number) and amend.
  // max-plus-one keeps its conflict-only rule (there is nothing to bump against without a conflict).
  async function enforceConventions(r, c, wt, { branchSha, targetSha, msg }) {
    if (c.conventionResolver !== 'take-target') return { ok: true, files: [] };
    const b = await git(['merge-base', targetSha, branchSha], { cwd: wt });
    if (b.code !== 0) return { ok: true, files: [] };   // no common ancestor: leave the merge alone
    const base = b.out.trim();
    const files = [];
    for (const f of c.conventions) {
      const [merged, atBase, atTarget, atBranch] = await Promise.all([git(['show', `HEAD:${f}`], { cwd: wt }),
        git(['show', `${base}:${f}`], { cwd: wt }), git(['show', `${targetSha}:${f}`], { cwd: wt }),
        git(['show', `${branchSha}:${f}`], { cwd: wt })]);
      if (merged.code !== 0 || atBase.code !== 0 || atTarget.code !== 0) continue;              // no such file in the merge, the base or the target
      if (merged.out === atBase.out || merged.out === atTarget.out) continue;                   // the branch left it alone, or it already is the target's
      if ((await git(['checkout', targetSha, '--', f], { cwd: wt })).code !== 0) continue;
      // Restamp: the target's side with a build number above the target's and the branch's. Taking the target's
      // file as it is made the merge reuse the target's build number, so the merge deployed as its parent's
      // build (two merges on 2026-10-23, virtualpytest). The two sides only: the merged file's number is one of
      // them, so the second pass (a conflict the merge step already resolved) lands on the same number.
      const next = restamp(atTarget.out, [atBranch.code === 0 ? atBranch.out : ''], c.target);
      if (next != null) fs.writeFileSync(path.join(wt, f), next);
      if ((await git(['add', '--', f], { cwd: wt })).code !== 0) continue;
      files.push(f);
    }
    if (!files.length) return { ok: true, files: [] };
    const a = await gitAs(c, ['commit', '--amend', '--no-edit', '-m', `${msg}; resolved ${files.join(', ')} (${c.conventionResolver})`], { cwd: wt });
    return a.code === 0 ? { ok: true, files } : { ok: false, files, tail: a.err || a.out };
  }

  const optOutList = () => { try { return mergeOptOut() || []; } catch { return []; } };
  // OWNER_DECISIONS §15: every lane verdict and self-deploy is a decision record (merge-decisions.jsonl) for "Decided for you".
  // `request` joins it to the lane request (a revert finds the merge commit there); a retry on a moved target gets its own id.
  const jr = (rec) => { try { journal({ task_id: `manager:${rec.session || 'lane'}`, source: 'integration-lane', policy_ref: 'OWNER_DECISIONS §15', reversible: true, actor: { role: 'integration-lane', runtime: null, model: null }, ...rec }); } catch (err) { log('journal failed', err?.message); } };
  function journalVerdict(r, c, e, reasons) {
    const ok = e?.verdict === 'merge', f = e?.facts || {};
    jr({ decision_id: `lane-merge-${r.id}${r.attempt > 1 ? `-${r.attempt}` : ''}`, kind: 'merge', ts: iso(), question: `Merge ${r.branch} into ${c.target}?`, chosen: ok ? 'merge' : 'escalate',
      rationale: ok ? 'the merge floor passed on the current target; the lane tests the merge before it pushes' : reasons.join('; ') || 'not mergeable',
      evidence: [`branch ${r.branch}@${String(r.branchSha || '').slice(0, 12)} -> ${c.target}`, `floor: ${ok ? 'passed' : reasons.join('; ') || 'failed'}`, `files: ${f.files?.length ?? 0}${f.docsOnly ? ' (docs-only)' : ''}`,
        // who let an approval-gated item through, and how many image/video files it carried (owner 2026-11-15)
        ...(r.approvedBy ? [`approved by ${r.approvedBy}`] : []),
        ...(r.selfApproved ? [`approved by the requesting agent (owner 2026-12-04): ${r.selfApproved.paths.join(', ')}`] : []),
        ...(f.media?.length ? [`image/video files: ${f.media.length}`] : [])],
      confidence: Number.isFinite(e?.decision?.confidence) ? e.decision.confidence : null, rollback: 'git revert -m 1 <merge commit> on the target branch (queued through the lane)',
      session: r.session, repo: r.repo, branch: r.branch, target: c.target, request: r.id,
      // the approver is in evidence only: a top-level approvedBy marks the approval record itself (merge-approval-<id>)
      ...(f.media?.length ? { mediaFiles: f.media.length } : {}), ...(ok ? {} : { reasons }) });
  }
  function journalDeploy(r, c, o) {
    const dsha = r.deploySha || r.sha;   // a superseded merge deploys the green tip that carries it
    const sup = r.supersededBy ? String(r.supersededBy).slice(0, 12) : null;
    jr({ decision_id: `lane-deploy-${r.id}`, kind: 'deploy', ts: iso(), question: `Deploy ${r.branch} (${String(dsha || '').slice(0, 12)}) to ${o.env}?`, chosen: 'deploy',
      rationale: `the merge ${String(r.sha || '').slice(0, 12)} passed the lane's tests${r.ci === 'success' || sup ? ' and CI' : ''}${sup ? ` (its own run was superseded by ${sup}, whose CI is green)` : ''}; this repo deploys every merge`, evidence: [`env ${o.env} scope ${o.scope} ref ${c.target}@${String(dsha || '').slice(0, 12)}`],
      confidence: null, rollback: o.rollback || 'deploy the previous release', session: r.session, repo: r.repo, branch: r.branch, env: o.env, scope: o.scope, ref: c.target, sha: dsha, request: r.id });
  }

  // Q199: the additive-migration merge the manager attested is a decision of its own, in the owner's "Decided for you" feed.
  function journalMigration(r, c, e) {
    const m = e?.migration;
    if (!m?.allowed || !m.files?.length) return;
    jr({ decision_id: `lane-migration-${r.id}${r.attempt > 1 ? `-${r.attempt}` : ''}`, kind: 'merge', ts: iso(),
      question: `Merge additive migration ${m.files.join(', ')}?`, chosen: 'approve',
      rationale: `Q199 (owner 2026-10-20, narrowed 2026-10-21): the migration floor goes by effect. These files only add objects (CREATE TABLE / CREATE INDEX / ADD COLUMN), which can always be applied and merged; the session applies them itself. A destructive or unreadable migration is held for the owner's approval on the dashboard`,
      evidence: [`migration files: ${m.files.join(', ')}`, 'effect: additive only (no DROP, ALTER ... TYPE/RENAME, or data writes)', ...(r.migrationApplied ? [`attestation (not required): migrationApplied (${r.migrationAppliedBy || r.approvedBy || 'manager'})`] : [])],
      confidence: null, reversible: true, migrationAdditive: true, ...(m.removed?.length ? { migrationRemoved: true } : {}), ...(r.migrationApplied ? { migrationApplied: true } : {}), migrationFiles: m.files, rollback: 'git revert -m 1 <merge commit> on the target branch (queued through the lane)',
      approvedBy: r.approvedBy, session: r.session, repo: r.repo, branch: r.branch, target: c.target, request: r.id });
  }

  // suggestion 2: the owner's tap let a destructive migration merge; its own decision record, beside the additive ones.
  function journalDestructive(r, c, e, reasons) {
    const files = e?.migration?.files || [];
    jr({ decision_id: `lane-migration-${r.id}${r.attempt > 1 ? `-${r.attempt}` : ''}`, kind: 'merge', ts: iso(),
      question: `Merge destructive migration ${files.join(', ')}?`, chosen: 'approve',
      rationale: `suggestion 2 (2026-12-03): a destructive migration is held, not returned, and merges once the owner approves this exact commit on the dashboard (${r.ownerApproval?.identity || 'dashboard'}). The lane does not apply it`,
      evidence: reasons, confidence: null, reversible: false, migrationAdditive: false, migrationFiles: files, rollback: 'git revert -m 1 <merge commit> on the target branch (queued through the lane); the data the migration removed comes back only from a backup',
      approvedBy: 'owner', session: r.session, repo: r.repo, branch: r.branch, target: c.target, request: r.id });
  }

  // Every file the lane knows how to resolve on conflict: the repo's conventions plus its union / regenerate files. The
// merge floor sees them as resolvable, so a collision on them does not return the request before the merge step runs.
const resolvable = (c) => [...new Set([...c.conventions, ...(c.unionFiles || []), ...(c.regenerate || []).flatMap((g) => g.files)])];

  // The three approval asks, one text each for the real evaluation and the early check. -> { reason, tail, extra, item } | null
  const sendItem = (item) => { try { managerItem(item); } catch (err) { log('manager item failed', err?.message); } };
  // an approval ask: stamped on its request (reminders are for these only), then sent, with one model read of the diff beside it
  const askItem = (item) => { if (item?.kind === 'merge' && reqs.get(item.id)) reqs.get(item.id).askedAt = iso(); try { managerItem(item); } catch (err) { log('manager item failed', err?.message); } if (item?.kind === 'merge' && item.sha) adviseOn(item).catch((e) => log('approval advice failed', e?.message)); };
  // One model read of the held diff, after the ask (never delaying it), once per request and commit. Advice only: the text says so.
  const advised = new Set();
  const ADVICE_DIFF_MAX = 60000;
  // The approver's diff budget (owner 2026-12-05): the reviewer must read the WHOLE diff, so it gets more than the advice read
  // (a 60k cut diff fails closed and a real change of 70k was refused for a reason that was not about the change: "the diff was
  // cut"). A diff that still does not fit stays refused: the verdict is only void when the budget grows (one read more).
  // owner 2026-12-09: the owner is asked only when Opus has a concern, never because Opus was not asked: a 273k branch skipped
  // the chain and went straight to the owner. 600k characters (~150k tokens) still fit Opus whole; a hold refused at the old cap
  // is void (cutVoid) and read again.
  const APPROVER_DIFF_MAX = 600000;
  async function adviseOn(item) {
    const k = `${item.id}:${item.sha}`;
    if (!advise || advised.has(k)) return;
    advised.add(k);
    const r = reqs.get(item.id), c = repoCfg(item.repo);
    if (!r || !c) return;
    const d = await G(r, c, ['diff', `${c.remote}/${c.target}...${item.sha}`], { timeoutMs: 60_000 });
    if (d.code !== 0) return;
    const diff = String(d.out || '');
    let a;
    try { a = await advise({ repo: item.repo, branch: item.branch, sha: item.sha, target: c.target, reason: String(item.text || '').split('\n')[0], diffStat: item.diffStat || '', diff: diff.slice(0, ADVICE_DIFF_MAX), truncated: diff.length > ADVICE_DIFF_MAX }); } catch (e) { a = { ok: false, error: e?.message }; }
    if (!a?.ok || !String(a.text || '').trim()) { log('approval advice: no answer', item.id, a?.error || ''); return; }
    const text = String(a.text).trim().slice(0, 1200);
    r.advice = { sha: item.sha, text, at: iso() };
    persist(r);
    try { managerItem({ key: `lane:approval-advice:${item.id}:${item.sha.slice(0, 12)}`, title: `${item.repo}: ${item.branch}: a model read the held diff (advice, not an approval)`,
      body: `Advice on commit ${item.sha.slice(0, 12)} (${String(item.text || '').split('\n')[0].slice(0, 160)}). The approval is still yours to give or refuse.\n${text}`, priority: 'default', url: '/?integration=1' }); } catch (e) { log('manager item failed', e?.message); }
  }
  const diffStat = async (r, c) => { const st = await G(r, c, ['diff', '--stat', `${c.remote}/${c.target}...${r.branchSha}`]); return tailOf(st.out || st.err || ''); };
  // Fingerprint algorithm floor (owner 2026-11-22): the virtualpytest repo only; the list is read from the target ref now.
  async function fingerprintAsk(r, c) {
    if (!(c.fingerprintGate === true || (c.fingerprintGate !== false && /^virtualpytest$/i.test(String(r.repo || ''))))) return null;
    const nm = await G(r, c, ['diff', '--name-only', `${c.remote}/${c.target}...${r.branchSha}`]);
    const lf = await G(r, c, ['show', `${c.remote}/${c.target}:${FINGERPRINT_PATHS_FILE}`]);
    const list = lf.ok !== false && (lf.code ?? 0) === 0 && lf.out?.trim() ? parseFingerprintPaths(lf.out) : FINGERPRINT_PATHS_PLACEHOLDER;
    const changed = String(nm.out || '').split('\n').filter(Boolean);
    const reportVerdicts = {};
    if (r.approvedBy) for (const f of reportCandidates(changed, r.note)) { const rel = f.slice(f.indexOf('docs/agent/')); const t = await G(r, c, ['show', `${r.branchSha}:${rel}`]); const t2 = (t.code ?? 0) === 0 ? t : await G(r, c, ['show', `${c.remote}/${c.target}:${rel}`]); if ((t2.code ?? 0) === 0) reportVerdicts[rel] = reportVerdict(t2.out); }
    const fg = fingerprintGate({ files: changed, list, approvedBy: r.approvedBy, note: r.note, reportVerdicts });
    if (!fg.reasons.length) return null;
    return { reason: fg.reasons[0], tail: '', extra: { outcome: r.approvedBy ? 'needs_report' : 'needs_approval', fingerprintPaths: fg.touched, reasons: fg.reasons },
      item: r.approvedBy ? null : { kind: 'merge', id: r.id, repo: r.repo, branch: r.branch, session: r.session, paths: fg.touched, text: `${fg.reasons[0]}\nApprove (covers commit ${String(r.branchSha).slice(0, 12)}) once the retest report exists: integrate request ${r.branch} --repo ${r.repo} --approved-by manager --sha ${String(r.branchSha).slice(0, 12)}${deployFlag(r)} --note <report path>` } };
  }
  // Critical paths (owner 2026-12-04, merge-policy.js CRITICAL_PATHS_FILE): a change to a file that can stop the stream, the
  // thumbnails, the archive or the script runs is held for the OWNER's tap on this exact commit. Read from the target ref; a repo
  // without the file has no gate. `c.criticalGate: false` turns it off for a repo. A revert is never held: undoing a bad critical
  // change must not wait. The owner is told once per commit (dashboard + push); the manager gets the item for information only.
  // owner 2026-12-05: with the manager gone, the AI approver chain reads this hold too (Opus, then Sonnet): the first reviewer that
  // passes the diff of this exact commit opens the gate and the lane merges it; only when every reviewer refuses does it come to the
  // owner. The owner's tap still opens it, and a manager --approved-by still does not.
  async function criticalAsk(r, c) {
    if (c.criticalGate === false || r.revertOf) return null;
    const lf = await G(r, c, ['show', `${c.remote}/${c.target}:${CRITICAL_PATHS_FILE}`]);
    if (lf.ok === false || (lf.code ?? 0) !== 0 || !String(lf.out || '').trim()) return null;
    const nm = await G(r, c, ['diff', '--name-only', `${c.remote}/${c.target}...${r.branchSha}`]);
    const { touched } = criticalTouched({ files: String(nm.out || '').split('\n').filter(Boolean), list: parseCriticalPaths(lf.out) });
    if (!touched.length || (r.ownerApproval && r.ownerApproval.sha === r.branchSha)) return null;
    if (aiPassAt(r)) return null;   // a reviewer passed this exact commit: the gate is open (owner 2026-12-05)
    const stat = await diffStat(r, c);
    const sha12 = String(r.branchSha).slice(0, 12);
    const reason = `needs owner approval: touches critical paths (stream, thumbnails, archive or script runs; ${CRITICAL_PATHS_FILE}): ${touched.join(', ')}`;
    const key = `lane:critical-paths:${r.id}:${sha12}`;
    const byAi = aiOn();   // the chain decides a critical path, cloud branch included, whether or not a manager is up (the manager cannot approve it). The owner is told only when every reviewer refuses or the chain is off.
    if (!byAi && r.criticalTold !== r.branchSha) {
      r.criticalTold = r.branchSha;
      try { ownerItem?.({ key, title: `${r.repo}: ${r.branch} changes critical files: your approval is needed`, priority: 'high', url: '/?integration=1', session: r.session || undefined,
        body: `${reason}\n${stat}\nRead: git diff ${c.target}...${sha12}\nApprove on the dashboard (Integration), for commit ${sha12} only.` }); } catch (e) { log('owner item failed', e?.message); }
    }
    return { reason, tail: stat, extra: { outcome: 'needs_approval', criticalPaths: touched, reasons: [reason], ...(byAi ? { aiApprover: true } : {}) },
      item: { kind: 'merge', id: r.id, sha: r.branchSha, repo: r.repo, branch: r.branch, session: r.session, paths: touched, diffStat: stat, ownerOnly: !byAi,
        text: byAi ? `${reason}\n${stat}\nRead: git diff ${c.target}...${sha12}\nAn AI reviewer reads this commit's diff (Opus first; Sonnet only if Opus cannot run): a pass queues it again, approved for this commit only; a refusal comes to you on the dashboard (Integration).`
          : `${reason}\n${stat}\nRead: git diff ${c.target}...${sha12}\nOnly the owner approves a critical-path change: Approve on the dashboard (Integration), for commit ${sha12} only. --approved-by manager does not cover it; do not request it again.` } };
  }
  // Duplicate task numbers (owner 2026-12-03): a branch that adds docs/tasks/TASK-<n>-*.md next to another file with that n is returned.
  async function duplicateTaskNumberReason(r, c) {
    const add = await G(r, c, ['diff', '--name-only', '--diff-filter=A', `${c.remote}/${c.target}...${r.branchSha}`, '--', `${TASK_DIR}/`]);
    const added = String(add.out || '').split('\n').filter(Boolean);
    if (!added.length) return null;
    const ls = await G(r, c, ['ls-tree', '-r', '--name-only', `${c.remote}/${c.target}`, `${TASK_DIR}/`]);
    const dups = duplicateTaskNumbers({ added, targetFiles: String(ls.out || '').split('\n').filter(Boolean) });
    return dups.length ? { reason: duplicateReason(dups), dups } : null;
  }
  async function infraAsk(r, c, paths, reasons) {
    const stat = await diffStat(r, c);
    const what = paths.every((p) => sensitivePath(p) === 'deploy') ? 'CI/deploy/infra paths' : 'CI/deploy/infra, lane-control or guard/auth paths';   // every APPROVABLE kind
    const reason = `needs manager approval: touches ${what}: ${paths.join(', ')}`;
    return { reason, tail: stat, extra: { outcome: 'needs_approval', infraPaths: paths, reasons, ...(aiOn() ? { aiApprover: true } : {}) },
      item: { kind: 'merge', id: r.id, sha: r.branchSha, repo: r.repo, branch: r.branch, session: r.session, paths, diffStat: stat, text: `${reason}\n${stat}\nApprove (covers commit ${String(r.branchSha).slice(0, 12)}): integrate request ${r.branch} --repo ${r.repo} --approved-by manager --sha ${String(r.branchSha).slice(0, 12)}${deployFlag(r)}` } };
  }
  // suggestion 2: held for the owner's approval on the dashboard (Integration), bound to this commit. Not a manager approval:
  // the ask goes to the manager only so it knows the request waits on the owner.
  async function destructiveAsk(r, c, reasons) {
    const stat = await diffStat(r, c);
    const files = [...new Set(reasons.map((x) => x.replace(/^.* in /, '')))];
    const reason = `needs owner approval: ${reasons.join('; ')}`;
    return { reason, tail: stat, extra: { outcome: 'needs_approval', destructiveMigrations: files, reasons },
      item: { kind: 'merge', id: r.id, sha: r.branchSha, repo: r.repo, branch: r.branch, session: r.session, paths: files, diffStat: stat, ownerOnly: true,
        text: `${reason}\n${stat}\nRead: git diff ${c.target}...${String(r.branchSha).slice(0, 12)}\nOnly the owner approves a destructive migration: Approve on the dashboard (Integration), for commit ${String(r.branchSha).slice(0, 12)} only. --approved-by manager does not cover it; do not request it again.` } };
  }
  const askReturn = (a) => { if (a.item) askItem(a.item); return new Ret(a.reason, a.tail, a.extra); };
  // Is a cheap conflict resolver available for this request? (owner 2026-12-04) An injected chain (a test) counts; a test run without
  // one has no chain (a test never calls a model), so a conflict goes back to the session exactly as before. A cloud branch keeps the
  // manager's read, so it never reaches the resolver.
  const resolverOn = (r) => {
    if (isCloudRequest(r)) return false;
    if (conflictSteps) { try { return (conflictSteps() || []).length > 0; } catch { return false; } }
    return !inTest();
  };
  // The merge floor, with the approvable kinds (CI/deploy/infra, lane-control, guard/auth) cleared for an agent's own request
  // (owner 2026-12-04: "agent dont require manager to integrate"): the agent merges, or the conflict goes to the cheap resolver, or
  // the request comes back to the agent that asked for it. Owner floors (secrets, migrations, destructive migrations, sudoers,
  // systemd units, and the fingerprint floor) are read by the AI chain when it is on (owner 2026-12-05): a pass merges them, and
  // the owner is told once, as information, that a floor item was approved by AI. No pass (refusal, cut, over budget, or no
  // reviewer after the retries) escalates with the same owner item as a chain refusal. With the chain off they stay as they were.
  // Secret values are redacted before a model sees the diff. A cloud branch is cleared for approvable paths when the chain is on.
  // With the chain off, a cloud branch that touches those paths still waits for a manager.
  // `resolveConflicts`: the lane resolves a conflict itself (conventions, union, list files, then the cheap model), so a conflict is
  // not a floor reason: the merge is tried and the request comes back to its session only if the resolution fails.
  // A request that already came back for approval keeps its hold (owner 2026-12-04: the hold a request already has is never dropped
  // by the manager-free path). It is the request's own outcome (it was returned for approval) or a sibling of the same branch that is
  // still waiting: the session asked again with a new commit, and an approval is bound to the commit that was returned.
  const heldForApproval = (r) => (r?.outcome === 'needs_approval' && !!r?.branchSha) || !!heldReturn(r);
  const floorOf = (r, c) => mergeEval({ cwd: c.clone, branch: r.branch, branchSha: r.branchSha, target: c.target, remote: c.remote, conventionFiles: resolvable(c), listMerges: async (files, targetSha, branchSha) => [...(await listMerge(r, c, files, targetSha, branchSha)).keys()], repo: r.repo, session: r.session, approveInfra: !!r.approvedBy || (!heldForApproval(r) && (!isCloudRequest(r) || aiOn())), migrationApplied: !!r.migrationApplied, optOut: optOutList(), resolveConflicts: resolverOn(r) });
  const recordReview = (r, e) => { r.review = { pass: e?.verdict === 'merge', source: e?.decision?.source || 'floor', confidence: Number.isFinite(e?.decision?.confidence) ? e.decision.confidence : null, at: iso() }; };
  // Owner-floor reasons the chain may clear (owner 2026-12-05). Anything else in the reason list (a conflict, red tests, a binary)
  // keeps the request out of this path. -> category id | null
  const floorCategoryOf = (reason) => DESTRUCTIVE_MIGRATION_REASON.test(reason) ? 'destructive-migration'
    : /^touches a migration: /.test(reason) ? 'migration'
    : /^touches a secret\/credential path: /.test(reason) || /^touches secret-looking content: /.test(reason) ? 'secret'
    : /^touches sudoers: /.test(reason) ? 'sudoers'
    : /^touches a systemd unit: /.test(reason) ? 'systemd'
    : null;
  // -> [category] when every reason is an owner floor, else null
  const floorCategories = (reasons) => {
    const cats = [];
    for (const reason of reasons || []) {
      const cat = floorCategoryOf(reason);
      if (!cat) return null;
      if (!cats.includes(cat)) cats.push(cat);
    }
    return cats.length ? cats : null;
  };
  const floorPathOf = (reason) => (/ in (\S+)$/.exec(reason) || /: (\S+)$/.exec(reason) || [])[1] || null;
  const passedFloorSet = (r) => new Set(String(r.aiApproved?.floor || '').split(',').map((s) => s.trim()).filter(Boolean));
  // The chain reads one owner floor (or several on the same commit). A pass sets the AI approval and returns. No pass throws
  // the same escalation the floor used before: a destructive migration stays an owner-only hold; the others return and the
  // owner gets the chain's refusal item.
  async function aiFloor(r, c, { categories, reasons, paths, hold = null }) {
    const sha = r.branchSha;
    const floor = categories.join(', ');
    const reason = `owner floor (${floor}): ${reasons.join('; ')}`;
    const secretFiles = categories.includes('secret') ? paths : [];
    const already = r.aiReview?.sha === sha && r.aiReview.floor === floor;
    if (already && r.aiReview.pass && r.approvedSha === sha) return;
    const read = already && r.aiReview.pass === false && r.aiReview.cut === false ? null : await aiRead(r, c, sha, reason, { floor, secretFiles });
    const fail = async (why, extra = {}) => {
      const destructive = categories.includes('destructive-migration');
      if (!destructive && !hold) {
        try { ownerItem?.({ key: `lane:ai-review-failed:${r.id}:${sha.slice(0, 12)}`, title: `${r.repo}: ${r.branch} needs you: no AI reviewer passed an owner floor (${floor})`,
          body: `${reason}. Commit ${sha.slice(0, 12)}; nothing was merged. ${why}\nApprove it on the integration dashboard, or tell the session why not.`,
          priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
      }
      r.ownerEscalated = r.ownerEscalated || { at: iso(), mins: 0, sha };
      r.askedAt = r.askedAt || iso();
      persist(r);
      if (destructive) throw askReturn(await destructiveAsk(r, c, reasons));
      if (hold) { hold.reason = `${hold.reason}. ${why}`; throw askReturn(hold); }
      throw new Ret(`${reasons.join('; ')}. ${why}`, '', { reasons, ...extra });
    };
    if (!read) return fail(reasons.join('; '), categories.includes('destructive-migration') ? {} : {});
    if (read.onlyExcluded) {
      r.aiReview = { sha, pass: false, by: null, steps: [], at: iso(), floor, cut: false, cap: APPROVER_DIFF_MAX, onlyExcluded: true };
      r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
      return fail(onlyExcludedReason(read.excluded || []));
    }
    if (read.overBudget) {
      r.aiReview = { sha, pass: false, by: null, steps: [], at: iso(), floor, cut: true, cap: APPROVER_DIFF_MAX, size: read.size };
      r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
      return fail(overBudgetReason(read.size));
    }
    const { tried, passed } = read;
    if (!passed && noneRan(tried) && infraRetry(r, c, sha, tried, `Merge ${r.repo} ${r.branch}@${sha.slice(0, 12)} (${floor}) into ${c.target}?`)) {
      r.askedAt = iso(); persist(r);
      throw new Ret(`AI review: no reviewer could run (${tried.map((t) => `${t.name}: ${t.why}`).join('; ')}); the lane reads it again in ${Math.round(aiInfraRetryMs / 60e3)} min`, reviewLines(tried),
        { outcome: 'needs_approval', reasons: [reason], floor, aiRetry: { tries: r.aiInfra.tries, of: AI_INFRA_TRIES, mins: Math.round(aiInfraRetryMs / 60e3) } });
    }
    r.aiReview = { sha, pass: !!passed, by: passed ? passed.name : null, model: passed?.model || null, steps: tried, at: iso(), floor, cut: !!read.truncated, cap: APPROVER_DIFF_MAX };
    // a destructive migration and a fingerprint change stay the owner's at once
    const ask = passed || hold || categories.includes('destructive-migration') ? null : clarifyOf(r, sha, tried);
    jr({ decision_id: `lane-ai-approval-${r.id}-${sha.slice(0, 12)}`, kind: 'ai_approval', ts: iso(), question: `Merge ${r.repo} ${r.branch}@${sha.slice(0, 12)} into ${c.target}? Owner floor: ${floor}. (${reason.slice(0, 240)})`,
      chosen: passed ? 'approve' : ask ? 'clarify' : 'owner', floor, rationale: passed ? `${passed.name} passed the ${floor} floor` : `every reviewer failed the ${floor} floor: ${tried.map((t) => `${t.name}: ${t.why}`).join('; ') || 'no reviewer configured'}`,
      evidence: [`sha: ${sha}`, `floor: ${floor}`, `files: ${read.files.length}`, ...tried.map((t) => `${t.name}: ${t.pass ? 'pass' : t.why}`)],
      actor: { role: 'ai-approver', runtime: passed?.name || null, model: passed?.model || null }, confidence: null, rollback: 'integrate revert of the merge',
      approvedBy: passed ? `ai-review:${passed.name}` : undefined, sha, session: r.session, repo: r.repo, branch: r.branch, target: c.target, request: r.id });
    if (passed) {
      const prev = passedFloorSet(r);
      categories.forEach((cat) => prev.add(cat));
      r.approvedBy = `ai-review:${passed.name}`; r.approvedAt = iso(); r.approvedSha = sha;
      r.aiApproved = { by: r.approvedBy, model: passed.model || null, sha, of: r.id, own: true, floor: [...prev].join(', '), paths, steps: tried, told: false };
      persist(r);
      return;
    }
    if (ask) throw new Ret(clarifyReason(ask), reviewLines(tried), { outcome: 'ai_clarify', aiClarify: ask, reasons: [reason], floor, aiRefused: refusedList(tried) });
    r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
    return fail(`no AI reviewer passed it: ${tried.map((t) => `${t.name}: ${t.why}`).join('; ') || 'no reviewer configured'}`);
  }

  // The merge floor against the current remote target. Re-run whenever the target moved (a re-merge), not only once.
  async function evaluate(r, c) {
    // A cloud branch is not an approval by itself (owner 2026-12-05). Its install and tests still run sandboxed. It is held
    // only for a sensitive path, a critical path, or an owner's floor (destructive migration, fingerprint, secrets, other
    // migrations, sudoers, systemd units), the same as any other request.
    const ev = await step(r, 'evaluate', async () => {
      const e = await floorOf(r, c);
      const reasons = Array.isArray(e?.reasons) ? e.reasons : [];
      // suggestion 2: destructive migrations alone are held for the owner; the owner's tap on this exact commit lets them merge.
      // A manager --approved-by does not (it is no owner approval), and any other reason beside them still returns the request.
      const destructive = reasons.filter((x) => DESTRUCTIVE_MIGRATION_REASON.test(x));
      const onlyDestructive = destructive.length > 0 && destructive.length === reasons.length;
      const ownerOk = onlyDestructive && !!r.ownerApproval && r.ownerApproval.sha === r.branchSha;
      const categories = floorCategories(reasons);
      const passed = passedFloorSet(r);
      const floorCleared = !!categories && ((r.ownerApproval && r.ownerApproval.sha === r.branchSha) || (aiPassAt(r) && categories.every((cat) => passed.has(cat))));
      const ok = e?.verdict === 'merge' || ownerOk || floorCleared;
      // The evaluation is the lane's review: recorded as evidence (source: floor, or jev/reasoning when mergeEval reports its decision).
      recordReview(r, ownerOk ? { ...e, verdict: 'merge' } : e);
      // owner 2026-12-04: an agent's request that touches an approvable path (CI/deploy/infra, lane-control, guard/auth) merges without a
      // manager. It is written down here (the journal, the request record) and the owner is told once, as information: nothing waits on it.
      const touched = (e?.facts?.sensitive || []).filter((s) => APPROVABLE.has(s.why));
      if (!r.approvedBy && !heldForApproval(r) && touched.length && (!isCloudRequest(r) || aiOn())) {
        r.selfApproved = { at: iso(), paths: touched.map((s) => s.file), kinds: [...new Set(touched.map((s) => s.why))] };
        persist(r);
      } else if (!r.approvedBy && r.selfApproved) { delete r.selfApproved; persist(r); }   // an earlier read of another tip: no gate, no note
      journalVerdict(r, c, e, reasons);
      if (e?.verdict === 'merge') journalMigration(r, c, e);
      if (ownerOk) journalDestructive(r, c, e, destructive);
      // suggestion 3: the migration files this merge brings, which the lane never applies (reported after the push)
      if (ok) { const m = e?.migration; const files = (m?.files || []).filter((f) => !(m.removed || []).includes(f)); if (files.length) r.unappliedMigrations = files; else delete r.unappliedMigrations; }
      return { ok, tail: reasons.join('\n'), info: { reasons, categories, paths: (categories || []).length ? [...new Set(reasons.map(floorPathOf).filter(Boolean))] : [], infra: e?.infra?.only ? e.infra.files : null, destructive: !ok && onlyDestructive ? destructive : null } };
    });
    let open = ev.ok;
    if (!open && aiOn() && ev.info.categories) {
      await aiFloor(r, c, { categories: ev.info.categories, reasons: ev.info.reasons, paths: ev.info.paths || [] });
      open = true;   // a refusal throws; a pass cleared the floor for this commit
    }
    const crit = open ? await criticalAsk(r, c) : null;   // before the AI read of an infra path: no model is paid for a commit only the owner opens
    if (crit) throw askReturn(crit);
    if (open) await aiGate(r, c);
    const fp = await fingerprintAsk(r, c);
    const fpPassed = aiPassAt(r) && passedFloorSet(r).has('fingerprint');
    if (fp && !fpPassed && aiOn()) await aiFloor(r, c, { categories: ['fingerprint'], reasons: fp.extra?.reasons || [fp.reason], paths: fp.extra?.fingerprintPaths || [], hold: fp });
    else if (fp && !fpPassed) throw askReturn(fp);
    const dupNum = await duplicateTaskNumberReason(r, c);
    if (dupNum) throw new Ret(dupNum.reason, '', { reasons: [dupNum.reason], duplicateTaskNumbers: dupNum.dups.map((d) => d.number) });
    if (!open && ev.info.destructive) throw askReturn(await destructiveAsk(r, c, ev.info.destructive));
    if (!open && ev.info.infra) throw askReturn(await infraAsk(r, c, ev.info.infra, ev.info.reasons));
    if (!open) throw new Ret(`merge evaluation: ${ev.info.reasons.join('; ') || 'not mergeable'}`, ev.tail, { reasons: ev.info.reasons });
  }

  // AI review before an agent's own merge (owner 2026-12-04: "every agent change to an approvable path is read by the AI approver
  // chain before it merges"). An agent's own request that touches CI/deploy/infra, lane-control or guard/auth paths (r.selfApproved,
  // set by evaluate) is read by the chain on this exact commit before the merge. The first pass merges it, approved by
  // `ai-review:<step>` and bound to the commit read (journal kind ai_approval; the owner is told once when it lands). Every step
  // refusing or silent: the request comes back held for an approval (nothing merged) and the owner gets an item with each reviewer's
  // reason. One read per commit: a re-evaluation after the target moved keeps the pass. Mode off or no chain (a test that injects
  // none): the agent merges it itself, as before. A cloud branch that touches these paths is read here too when the chain is on
  // (owner 2026-12-05). The owner's floor never gets here (it is not selfApproved).
  async function aiGate(r, c) {
    if (!r.selfApproved || !aiOn()) return;
    const sha = r.branchSha;
    if (r.aiApproved?.sha === sha && r.approvedSha === sha) return;   // read and passed at this commit
    const paths = r.selfApproved.paths || [];
    const reason = `an agent's own request touches ${(r.selfApproved.kinds || []).join(', ')} paths: ${paths.join(', ')}; no manager reads it before the merge`;
    const read = await step(r, 'ai-review', async () => {
      const x = await aiRead(r, c, sha, reason);
      if (!x) return { ok: false, tail: 'the diff could not be read' };
      return { ok: !!x.passed, tail: x.onlyExcluded ? onlyExcludedReason(x.excluded || []) : x.overBudget ? overBudgetReason(x.size) : reviewLines(x.tried), info: { by: x.passed?.name || null, model: x.passed?.model || null, sha }, x };
    });
    if (stopped) throw new Ret('lane stopped');
    if (!read.x) throw new Ret('AI review: the diff could not be read; request it again', read.tail);
    const { files, tried, passed } = read.x;
    // Nothing a reviewer can read. Fail closed, and do not call it a cut: a larger budget would still have nothing to read.
    if (read.x.onlyExcluded) {
      const why = onlyExcludedReason(read.x.excluded || []);
      r.aiReview = { sha, pass: false, by: null, model: null, steps: [], at: iso(), gate: true, cut: false, cap: APPROVER_DIFF_MAX, onlyExcluded: true };
      r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
      r.ownerEscalated = r.ownerEscalated || { at: iso(), mins: 0, sha };
      r.askedAt = iso();
      persist(r);
      try { ownerItem?.({ key: `lane:ai-review-failed:${r.id}:${sha.slice(0, 12)}`, title: `${r.repo}: ${r.branch} needs you: the change is only generated or binary files`,
        body: `${reason}. Commit ${sha.slice(0, 12)}; nothing was merged. ${why}. Approve it on the integration dashboard after reading those files, or change the source.`,
        priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
      throw new Ret(why, '', { outcome: 'needs_approval', infraPaths: paths, reasons: [reason], aiOnlyExcluded: (read.x.excluded || []).map((e) => e.path) });
    }
    // The diff does not fit any reviewer's budget: asking the chain would fail closed four times on a cut diff. Come back with
    // the one action that restores a full read (split the branch); the owner may still approve it on the dashboard.
    if (read.x.overBudget) {
      const why = overBudgetReason(read.x.size);
      r.aiReview = { sha, pass: false, by: null, model: null, steps: [], at: iso(), gate: true, cut: true, cap: APPROVER_DIFF_MAX, size: read.x.size };
      r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
      r.ownerEscalated = r.ownerEscalated || { at: iso(), mins: 0, sha };
      r.askedAt = iso();
      persist(r);
      try { ownerItem?.({ key: `lane:ai-review-failed:${r.id}:${sha.slice(0, 12)}`, title: `${r.repo}: ${r.branch} needs you: the diff is over the reviewer budget, split the branch`,
        body: `${reason}. Commit ${sha.slice(0, 12)}; nothing was merged. ${why}. Split the branch into smaller requests, or approve it on the integration dashboard.`,
        priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
      throw new Ret(why, '', { outcome: 'needs_approval', infraPaths: paths, reasons: [reason], aiOverBudget: { size: read.x.size, cap: APPROVER_DIFF_MAX } });
    }
    if (!passed && noneRan(tried) && infraRetry(r, c, sha, tried, `Merge the agent's own ${r.repo} ${r.branch}@${sha.slice(0, 12)} into ${c.target}?`)) {
      r.askedAt = iso(); persist(r);
      throw new Ret(`AI review: no reviewer could run (${tried.map((t) => `${t.name}: ${t.why}`).join('; ')}); the lane reads it again in ${Math.round(aiInfraRetryMs / 60e3)} min`, reviewLines(tried),
        { outcome: 'needs_approval', infraPaths: paths, reasons: [reason], aiRetry: { tries: r.aiInfra.tries, of: AI_INFRA_TRIES, mins: Math.round(aiInfraRetryMs / 60e3) } });
    }
    // cut and cap travel with the verdict (owner 2026-12-05): a verdict on a cut diff is void and the commit is read again once the
    // budget has grown. A verdict on a whole diff says so here, so the same commit is not read twice.
    r.aiReview = { sha, pass: !!passed, by: passed ? passed.name : null, model: passed?.model || null, steps: tried, at: iso(), gate: true, cut: !!read.x.truncated, cap: APPROVER_DIFF_MAX };
    const ask = passed ? null : clarifyOf(r, sha, tried);
    jr({ decision_id: `lane-ai-approval-${r.id}-${sha.slice(0, 12)}`, kind: 'ai_approval', ts: iso(), question: `Merge the agent's own ${r.repo} ${r.branch}@${sha.slice(0, 12)} into ${c.target}? (${reason.slice(0, 300)})`,
      chosen: passed ? 'approve' : ask ? 'clarify' : 'owner', rationale: passed ? `${passed.name} (${passed.model || 'default model'}) passed it${tried.length > 1 ? ` after ${tried.slice(0, -1).map((t) => `${t.name}: ${t.why}`).join('; ')}` : ''}` : `every reviewer failed: ${tried.map((t) => `${t.name}: ${t.why}`).join('; ') || 'no reviewer configured'}`,
      evidence: [`sha: ${sha}`, `files: ${files.length}`, ...tried.map((t) => `${t.name}${t.model ? ` (${t.model})` : ''}: ${t.pass ? 'pass' : t.why}${t.summary ? ` (${t.summary})` : ''}`)],
      actor: { role: 'ai-approver', runtime: passed?.name || null, model: passed?.model || null }, confidence: null, rollback: 'integrate revert of the merge',
      approvedBy: passed ? `ai-review:${passed.name}` : undefined, sha, model: passed?.model || null, session: r.session, repo: r.repo, branch: r.branch, target: c.target, request: r.id });
    if (passed) {
      r.approvedBy = `ai-review:${passed.name}`; r.approvedAt = iso(); r.approvedSha = sha;
      r.aiApproved = { by: r.approvedBy, model: passed.model || null, sha, of: r.id, own: true, paths, steps: tried, told: false };
      delete r.selfApproved;   // one note to the owner: the AI one (tellAiApproved), not the self-approved one
      persist(r);
      return;
    }
    if (ask) throw new Ret(clarifyReason(ask), reviewLines(tried), { outcome: 'ai_clarify', aiClarify: ask, infraPaths: paths, reasons: [reason], aiRefused: refusedList(tried) });
    r.realert = { ...(r.realert || { n: 0 }), stop: 'ai review failed: owner', at: iso() };
    r.ownerEscalated = r.ownerEscalated || { at: iso(), mins: 0, sha };
    r.askedAt = iso();
    persist(r);
    const infra = noneRan(tried);
    try { ownerItem?.({ key: `lane:ai-review-failed:${r.id}:${sha.slice(0, 12)}`, title: infra ? infraTitle(r) : `${r.repo}: ${r.branch} needs you: no AI reviewer passed the agent's change`,
      body: `${reason}. Commit ${sha.slice(0, 12)}; nothing was merged.${infra ? infraBody(r) : ''} Reviewers:\n${reviewLines(tried)}\nRead the diff and approve it on the integration dashboard, or tell the session why not.`,
      priority: 'high', url: '/?integration=1', session: r.session || undefined }); } catch (e) { log('owner item failed', e?.message); }
    throw new Ret(`no AI reviewer passed it: ${tried.map((t) => `${t.name}: ${t.why}`).join('; ') || 'no reviewer configured'}`, reviewLines(tried),
      { outcome: 'needs_approval', infraPaths: paths, reasons: [reason], aiRefused: refusedList(tried) });
  }

  // The lane's merge of branchSha onto the target checked out in wt (convention, union and regenerate files resolved).
  // -> the merge step's { ok, tail, info }. Shared by the real merge and the test run while queued (same rules, same tree).
  // `resolve: false` (a prediction): no cheap model is called, a conflict is just a conflict there.
  async function mergeOnto(r, c, wt, branchSha, targetSha, msg, { resolve = true } = {}) {
    const x = await gitAs(c, ['merge', '--no-ff', '--no-edit', '-m', msg, branchSha], { cwd: wt, timeoutMs: 120_000 });
    if (x.code === 0) {
      const d = await dedupeLists(r, c, wt, { branchSha, targetSha });
      if (!d.ok) return { ok: false, tail: d.tail, info: { error: true } };
      const e = await enforceConventions(r, c, wt, { branchSha, targetSha, msg });
      if (!e.ok) return { ok: false, tail: e.tail, info: { error: true, convention: e.files } };
      const g = await refreshGenerated(c, wt, { targetSha });
      return { ok: true, info: { conflicts: [], fixed: e.files, resolved: e.files.length ? c.conventionResolver : null, regenerated: g.files } };
    }
    const u = await git(['diff', '--name-only', '--diff-filter=U', '-z'], { cwd: wt });
    const files = u.out.split('\0').filter(Boolean);
    if (!files.length) { await git(['merge', '--abort'], { cwd: wt }); return { ok: false, tail: x.err || x.out, info: { error: true } }; }
    // Shared files the repo configures resolve here; a conflict in anything else still returns the request.
    const conv = files.filter((f) => isConvention(f, c.conventions));
    const groups = classify(c, files.filter((f) => !conv.includes(f)));
    const lists = groups.other.length ? await listMerge(r, c, groups.other, targetSha, branchSha) : new Map();
    if (groups.other.every((f) => lists.has(f))) {
      for (const [f, text] of lists) {
        fs.writeFileSync(path.join(wt, f), text);
        if ((await git(['add', '--', f], { cwd: wt })).code !== 0) { await git(['merge', '--abort'], { cwd: wt }); return { ok: false, tail: `could not stage ${f}`, info: { error: true } }; }
      }
      let fine = conv.length ? await resolveConventions(r, c, wt, conv) : true;
      let un = { ok: true };
      if (fine && groups.union.length) { un = await resolveUnion(wt, groups.union); fine = un.ok; }
      const reg = fine && groups.regenerate.length ? await resolveRegenerate(c, wt, groups.regenerate) : { ok: true };
      fine = fine && reg.ok;
      const labels = [conv.length && `${conv.join(', ')} (${c.conventionResolver})`, groups.union.length && `${groups.union.join(', ')} (union)`,
        groups.regenerate.length && `${groups.regenerate.flatMap((g) => g.files).join(', ')} (regenerate)`,
        lists.size && `${[...lists.keys()].join(', ')} (union list)`].filter(Boolean);
      if (fine && (await gitAs(c, ['commit', '--no-edit', '-m', `${msg}; resolved ${labels.join(', ')}`], { cwd: wt })).code === 0) {
        const d = await dedupeLists(r, c, wt, { branchSha, targetSha });
        if (!d.ok) return { ok: false, tail: d.tail, info: { error: true } };
        const e = await enforceConventions(r, c, wt, { branchSha, targetSha, msg });   // a second convention file may have merged cleanly
        if (!e.ok) return { ok: false, tail: e.tail, info: { error: true, convention: e.files } };
        const g = await refreshGenerated(c, wt, { targetSha });
        return { ok: true, info: { conflicts: files, resolved: labels.join(', '), fixed: e.files, regenerated: g.files } };
      }
      if (!un.ok && un.tail) { await git(['merge', '--abort'], { cwd: wt }); return { ok: false, tail: un.tail, info: { releaseNote: un.tail, conflicts: groups.union } }; }
      if (!reg.ok) return { ok: false, tail: reg.tail, info: { error: true, regenerate: groups.regenerate.flatMap((g) => g.files) } };
    }
    // owner 2026-12-04: a conflict a cheap model can resolve does not cost a session round trip (a full session ping-pong costs ~150k
    // cached tokens). Only the conflicting regions go into the prompt, and the answer is verified by script before it is staged.
    // A failure is today's behaviour: the request returns to the session that asked for it.
    if (resolve !== false && resolverOn(r)) {
      // The lane resolves what it owns first (convention, union, regenerate, list files): the model only ever sees what is left.
      const own = new Set();
      const abort = async (info, tail) => { await git(['merge', '--abort'], { cwd: wt }); return { ok: false, tail: tail || files.join('\n'), info: { conflicts: files, ...info } }; };
      // the files still in conflict: the lane's own resolutions above may already have staged some of them, and a file that is
      // staged has no conflict stages left (so resolving it again would fail on a missing stage).
      const unmerged = async () => { const u = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: wt }); return String(u.out || '').split('\n').map((s) => s.trim()).filter(Boolean); };
      let left = await unmerged();
      const convLeft = conv.filter((f) => left.includes(f));
      if (convLeft.length) {
        if (!(await resolveConventions(r, c, wt, convLeft))) return abort({ conflicts: convLeft }, 'could not resolve a convention file');
        convLeft.forEach((f) => own.add(f));
        left = left.filter((f) => !own.has(f));
      }
      const unionLeft = groups.union.filter((f) => left.includes(f));
      if (unionLeft.length) {
        const un = await resolveUnion(wt, unionLeft);
        if (!un.ok) return abort({ releaseNote: un.tail, conflicts: unionLeft }, un.tail);
        unionLeft.forEach((f) => own.add(f));
        left = left.filter((f) => !own.has(f));
      }
      const regGroups = groups.regenerate.filter((g) => g.files.some((f) => left.includes(f)));
      if (regGroups.length) {
        const reg = await resolveRegenerate(c, wt, regGroups);
        if (!reg.ok) return abort({ error: true, regenerate: regGroups.flatMap((g) => g.files) }, reg.tail);
        regGroups.flatMap((g) => g.files).forEach((f) => own.add(f));
        left = left.filter((f) => !own.has(f));
      }
      for (const [f, text] of lists) {
        if (!left.includes(f)) continue;
        fs.writeFileSync(path.join(wt, f), text);
        if ((await git(['add', '--', f], { cwd: wt })).code !== 0) return abort({ error: true }, `could not stage ${f}`);
        own.add(f);
      }
      left = left.filter((f) => !own.has(f));
      const ownLabels = [own.size && `${[...own].join(', ')} (resolved by the lane)`].filter(Boolean);
      const solved = await cheapResolve(r, c, wt, left, branchSha);
      if (solved.ok) {
        const note = `${msg}; conflict resolved by the cheap resolver (${solved.model})${ownLabels.length ? `; ${ownLabels.join(', ')}` : ''}`;
        const cm = await gitAs(c, ['commit', '--no-edit', '-m', note], { cwd: wt });
        if (cm.code === 0) {
          const d = await dedupeLists(r, c, wt, { branchSha, targetSha });
          if (!d.ok) { await git(['merge', '--abort'], { cwd: wt }); return { ok: false, tail: d.tail, info: { error: true } }; }
          const e = await enforceConventions(r, c, wt, { branchSha, targetSha, msg });   // a convention file may have merged cleanly
          if (!e.ok) { await git(['merge', '--abort'], { cwd: wt }); return { ok: false, tail: e.tail, info: { error: true, convention: e.files } }; }
          return { ok: true, info: { conflicts: files, resolved: `cheap resolver (${solved.model})`, fixed: e.files, model: solved.model } };
        }
        solved.why = `the merge commit failed (${cm.err || cm.out || cm.code})`;
      }
      if (solved.why) log('conflict resolver', solved.why);
      return abort({ resolver: solved.why || null });
    }
    await git(['merge', '--abort'], { cwd: wt });
    return { ok: false, tail: files.join('\n'), info: { conflicts: files } };
  }

  // The cheap resolution of the files a merge in progress left conflicted. -> { ok, model } | { ok: false, why }
  async function cheapResolve(r, c, wt, files, branchSha) {
    if (!files.length) return { ok: false, why: 'no file to resolve' };
    const steps = conflictSteps ? conflictSteps() : cheapSteps();
    if (!steps.length) return { ok: false, why: 'no cheap model is configured' };
    const subjects = [];
    const lg = await git(['log', '--format=%s', '-n', '2', branchSha], { cwd: wt });
    if (lg.code === 0) subjects.push(...String(lg.out || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 2));
    const list = [];
    for (const f of files.slice(0, MAX_CHEAP_FILES)) {
      try { list.push({ file: f, text: fs.readFileSync(path.join(wt, f), 'utf8') }); } catch { /* the file is gone: nothing to resolve */ }
    }
    if (!list.length) return { ok: false, why: 'the conflicted files could not be read' };
    const res = await resolveConflicts({ files: list, steps, subjects, cache: conflictCache });
    if (!res.ok) return res;
    for (const f of res.files) {
      fs.writeFileSync(path.join(wt, f.file), f.text);
      if ((await git(['add', '--', f.file], { cwd: wt })).code !== 0) return { ok: false, why: `could not stage ${f.file}` };
    }
    const left = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: wt });
    const still = String(left.out || '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (still.length) return { ok: false, why: `still conflicted: ${still.join(', ')}` };
    return { ok: true, model: res.model };
  }

  // ---- doc reads (manager 2026-11-29: a doc reader is a test that really opens the file at run time) ----------------------
  // -> box(cmd, { net }) for a cloud request's worktree, or a Ret when the sandbox does not start on this host (fail closed).
  let sandboxOk = null;
  async function sandboxFor(r, wt) {
    if (sandboxOk === null) sandboxOk = sandboxWorks(sandboxBin);
    if (!sandboxOk) throw new Ret(`cloud branch (${cloudLabel(r)}): the sandbox (${sandboxBin}) does not start on this host, so its code is not run`, '');
    const gc = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: wt });
    const home = path.join(dir, 'tmp', `${r.id}-home`), state = path.join(dir, 'tmp', r.id);
    const slots = process.env.TEST_SLOT_DIR || path.join(os.tmpdir(), 'mycodebox-test-slots');
    for (const d of [home, state, slots]) fs.mkdirSync(d, { recursive: true });
    const nodeDir = path.dirname(path.dirname(fs.realpathSync(process.execPath)));
    return (cmd, { net = false } = {}) => sandboxCmd(cmd, { bin: sandboxBin, cwd: wt, rw: [wt, state, home, slots], ro: gc.code === 0 ? [gc.out.trim()] : [], home, net, nodeDir, pySite: pythonUserSite() });
  }
  const readsFile = (id) => { if (!readsCmd()) return null; fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true }); return path.join(dir, 'tmp', `${id}.reads.json`); };
  const withReads = (cmd, wt, rec) => (rec ? `${readsCmd()} ${sq(wt)} ${sq(rec)} -- sh -c ${sq(cmd)}` : cmd);
  // -> { files, dirs } when the record is complete, else null; the record file is removed either way
  function takeReads(rec) {
    if (!rec) return null;
    try { const o = JSON.parse(fs.readFileSync(rec, 'utf8')); return o.complete === true && Array.isArray(o.files) && Array.isArray(o.dirs) ? { files: o.files, dirs: o.dirs } : null; }
    catch { return null; } finally { fs.rmSync(rec, { force: true }); }
  }
  // The files between the tested merge and this one, when every one is a doc the test neither opened nor (added or removed) found
  // by listing its directory; else null. Renames count as a removal and an addition.
  async function unreadDocs(r, c, wt, tested, sha) {
    const x = await git(['diff', '--no-renames', '--name-status', '-z', tested.sha, sha], { cwd: wt, timeoutMs: 60_000 });
    if (x.code !== 0) return null;
    const parts = x.out.split('\0').filter(Boolean);
    if (!parts.length || parts.length % 2) return null;
    const read = new Set(tested.reads.files), listed = new Set(tested.reads.dirs), out = [];
    for (let i = 0; i < parts.length; i += 2) {
      const st = parts[i], f = parts[i + 1];
      if (!f.endsWith('.md') || !isDocFile(f) || read.has(f)) return null;
      if (st === 'D') return null;   // a deleted (or renamed) doc: an exists / stat check or a link check is not an open (manager)
      if (st !== 'M' && listed.has(path.posix.dirname(f))) return null;
      out.push(f);
    }
    return out;
  }

  // The Ret that returns a request whose merge step failed (m: the merge step's { tail, info }).
  function mergeRet(r, m) {
    const files = m.info?.conflicts || [];
    if (m.info?.releaseNote) return new Ret(m.info.releaseNote, m.tail, { conflicts: files });
    if (m.info?.convention) return new Ret(`could not restore ${m.info.convention.join(', ')} to the target's version`, m.tail, { conflicts: m.info.convention });
    if (m.info?.regenerate) return new Ret(`could not regenerate ${m.info.regenerate.join(', ')}`, m.tail, { conflicts: m.info.regenerate });
    // owner 2026-12-04: the cheap resolver had its chance and could not settle it: the session is the one who fixes it.
    if (m.info?.resolver) return new Ret(`the conflict could not be resolved automatically (${m.info.resolver}): ${files.join(', ')}`, m.tail, { conflicts: files });
    if (m.info?.error) return new Ret(r.revertOf ? 'revert failed' : 'merge failed', m.tail);
    return new Ret(`merge conflict outside convention files: ${files.join(', ')}`, m.tail, { conflicts: files });
  }

  // Release step (owner suggestion 2026-12-18): each merge the lane deploys to the live service (self deploy, not docs-only)
  // gets the next package.json version, committed on top of the tested merge just before the push, so the number the web
  // shows (/api/health.version, read from package.json) changes with every release. Metadata only: nothing else changes.
  // -> { ok, sha, version? , skipped? } (sha unchanged when skipped or failed).
  async function bumpRelease(r, c, wt, fromSha, tipSha) {
    if (c.deploy?.kind !== 'self') return { ok: true, sha: tipSha, skipped: 'not a self deploy' };
    if (!tipSha || !fromSha || tipSha === fromSha) return { ok: true, sha: tipSha, skipped: 'nothing merged' };
    if (await docsOnlyRange(r, c, fromSha, tipSha, wt)) return { ok: true, sha: tipSha, skipped: 'docs-only' };
    let pkgText; try { pkgText = fs.readFileSync(path.join(wt, 'package.json'), 'utf8'); } catch { return { ok: true, sha: tipSha, skipped: 'no package.json' }; }
    let lockText = null; try { lockText = fs.readFileSync(path.join(wt, 'package-lock.json'), 'utf8'); } catch { /* no lockfile: package.json alone */ }
    const bumped = bumpManifests(pkgText, lockText);
    if (!bumped) return { ok: true, sha: tipSha, skipped: 'no x.y.z version in package.json' };
    const names = Object.keys(bumped.files);
    for (const name of names) fs.writeFileSync(path.join(wt, name), bumped.files[name]);
    const add = await git(['add', '--', ...names], { cwd: wt, timeoutMs: 60_000 });
    if (add.code !== 0) return { ok: false, sha: tipSha, tail: add.err || add.out };
    const cm = await gitAs(c, ['commit', '--no-edit', '-m', `release: web app ${bumped.version}`], { cwd: wt, timeoutMs: 60_000 });
    if (cm.code !== 0) return { ok: false, sha: tipSha, tail: cm.err || cm.out };
    const sha = await rev(r, c, 'HEAD', wt);
    if (!sha || sha === tipSha) return { ok: false, sha: tipSha, tail: 'the release commit did not land' };
    return { ok: true, sha, version: bumped.version };
  }

  // Merge the branch into the current remote target, test it, push it. Throws Ret to return the request.
  async function mergeAndPush(r, c, branchSha) {
    let tested = null;   // { sha, reads }: the last merge whose tests passed, and the docs they opened (doc-reads.py)
    for (let attempt = 0, full = 0; full < MAX_PUSH_TRIES && attempt < MAX_PUSH_TRIES + MAX_ABSORBED; attempt++) {
      r.attempt = attempt + 1;
      let absorbed = null;
      if (attempt > 0) { await fetch(r, c); if (!r.revertOf) await evaluate(r, c); }
      const targetSha = await rev(r, c, `${c.remote}/${c.target}`);
      if (!targetSha) throw new Ret(`target ${c.remote}/${c.target} not found`);
      r.targetBase = targetSha;
      if (r.revertOf && (await G(r, c, ['merge-base', '--is-ancestor', r.revertOf, targetSha])).code !== 0) throw new Ret(`the merge ${r.revertOf.slice(0, 12)} is not on ${c.remote}/${c.target}: nothing to revert`);
      if (!r.revertOf && (r.alreadyMerged || (await G(r, c, ['merge-base', '--is-ancestor', branchSha, targetSha])).code === 0)) { r.alreadyMerged = true; r.sha = targetSha; markPushed(r); return; }
      const wt = wtPath(r);
      await dropWorktree(r, c);
      try {
        await step(r, 'worktree', async () => {
          fs.mkdirSync(path.dirname(wt), { recursive: true });
          const x = await G(r, c, ['worktree', 'add', '--detach', wt, targetSha]);
          return { ok: x.code === 0, tail: x.err };
        });
        if (!fs.existsSync(wt)) throw new Ret('could not create a worktree', '');
        const msg = `Merge ${r.branch} into ${c.target} (integration ${r.id})`;
        const m = await step(r, 'merge', async () => {
          if (r.revertOf) {   // a lane revert (owner's one-tap undo): revert the merge commit on the current target, then test and push like a merge
            const y = await gitAs(c, ['revert', '-m', '1', '--no-edit', r.revertOf], { cwd: wt, timeoutMs: 120_000 });
            if (y.code !== 0) await git(['revert', '--abort'], { cwd: wt });
            return { ok: y.code === 0, tail: y.err || y.out, info: { error: true } };
          }
          return mergeOnto(r, c, wt, branchSha, targetSha, msg);
        });
        if (!m.ok) throw mergeRet(r, m);
        const sha = await rev(r, c, 'HEAD', wt);
        r.sha = sha; r.mergeSha = sha; delete r.release; persist(r);
        // The target moved under a passed test by docs only, none of which the test opened or listed: the same test on this tree
        // would read the same files, so it is not run again (manager 2026-11-29). Anything else, or no record, tests as before.
        if (c.test && tested) absorbed = await unreadDocs(r, c, wt, tested, sha);
        // a fresh worktree has no node_modules: install from the lockfile so the test command can be plain `npm test`
        const box = isCloudRequest(r) && c.test && !absorbed ? await sandboxFor(r, wt) : null;   // a cloud branch's code: sandboxed
        if (c.test && !absorbed && fs.existsSync(path.join(wt, 'package-lock.json'))) {
          const icmd = box ? CLOUD_INSTALL_CMD : INSTALL_CMD;
          const i = await step(r, 'install', async (setLive) => {
            const res = await run(box ? box(icmd, { net: true }) : icmd, { cwd: wt, timeoutMs: c.testTimeoutMin * 60_000, onData: setLive, env: { CI: '1' } });
            return { ok: res.code === 0 && !res.timedOut, tail: res.out, info: { code: res.code, timedOut: !!res.timedOut, ...(box ? { sandbox: true } : {}) } };
          });
          if (!i.ok) throw new Ret(i.info?.timedOut ? `${icmd} timed out` : `${icmd} failed (exit ${i.info?.code})`, r.steps.at(-1).tail);
        }
        if (c.test) {
          const pre = c.testWhileQueued && !r.revertOf && !box ? await queuedTest(r, c, wt, targetSha, branchSha) : null;
          const t = await step(r, 'test', async (setLive) => {
            if (absorbed) return { ok: true, tail: `the target moved by docs no test opens (${absorbed.slice(0, 5).join(', ')}${absorbed.length > 5 ? ', …' : ''}): the test that passed on ${tested.sha.slice(0, 12)} holds, not run again`, info: { code: 0, absorbed } };
            if (pre) { tested = pre.reads ? { sha, reads: pre.reads } : null; return { ok: true, tail: `the same tree passed its tests while queued (${pre.at}, ${Math.round(pre.ms / 1000)} s): not run again`, info: { code: 0, reused: pre.at } }; }
            const rec = box ? null : readsFile(r.id);   // no read record in the sandbox: its test is never reused
            const res = await loggedRun(r, `${r.id}.log`, box ? box(testCmd(c)) : withReads(testCmd(c), wt, rec), { cwd: wt, timeoutMs: c.testTimeoutMin * 60_000, onData: setLive,
              env: { GHOSTY_STATE_DIR: path.join(dir, 'tmp', r.id), CI: '1', V2_BASE_SHA: targetSha, TEST_LANE: '1', TEST_DURATIONS: '1' } });   // tests what the merge touches; full suite nightly (scripts/test-run.js)
            fs.rmSync(path.join(dir, 'tmp', r.id), { recursive: true, force: true }); if (box) fs.rmSync(path.join(dir, 'tmp', `${r.id}-home`), { recursive: true, force: true });
            const ok = res.code === 0 && !res.timedOut;
            const reads = takeReads(rec);
            tested = ok && reads ? { sha, reads } : null;
            // the merge's own release-note collision (a shipped section differs from its tag): not the branch's doing
            if (!ok && RN_SHIPPED.test(res.out)) return { ok: false, tail: res.out, bounded: true, info: { code: res.code, releaseNote: true, failing: [] } };
            const f = ok ? { tail: res.out, failing: [] } : testFailure(res.out);
            const slow = slowFilesOf(res.out);
            if (slow) { r.slowFiles = slow; persist(r); }
            return { ok, tail: f.tail, bounded: !ok, info: { code: res.code, timedOut: !!res.timedOut, failing: f.failing, slow } };
          });
          const failing = t.info?.failing || [];
          const names = failing.length ? `: ${failing.length} failing: ${failing.slice(0, 3).map((n) => n.slice(0, 80)).join('; ')}${failing.length > 3 ? '; …' : ''}` : '';
          if (!t.ok && t.info?.releaseNote) throw new Ret('release note conflict with main: merge origin/main and keep main\'s shipped sections', r.steps.at(-1).tail, { conflicts: ['docs/release_note/README.md'] });
          if (!t.ok && !t.info?.timedOut && !r.revertOf) { const mr = await mainRedRet(r, c, targetSha, failing, r.testLog, r.steps.at(-1).tail); if (mr) throw mr; }
          const slow = t.info?.slow || r.slowFiles || '';
          if (!t.ok) throw new Ret(`${t.info?.timedOut ? `tests timed out after ${c.testTimeoutMin} min` : `tests red (exit ${t.info?.code})${names}`}${slow ? ` · slowest test files: ${slow}` : ''}${r.testLog ? ` · full output: ${r.testLog}` : ''}`, r.steps.at(-1).tail, failing.length ? { failing } : {});
        }
        if (c.uiReview && !r.revertOf) await uiGate(r, c, wt, targetSha, sha);
        if (c.deploy?.kind === 'self') {
          // this repo restarts the service that runs the lane: a merge that does not even parse is never pushed
          const k = await step(r, 'precheck', async () => {
            const res = await run(`${sq(process.execPath)} --check server.js`, { cwd: wt, timeoutMs: 60_000 });
            return { ok: res.code === 0 && !res.timedOut, tail: res.out, info: { code: res.code } };
          });
          if (!k.ok) throw new Ret('node --check server.js failed on the merge', r.steps.at(-1).tail);
        }
        let tip = sha;
        if (c.deploy?.kind === 'self') {
          const rel = await step(r, 'release-version', async () => {
            const b = await bumpRelease(r, c, wt, targetSha, sha);
            return { ok: b.ok, tail: b.ok ? (b.version ? `web app ${b.version}` : `not bumped: ${b.skipped}`) : b.tail, info: b };
          });
          if (!rel.ok) throw new Ret('release version bump failed', r.steps.at(-1).tail);
          if (rel.info?.sha && rel.info.sha !== tip) { tip = rel.info.sha; r.sha = tip; r.release = { version: rel.info.version, sha: tip }; persist(r); }
        }
        const p = await step(r, 'push', async () => {
          // compare-and-swap: only if the remote target is still the commit the merge was built on (never clobber a rewind or a newer push)
          const x = await G(r, c, ['push', '--porcelain', `--force-with-lease=refs/heads/${c.target}:${targetSha}`, c.remote, `${tip}:refs/heads/${c.target}`], { timeoutMs: 120_000 });
          const f = await G(r, c, ['fetch', '--prune', c.remote]);
          if (f.code !== 0) {   // cannot read the result by fetching: ask the remote itself before deciding anything
            const t = await knownTip(r, c);
            if (t === tip) return { ok: true, info: { rejected: false } };
            return { ok: false, tail: x.err || x.out, info: { moved: t !== targetSha } };
          }
          if (await contains(r, c, tip)) return { ok: true, info: { rejected: false } };   // the remote is the truth, whatever push said
          const now = await rev(r, c, `${c.remote}/${c.target}`);
          return { ok: false, tail: x.err || x.out, info: { moved: now !== targetSha } };   // lease rejected / target changed: re-merge onto it
        });
        if (p.ok) { markPushed(r); persist(r); if (r.uiLate === 'pending') startLate(r, c); return; }
        if (!p.info.moved) throw new Ret('push failed', p.tail);
        log('target moved, re-merging', r.id);
      } finally { await dropWorktree(r, c); }
      if (!absorbed) full++;
      else tested = { ...tested, sha: r.mergeSha };   // the same reads hold for the tree that only gained unread docs
    }
    throw new Ret('target keeps moving: gave up after 3 attempts');
  }

  // ---- batch merge (TASK-276 G2) ------------------------------------------------------------------------------------------
  // Only the merge holds the repo's turn, so several ready requests (settled, no UI review owed) go in one tree: each is merged
  // with the lane's own rules, the repo test runs once on the combined tree and the result is pushed once. A red test bisects
  // (halves, retested) so only the faulty request is returned and the others land. Each request keeps its own record, steps and
  // final state; its mergeSha is its own merge commit in the chain (a revert of it works), its sha the pushed tip (CI and the deploy
  // read that one; the deploy tails run per request as before and the registry coalesces them). `batchMax: 1` = off. Anything odd
  // (conflict in a subset, timeout, install failure, a red tree whose halves are green) falls back to one request at a time.
  async function stepMany(rs, name, fn) {
    const ss = rs.map((r) => {
      const s = { name, startedAt: iso(), endedAt: null, ok: null, tail: '' };
      r.steps.push(s); r.step = name; live.set(r.id, { step: name, tail: '' }); r.updatedAt = iso(); persist(r);
      emit(r, { kind: 'step', state: r.state, step: name, final: false });
      return s;
    });
    const setLive = (chunk) => { for (const r of rs) { const l = live.get(r.id); if (l) l.tail = redact(l.tail + chunk).slice(-4000); } };
    try {
      const out = (await fn(setLive)) || {};
      for (const s of ss) { s.ok = out.ok !== false; s.tail = out.bounded ? redact(out.tail) : tailOf(out.tail ?? ''); if (out.info !== undefined) s.info = out.info; }
      return out;
    } catch (e) { for (const s of ss) { s.ok = false; s.tail = tailOf(e.message); } throw e; } finally { for (const s of ss) s.endedAt = iso(); for (const r of rs) persist(r); }
  }
  async function processBatch(group) {
    const c = repoCfg(group[0].repo);
    if (!c) { for (const r of group) transition(r, 'returned', { reason: `repo ${r.repo} is not configured` }); return; }
    const ids = group.map((x) => x.id);
    for (const r of group) { r.startedAt = iso(); r.steps = []; r.attempt = 0; r.batch = { ids, at: iso() }; transition(r, 'running', {}, {}); }
    const ready = [];
    for (const r of group) {
      if (stopped) return;
      try {
        const already = await prepareMerge(r, c);
        // the UI need was read for an older tip of the branch, or not at all: this one goes alone through the gate, as before
        const gated = c.uiReview && !r.revertOf && !(r.approvedBy && !r.ownerApproval) && !(r.uiNeed?.head === r.branchSha && r.uiNeed.visual === false);
        if (already || gated) { await mergeAndPush(r, c, r.branchSha); await afterMerge(r, c); }   // already in the target, or it needs the UI gate: nothing to batch
        else ready.push(r);
      } catch (e) { failRequest(r, e); }
    }
    if (ready.length) await landBatch(ready, c);
  }
  async function landBatch(members, c) {
    let todo = members.slice();
    const drop = (m) => { todo = todo.filter((x) => x !== m); };
    try {
      for (let attempt = 0; attempt < MAX_PUSH_TRIES && todo.length && !stopped; attempt++) {
        if (attempt > 0) await G(todo[0], c, ['fetch', '--prune', c.remote]);
        const out = await batchAttempt(todo, c, drop);
        if (out.retry) { attempt--; continue; }   // a conflicting request left: the rest build again
        if (out.pushed) {
          for (const m of out.pushed) { drop(m); await afterMerge(m, c).catch((e) => failRequest(m, e)); }
          return;
        }
        if (!out.moved) return;
        log('target moved, re-merging batch', todo.map((x) => x.id).join(','));
      }
      if (!stopped) for (const m of todo) failRequest(m, new Ret('target keeps moving: gave up after 3 attempts'));
    } catch (e) {
      if (!(e instanceof BatchFallback)) throw e;
      log('batch falls back to one at a time:', e.reason);
      for (const m of todo) {
        if (stopped) return;
        try { await mergeAndPush(m, c, m.branchSha); await afterMerge(m, c); } catch (x) { failRequest(m, x); }
      }
    }
  }
  // One build of the batch: merge, test, bisect on red, push. -> { pushed: [r] } | { moved: true } | { retry: true } | {}
  async function batchAttempt(todo, c, drop) {
    const lead = todo[0];
    const targetSha = await rev(lead, c, `${c.remote}/${c.target}`);
    if (!targetSha) throw new BatchFallback(`target ${c.remote}/${c.target} not found`);
    for (const m of todo) { m.attempt = (m.attempt || 0) + 1; m.targetBase = targetSha; }
    const key = (S) => S.map((x) => x.id).join(',');
    const cache = new Map();
    let n = 0;
    // build + test the merge of S on the target -> { ok, head, shas, preds, info } | { conflict: { m, res } } (only for the whole group)
    const build = async (S, whole) => {
      const tag = ++n;
      const wt = path.join(dir, 'wt', `${lead.id}-b${tag}`);
      const rm = async () => { await G(lead, c, ['worktree', 'remove', '--force', wt]); fs.rmSync(wt, { recursive: true, force: true }); await G(lead, c, ['worktree', 'prune']); };
      await rm();
      try {
        const w = await stepMany(S, 'worktree', async () => { fs.mkdirSync(path.dirname(wt), { recursive: true }); const x = await G(lead, c, ['worktree', 'add', '--detach', wt, targetSha]); return { ok: x.code === 0, tail: x.err }; });
        if (!w.ok || !fs.existsSync(wt)) throw new BatchFallback('could not create a worktree');
        const shas = new Map(), preds = new Map();
        for (const m of S) {
          const onto = await rev(lead, c, 'HEAD', wt);
          preds.set(m.id, onto);
          const res = await step(m, 'merge', () => mergeOnto(m, c, wt, m.branchSha, onto, `Merge ${m.branch} into ${c.target} (integration ${m.id})`));
          if (!res.ok) { if (whole) return { conflict: { m, res } }; throw new BatchFallback(`merge of ${m.branch} failed in a subset of the batch`); }
          shas.set(m.id, await rev(lead, c, 'HEAD', wt));
        }
        const out = { ok: true, head: shas.get(S.at(-1).id), shas, preds, info: {} };
        if (!c.test) return out;
        if (fs.existsSync(path.join(wt, 'package-lock.json'))) {
          const i = await stepMany(S, 'install', async (setLive) => {
            const res = await run(INSTALL_CMD, { cwd: wt, timeoutMs: c.testTimeoutMin * 60_000, onData: setLive, env: { CI: '1' } });
            return { ok: res.code === 0 && !res.timedOut, tail: res.out, info: { code: res.code, timedOut: !!res.timedOut } };
          });
          if (!i.ok) throw new BatchFallback(`${INSTALL_CMD} failed`);
        }
        const tmpd = path.join(dir, 'tmp', `${lead.id}-b${tag}`);
        const t = await stepMany(S, 'test', async (setLive) => {
          const full = createTestLog(path.join(dir, 'test-logs', `${lead.id}.batch${tag}.log`));
          const res = await run(testCmd(c), { cwd: wt, timeoutMs: c.testTimeoutMin * 60_000, onData: (x) => { full.write(x); setLive(x); },
            env: { GHOSTY_STATE_DIR: tmpd, CI: '1', V2_BASE_SHA: targetSha, TEST_LANE: '1' } });
          const file = full.end(res);
          fs.rmSync(tmpd, { recursive: true, force: true });
          const ok = res.code === 0 && !res.timedOut;
          if (!ok && RN_SHIPPED.test(res.out)) return { ok: false, tail: res.out, bounded: true, info: { code: res.code, releaseNote: true, failing: [] } };
          const f = ok ? { tail: res.out, failing: [] } : testFailure(res.out);
          return { ok, tail: f.tail, bounded: !ok, info: { code: res.code, timedOut: !!res.timedOut, failing: f.failing, log: file, batch: S.length } };
        });
        if (t.info?.log) for (const m of S) m.testLog = t.info.log;
        if (t.info?.releaseNote) throw new BatchFallback('release note collision: decided request by request');
        if (t.info?.timedOut) throw new BatchFallback('the batch test timed out');
        return { ...out, ok: t.ok, info: t.info };
      } finally { await rm().catch(() => {}); }
    };
    const check = async (S, whole = false) => { const k = key(S); if (!cache.has(k)) cache.set(k, await build(S, whole)); return cache.get(k); };
    const testRet = (m, r) => {
      const failing = r.info?.failing || [];
      const names = failing.length ? `: ${failing.length} failing: ${failing.slice(0, 3).map((x) => x.slice(0, 80)).join('; ')}${failing.length > 3 ? '; …' : ''}` : '';
      const tail = [...m.steps].reverse().find((s) => s.name === 'test')?.tail || '';
      return new Ret(`tests red (exit ${r.info?.code})${names}${m.testLog ? ` · full output: ${m.testLog}` : ''}`, tail, failing.length ? { failing } : {});
    };
    const first = await check(todo, true);
    if (first.conflict) { drop(first.conflict.m); failRequest(first.conflict.m, mergeRet(first.conflict.m, first.conflict.res)); return { retry: true }; }
    let good = todo;
    if (!first.ok) {
      const bad = [];
      const solve = async (S) => {   // S is red and has more than one request: test the halves
        const mid = S.length >> 1, out = [];
        for (const H of [S.slice(0, mid), S.slice(mid)]) {
          const r = await check(H);
          if (r.ok) out.push(...H);
          else if (H.length === 1) bad.push([H[0], r]);
          else out.push(...await solve(H));
        }
        return out;
      };
      let ok;
      if (todo.length === 1) { bad.push([todo[0], first]); ok = []; } else ok = await solve(todo);
      if (!bad.length) throw new BatchFallback('the combined tree is red but every half is green');
      good = todo.filter((x) => ok.includes(x));
      for (const [m, r] of bad) { drop(m); failRequest(m, (await mainRedRet(m, c, targetSha, r.info?.failing || [], r.info?.log, [...m.steps].reverse().find((s) => s.name === 'test')?.tail)) || testRet(m, r)); }
      if (!good.length) return {};
      if (!(await check(good)).ok) throw new BatchFallback('the green parts are red together');
    }
    const fin = cache.get(key(good));
    for (const m of good) { m.mergeSha = fin.shas.get(m.id); m.sha = fin.head; m.targetBase = fin.preds.get(m.id); persist(m); }
    const p = await stepMany(good, 'push', async () => {
      // compare-and-swap, as in mergeAndPush: only if the remote target is still the commit the batch was built on
      const x = await G(lead, c, ['push', '--porcelain', `--force-with-lease=refs/heads/${c.target}:${targetSha}`, c.remote, `${fin.head}:refs/heads/${c.target}`], { timeoutMs: 120_000 });
      const f = await G(lead, c, ['fetch', '--prune', c.remote]);
      if (f.code !== 0) {
        const tip = await knownTip(lead, c);
        if (tip === fin.head) return { ok: true, info: { rejected: false } };
        return { ok: false, tail: x.err || x.out, info: { moved: tip !== targetSha } };
      }
      if (await contains(lead, c, fin.head)) return { ok: true, info: { rejected: false } };
      const tip = await rev(lead, c, `${c.remote}/${c.target}`);
      return { ok: false, tail: x.err || x.out, info: { moved: tip !== targetSha } };
    });
    if (p.ok) { for (const m of good) { markPushed(m); persist(m); } return { pushed: good }; }
    if (!p.info.moved) { for (const m of good) { drop(m); failRequest(m, new Ret('push failed', p.tail)); } return {}; }
    for (const m of good) { delete m.mergeSha; m.sha = null; }
    return { moved: true };
  }

  // Graphical changes are reviewed on a preview of the merged tree before anything is pushed (ui-review-lane.js). Only a pass goes on:
  // a fail and a review that could not run both return the request. A manager's approval waives it, and says so on the request.
  const changedFiles = async (r, c, a, b, cwd) => {
    const x = await git(['diff', '--name-only', '-z', a, b], { cwd: cwd || c.clone, timeoutMs: 60_000 });
    return x.code === 0 ? x.out.split('\0').filter(Boolean) : null;
  };
  async function uiGate(r, c, wt, targetSha, sha) {
    const files = await changedFiles(r, c, targetSha, sha, wt);
    if (files && !touchesVisual(c.uiReview, files)) return;
    // The owner's dashboard approval answers the "needs approval" ask only: it waives no UI review.
    if (r.approvedBy && !r.ownerApproval) { r.uiReview = { verdict: 'waived', summary: `waived by ${r.approvedBy}` }; persist(r); return; }
    let u;
    // Five stages (owner 2026-11-29, `uiReviewInTurn: 'never'`): the verdict belongs to the branch commit and the turn never waits
    // for it. A verdict of this commit that is ready counts (a fail returns the request); none ready: the merge goes ahead and the
    // review runs after the push (lateReview); a late fail reopens the task with its developer.
    if (inTurnNever(c)) {
      const had = branchVerdict(r);
      await step(r, 'ui-review', async () => {
        if (had) { u = { ...had.u, reused: { branchSha: r.branchSha, at: had.at, from: had.from } }; return { ok: u.verdict !== 'fail', tail: `${u.summary} (verdict of ${r.branch} ${String(r.branchSha).slice(0, 12)}, reviewed ${had.from === 'queued' ? 'while queued' : 'earlier'} at ${had.at}: main moving does not review it again)`, info: { verdict: u.verdict, dir: u.dir, reused: true, branch: true } }; }
        u = { verdict: 'pending', summary: 'not ready at this turn: the merge goes ahead and the review runs after the push; a fail reopens the task' };
        return { ok: true, tail: u.summary, info: { verdict: 'pending' } };
      });
      r.uiReview = u;
      if (u.verdict === 'pending') r.uiLate = 'pending';
      persist(r);
      if (u.verdict === 'fail') throw new Ret(`UI review before the merge: ${u.summary}`, uiReviewLines(u), { outcome: 'ui_review' });
      return;
    }
    // TASK-276 G2, `uiReviewOffTurn`: the turn never reviews and never waits for a review. The verdict of exactly these visual files
    // (the queued review's tree against this merge) is ready and pass = go, fail = returned; not ready, or the target moved under
    // it: the request goes back to the queue with its position and a new review starts while it is queued. A request skipped
    // `uiReviewMaxSkips` times reviews inline as before.
    if (offTurnOn(c) && (r.uiSkips || 0) < maxSkips(c)) {
      const pre = r.uiPre && r.uiPre.head === r.branchSha && UI_VERDICTS.includes(r.uiPre.verdict) ? r.uiPre : null;
      const flying = preUiNow.has(r.id);
      let same = false;
      if (pre) { const d = await changedFiles(r, c, pre.sha, sha); same = !!d && !visualOnly(c.uiReview, d).length; }
      if (!same) {
        if (pre && !flying) { delete r.uiPre; persist(r); }   // the target moved under it: reviewed again while queued
        if (flying || pre || preUi.has(r.repo)) throw new Defer(pre ? 'the target moved under the queued UI review: reviewing again while queued' : 'the UI review is not ready: it runs while queued');
        // nothing is coming (no review in flight or planned): review inline as today
      } else {
        const { head, base, sha: at, at: when, stackBase, ahead, aheadVisual, ...kept } = pre;
        u = { ...kept, reused: { sha: at, base, at: when } };
        await step(r, 'ui-review', async () => ({ ok: u.verdict !== 'fail', tail: `${u.summary} (reviewed while queued on ${c.target} ${String(base).slice(0, 12)}; this merge's visual files are the same)`, info: { verdict: u.verdict, dir: u.dir, reused: true, offTurn: true } }));
        r.uiReview = u;
        persist(r);
        if (u.verdict === 'fail') throw new Ret(`UI review before the merge: ${u.summary}`, uiReviewLines(u), { outcome: 'ui_review' });
        return;
      }
    }
    // the turn is named in restart-hold.json for the whole step, its wait for its own queued verdict included (a restart at
    // 11-29 22:31Z saw nothing while a turn waited for its queued review, and cut that review)
    await step(r, 'ui-review', async (setLive) => { turnReviews.set(r.id, { repo: r.repo, since: iso() }); writeHold(); try {
      const pre = await queuedReview(r, c, sha).catch(() => null);
      if (pre) {
        const { head, base, sha: at, at: when, stackBase, ahead, aheadVisual, ...kept } = pre;
        u = { ...kept, reused: { sha: at, base, at: when } };
        return { ok: u.verdict !== 'fail', tail: `${u.summary} (reviewed while queued on ${c.target} ${base.slice(0, 12)}; this merge's visual files are the same)`, info: { verdict: u.verdict, dir: u.dir, reused: true } };
      }
      const kept = await keptTurnReview(r, c, wt, targetSha, sha).catch((e) => { log('kept ui review', r.id, e.message); return null; });
      if (kept) {
        u = { ...kept.u, kept: { sha: kept.sha, base: kept.base, at: kept.at, landed: kept.landed, allowed: kept.allowed } };
        return { ok: true, tail: `${u.summary} (reviewed in this turn on ${c.target} ${kept.base.slice(0, 12)}; only docs landed on ${c.target} since: ${kept.landed.slice(0, 5).join(', ')}${kept.landed.length > 5 ? ', …' : ''}${kept.allowed.length ? `; ${kept.allowed.join(', ')} allowed as the ordinary version line change (uiReviewKeepAlso)` : ''})`, info: { verdict: u.verdict, dir: u.dir, kept: true } };
      }
      u = await ui.review(c.uiReview, { id: r.id, mode: 'pre-merge', tree: wt, base: targetSha, head: sha, onData: setLive, first: true, ...lockOrder(c, 'turn') });
      return { ok: u.verdict !== 'fail' && u.verdict !== 'cannot', tail: u.summary, info: { verdict: u.verdict, dir: u.dir } };
    } finally { turnReviews.delete(r.id); writeHold(); } });
    r.uiReview = u;
    // a verdict that lets the merge on is kept for this turn: a refused push re-merges, and keptTurnReview decides whether it still holds
    if (['pass', 'partial', 'skip'].includes(u.verdict) && !u.kept) r.uiTurn = { u, sha, base: targetSha, branchSha: r.branchSha, at: iso() };
    persist(r);
    if (u.verdict === 'fail') throw new Ret(`UI review before the merge: ${u.summary}`, uiReviewLines(u), { outcome: 'ui_review' });
    if (u.verdict === 'cannot') throw new Ret(`UI review could not run, so nothing was merged: ${u.summary}`, uiReviewLines(u), { outcome: 'ui_review' });
  }

  const inTurnNever = (c) => c?.uiReviewInTurn === 'never';
  const UI_VERDICTS = ['pass', 'partial', 'skip', 'fail'];
  const DEFAULT_MAX_SKIPS = 5, DEFAULT_BATCH_MAX = 5;
  const offTurnOn = (c) => !!c?.uiReview && c.uiReviewOffTurn === true && !inTurnNever(c);
  const maxSkips = (c) => (Number.isInteger(c?.uiReviewMaxSkips) ? c.uiReviewMaxSkips : DEFAULT_MAX_SKIPS);
  const batchMaxOf = (c) => (!c || c.deploy?.kind === 'self' ? 1 : Number.isInteger(c.batchMax) ? c.batchMax : DEFAULT_BATCH_MAX);
  // A turn that gave its request back: position kept (queue order is by seq), review started while queued.
  function deferRequest(r, e) {
    r.uiSkips = (r.uiSkips || 0) + 1;
    r.deferred = { reason: e.reason, at: iso(), count: r.uiSkips };
    transition(r, 'queued', { startedAt: null }, { reason: e.reason });
    preReview(r.repo);
  }
  // The verdict of this request's branch commit, wherever it was made: while queued (any target: main moving does not void it), in
  // an earlier turn, or after an earlier merge. pass, partial, skip and fail are verdicts; cannot / absent judged nothing.
  // -> { u, at, from } | null
  function branchVerdict(r) {
    const ok = (u) => u && ['pass', 'partial', 'skip', 'fail'].includes(u.verdict);
    const strip = ({ head, base, sha, at, stackBase, ahead, aheadVisual, ...u }) => u;
    if (r.uiPre?.head && r.uiPre.head === r.branchSha && ok(r.uiPre)) return { u: strip(r.uiPre), at: r.uiPre.at, from: 'queued' };
    if (r.uiTurn?.branchSha && r.uiTurn.branchSha === r.branchSha && ok(r.uiTurn.u)) return { u: r.uiTurn.u, at: r.uiTurn.at, from: 'turn' };
    if (r.uiBranch?.branchSha && r.uiBranch.branchSha === r.branchSha && ok(r.uiBranch.u)) return { u: r.uiBranch.u, at: r.uiBranch.at, from: r.uiBranch.from || 'late' };
    return null;
  }
  // After the push, the review the turn did not wait for. It takes the queued review still running for this request if there is one,
  // else reviews the pushed merge itself, at the queued priority (a turn's review goes first). Its verdict is kept on the request
  // (`uiBranch`, keyed on the branch commit); a fail reopens the task (lateFail) once the request is final. Survives a restart
  // (`uiLate: 'pending'`, start()).
  async function lateReview(r, c) {
    const q = preUiNow.get(r.id);
    if (q) await q.catch(() => {});
    let had = branchVerdict(r), res = null;
    if (!had && c?.uiReview && r.mergeSha && !stopped) {
      const id = `${r.id}-l`;
      const wt = path.join(dir, 'wt', id);
      const drop = async () => { await G(r, c, ['worktree', 'remove', '--force', wt]); fs.rmSync(wt, { recursive: true, force: true }); await G(r, c, ['worktree', 'prune']); };
      await ui.stopLeftover?.(id);
      await drop();
      try {
        if ((await G(r, c, ['worktree', 'add', '--detach', wt, r.mergeSha])).code !== 0) res = { verdict: 'cannot', summary: 'no worktree for the pushed merge' };
        else res = await ui.review(c.uiReview, { id, mode: 'pre-merge', tree: wt, base: r.targetBase || `${r.mergeSha}^1`, head: r.mergeSha, ...lockOrder(c, 'queued', () => !stopped) });
      } finally { await drop(); }
      if (res && ['pass', 'partial', 'skip', 'fail'].includes(res.verdict)) had = { u: res, at: iso(), from: 'late' };
    }
    if (stopped && !had) return;   // a restart: start() runs it again
    delete r.uiLate;
    if (!had) {
      r.uiReview = { ...(res || {}), verdict: 'cannot', summary: `UI review after the merge judged nothing: ${res?.summary || 'no result'}` };
      persist(r);
      liveUnchecked(r, r.uiReview.summary);
      return;
    }
    r.uiBranch = { branchSha: r.branchSha, u: had.u, at: had.at, from: had.from };
    r.uiReview = { ...had.u, late: true };
    if (had.u.verdict === 'fail') r.uiLateFail = true;
    r.updatedAt = iso(); persist(r);
    lateFail(r);
  }
  // A late fail hands the request back once it is final (a deploy in flight finishes first): returned_after_deploy, which reopens
  // the task with its developer (server.js tasks.reopen).
  const LATE_FROM = ['merged', 'deployed', 'merged_ci_red', 'merged_ci_superseded', 'deploy_failed'];
  function lateFail(r) {
    if (!r.uiLateFail || !LATE_FROM.includes(r.state)) return;
    delete r.uiLateFail;
    transition(r, 'returned_after_deploy', { reason: `UI review after the merge (the turn did not wait for it): ${r.uiReview?.summary || 'fail'}`, tail: uiReviewLines(r.uiReview), outcome: 'ui_review', lateCause: 'ui_review_late' });
  }
  function startLate(r, c) {
    const job = lateReview(r, c).catch((e) => { log('late ui review', r.id, e?.message); }).finally(() => tailJobs.delete(job));
    tailJobs.add(job);
  }

  // A refused push (the target moved) re-merges and used to pay a full second review (~6 min). The verdict this turn already got
  // holds only when (manager 2026-11-29): the branch is the same commit, the old target is an ancestor of the new one, every file
  // that landed on the target since is a doc (isDocFile) that no review path matches, or one of the repo's `uiReviewKeepAlso`
  // paths (default none), and the new merge differs from the reviewed one in those files only. Anything else, or any git error:
  // reviewed again. `uiReviewKeepOnDocs: false` turns it off. -> { u, sha, base, at, landed } | null
  async function keptTurnReview(r, c, wt, targetSha, sha) {
    const t = r.uiTurn;
    if (c.uiReviewKeepOnDocs === false || !t?.u || !t.sha || !t.base || t.branchSha !== r.branchSha) return null;
    if (t.base !== targetSha && (await git(['merge-base', '--is-ancestor', t.base, targetSha], { cwd: wt, timeoutMs: 60_000 })).code !== 0) return null;
    const landed = t.base === targetSha ? [] : await changedFiles(r, c, t.base, targetSha, wt);
    const diff = await changedFiles(r, c, t.sha, sha, wt);
    if (!landed || !diff) return null;
    const also = new Set(Array.isArray(c.uiReviewKeepAlso) ? c.uiReviewKeepAlso : []);
    const doc = (f) => isDocFile(f) && !touchesVisual(c.uiReview, [f]);
    if (!landed.every((f) => doc(f) || also.has(f))) return null;
    if (!diff.every((f) => landed.includes(f))) return null;
    // a uiReviewKeepAlso path (VERSION.txt) passes only as the ordinary version line change: at the four commits it holds
    // `current:` / `previous:` lines alone (manager 2026-11-29); any other content, a missing file or a git error reviews again
    const allowed = landed.filter((f) => !doc(f));
    for (const f of allowed) {
      for (const at of [t.base, targetSha, t.sha, sha]) {
        const b = await git(['show', `${at}:${f}`], { cwd: wt, timeoutMs: 60_000 });
        if (b.code !== 0 || !isVersionLines(b.out)) return null;
      }
    }
    return { ...t, landed, allowed };
  }

  // VERSION.txt as the lane writes it: `current:<branch>-<date>-<n>` and `previous:<...>`, each at most once, nothing else
  function isVersionLines(text) {
    const lines = String(text).split('\n').filter((l) => l.trim());
    if (!lines.length || lines.length > 2) return false;
    const keys = lines.map((l) => /^(current|previous):[A-Za-z0-9._\/+-]{1,160}$/.exec(l.trimEnd())?.[1]);
    return keys.includes('current') && keys.every(Boolean) && new Set(keys).size === keys.length;
  }

  // The second net: the deployed pages, once the frontend is live. A fail hands the request back to its session; the merge stays.
  async function liveReviewDue(r, c) {
    const u = c.uiReview;
    if (!u || r.revertOf || r.uiReview?.verdict === 'waived' || !u.liveScopes.some((s) => s === (r.deployScope || '') || (r.deployScope === 'server+frontend' && s === 'frontend'))) return false;
    const files = await changedFiles(r, c, r.targetBase, r.sha);
    return !!files && touchesVisual(u, files);
  }
  async function liveUiReview(r, c) {
    const u = c.uiReview;
    const wt = path.join(dir, 'wt', `${r.id}-live`);
    // a restart in the middle of this review leaves its tree behind: a resumed request must not be refused by its own leftover
    const drop = async () => { await G(r, c, ['worktree', 'remove', '--force', wt]); fs.rmSync(wt, { recursive: true, force: true }); await G(r, c, ['worktree', 'prune']); };
    await drop();
    const add = await G(r, c, ['worktree', 'add', '--detach', wt, r.sha]);
    if (add.code !== 0) { r.uiReviewLive = { verdict: 'cannot', summary: `no worktree: ${add.err}` }; persist(r); return false; }
    try {
      let res;
      await step(r, 'ui-review-live', async (setLive) => {
        res = await ui.review(u, { id: r.id, mode: 'live', tree: wt, base: r.targetBase, head: r.sha, onData: setLive, first: true, ...lockOrder(c, 'live') });
        return { ok: res.verdict !== 'fail', tail: res.summary, info: { verdict: res.verdict, dir: res.dir } };
      });
      r.uiReviewLive = res; persist(r);
      return res.verdict === 'fail';
    } finally { await drop(); }
  }
  // The requester is told "deployed" first; the live pages are reviewed after (2026-11-29: it waited ~3 min for that review on
  // every UI deploy). A fail still hands the request back: returned_after_deploy is a second final line. `uiLive: 'pending'`
  // marks a review not finished yet, so a restart resumes it (start()).
  async function finishDeployed(r, c, patch = {}) {
    Object.assign(r, patch);
    let due = false;
    try { due = await liveReviewDue(r, c); } catch (e) { log('live ui review', r.id, e.message); }
    if (due) r.uiLive = 'pending';
    if (c.testAfter && r.sha) r.testAfter = 'pending';   // ship first, test after (owner 2026-11-30): testAfterDeploy()
    transition(r, 'deployed', { reason: null });
    if (due) await reviewLive(r, c);
    if (r.testAfter === 'pending') testAfterSoon(r.repo);
  }
  // Ship first, test after (owner 2026-11-30, mycodebox: "we ship and test afterwards"). A repo with `testAfter` and no `test`
  // merges and deploys untested; once deployed, its new target is tested here in the background. Deploys come in bursts and a
  // self-deploy restarts this process, so one run covers every pending request of the repo: the newest merge is tested against
  // the target before the oldest one. Red: each covered request is returned after its deploy (its task reopens, its session is
  // woken to fix forward); nothing is reverted. A restart does not cut the run (lane-detached-run.js): the next server finds it in
  // after-run/<repo>.json and takes its result. A run that is gone without one is run again, within 2 h.
  const afterTimers = new Map();
  // How long the lane waits after a deploy before the test after the deploy starts: the repo's own setting, else the lane's default.
  function afterDelay(repo) {
    const s = Number(repoCfg(repo)?.testAfterDelaySec);
    return Number.isFinite(s) && s >= 0 ? s * 1000 : testAfterDelayMs;
  }
  function testAfterSoon(repo, ms = afterDelay(repo)) {
    if (stopped || afterTimers.has(repo)) return;
    afterTimers.set(repo, setTimeout(() => { afterTimers.delete(repo); const job = testAfterDeploy(repo).catch((e) => log('test after deploy', repo, e?.message)).finally(() => tailJobs.delete(job)); tailJobs.add(job); }, ms));
  }
  const afterRunning = new Map();   // repo -> the run being waited for (null while it starts)
  function afterUnchecked(r, why) {
    try {
      Promise.resolve(managerItem({ key: `integration:${r.id}:test-after-unchecked`, title: `${r.repo}: ${r.branch} is deployed but its test after the deploy did not run`,
        priority: 'default', session: r.session || undefined, url: '/?integration=1',
        body: `Integration ${r.id} (${r.branch}, ${String(r.sha || '').slice(0, 12)}) is deployed untested (ship first, test after): ${redact(String(why || '')).slice(0, 600)}` })).catch((e) => log('manager item failed', e?.message));
    } catch (e) { log('manager item failed', e?.message); }
  }
  const AFTER_DIR = path.join(dir, 'after-run');
  const keptFile = (repo) => path.join(AFTER_DIR, `${repo}.json`);
  const readKept = (repo) => { try { const k = JSON.parse(fs.readFileSync(keptFile(repo), 'utf8')); return k?.job?.pid && Array.isArray(k.covers) ? k : null; } catch { return null; } };
  function writeKept(repo, k) {
    fs.writeFileSync(`${keptFile(repo)}.tmp`, JSON.stringify(k), { mode: 0o600 });
    fs.renameSync(`${keptFile(repo)}.tmp`, keptFile(repo));
  }
  function dropKept(repo, k) { for (const f of [keptFile(repo), k.job.out, k.job.exit]) fs.rmSync(f, { force: true }); }
  // One run for every request of `fresh`: the newest merge against the target before the oldest. null = it could not start
  async function startAfter(repo, c, fresh) {
    const head = fresh.at(-1);
    const run = { headId: head.id, startedAt: iso(), limitMin: c.testTimeoutMin, sha: head.sha, base: null, covers: fresh.map((x) => x.id), wt: path.join(dir, 'wt', `${head.id}-a`), tmpd: path.join(dir, 'tmp', `${head.id}-a`) };
    fs.rmSync(run.wt, { recursive: true, force: true }); await git(['worktree', 'prune'], { cwd: c.clone });
    run.base = await rev(head, c, `${fresh[0].sha}^1`);
    const add = await G(head, c, ['worktree', 'add', '--detach', run.wt, head.sha]);
    if (add.code !== 0 || !run.base) { for (const x of fresh) { delete x.testAfter; persist(x); afterUnchecked(x, `its test after the deploy could not start: ${add.code !== 0 ? add.err : 'no base commit'}`); } cleanAfter(c, run); return null; }
    fs.mkdirSync(run.tmpd, { recursive: true });
    const cmd = `${fs.existsSync(path.join(run.wt, 'package-lock.json')) ? `${INSTALL_CMD} && ` : ''}${c.testAfter}`;
    const prove = filesToProve([...reqs.values()], repo, now());   // `npm test` picks from this run's changes: it could skip the test that failed
    const opts = { cwd: run.wt, timeoutMs: c.testTimeoutMin * 60_000, env: { GHOSTY_STATE_DIR: run.tmpd, CI: '1', V2_BASE_SHA: run.base, TEST_LANE: '1', TEST_DURATIONS: '1', ...(prove.length ? { TEST_ALSO: prove.join(' ') } : {}) } };
    if (!runGiven) {   // an injected runner keeps the in-process run
      fs.mkdirSync(AFTER_DIR, { recursive: true, mode: 0o700 });
      const job = startDetached(cmd, { ...opts, env: { ...scrubEnv(), ...opts.env }, out: path.join(AFTER_DIR, `${head.id}.out`), exit: path.join(AFTER_DIR, `${head.id}.exit`) });
      if (job) { run.job = job; writeKept(repo, run); return run; }
    }
    run.wait = () => loggedRun(head, `${head.id}-after.log`, cmd, opts);
    return run;
  }
  function cleanAfter(c, run) {
    fs.rmSync(run.tmpd, { recursive: true, force: true });
    fs.rmSync(run.wt, { recursive: true, force: true }); git(['worktree', 'prune'], { cwd: c.clone }).catch(() => {});
  }
  // Several merges returned by one red run: name one session to fix it (suggestion 5). A later red run on the same files keeps it.
  // -> Map(request id -> redRun); empty = every session is told to fix its own, as before
  async function nameFixer(c, run, returned, files) {
    const out = new Map();
    if (!returned.length) return out;
    const alive = async (s) => { try { return !!s && await sessionAlive(s); } catch { return false; } };
    const earlier = openFixFor([...reqs.values()], returned[0].repo, files);
    let pick = earlier && await alive(earlier.fixer) ? { fixer: earlier.fixer, fixRequest: earlier.fixRequest, why: earlier.why } : null;
    if (!pick) {
      if (new Set(returned.map(ownerOf)).size < 2) return out;
      const candidates = [];
      for (const x of returned) {
        if (!await alive(ownerOf(x))) continue;
        const d = await git(['diff', '--name-only', `${x.mergeSha}^1`, x.mergeSha], { cwd: c.clone });
        candidates.push({ id: x.id, session: ownerOf(x), changed: d.code === 0 ? d.out.split('\n').filter(Boolean) : [] });
      }
      pick = pickFixer(candidates, files);
    }
    if (!pick) return out;
    const waiting = [...new Set(returned.map(ownerOf))].filter((s) => s && s !== pick.fixer);
    for (const x of returned) out.set(x.id, { ...pick, headId: run.headId, waiting, at: iso() });
    return out;
  }
  // A green run that ran the failed test files clears the earlier returns whose merge it contains (suggestion 6)
  async function clearReturned(c, run, out) {
    const ran = ranAsAsked(out);
    if (!ran.size) return;
    const all = [...reqs.values()];
    for (const x of all.filter((r) => mayClear(r, { repo: repoOfRun(run), sha: run.sha, ran, now: now() }))) {
      const inside = await git(['merge-base', '--is-ancestor', x.mergeSha, run.sha], { cwd: c.clone });
      if (inside.code !== 0) continue;
      const undone = await git(['log', '--format=%H', `--grep=This reverts commit ${x.mergeSha}`, `${x.mergeSha}..${run.sha}`], { cwd: c.clone });
      if (undone.code !== 0 || undone.out.trim() || all.some((r) => r.revertOf === x.id && r.pushed) || !anyRedReturn(x)) continue;
      transition(x, 'deployed', { reason: null, tail: '', outcome: 'test_after_cleared', clearedBy: { headId: run.headId, sha: run.sha, at: iso(), files: x.testAfterResult.failingFiles } });
    }
  }
  const repoOfRun = (run) => reqs.get(run.headId)?.repo ?? run.covers.map((id) => reqs.get(id)?.repo).find(Boolean);
  // a named fixer that is gone, or has not cleared its run after 2 h, is the manager's: the others are waiting. Told once per run
  async function sweepRedRuns() {
    const heads = new Map();
    for (const x of reqs.values()) if (redReturn(x) && x.redRun?.fixer && x.redRun.waiting?.length && !x.redRun.told) heads.set(x.redRun.headId, [...(heads.get(x.redRun.headId) || []), x]);
    for (const [headId, list] of heads) {
      const { fixer, at, waiting } = list[0].redRun;
      let gone = false; try { gone = !await sessionAlive(fixer); } catch { /* unknown: only the time counts */ }
      if (!gone && now() - (Date.parse(at) || 0) < STUCK_AFTER_MS) continue;
      const still = list.filter((x) => redReturn(x) && !x.redRun.told);
      if (!still.length) continue;
      for (const x of still) { x.redRun.told = iso(); persist(x); }
      try {
        await managerItem({ key: `integration:${headId}:red-run-stuck`, title: `${still[0].repo}: the shared red test run is not fixed (${fixer}${gone ? ' is gone' : ', 2 h'})`, priority: 'default', url: '/?integration=1',
          body: `${fixer} was named to fix the red test run after the deploy${gone ? ' and its session is gone' : ' and nothing has cleared it in 2 h'}. Waiting on it: ${waiting.join(', ')}. Still returned: ${still.map((x) => x.id).join(', ')}. Give the fix to a live session or tell one of the waiting ones to take it.` });
      } catch (e) { log('manager item failed', e?.message); }
    }
  }
  // A run that ran out of time before any test failed says nothing about the merges (2026-11-30: a full run took 17 of its 30 min):
  // they stay pending and are tested again; after AFTER_TRIES such runs they are left untested and the manager is told once.
  function noResultAfter(run, logFile) {
    const left = run.covers.map((id) => reqs.get(id)).filter((x) => x?.testAfter === 'pending');
    const gaveUp = [];
    for (const x of left) {
      x.testAfterTimeouts = (x.testAfterTimeouts || 0) + 1;
      if (x.testAfterTimeouts >= AFTER_TRIES) { delete x.testAfter; gaveUp.push(x); wake(x.id); }
      persist(x);
    }
    log('test after deploy', run.headId, `timed out with no failed test: no result, ${left.length - gaveUp.length} merge(s) to test again, ${gaveUp.length} given up`);
    if (!gaveUp.length) return;
    const r = gaveUp.at(-1);
    try {
      Promise.resolve(managerItem({ key: `integration:${run.headId}:test-after-timeout`, title: `${r.repo}: the test after the deploy keeps timing out`,
        priority: 'default', url: '/?integration=1',
        body: `${gaveUp.length} deployed merge(s) of ${r.repo} are untested: their test after the deploy timed out ${AFTER_TRIES} times with no failed test, so none was returned and they are not tested again: ${gaveUp.map((x) => x.id).join(', ')}${logFile ? ` · output of the last run: ${logFile}` : ''}` })).catch((e) => log('manager item failed', e?.message));
    } catch (e) { log('manager item failed', e?.message); }
  }
  // What `integrate status` shows: per repo with a test after the deploy running or merges waiting for one
  function afterRuns(repo) {
    const out = [];
    for (const key of Object.keys(cfgAll().repos)) {
      if (repo && key !== repo) continue;
      const pending = [...reqs.values()].filter((x) => x.repo === key && x.testAfter === 'pending');
      if (!pending.length) continue;
      const kept = afterRunning.get(key) || readKept(key);
      const run = kept && kept.covers.some((id) => reqs.get(id)?.testAfter === 'pending') ? kept : null;
      const startedAt = run ? run.startedAt || (run.job ? new Date(run.job.startedAt).toISOString() : null) : null;
      const covers = run ? pending.filter((x) => run.covers.includes(x.id)).map((x) => x.id) : [];
      out.push({ repo: key, running: run ? { headId: run.headId, sha: run.sha, startedAt, limitMin: run.limitMin ?? repoCfg(key)?.testTimeoutMin ?? null, covers } : null,
        waiting: pending.filter((x) => !covers.includes(x.id)).map((x) => x.id) });
    }
    return out;
  }
  // The red after the deploy can be main's own red: another session's merge landed on the target first and its tests fail on the
  // tree before this run's merges too. Then this run's merges did not cause it, and the session that asked for the integration has
  // nothing to fix (2026-12-03: five failures of another session's area came back as "fix forward on a new branch" and the session
  // could do nothing but wait). The failing test files run again on the tree before the run's merges (run.base); when they all fail
  // there too, the run is main red. -> a Ret, or null (not main red, or the check could not run: the plain red return stands).
  async function mainRedAfter(c, run, r, failing, logFile, tail) {
    if (!r || !run.base) return null;
    let mr = null;
    try { mr = await mainRedRet(r, c, run.base, failing, logFile, tail, run.wt); } catch (e) { log('main red after deploy', r.id, e?.message); return null; }
    if (!mr || mr.extra?.outcome !== 'main_red') return null;
    // The merge is already on the target here, so this is not the pre-merge case the check was written for: the merge stays live
    // and a later green run marks it landed (nothing to request again).
    const shown = failing.slice(0, 3).map((n) => n.slice(0, 80)).join('; ') + (failing.length > 3 ? '; …' : '');
    const what = !failing.length ? 'the test command fails' : failing.length === 1 ? `the failing test (${shown}) fails` : `the ${failing.length} failing tests (${shown}) fail`;
    return { reason: `main is red: ${what} on ${c.target} ${run.base.slice(0, 12)} without this merge; nothing to fix on your branch — the merge stays live, and the lane marks it landed when a later test run passes the failed test file(s)`, tail: mr.tail, extra: mr.extra };
  }
  // suggestion 12 (2026-12-03): the target may have moved on since this run, and a later merge may already fix the red (twice in
  // one day the named session found its failure already fixed on main by another branch). Before anyone is told to fix it, the
  // failing test files run again on the target's tip: they pass there = nothing to fix, the merges stay deployed.
  // -> the tip sha when they pass there; null when still red there, the target did not move past the run, or the check could not run.
  async function fixedOnTip(c, run, r, failing, logFile, tail) {
    if (!r || !failing.length) return null;
    try {
      const tip = await remoteTip(r, c);
      if (!tip || tip === run.sha) return null;
      const have = async (sha) => (await G(r, c, ['cat-file', '-e', `${sha}^{commit}`])).code === 0;
      if (!(await have(tip))) {   // objects only, as in the queued check: no ref of the worker moves
        const f = await G(r, c, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=', c.remote, `refs/heads/${c.target}`]);
        if (f.code !== 0 || !(await have(tip))) return null;
      }
      if ((await G(r, c, ['merge-base', '--is-ancestor', run.sha, tip])).code !== 0) return null;
      const b = await failingOn(r, c, tip, failing, logFile, tail, run.wt, { filesOnly: true });
      return b?.base?.green ? tip : null;
    } catch (e) { log('fixed on tip', r.id, e?.message); return null; }
  }
  // The result goes to every covered request that still waits for one
  async function finishAfter(c, run, res) {
    const { sha, base, covers } = run;
    let logFile = path.join(dir, 'test-logs', `${run.headId}-after.log`);
    if (run.job) { const full = createTestLog(logFile); full.write(res.out); logFile = full.end(res); }
    const ok = res.code === 0 && !res.timedOut;
    const f = ok ? { tail: res.out, failing: [] } : testFailure(res.out);
    // a run cut by its time limit prints no failure summary: the lines of the tests that had already failed count
    if (res.timedOut && !f.failing.length) f.failing = [...new Set([...String(res.out ?? '').matchAll(/^\s*✖ (.+?) \([\d.]+m?s\)\s*$/gm)].map((m) => redact(m[1])))];
    if (res.timedOut && !f.failing.length) { noResultAfter(run, logFile); return; }
    const files = ok || res.timedOut ? [] : provableFailures(res.out);
    const mine = () => covers.map((id) => reqs.get(id)).filter((x) => x?.testAfter === 'pending');
    // main's own red: no session is named to fix it (the fixer rules are for a red this run's merges caused).
    const mainRed = ok || res.timedOut ? null : await mainRedAfter(c, run, mine()[0], f.failing, logFile, f.tail);
    const fixedOn = ok || res.timedOut || mainRed ? null : await fixedOnTip(c, run, mine()[0], f.failing, logFile, f.tail);
    const named = ok || mainRed || fixedOn ? new Map() : await nameFixer(c, run, mine().filter((x) => x.state === 'deployed'), files);
    for (const x of mine()) {
      delete x.testAfter;
      x.testAfterResult = { ok, at: iso(), sha, base, covers, failing: f.failing.slice(0, 20), ...(files.length ? { failingFiles: files } : {}), log: logFile, ...(mainRed ? { mainRed: mainRed.extra?.mainRed || null } : {}), ...(fixedOn ? { fixedOn: { sha: fixedOn, at: iso() } } : {}) };
      if (named.has(x.id) && x.state === 'deployed') x.redRun = named.get(x.id);
      if (!ok && x.state === 'deployed' && fixedOn) { x.outcome = 'test_after_fixed_on_target'; persist(x); log('test after deploy', x.id, `red at ${sha.slice(0, 12)}, the failing tests pass on ${c.target} ${fixedOn.slice(0, 12)}: not returned`); }
      else if (!ok && x.state === 'deployed') {
        const names = f.failing.length ? `: ${f.failing.length} failing: ${f.failing.slice(0, 3).map((n) => n.slice(0, 80)).join('; ')}${f.failing.length > 3 ? '; …' : ''}` : '';
        const slow = slowFilesOf(res.out);
        transition(x, 'returned_after_deploy', mainRed
          ? { reason: `${mainRed.reason} · tested ${sha.slice(0, 12)} against ${base.slice(0, 12)}, covering ${covers.length} merge(s): ${covers.join(', ')}${logFile ? ` · full output: ${logFile}` : ''}`, tail: mainRed.tail, outcome: 'test_after_main_red' }
          : { reason: `tests after the deploy red (${res.timedOut ? 'timed out' : `exit ${res.code}`})${names}${slow ? ` · slowest test files: ${slow}` : ''} · tested ${sha.slice(0, 12)} against ${base.slice(0, 12)}, covering ${covers.length} merge(s): ${covers.join(', ')}; fix forward on a new branch${logFile ? ` · full output: ${logFile}` : ''}`, tail: f.tail, outcome: 'test_after' });
      } else persist(x);
      // The session that waits on this request held on its pending test: the result is known now.
      wake(x.id);
    }
    if (ok) await clearReturned(c, run, res.out);
  }
  async function testAfterDeploy(repo) {
    const c = repoCfg(repo);
    if (afterRunning.has(repo)) return;
    const pending = () => [...reqs.values()].filter((x) => x.repo === repo && x.testAfter === 'pending').sort((a, b) => a.seq - b.seq);
    let run = readKept(repo);   // a run an earlier server started: its result counts, however old its merges are by now
    if (run && !run.covers.some((id) => reqs.get(id)?.testAfter === 'pending')) { dropKept(repo, run); if (c) cleanAfter(c, run); run = null; }
    const due = pending();
    if (!due.length) return;
    if (!c?.testAfter) { for (const x of due) { delete x.testAfter; persist(x); wake(x.id); } return; }
    const fresh = due.filter((x) => now() - (Date.parse(x.endedAt) || 0) <= 2 * 3600e3);
    if (!run) {
      for (const x of due) if (!fresh.includes(x)) { delete x.testAfter; persist(x); wake(x.id); afterUnchecked(x, 'its test after the deploy gave no result for more than 2 h and was not run again'); }
      if (!fresh.length) return;
    }
    afterRunning.set(repo, run);
    let cut = false;
    try {
      if (!run) run = await startAfter(repo, c, fresh);
      if (!run) return;
      afterRunning.set(repo, run);
      const res = run.job ? await waitDetached(run.job, { stopped: () => stopped, pollMs: Math.min(Math.max(pollMs, 20), 1000) }) : await run.wait();
      if (stopped || res.cut) { cut = true; return; }   // still pending: the next server takes this run's result, or runs it again
      if (res.lost) log('test after deploy', repo, `the run of ${run.headId} is gone with no result: it runs again`);
      else await finishAfter(c, run, res);
    } finally {
      afterRunning.delete(repo);
      if (run && !cut) { if (run.job) dropKept(repo, run); cleanAfter(c, run); }
      if (!stopped && pending().length) testAfterSoon(repo);
    }
  }
  // A deployed change left with no live verdict is told to the manager (manager 2026-11-29: never unchecked in silence). Notice
  // only: nothing is retried, and the request keeps its state. pass, fail, partial and skip are answers; anything else is not.
  // The target can also move outside the lane (a direct push): while a main_red return waits, read the remote tip every
  // mainRedPollMs and queue it again when the tip moved. Returns older than a day are left alone.
  async function checkMainRed() {
    const waiting = [...reqs.values()].filter((r) => r.state === 'returned' && r.outcome === 'main_red' && !r.retriedAs && r.mainRed);
    for (const r of waiting) if (now() - redSince(r) > MAIN_RED_MAX_MS) stopMainRed(r);
    const open = waiting.filter((r) => r.outcome === 'main_red');
    for (const repo of new Set(open.map((r) => r.repo))) {
      const c = repoCfg(repo);
      if (!c) continue;
      const tip = await remoteTip(open.find((r) => r.repo === repo), c).catch(() => null);
      if (tip) await retryMainRed(repo, tip).catch((e) => log("main red retry", e?.message));
    }
  }
  // The chain ran out of time with main still red: the return is restated so its session is woken with what to do now.
  function stopMainRed(r) {
    const h = Math.round(MAIN_RED_MAX_MS / 3600e3);
    transition(r, 'returned', { outcome: 'main_red_stopped',
      reason: `main stayed red for ${h} h (${r.target} ${String(r.mainRed?.targetSha || '').slice(0, 12)} last): the lane stopped queueing it again; request it again once ${r.target} is green (no rebase needed)` });
    log('main red: stopped', r.id);
  }
  function liveUnchecked(r, why) {
    try {
      Promise.resolve(managerItem({ key: `integration:${r.id}:live-review-unchecked`, title: `${r.repo}: ${r.branch} is deployed but its live UI review did not check it`,
        priority: 'default', session: r.session || undefined, url: '/?integration=1',
        body: `Integration ${r.id} (${r.branch}, ${String(r.sha || '').slice(0, 12)}) is deployed; the post-deploy UI review gave no verdict: ${redact(String(why || '')).slice(0, 600)}` })).catch((e) => log('manager item failed', e?.message));
    } catch (e) { log('manager item failed', e?.message); }
  }
  async function reviewLive(r, c) {
    let failed = false, crash = null;
    try { failed = await liveUiReview(r, c); } catch (e) { crash = e; log('live ui review', r.id, e.message); }
    live.delete(r.id);
    delete r.uiLive;
    const v = r.uiReviewLive?.verdict;
    if (!stopped && !['pass', 'fail', 'partial', 'skip'].includes(v)) liveUnchecked(r, crash ? `the review crashed: ${crash.message}` : v ? `${v}: ${r.uiReviewLive.summary || ''}` : 'no result recorded');
    if (failed && r.state === 'deployed') transition(r, 'returned_after_deploy', { reason: `UI review after the deploy: ${r.uiReviewLive.summary}`, tail: uiReviewLines(r.uiReviewLive), outcome: 'ui_review' });
    else { r.updatedAt = iso(); persist(r); }
  }

  // Wait for the CI of one commit. The merge commit by default; the deploy gate also watches a newer tip (see processRequest).
  // `record` writes the status onto the request (only the merge commit's own CI belongs there).
  async function waitCi(r, c, sha = r.sha, { name = 'ci', record = true } = {}) {
    const impl = ci || createGithubCi({ git });
    const deadline = now() + c.ciTimeoutMin * 60_000;
    const res = await step(r, name, async () => {
      let last = 'unknown';
      for (;;) {
        let s; try { const v = await impl.status(sha, { repo: r.repo, clone: c.clone, remote: c.remote }); s = typeof v === 'string' ? v : v?.status; } catch { s = 'unknown'; }
        if (s !== last) { last = s; if (record) { r.ci = s; persist(r); } }
        if (s === 'success' || s === 'failure' || s === 'cancelled') return { ok: s === 'success', info: { status: s }, tail: `CI ${s} for ${sha.slice(0, 12)}` };
        if (stopped) throw new Ret('lane stopped');
        if (now() >= deadline) return { ok: false, info: { status: last, timedOut: true }, tail: `CI still ${last} after ${c.ciTimeoutMin} min` };
        await sleep(pollMs);
      }
    });
    if (record) { stamp(r, 'ciDoneAt'); persist(r); }
    return res;
  }

  async function doDeploy(r, c) {
    if (!deploys) throw new Ret('no deploy adapter');
    const res = await step(r, 'deploy', async () => {
      try {
        for (let tries = 1; ; tries++) {
          // a crash between the request and the saved id would re-request: look the deploy up by its agent first
          if (!r.deployId && tries === 1 && deploys.find) { const id = await deploys.find({ agent: `integration:${r.id}` }).catch(() => null); if (id) { r.deployId = id; persist(r); } }
          if (!r.deployId) {
            stamp(r, 'deployRequestedAt');
            const dsha = r.deploySha || r.sha;   // a superseded merge deploys the green tip that carries it
            const q = await deploys.request({ env: c.deploy.env, scope: r.deployScope, ref: dsha || c.target, sha: dsha, agent: `integration:${r.id}` });
            if (!q?.id) return { ok: false, tail: q?.error ?? q?.reason ?? 'deploy request refused' };
            r.deployId = q.id; persist(r);
          }
          const w = await deploys.wait(r.deployId);
          // sha: the commit this deploy built, so a request that rides it can check that it carries its merge (bug-07b4057a)
          let built = r.deploySha || r.sha || null;
          // The registry covers a queued deploy with the newest REQUEST of its scope, whatever its commit: deployed only when
          // that commit contains this merge. Otherwise ask once more.
          if (w?.ok === true && w.coalescedInto) {
            if (!(await carries(r, c, w.coveredRef))) {
              if (tries < 2) { r.deployId = null; persist(r); continue; }
              r.deployed = null;
              return { ok: false, tail: `deploy ${r.deployId} was covered by ${w.coalescedInto} at ${w.coveredRef || 'an unknown commit'}, which is not known to contain this merge` };
            }
            if (w.coveredRef !== c.target) built = w.coveredRef;
            const by = /^integration:(int-[\w-]+)$/.exec(w.coveredAgent || '')?.[1];
            if (by && by !== r.id) r.coveredBy = by;
          }
          stamp(r, 'deployDoneAt');
          r.deployVersion = w?.version ?? null;
          r.deployed = w?.ok === true ? { id: r.deployId, version: r.deployVersion, env: c.deploy.env, scope: r.deployScope, sha: built } : null;
          // Harness v2 step 2: what the restarted processes report running (live-version.js); a mismatch already failed the deploy
          if (r.deployed && deploys.live) { try { const lv = await deploys.live(r.deployId); if (lv) r.deployed.live = lv; } catch { /* no log: unknown */ } }
          return { ok: w?.ok === true, tail: w?.ok === true ? `deployed ${r.deployVersion ?? ''}${w.note ? ` (${w.note})` : ''}` : (w?.error || w?.tail || w?.reason || w?.state || 'deploy failed'), info: { id: r.deployId } };
        }
      } catch (e) { return { ok: false, tail: `deploy error: ${e?.message}` }; }   // the merge is on the target: report, never throw
    });
    return res;
  }

  // ---- self deploy: the repo of this very service (deploy.kind 'self') ------------------------------------------------
  // After the merge is on the target: refuse on tracked edits in the live checkout, pull --ff-only, npm ci when the lockfile
  // changed, node --check, then the request is marked deployed and persisted, and only then safe-restart.sh is launched
  // (outside the service). A request marked done is never resumed. Nothing is reset or reverted here; a failure after the
  // pull carries a rollback line for the manager. A refusal or failure is a deploy_failed final state, which the notify
  // layer raises as a high-priority manager event.
  const short = (s) => String(s || '').slice(0, 12);
  const restartFiles = (r, tag = '') => ({ log: path.join(dir, 'restart', `${r.id}${tag}.log`), exit: path.join(dir, 'restart', `${r.id}${tag}.exit`), pid: path.join(dir, 'restart', `${r.id}${tag}.pid`) });
  // The request whose safe-restart waiter was launched by the lane and has not exited (no .exit file, process alive), read from the
  // persisted requests so a lane restart keeps it. A waiter launched a moment ago may not have written its pid file yet (60 s grace).
  const pendingWaiter = (self) => [...reqs.values()].find((x) => {
    const s = x.selfDeploy;
    if (x.id === self || s?.restart !== 'scheduled' || !s.exit || fs.existsSync(s.exit)) return false;
    return fs.existsSync(s.pid || '') ? pidAlive(s.pid) : Date.now() - Date.parse(s.retryAt || s.restartAt) < 60_000;
  }) || null;
  const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
  // A waiter that gave up (the server stayed busy past restartWaitMin, or the deploy state was unreadable) used to leave the merge not
  // running until some later merge restarted (2026-11-29: 17 min). restart-check.js calls this: one new guarded waiter, RESTART_RETRIES at
  // most per chain (a request joining a waiter inherits its count). -> { retried, attempt? , coalesced? } | { retried: false, wait? , reason? }
  async function retryRestart(id) {
    const r = reqs.get(id), sd = r?.selfDeploy;
    const c = r && repoCfg(r.repo);
    if (!sd || !c || c.deploy?.kind !== 'self' || (sd.restart !== 'scheduled' && sd.restart !== 'coalesced')) return { retried: false, reason: 'not a self-deploy restart' };
    const same = () => [...reqs.values()].filter((x) => x.repo === r.repo && x.selfDeploy);
    // a deploy still moving the live checkout launches its own restart, and a restart now would start half-installed code
    if (same().some((x) => x.state === 'running' && x.selfDeploy.phase !== 'done')) return { retried: false, wait: true };
    const head = await rev(r, c, 'HEAD', sd.live);
    if (!head) return { retried: false, reason: 'live checkout unreadable' };
    if (same().some((x) => x.selfDeploy.newSha === head && ['install_failed', 'check_failed'].includes(x.selfDeploy.outcome))) return { retried: false, reason: `the live checkout holds ${short(head)}, which failed its install or syntax check` };
    // no await from here to the launch: a concurrent self deploy sees this waiter as pending and joins it
    const pw = pendingWaiter(r.id);
    if (pw) {
      Object.assign(sd, { restart: 'coalesced', restartWaiter: pw.id, restartRetries: Math.max(sd.restartRetries || 0, pw.selfDeploy.restartRetries || 0), note: `restart pending (coalesced with ${pw.id})` });
      r.updatedAt = iso(); persist(r);
      return { retried: true, coalesced: pw.id };
    }
    const done = Math.max(sd.restartRetries || 0, (sd.restartWaiter && reqs.get(sd.restartWaiter)?.selfDeploy?.restartRetries) || 0);
    if (done >= RESTART_RETRIES) return { retried: false, reason: `gave up after ${done} retries` };
    const attempt = done + 1, f = restartFiles(r, `.retry${attempt}`);   // new files: the earlier logs stay
    // every other request a failed waiter left behind joins this one now: one chain, one count, whatever order they are asked in
    const gaveUp = (x) => {
      const s = x.selfDeploy, w = s.restart === 'scheduled' ? s : s.restart === 'coalesced' ? reqs.get(s.restartWaiter)?.selfDeploy : null;
      const code = w?.exit ? readText(w.exit) : null;
      return code !== null && Number(code) !== 0;
    };
    const left = same().filter((x) => x.id !== r.id && gaveUp(x));
    fs.mkdirSync(path.dirname(f.log), { recursive: true, mode: 0o700 });
    for (const x of [f.exit, f.log, f.pid]) fs.rmSync(x, { force: true });
    Object.assign(sd, { restart: 'scheduled', restartRetries: attempt, retryAt: iso(), note: `restart retry ${attempt}/${RESTART_RETRIES} scheduled via safe-restart`, ...f });
    delete sd.restartWaiter; r.updatedAt = iso(); persist(r);
    for (const o of left) {
      Object.assign(o.selfDeploy, { restart: 'coalesced', restartWaiter: r.id, restartRetries: attempt, note: `restart pending (coalesced with ${r.id})` });
      persist(o);
    }
    const x = await Promise.resolve(restart({ cwd: sd.live, waitMin: c.deploy.restartWaitMin, log: f.log, exit: f.exit, pid: f.pid })).catch((e) => ({ ok: false, error: e?.message }));
    if (x?.ok === true) return { retried: true, attempt };
    const err = redact(String(x?.error || 'launch failed')).slice(0, 300);
    sd.restart = 'launch_failed'; r.restartError = err; r.updatedAt = iso(); persist(r);
    return { retried: false, reason: `retry launch failed: ${err}` };
  }
  // A merge the lane could not deploy because the live checkout was not on the target (detached, edited) is deployed again once
  // the checkout is healthy (owner 2026-12-03: today it needed a hand fast-forward + safe-restart). Only the newest such request
  // per repo runs (its deploy pulls everything before it); the older ones are marked covered. Never while a deploy is running.
  // -> id of the request deployed again, or null.
  async function retryRefusedDeploys() {
    if (stopped) return null;
    const refused = [...reqs.values()].filter((x) => x.state === 'deploy_failed' && x.selfDeploy?.checkout && !x.deployCoveredBy && !x.deployRetried);
    for (const repo of new Set(refused.map((x) => x.repo))) {
      const c = repoCfg(repo); if (c?.deploy?.kind !== 'self') continue;
      if ([...reqs.values()].some((x) => x.repo === repo && x.state === 'running')) continue;
      const mine = refused.filter((x) => x.repo === repo).sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt)));
      const r = mine[0], live = c.deploy.liveCheckout;
      const L = (args) => git(args, { cwd: live, timeoutMs: 60_000 });
      const st = await L(['status', '--porcelain', '--untracked-files=no']);
      if (st.code !== 0 || st.out.trim()) continue;   // still edited: stays refused, the manager has the commands
      let branch = (await L(['symbolic-ref', '-q', '--short', 'HEAD'])).out.trim();
      if (!branch) {
        const head = (await L(['rev-parse', 'HEAD'])).out.trim();
        await L(['fetch', '-q', c.remote]);
        if ((await L(['merge-base', '--is-ancestor', head, `${c.remote}/${c.target}`])).code !== 0) continue;   // not an ancestor: never touched
      } else if (branch !== c.target) continue;
      for (const o of mine.slice(1)) { o.deployCoveredBy = r.id; persist(o); }
      r.deployRetried = (r.deployRetried || 0) + 1; r.endedAt = null; r.reason = null;
      transition(r, 'running', {}, {});
      try { await selfDeploy(r, c); } catch (e) { transition(r, 'deploy_failed', { reason: `deploy retry failed: ${e?.message}` }); }
      return r.id;
    }
    return null;
  }
  function selfFail(r, outcome, reason, tail = '') {
    const sd = r.selfDeploy;
    sd.phase = 'done'; sd.outcome = outcome;
    const moved = sd.prevSha && sd.newSha && sd.prevSha !== sd.newSha;
    transition(r, 'deploy_failed', { reason, tail: tailOf(tail), rollback: moved ? sd.rollback : null });
  }
  function selfDone(r) {
    const sd = r.selfDeploy;
    sd.phase = 'done'; sd.outcome = 'deployed';
    r.deployed = { id: null, version: short(sd.newSha), env: 'live', scope: 'self', previous: sd.prevSha };
    journalDeploy(r, repoCfg(r.repo), { env: 'live', scope: 'self', rollback: sd.prevSha !== sd.newSha ? sd.rollback : null });
    if (repoCfg(r.repo)?.testAfter && r.sha) r.testAfter = 'pending';   // run by start() once the restart is done (testAfterDeploy)
    transition(r, 'deployed', { reason: null, rollback: sd.prevSha !== sd.newSha ? sd.rollback : null });
    if (r.testAfter === 'pending') testAfterSoon(r.repo);   // no restart came (nothing changed): it runs here; a restart cuts it and start() runs it again
    return lastTold;
  }

  async function selfDeploy(r, c) {
    const live = c.deploy.liveCheckout;
    const L = (args, o) => git(args, { cwd: live, timeoutMs: 120_000, ...o });
    // a superseded merge deploys the green tip that carries it; otherwise exactly the tested merge
    const dsha = r.deploySha || r.sha;
    const prior = r.selfDeploy?.prevSha || null;   // resumed mid-deploy: the service still runs the sha seen first
    const sd = r.selfDeploy = { phase: 'checking', live, prevSha: null, newSha: null, expectedSha: null, outcome: null, rollback: null };
    persist(r);
    const chk = await step(r, 'deploy-check', async () => {
      const head = await rev(r, c, 'HEAD', live);
      if (!head) return { ok: false, tail: `${live} is not a git checkout` };
      const st = await L(['status', '--porcelain', '--untracked-files=no']);
      if (st.code !== 0) return { ok: false, tail: st.err || st.out };
      const dirty = st.out.split('\n').filter(Boolean).map((l) => l.slice(3));
      let branch = (await L(['symbolic-ref', '-q', '--short', 'HEAD'])).out.trim();
      // Self-heal (owner 2026-12-03): a live checkout (detached, or on another branch) whose HEAD is an ancestor of the target and has no tracked edits is
      // reversible and safe to put back on the target (an unknown session ran `git checkout origin/main` there and every deploy
      // was refused). Any other state (dirty tracked files, HEAD not an ancestor, another branch) still refuses, with the commands.
      let healed = null;
      const wasOn = branch;
      if (branch !== c.target && !dirty.length) {   // detached, or another branch (a codex session switched it, 2026-12-03)
        await L(['fetch', '-q', c.remote], { timeoutMs: 180_000 });
        const anc = (await L(['merge-base', '--is-ancestor', head, `${c.remote}/${c.target}`])).code === 0;
        if (anc) {
          const co = await L(['checkout', '-q', c.target]);
          if (co.code === 0) {
            await L(['merge', '--ff-only', '-q', `${c.remote}/${c.target}`]);
            branch = (await L(['symbolic-ref', '-q', '--short', 'HEAD'])).out.trim();
            if (branch === c.target) healed = { from: head, to: await rev(r, c, 'HEAD', live), branch: wasOn };
          }
        }
      }
      if (healed) {
        const why = `the live checkout ${live} was on ${healed.branch ? `branch ${healed.branch}` : 'a detached HEAD'} at ${short(healed.from)} (an ancestor of ${c.target}, no tracked edits): put back on ${c.target} at ${short(healed.to)}`;
        jr({ decision_id: `lane-live-reattach-${r.id}`, kind: 'deploy', ts: iso(), question: `Put the detached live checkout back on ${c.target}?`, chosen: 'git checkout',
          rationale: why, evidence: [`HEAD ${short(healed.from)} is an ancestor of ${c.remote}/${c.target}`, 'no tracked changes (untracked files do not count)'],
          confidence: null, reversible: true, rollback: healed.branch ? `git -C ${live} checkout ${healed.branch}` : `git -C ${live} checkout --detach ${short(healed.from)}`, session: r.session, repo: r.repo, branch: r.branch, request: r.id });
        sendItem({ key: `lane:live-reattach:${r.repo}:${short(healed.from)}`, title: `${r.repo}: the live checkout was detached, the lane put it back on ${c.target}`, priority: 'default', body: why });
        sd.reattached = { from: short(healed.from), to: short(healed.to) }; persist(r);
      }
      const fix = branch === c.target ? '' : ` Restore it: git -C ${live} checkout ${c.target} && git -C ${live} merge --ff-only ${c.remote}/${c.target} (only when HEAD is an ancestor of ${c.target} and no tracked file is edited), then re-request.`;
      return { ok: !dirty.length && branch === c.target, tail: dirty.join('\n'), info: { head, dirty, branch, fix } };
    });
    const ci = chk.info || {};
    if (ci.dirty?.length) sd.checkout = true;
    if (ci.dirty?.length) return selfFail(r, 'deploy_refused', `deploy refused: the live checkout ${live} has uncommitted changes to tracked files: ${ci.dirty.slice(0, 10).join(', ')}${ci.dirty.length > 10 ? ', …' : ''}`, chk.tail);
    if (!chk.ok) { sd.checkout = true; return selfFail(r, 'deploy_refused', ci.head ? `deploy refused: the live checkout ${live} is on ${ci.branch || 'a detached HEAD'}, not ${c.target}.${ci.fix || ''}` : `deploy refused: ${chk.tail || 'cannot read the live checkout'}`, chk.tail); }
    sd.prevSha = prior || ci.head;
    // Never reset --hard: detach the live checkout on the previous sha, then revert the merge on the target through the lane.
    sd.rollback = `git -C ${live} checkout --detach ${short(sd.prevSha)} && cd ${live} && scripts/safe-restart.sh; then revert on ${c.target} through the lane: git revert -m 1 ${short(r.mergeSha)}`;
    persist(r);

    const pull = await step(r, 'deploy-pull', async () => {
      // exactly the tested merge: never whatever the target is now (it may carry commits nobody tested).
      // The one exception is a superseded merge: the newer tip was green, so the tip is what gets deployed.
      if (!dsha) return { ok: false, tail: 'the request has no merge sha' };
      const f = await fetchRetryLock(() => L(['fetch', '-q', c.remote], { timeoutMs: 180_000 }), { sleep });
      if (f.code !== 0) return { ok: false, tail: f.err || f.out };
      if ((await L(['merge-base', '--is-ancestor', dsha, `${c.remote}/${c.target}`])).code !== 0) return { ok: false, tail: `${c.remote}/${c.target} no longer contains the tested merge ${short(dsha)} (rewound or rewritten)` };
      const x = await L(['merge', '--ff-only', '-q', dsha], { timeoutMs: 180_000 });
      return { ok: x.code === 0, tail: x.err || x.out };
    });
    if (!pull.ok) return selfFail(r, 'deploy_refused', `deploy refused: could not fast-forward ${live} to the tested merge ${short(dsha)}`, pull.tail);
    sd.newSha = await rev(r, c, 'HEAD', live); persist(r);
    if (dsha && (await L(['merge-base', '--is-ancestor', dsha, 'HEAD'])).code !== 0) {
      return selfFail(r, 'deploy_failed', `the live checkout pulled ${short(sd.newSha)}, which does not contain the merge ${short(dsha)}: not restarted`);
    }

    if (sd.newSha !== sd.prevSha && (await L(['diff', '--name-only', sd.prevSha, sd.newSha, '--', 'package-lock.json'])).out.trim()) {
      const inst = await step(r, 'deploy-install', async (setLive) => {
        const res = await run(INSTALL_CMD, { cwd: live, timeoutMs: 15 * 60_000, onData: setLive });
        return { ok: res.code === 0 && !res.timedOut, tail: res.out };
      });
      if (!inst.ok) return selfFail(r, 'install_failed', `${INSTALL_CMD} failed in ${live} at ${short(sd.newSha)}: NOT restarted, the service still runs ${short(sd.prevSha)}`, inst.tail);
    }

    // Best effort, on every pull: a failure is recorded and never blocks the deploy (the installed-copies daily check reports drift).
    if (cliCopy) {
      try {
        if (refreshCopy(path.join(live, 'scripts/integrate'), cliCopy)) { sd.cliCopy = 'updated'; persist(r); }
      } catch (e) { sd.cliCopy = 'failed'; persist(r); log('installed integrate not refreshed', r.id, e?.message); }
    }

    // Docs-only pull (owner 2026-11-14): the service reads no doc at start, so the checkout is updated and nothing restarts.
    if (sd.newSha !== sd.prevSha && await docsOnlyRange(r, c, sd.prevSha, sd.newSha, live)) {
      r.docsOnly = true;
      Object.assign(sd, { restart: 'skipped', note: 'docs-only: pulled, no restart' });
      selfDone(r);
      return;
    }

    const syn = await step(r, 'deploy-syntax', async () => {
      const res = await run(`${sq(process.execPath)} --check server.js`, { cwd: live, timeoutMs: 60_000 });
      return { ok: res.code === 0 && !res.timedOut, tail: res.out };
    });
    if (!syn.ok) return selfFail(r, 'check_failed', `node --check server.js FAILED in ${live} at ${short(sd.newSha)}: NOT restarted, the service still runs ${short(sd.prevSha)}`, syn.tail);

    // The lease registry runs outside the ghosty deploy (bug-73b62192): a merged change to its files is installed there by
    // scripts/registry-install.sh (no deploy running, backup, node --check, restart, round trip, rollback). Best effort: a
    // failure or a running deploy is recorded and raised, never blocks the ghosty restart; the script is idempotent, so the next
    // request or a manual run finishes it.
    if (sd.newSha !== sd.prevSha && (await L(['diff', '--name-only', sd.prevSha, sd.newSha, '--', ...REGISTRY_FILES])).out.trim()) {
      const reg = await step(r, 'registry-install', async (setLive) => {
        const res = await run(`sh ${sq(path.join(live, 'scripts/registry-install.sh'))}`, { cwd: live, timeoutMs: 5 * 60_000, onData: setLive });
        return { ok: res.code === 0 && !res.timedOut, tail: res.out };
      });
      sd.registry = reg.ok ? 'installed' : 'not_installed';
      if (!reg.ok) {
        sd.note = 'registry files NOT installed (a deploy was running or the install failed): run scripts/registry-install.sh';
        try { managerItem({ key: `integration:${r.id}:registry-install`, title: `Integration ${r.id}: lease registry files not installed`, priority: 'high', body: redact(String(reg.tail || '')).slice(-300) }); } catch { /* best effort */ }
      }
      persist(r);
    }

    // The restart is the LAST step and ends this process: the request is marked done (deployed), persisted and told (feed,
    // manager event, session notice) first, so the restart can neither lose nor re-run it. A launch failure is recorded as
    // `restartError` and raised as a manager item; the outcome stays `deployed`.
    // One waiter: a safe-restart this lane launched that is still waiting restarts into whatever the live checkout holds then,
    // which is the sha pulled just now, so no second waiter is launched.
    const pw = pendingWaiter(r.id);
    if (pw) {
      Object.assign(sd, { expectedSha: sd.newSha, restartAt: iso(), restart: 'coalesced', restartWaiter: pw.id, note: `restart pending (coalesced with ${pw.id})` });
      const told = selfDone(r);
      await Promise.race([told, new Promise((res) => setTimeout(res, 15_000).unref?.())]);
      return;
    }
    const f = restartFiles(r);
    fs.mkdirSync(path.dirname(f.log), { recursive: true, mode: 0o700 });
    fs.rmSync(f.exit, { force: true }); fs.rmSync(f.log, { force: true }); fs.rmSync(f.pid, { force: true });
    Object.assign(sd, { expectedSha: sd.newSha, restartAt: iso(), restart: 'scheduled', note: 'restart scheduled via safe-restart', ...f });
    const told = selfDone(r);
    await Promise.race([told, new Promise((res) => setTimeout(res, 15_000).unref?.())]);   // the notice goes out before the service stops
    const x = await Promise.resolve(restart({ cwd: live, waitMin: c.deploy.restartWaitMin, log: f.log, exit: f.exit, pid: f.pid })).catch((e) => ({ ok: false, error: e?.message }));
    if (x?.ok === true) return;
    const err = redact(String(x?.error || 'launch failed')).slice(0, 300);
    sd.restart = 'launch_failed'; r.restartError = err; r.updatedAt = iso(); persist(r);
    log('self deploy restart launch failed', r.id, err);
    try {
      Promise.resolve(managerItem({ key: `integration:${r.id}:restart-error`, title: `Integration ${r.id}: live restart NOT launched`, priority: 'high',
        body: `${short(sd.newSha)} is pulled and checked in ${live} but scripts/safe-restart.sh could not be launched (${err}). The service still runs ${short(sd.prevSha)}; restart it with scripts/safe-restart.sh.`.slice(0, 600), url: '/?integration=1' })).catch((e) => log('manager item failed', e?.message));
    } catch (e) { log('manager item failed', e?.message); }
  }

  // The content of the branch that the target does not have yet: the paths of the branch whose content differs from the target's. A
  // branch whose content is already in the target - a second request for a branch that was merged, a branch that merged the target
  // into itself - brings nothing: it must not ask an approval for code that is already live (owner 2026-12-03, the round that made
  // the integration faster).
  async function bringsNothing(r, c) {
    const nm = await G(r, c, ['diff', '--name-only', `${c.remote}/${c.target}...${r.branchSha}`]);
    const paths = String(nm.out || '').split('\n').filter(Boolean);
    if (!paths.length) return true;   // the branch changes nothing at all
    const d = await G(r, c, ['diff', '--name-only', `${c.remote}/${c.target}`, r.branchSha, '--', ...paths]);
    return !String(d.out || '').split('\n').filter(Boolean).length;
  }

  // Fetch, resolve the branch, and run the merge floor (evaluate). -> true when the branch is already in the target.
  async function prepareMerge(r, c) {
    await fetch(r, c);
    const branchSha = await step(r, 'resolve', async () => {
      if (r.branch === c.target) return { ok: false, tail: 'the branch is the target' };
      const sha = await rev(r, c, `${c.remote}/${r.branch}`);
      return { ok: !!sha, tail: sha ? '' : `${c.remote}/${r.branch} does not exist (push the branch first)`, info: { sha } };
    });
    if (!branchSha.ok) throw new Ret(branchSha.tail);
    r.branchSha = branchSha.info.sha;
    // on the docs side lane: a tip that moved since the pick must still be docs only (it merges beside a code turn)
    if (r.side && r.branchSha !== r.side.sha) {
      const nm = await G(r, c, ['diff', '--name-only', `${c.remote}/${c.target}...${r.branchSha}`]);
      if (nm.code !== 0 || !sidePaths(String(nm.out || '').split('\n').filter(Boolean), c)) throw new Ret('the branch gained a non-doc change while on the docs side lane: request it again (it then waits its turn)');
    }
    // An approval covers the commit that was returned for approval: a different tip is evaluated without it.
    if (r.approvedBy && r.approvedSha && r.approvedSha !== r.branchSha) {
      r.approvalStale = { approvedSha: r.approvedSha, at: iso() };
      delete r.approvedBy; delete r.approvedAt; delete r.approvedSha; delete r.ownerApproval; delete r.migrationApplied; delete r.migrationAppliedBy; delete r.migrationAppliedAt;
      persist(r);
    }
    const alreadyIn = (await G(r, c, ['merge-base', '--is-ancestor', r.branchSha, `${c.remote}/${c.target}`])).code === 0;
    if (!alreadyIn) {
      // A V2 task branch merges only with the owner's SHA-bound integration grant in the task store (OWNER_DECISIONS §11.1); no store, no merge.
      const tm = TASK_BRANCH_RE.exec(r.branch);
      if (tm && !(taskGrant && await Promise.resolve(taskGrant(tm[1], r.branchSha)).catch(() => false))) throw new Ret(`${r.branch} at ${r.branchSha.slice(0, 12)}: no integration grant for this SHA in the V2 task store; the owner approves the merge of this exact SHA first`);
      // The content of the branch may already be in the target: nothing to approve, nothing to merge (the tip is not an ancestor of
      // the target, so the check above did not see it).
      if (await bringsNothing(r, c)) { r.alreadyMerged = true; r.bringsNothing = true; persist(r); return true; }
      await evaluate(r, c);
    }
    return alreadyIn;
  }

  async function processRequest(r) {
    const c = cfgOf(r);
    if (!c) { transition(r, 'returned', { reason: `repo ${r.repo} is not configured` }); return; }
    if (r.state === 'queued') { r.startedAt = iso(); r.steps = []; r.attempt = 0; transition(r, 'running', {}, {}); }
    else {
      r.resumed = (r.resumed || 0) + 1; emit(r, { kind: 'resumed', state: 'running', final: false });
      await ui.stopLeftover?.(r.id)?.catch((e) => log('ui review leftover', r.id, e.message));   // before any of its trees is dropped or rebuilt
    }
    try {
      if (!r.pushed) {
        // restart check: a recorded merge may already be on the remote (the push step finished but was not recorded)
        if (r.mergeSha) {
          let landed = false;
          try { await fetch(r, c); landed = await contains(r, c, r.mergeSha); } catch (e) { if (!(e instanceof Ret)) throw e; landed = (await knownTip(r, c)) === r.mergeSha; }   // fetch down: read the remote tip
          if (landed) { markPushed(r); r.sha = (r.release?.sha && await contains(r, c, r.release.sha).catch(() => false)) ? r.release.sha : r.mergeSha; persist(r); }
        }
      }
      if (!r.pushed && r.revertOf) { await fetch(r, c); await mergeAndPush(r, c, null); }
      else if (!r.pushed) {
        await prepareMerge(r, c);
        await mergeAndPush(r, c, r.branchSha);
      }
      await afterMerge(r, c);
    } catch (e) { if (e instanceof Defer) deferRequest(r, e); else failRequest(r, e); }
  }

  // Once the merge is pushed: CI and the deploy outside the lane when they can be (tails), else inline.
  async function afterMerge(r, c) {
    // Throughput (owner 2026-11-01): once the merge is pushed the next request may start. CI and a registry deploy wait outside the
    // lane (`tails`): the deploy has its own queue, and the lane held up to 12 min per request for it. A self deploy restarts this
    // very service and stays inline.
    if (r.pushed && c.deploy?.kind !== 'self' && (c.ci || r.deployScope) && !(r.alreadyMerged && !r.deployExplicit)) {
      tails.add(r.id);
      const job = afterPush(r, c).catch((e) => failRequest(r, e)).finally(() => { tails.delete(r.id); tailJobs.delete(job); if (!stopped) kick(r.repo); });
      tailJobs.add(job);
      return;
    }
    await afterPush(r, c);
  }

  function failRequest(r, e) {
    if (e instanceof Ret) {
      if (e.reason === 'lane stopped') { /* leave running: resumed at next start */ }
      else if (r.pushed) transition(r, 'merged', { reason: null, warning: e.reason, tail: e.tail });
      else transition(r, 'returned', { reason: e.reason, tail: e.tail, ...(e.extra || {}) });
    } else {
      log('lane error', r.id, e?.stack || e);
      if (r.pushed) transition(r, 'merged', { warning: `lane error after push: ${redact(e?.message)}`, tail: tailOf(e?.message) });
      else transition(r, 'returned', { reason: `lane error: ${redact(e?.message)}`, tail: tailOf(e?.message) });
    }
  }

  // Does the commit a deploy built (`ref`: a sha, or the target's name) contain this request's merge? Unknown is no.
  async function carries(r, c, ref) {
    const mine = r.deploySha || r.sha;
    if (!mine || !ref) return false;
    const at = ref === c.target ? `${c.remote}/${c.target}` : ref;
    if (!(await rev(r, c, at))) await G(r, c, ['fetch', c.remote]);   // a commit the lane clone has not seen yet
    return (await G(r, c, ['merge-base', '--is-ancestor', mine, at])).code === 0;
  }
  // Ride another request's deploy only when that costs no waiting: it is already asked of the registry (ahead of ours in the queue)
  // or done, covers our scope and its commit contains this merge. A request still queued or merging is never waited for (until
  // 2026-11-29 up to 5 min, mostly for nothing): ours is asked at once and the registry coalesces the queued ones of a scope.
  // Asking ours after a newer commit's deploy was asked could also put the older commit back. -> { id, deployed } | null
  async function rideDeploy(r, c) {
    if (r.deployId || !deploys) return null;   // our own deploy is already requested
    const asked = [...reqs.values()].filter((x) => x.id !== r.id && x.repo === r.repo && !x.revertOf && x.pushed && x.deployId && x.deployScope
      && scopeCovers(x.deployScope, r.deployScope) && (!FINAL.includes(x.state) || (x.state === 'deployed' && x.seq > r.seq))).sort((a, b) => a.seq - b.seq);
    for (const x of asked) {
      let d = x.deployed;
      if (!d) {
        const built = x.deploySha || x.sha;
        if (!(await carries(r, c, built))) continue;
        const w = await Promise.resolve(deploys.wait(x.deployId)).catch(() => null);
        if (w?.ok !== true) continue;   // it did not deploy: ask our own
        d = { id: w.coalescedInto || x.deployId, version: w.version ?? null, env: c.deploy.env, scope: x.deployScope, sha: w.coalescedInto ? w.coveredRef : built };
      }
      if (scopeCovers(d.scope, r.deployScope) && await carries(r, c, d.sha)) return { id: x.id, deployed: d };
    }
    return null;
  }

  // Docs-only fast path (owner 2026-11-14, "a doc-only update should be almost instant"): every file of a..b is a doc
  // (merge-policy isDocFile; convention files such as VERSION.txt do not count). Unknown (no sha, git error) is never docs-only.
  async function docsOnlyRange(r, c, a, b, cwd) {
    if (!a || !b || a === b) return false;
    const x = await git(['diff', '--name-only', '-z', a, b], { cwd: cwd || c.clone, timeoutMs: 60_000 });
    if (x.code !== 0) return false;
    const real = x.out.split('\0').filter(Boolean).filter((f) => !isConvention(f, resolvable(c)));
    return real.length > 0 && real.every(isDocFile);
  }

  // The merge is on the target: CI, then the deploy. Nothing here returns the request or reverts anything.
  async function afterPush(r, c) {
    // suggestion 3: the lane never applies a migration. Said once to the manager here, and to the session in its result line.
    if (r.unappliedMigrations?.length && !r.alreadyMerged && !r.migrationApplied) {
      sendItem({ key: `lane:migration-unapplied:${r.id}`, title: `${r.repo}: ${r.branch} merged migration ${r.unappliedMigrations.join(', ')}, not applied`, priority: 'default', url: '/?integration=1',
        body: `${r.id} merged ${r.unappliedMigrations.join(', ')} into ${c.target} at ${String(r.sha || '').slice(0, 12)}. The lane does not apply migrations: until ${r.session || 'the session'} applies it to each database that runs this code, the code and the database differ.` });
    }
    // from here the merge is on the target: nothing below returns the request or reverts anything
    // A docs-only merge waits for neither CI nor a registry deploy (nothing runs a doc); the next code deploy carries it.
    // A self deploy still pulls the live checkout (selfDeploy skips the restart itself for a docs-only range).
    if (!r.revertOf && c.deploy?.kind !== 'self' && (c.ci || r.deployScope) && await docsOnlyRange(r, c, r.targetBase, r.sha)) {
      r.docsOnly = true;
      transition(r, 'merged', { reason: r.deployScope ? `docs-only: deploy ${r.deployScope} skipped (the next code deploy carries it)` : null });
      return;
    }
    if (c.ci && !(r.ci === 'success')) {
      const ciRes = await waitCi(r, c);
      if (!ciRes.ok) {
        // A CANCELLED run on a commit that is no longer the target tip was SUPERSEDED: a newer commit landed on the target
        // and GitHub cancelled this run. CI runs on that newer tip, so this is not red and the session has nothing to fix.
        // A cancelled run on the CURRENT tip, a failure, a timeout: the current red behaviour.
        const tip = ciRes.info?.status === 'cancelled' ? await supersedeTip(r, c, r.sha) : null;
        if (!tip) { transition(r, 'merged_ci_red', { reason: ciRes.info?.timedOut ? `CI did not finish: ${ciRes.tail}` : 'CI red on the merge commit', tail: ciRes.tail }); return; }
        r.supersededBy = tip; persist(r);
        // The deploy gate waits for the newer tip's CI: the tip carries this merge, so the tip is what gets deployed.
        const wantsDeploy = !!r.deployScope || (c.deploy?.kind === 'self' && !(r.alreadyMerged && !r.deployExplicit));
        const tipRes = wantsDeploy
          ? await waitCi(r, c, tip, { name: 'ci-tip', record: false })
          : { ok: false, info: { status: 'not-watched' }, tail: `CI on the newer tip ${tip.slice(0, 12)} carries the verification` };
        if (!tipRes.ok) {
          if (wantsDeploy) r.deployHeld = true;   // the deploy asked for waits for the newer tip's CI
          transition(r, 'merged_ci_superseded', { reason: `superseded by ${tip.slice(0, 12)}${wantsDeploy ? `: the newer tip's CI is ${tipRes.info?.status || 'not green'}` : ': CI runs on the newer tip'}`, tail: tipRes.tail });
          return;
        }
        r.deploySha = tip;   // the green tip carries this merge: the deploy goes to the tip, not to the cancelled commit
      }
    }
    // a re-request of a branch that was already on the target changes nothing: it does not restart the service unless --deploy was explicit
    if (r.alreadyMerged && !r.deployExplicit) { transition(r, 'merged', { reason: r.deployScope ? `deploy pending: ${r.deployScope}` : null }); return; }
    if (c.deploy?.kind === 'self') { await selfDeploy(r, c); return; }
    if (r.deployScope) {
      const cover = await rideDeploy(r, c);
      if (cover) { journalDeploy(r, c, { env: c.deploy.env, scope: cover.deployed.scope, coveredBy: cover.id }); await finishDeployed(r, c, { deployed: cover.deployed, coveredBy: cover.id }); return; }
      const d = await doDeploy(r, c);
      if (!d.ok) { transition(r, 'deploy_failed', { reason: `deploy failed: ${d.tail}`, tail: d.tail }); return; }
      journalDeploy(r, c, { env: c.deploy.env, scope: r.deployScope });
      await finishDeployed(r, c); return;
    }
    transition(r, 'merged', { reason: null });
  }

  // Approval identity (2026-10-20): only a manager session may claim an approval. A working session once approved its own
  // update_core change by passing `--approved-by manager`; the claim is now checked against the requesting session's name.
  // Without `managerSessions` (tests, older wiring) every caller is treated as the manager: today's behaviour, unchanged.
  const isManagerSession = (session) => {
    if (!managerSessions) return true;
    let names; try { names = managerSessions(); } catch { return false; }
    return Array.isArray(names) && !!session && names.includes(session);
  };
  // Who makes an approval claim: the session the route identified for the request (`claimant`, null when it could not), else the
  // session named on the request (callers that identify nobody: tests, older wiring).
  const claimantOf = (input, session) => (Object.hasOwn(input, 'claimant') ? input.claimant : session);
  // The commit an approval covers: the tip the lane evaluated when it last returned this branch for approval. null when the
  // branch's latest request was not such a return (an approval given ahead of any evaluation covers the tip the lane resolves).
  const reviewedRequest = (r) => {
    const last = [...reqs.values()].filter((x) => x !== r && !(x.early && x.outcome !== 'needs_approval') && x.repo === r.repo && x.branch === r.branch && x.target === r.target && x.state !== 'queued' && x.state !== 'running')
      .sort((a, b) => (b.seq || 0) - (a.seq || 0))[0];
    return last && last.state === 'returned' && last.outcome === 'needs_approval' && last.branchSha ? last : null;
  };
  const reviewedSha = (r) => reviewedRequest(r)?.branchSha || null;
  // Tell the manager once that a session tried to approve for it. One event per request id: a re-request that repeats the same
  // claim (a coalesce while queued) must not fill the feed.
  function managerItemRefusal(r, refused) {
    const who = refused.session || 'an unnamed session';
    try {
      Promise.resolve(managerItem({ key: `lane:self-approval:${r.id}`,
        title: `${who} passed --approved-by on ${r.branch}`,
        body: `${who} asked for the merge floor to be skipped (approval: ${refused.by}), but an agent session cannot approve. The approval was ignored: the request is queued and evaluated as if none was given, so an infra-path or migration floor still returns it. The owner can approve it on the dashboard (Integration).`,
        priority: 'high', url: '/?integration=1' })).catch((e) => log('manager item failed', e?.message));
    } catch (e) { log('manager item failed', e?.message); }
  }
  // Fail closed (manager 2026-11-29, int-1a227c8adcc07a8a7): a manager approval covers a commit the approver read. --sha pins it
  // (the CLI checks origin's tip starts with it and sends the full sha as approveSha); with no pin it covers the commit last returned
  // for approval, or on a queued re-approval the one bound before. When the caller read origin's tip (sha) and it is another commit,
  // a push came after that read: the request is refused naming both commits, instead of queueing an approval that goes stale.
  // Nothing returned or bound yet: the tip the caller read. A caller that could not read the tip sends none: the binding stands
  // and a moved tip is approvalStale at evaluate, as before.
  // -> the sha to bind (null: none known); throws E_STATE on a mismatch. Only for an approval a manager session makes.
  function approvalBinding(input, claim, probe, open) {
    if (!input.approvedBy || !isManagerSession(claim == null ? null : String(claim))) return undefined;
    const full = (x) => (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(x || '')) ? String(x) : null);
    const pin = full(input.approveSha), tip = full(input.sha);
    const bound = pin || reviewedSha(probe) || open?.approvedSha || tip || null;   // nothing returned or bound yet: the tip read
    if (tip && bound && tip !== bound) {
      const cmd = `integrate request ${probe.branch} --repo ${probe.repo} --approved-by manager --sha ${tip.slice(0, 12)}${deployFlag(input) || deployFlag(open || reviewedRequest(probe))}`;
      throw coded('E_STATE', `approval refused: ${probe.branch} on origin is ${tip.slice(0, 12)}, but this approval covers ${bound.slice(0, 12)}${pin ? ' (your --sha)' : ' (the commit returned for approval, or approved before)'}. A push came after it: read git diff ${probe.target}...${tip.slice(0, 12)}, then ${cmd}`);
    }
    return bound;
  }
  // Apply one approval claim (--approved-by / --migration-applied) to a request: honoured -> approvedBy / migrationApplied are
  // written, refused -> they are left unset (so a floor still returns the request) and the attempt is stored as approvalRefused.
  // A request that no longer carries a claim loses the one it had, except as said below (keepable). `claim` is the session making this claim
  // (null when the caller named none): the gate reads it, not the session stored on an earlier request, so a session-less
  // caller cannot ride on the manager's name.
  // -> { honoured: boolean, refused: boolean }
  function applyApproval(r, input, claim, bound = reviewedSha(r), keepable = false) {
    const who = claim == null ? null : String(claim);
    let by = input.approvedBy ? String(input.approvedBy).slice(0, 80) : null;
    // "owner" alone is the record of the owner's own tap (ownerApprove): a typed claim may cite the owner, never be them.
    if (by && /^owner\b/i.test(by)) by = `${who || 'a request'} citing ${by}`.slice(0, 80);
    const wantsMigration = !!input.migrationApplied;
    // The owner's approval is bound to its commit (a moved tip drops it), so a plain repeat of the request (no claim of its
    // own) leaves it in place. Any claim goes through the rules below.
    if (r.ownerApproval && !by && !wantsMigration) return { honoured: false, refused: false };
    // A manager approval too (2026-11-30, int-1a22c293324637a25: a plain repeat 16 s after it dropped it and the request came
    // back for approval), more strictly: only when this repeat read the approved commit as origin's tip (none read: dropped)
    // and `keepable`: it changes neither the deploy scope nor which retest reports the note names (coalesce). The dashboard's
    // own merge handoff (manager.js) reads no tip and asks for nothing: the approval stays bound to approvedSha, which the
    // lane compares with the branch's tip before it uses it (approvalStale).
    if (keepable && !by && !wantsMigration && r.approvedBy && r.approvedSha && (input.handoff === true || input.sha === r.approvedSha)) return { honoured: false, refused: false };
    delete r.ownerApproval;
    if (!by && !wantsMigration) {
      delete r.approvedBy; delete r.approvedAt; delete r.approvedSha; delete r.migrationApplied; delete r.migrationAppliedBy; delete r.migrationAppliedAt; delete r.approvalRefused;
      return { honoured: false, refused: false };
    }
    if (!isManagerSession(who)) {
      delete r.approvedBy; delete r.approvedAt; delete r.approvedSha; delete r.migrationApplied; delete r.migrationAppliedBy; delete r.migrationAppliedAt;
      const same = r.approvalRefused && r.approvalRefused.by === (by || 'migration-applied') && r.approvalRefused.session === who;
      r.approvalRefused = { by: by || 'migration-applied', session: who, at: iso() };
      if (!same) managerItemRefusal(r, r.approvalRefused);
      return { honoured: false, refused: true };
    }
    delete r.approvalRefused;
    // The commit the approval covers was settled by approvalBinding() before any change to the request: the pinned --sha, else
    // the commit last returned for approval (or the one bound before, on a queued re-approval). null = the tip the lane resolves.
    if (by) { r.approvedBy = by; r.approvedAt = iso(); if (bound) r.approvedSha = bound; else delete r.approvedSha; } else { delete r.approvedBy; delete r.approvedSha; }
    if (wantsMigration) { r.migrationApplied = true; r.migrationAppliedBy = by; r.migrationAppliedAt = iso(); }
    else delete r.migrationApplied;
    return { honoured: !!by, refused: false };
  }

  // A second request for a branch whose request is still queued updates that entry: same id, same queue position, the newest tip,
  // the notes appended, the widest deploy scope and the newest manager flags. A coalesce restarts the settle window.
  function coalesce(r, input, v) {
    const note = input.note ? String(input.note).slice(0, 500) : null;
    // the fingerprint floor takes an approval plus a passing report named in the note: a report named later was not approved
    const reportsNamed = () => String(r.note || '').match(/[^\s"'(),]*retest-reports\/[^\s"'),]+/g) || [];
    const approvedReports = new Set(reportsNamed());
    if (note) {
      const parts = [r.note, note].filter(Boolean).flatMap((n) => String(n).split('\n')).map((l) => l.trim()).filter(Boolean);
      const merged = [...new Set(parts)].join('\n');
      r.note = merged.length > 500 ? `…${merged.slice(merged.length - 499)}` : merged;
    }
    // the queued request keeps its task; a different one is named in the reply, not dropped in silence
    const ignoredTask = isTaskId(input.task) && r.task && input.task !== r.task ? input.task : null;
    if (!r.task && isTaskId(input.task)) r.task = input.task;
    const approvedScope = r.deployScope;
    if (!r.deployScope) { r.deployScope = v.deployScope; r.deployExplicit = r.deployExplicit || v.explicit; }
    else if (v.deployScope) {   // a scope that covers the other wins; unrelated explicit scopes (frontend, then host) become full, never silently one of them
      r.deployScope = r.deployExplicit ? scopeUnion(r.deployScope, v.deployScope) : v.deployScope;
      r.deployExplicit = r.deployExplicit || v.explicit;
    }

    // --approved-by / --migration-applied attest to a request; the newest one wins, and a request that no longer carries one loses it.
    if (v.session && !r.session) r.session = v.session;
    if (v.forSession) r.forSession = v.forSession;   // the newest --for wins
    if (input.external && !r.origin) { r.origin = 'external'; r.externalLabel = String(input.external).trim().replace(/[^\w.:@ -]/g, '?').slice(0, 60); }
    if (v.worktree && !r.worktree) r.worktree = v.worktree;
    // The owner approved the request as shown: a repeat that changes what it deploys needs a new approval.
    if (r.ownerApproval && r.deployScope !== approvedScope) { delete r.ownerApproval; delete r.approvedBy; delete r.approvedAt; delete r.approvedSha; }
    const wasApproved = r.approvedBy;
    const keepable = r.deployScope === approvedScope && reportsNamed().every((p) => approvedReports.has(p));
    const ap = applyApproval(r, input, claimantOf(input, input.session), v.bound === undefined ? reviewedSha(r) : v.bound, keepable);
    r.head = /^[0-9a-f]{7,64}$/.test(String(input.sha || '')) ? String(input.sha) : null;   // the caller's tip; the lane re-reads it from the remote
    if (!r.priority) prioritise(r, r.head);
    r.settleUntil = settleUntilOf(v.key);
    markBehind(r);
    r.coalesced = (r.coalesced || 0) + 1;
    r.updatedAt = iso();
    persist(r);
    emit(r, { kind: 'coalesced', state: 'queued', final: false, coalesced: true, position: ahead(r) + 1 });
    if (ap.honoured && r.approvedBy !== wasApproved) { try { journalApproval(r, v); } catch (e) { log('journal failed', e?.message); } }
    armSettle(v.key, settleLeft(r));
    kick(v.key);
    dropIdleHold(r);
    precheck(v.key);
    return { id: r.id, position: ahead(r) + 1, repo: v.key, ...(r.task ? { task: r.task } : {}), ...(ignoredTask ? { ignoredTask } : {}), coalesced: true, duplicate: true, ...(ap.refused ? { approvalIgnored: true, approvalRefused: r.approvalRefused } : {}) };
  }
  // The approval decision record for --approved-by and the owner's tap (OWNER_DECISIONS §15); enqueue and a coalesce write one.
  function journalApproval(r, v) {
    const own = r.ownerApproval;
    journal({ kind: 'merge', decision_id: `merge-approval-${r.id}`, ts: r.approvedAt, source: 'integration-lane',
      question: own ? `Approve held request ${own.request} (${v.branch}@${own.sha.slice(0, 12)}) into ${v.target}?` : `Approve the infra-path floor reason for ${v.branch} into ${v.target}?`,
      chosen: 'approve', approvedBy: r.approvedBy, approvedAt: r.approvedAt, rationale: own
        ? `approved by owner on the dashboard (${own.identity}), for commit ${own.sha.slice(0, 12)} only; it covers a destructive migration held for it (suggestion 2); UI review, red tests, conflicts, secrets, sudoers and units still return the request`
        : 'a manager approval skips only the CI/deploy/infra-path floor reason (image/video files need no approval since 2026-11-17); secrets, migrations, sudoers, units, other binaries, red tests and conflicts still return the request',
      request: r.id, repo: v.key, branch: v.branch, target: v.target });
  }

  // ---- UI review while queued (2026-11-29) -------------------------------------------------------------------------------
  // The pre-merge UI review took ~4 min inside the serial slot and every request behind it waited (owner: "waiting 15 min to
  // integrate is wild"). A queued request that touches visual paths is merged on the current target in its own tree and
  // reviewed there, beside the worker, one at a time per repo, at the reviewer's normal priority (the slot's own reviews go
  // first). At its turn uiGate reuses that verdict only when the real merge's visual files are byte for byte the reviewed ones
  // (git diff between the two merge commits, visual paths only): the gate still judges exactly what is pushed.
  const preUi = new Map();      // repo -> { again, job }
  const preUiNow = new Map();   // request id -> the promise of its review in flight
  const PRE = (id) => `${id}-q`;
  function preReview(repo) {
    if (stopped || !started || !repoCfg(repo)?.uiReview) return;
    const open = preUi.get(repo);
    if (open) { open.again = true; return; }
    const slot = { again: false, job: null };
    preUi.set(repo, slot);
    slot.job = (async () => {
      await null;
      do {
        slot.again = false;
        for (const r of queueOrder(repo)) {
          if (stopped) return;
          const p = preReviewOne(r).catch((e) => log('queued ui review failed', r.id, e?.message));
          preUiNow.set(r.id, p);
          try { await p; } finally { preUiNow.delete(r.id); }
        }
      } while (slot.again && !stopped);
    })().finally(() => { preUi.delete(repo); if (slot.again && !stopped) preReview(repo); if (!stopped) kick(repo); });   // a call that came as the last pass ended; the picker may wait for a verdict
  }
  const visualOnly = (cfg, files) => files.filter((f) => touchesVisual(cfg, [f]));
  // `uiReviewWhileQueued` per repo (manager 2026-11-29): 'target' (default, as before: the queued review merges onto the target
  // alone, and a turn's own review stops the queued one in flight), 'stacked' (merged onto the target plus every request ahead,
  // as tests while queued are; never stopped by a turn; a fail returns the request while queued when the requests ahead bring no
  // visual file), 'off' (no queued review). Whatever the mode, the turn reuses a verdict only by the same rule (queuedReview).
  // `uiReviewLockOrder: 'priority'` per repo (manager 2026-11-29): the lane's reviews take the machine in order, in-turn, then
  // queued, then live (createReviewOrder in ui-review-lane.js); 'off' or absent: straight to the machine lock, as before
  function lockOrder(c, kind, wanted) { return c?.uiReviewLockOrder === 'priority' ? { kind, ...(wanted ? { wanted } : {}) } : {}; }
  const uiQMode = (c) => (['stacked', 'target', 'off'].includes(c?.uiReviewWhileQueued) ? c.uiReviewWhileQueued : 'target');
  async function preReviewOne(r) {
    const c = repoCfg(r.repo);
    if (!c?.uiReview || r.state !== 'queued' || r.revertOf || (r.approvedBy && !r.ownerApproval)) return;
    const mode = uiQMode(c);
    if (mode === 'off') return;
    const ahead = mode === 'stacked' ? aheadOf(r) : [];
    if (!ahead) return;   // a revert or a task branch ahead: not predicted, the turn reviews
    const branches = [...new Set([r.branch, ...ahead.map((x) => x.branch)])];
    const ls = await G(r, c, ['ls-remote', c.remote, `refs/heads/${c.target}`, ...branches.map((b) => `refs/heads/${b}`)], { timeoutMs: 60_000 });
    if (ls.code !== 0) return;
    const tip = new Map(ls.out.split('\n').map((l) => l.split('\t')).filter((x) => x.length === 2).map(([sha, ref]) => [ref, sha]));
    const at = (b) => tip.get(`refs/heads/${b}`);
    const tips = { target: at(c.target), branch: at(r.branch) };
    // the running request merges the commit it read at its start
    const plan = ahead.map((x) => [x.id, (x.state === 'running' && x.branchSha) || at(x.branch)]);
    if (!tips.target || !tips.branch || plan.some(([, sha]) => !sha)) return;
    // still good: same branch commit and the same plan ahead (stacked), or the target's visual files did not move (nothing ahead)
    const had = r.uiPre;
    // uiReviewInTurn 'never': the verdict belongs to the branch commit; main moving never reviews it again
    if (inTurnNever(c) && had?.head === tips.branch && ['pass', 'partial', 'skip', 'fail'].includes(had.verdict)) return;
    if (had?.head === tips.branch && had.base) {
      if (plan.length || had.ahead?.length) { if (stillPlanned({ head: had.head, base: had.base, ahead: had.ahead || [] }, { head: tips.branch, base: tips.target, ahead: plan })) return; }
      else {
        if (had.base === tips.target) return;
        const moved = await changedFiles(r, c, had.base, tips.target);
        if (moved && !visualOnly(c.uiReview, moved).length) return;
      }
    }
    const have = async (sha) => (await G(r, c, ['cat-file', '-e', `${sha}^{commit}`])).code === 0;
    const shas = [tips.target, tips.branch, ...plan.map(([, sha]) => sha)];
    if (!(await Promise.all(shas.map(have))).every(Boolean)) {
      const f = await G(r, c, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=',
        c.remote, `refs/heads/${c.target}`, ...branches.map((b) => `refs/heads/${b}`)]);
      if (f.code !== 0 || !(await Promise.all(shas.map(have))).every(Boolean)) return;
    }
    const diff = await G(r, c, ['diff', '--name-only', '-z', `${tips.target}...${tips.branch}`]);
    const touched = diff.code === 0 ? diff.out.split('\0').filter(Boolean) : null;
    if (touched) r.uiNeed = { head: tips.branch, visual: touchesVisual(c.uiReview, touched) };   // the picker and the batch read it
    if (!touched || !touchesVisual(c.uiReview, touched)) return;
    const wt = path.join(dir, 'wt', PRE(r.id));
    const drop = async () => { await G(r, c, ['worktree', 'remove', '--force', wt]); fs.rmSync(wt, { recursive: true, force: true }); await G(r, c, ['worktree', 'prune']); };
    await ui.stopLeftover?.(PRE(r.id));
    await drop();
    try {
      if ((await G(r, c, ['worktree', 'add', '--detach', wt, tips.target])).code !== 0) return;
      for (const [x, [, xsha]] of ahead.map((y, i) => [y, plan[i]])) {
        if (stopped || r.state !== 'queued') return;
        const onto = await rev(r, c, 'HEAD', wt);
        if (!(await mergeOnto(x, c, wt, xsha, onto, `Merge ${x.branch} into ${c.target} (integration ${x.id}, predicted)`, { resolve: false })).ok) return;   // no prediction
      }
      const stackBase = await rev(r, c, 'HEAD', wt);
      if (!stackBase) return;
      const brought = plan.length ? await changedFiles(r, c, tips.target, stackBase, wt) : [];
      if (!brought) return;
      const aheadVisual = visualOnly(c.uiReview, brought).length > 0;
      const m = await gitAs(c, ['merge', '--no-ff', '--no-edit', '-m', `queued UI review of ${r.branch}`, tips.branch], { cwd: wt, timeoutMs: 120_000 });
      if (m.code !== 0) {
        // conflicts outside the visual paths (VERSION.txt, notes) take the target's side: only the visual files are compared later
        const u = await git(['diff', '--name-only', '--diff-filter=U', '-z'], { cwd: wt });
        const cf = u.code === 0 ? u.out.split('\0').filter(Boolean) : [];
        if (!cf.length || visualOnly(c.uiReview, cf).length) return;
        if ((await git(['checkout', '--ours', '--', ...cf], { cwd: wt })).code !== 0) return;
        if ((await git(['add', '--', ...cf], { cwd: wt })).code !== 0) return;
        if ((await gitAs(c, ['commit', '--no-edit'], { cwd: wt })).code !== 0) return;
      }
      const sha = await rev(r, c, 'HEAD', wt);
      if (!sha || (r.state !== 'queued' && r.state !== 'running') || stopped) return;
      // waits its turn for the machine only while still queued: a request that started, left or was dropped stops waiting
      const res = await ui.review(c.uiReview, { id: PRE(r.id), mode: 'pre-merge', tree: wt, base: stackBase, head: sha,
        ...lockOrder(c, 'queued', () => (r.state === 'queued' || (inTurnNever(c) && (r.state === 'running' || r.uiLate === 'pending'))) && reqs.get(r.id) === r && !stopped) });
      // a review that could not run or was stopped judged nothing: the slot reviews again
      // (uiReviewInTurn 'never': a request already merged still takes it, its lateReview waits for this answer)
      if (res.verdict === 'cannot' || res.verdict === 'absent' || reqs.get(r.id) !== r || (r.state !== 'queued' && r.state !== 'running' && !(inTurnNever(c) && r.uiLate === 'pending'))) return;   // running: its gate waits for this answer
      r.uiPre = { head: tips.branch, base: tips.target, sha, at: iso(), ...(mode === 'stacked' ? { stackBase, ahead: plan, aheadVisual } : {}), ...res };
      persist(r);
      kick(r.repo);   // a verdict is ready: the picker may now take this request
      // Early fail (stacked only): the reviewed tree differs from target + this branch in no visual file, so the fail is this
      // branch's own, and the turn would fail it the same way. Only while still queued on the same tips; a fail on a tree with
      // visual files from requests ahead is left to the turn, which reviews it on the real merge.
      if (mode === 'stacked' && res.verdict === 'fail' && !aheadVisual && r.state === 'queued' && !TASK_BRANCH_RE.test(r.branch)) {
        const again = await remoteTips(r, c);
        if (!again || again.target !== tips.target || again.branch !== tips.branch || r.state !== 'queued' || reqs.get(r.id) !== r || stopped) return;
        r.uiReview = { ...res, reused: { sha, base: tips.target, at: r.uiPre.at } };
        r.early = { targetSha: tips.target, branchSha: tips.branch, at: iso() };
        transition(r, 'returned', { reason: `UI review before the merge: ${res.summary}`, tail: `found while queued (review of ${r.branch} ${tips.branch.slice(0, 12)} merged onto ${c.target} ${tips.target.slice(0, 12)})\n${uiReviewLines(res)}`, branchSha: tips.branch, outcome: 'ui_review' });
        kick(r.repo);
      }
    } finally { await drop(); }
  }
  // -> the queued review to reuse for this merge, or null. Waits for one in flight for this request; stops one for another
  // request so the slot's own review never waits for the machine lock behind it.
  async function queuedReview(r, c, sha) {
    if (inTurnNever(c)) return null;   // uiGate reads branchVerdict and never waits
    const mineNow = preUiNow.get(r.id);
    // 'target' mode stops another request's queued review so the turn never waits for the machine lock behind it; 'stacked'
    // lets it finish (it lost 3 of 5 verdicts on 11-29 to this stop): the turn waits at most for that one review
    if (uiQMode(c) !== 'stacked') for (const [id] of preUiNow) if (id !== r.id) await ui.stopLeftover?.(PRE(id));
    if (mineNow) await mineNow;
    const pre = r.uiPre;
    if (!pre?.sha || pre.head !== r.branchSha) return null;
    const d = await changedFiles(r, c, pre.sha, sha);
    if (!d || visualOnly(c.uiReview, d).length) return null;
    return pre;
  }

  // ---- tests while queued (manager 2026-11-29) ----------------------------------------------------------------------------
  // With the lane busy (19 requests/h) each request waited for every test ahead of it. A queued request is merged in its own tree
  // on the target plus every request ahead of it (the running one, then the queue order), with the real merge's rules
  // (mergeOnto), and its tests run there, one at a time per repo, at low CPU priority and with at most one big test run on the
  // host (TEST_SLOTS=1: it never takes the last ticket). At its turn the real merge reuses a green result only when both the
  // target it merged onto and the merged tree are exactly the tested trees (git tree hashes); anything else tests again as before.
  // A request ahead that ends without a push drops every result built on it and stops those runs. Off unless the repo sets
  // `testWhileQueued: true`; a red result is never reused (the turn tests again).
  const preT = new Map();       // repo -> { again, job }
  const preTNow = new Map();    // request id -> { ctl, ahead: Set of ids, p }
  const PT = (id) => `${id}-t`;
  function preTest(repo) {
    const c = repoCfg(repo);
    if (stopped || !started || !c?.testWhileQueued || !c.test) return;
    const open = preT.get(repo);
    if (open) { open.again = true; return; }
    const slot = { again: false, job: null };
    preT.set(repo, slot);
    slot.job = (async () => {
      await null;
      do {
        slot.again = false;
        for (const r of queueOrder(repo)) {
          if (stopped || slot.again) break;
          try { await preTestOne(r); } catch (e) { log('test while queued failed', r.id, e?.message); }
        }
      } while (slot.again && !stopped);
    })().finally(() => { preT.delete(repo); if (slot.again && !stopped) preTest(repo); });   // a call that came as the last pass ended
  }
  // The requests merged before r, in order: the running one not pushed yet, then the queue ahead of it. -> [x] | null (a revert
  // or a task branch ahead: not predicted)
  function aheadOf(r) {
    const run = [...reqs.values()].filter((x) => x.repo === r.repo && x.state === 'running' && !x.pushed && !tails.has(x.id));
    const q = queueOrder(r.repo); const i = q.indexOf(r);
    const ahead = [...run, ...q.slice(0, i < 0 ? 0 : i)];
    return ahead.some((x) => x.revertOf || TASK_BRANCH_RE.test(x.branch)) ? null : ahead;
  }
  // A result still matches the queue when it was built for the same commit, and the plan now is the end of the plan it was built on
  // with only pushed requests gone from its front (their merges are the target now; the turn compares the trees anyway).
  function stillPlanned(p, key) {
    if (p.head !== key.head) return false;
    const gone = p.ahead.length - key.ahead.length;
    if (gone < 0 || JSON.stringify(p.ahead.slice(gone)) !== JSON.stringify(key.ahead)) return false;
    return gone === 0 ? p.base === key.base : p.ahead.slice(0, gone).every(([id]) => reqs.get(id)?.pushed);
  }
  async function preTestOne(r) {
    const c = repoCfg(r.repo);
    if (!c?.testWhileQueued || !c.test || r.state !== 'queued' || r.revertOf || TASK_BRANCH_RE.test(r.branch)) return;
    const ahead = aheadOf(r);
    if (!ahead) return;
    if ([r, ...ahead].some(isCloudRequest)) return;   // a cloud branch's code runs only in its own sandboxed turn
    const branches = [...new Set([r.branch, ...ahead.map((x) => x.branch)])];
    const ls = await G(r, c, ['ls-remote', c.remote, `refs/heads/${c.target}`, ...branches.map((b) => `refs/heads/${b}`)], { timeoutMs: 60_000 });
    if (ls.code !== 0) return;
    const tip = new Map(ls.out.split('\n').map((l) => l.split('\t')).filter((p) => p.length === 2).map(([sha, ref]) => [ref, sha]));
    const at = (b) => tip.get(`refs/heads/${b}`);
    // the running request merges the commit it read at its start
    const plan = ahead.map((x) => [x.id, (x.state === 'running' && x.branchSha) || at(x.branch)]);
    const key = { base: at(c.target), head: at(r.branch), ahead: plan };
    if (!key.base || !key.head || plan.some(([, sha]) => !sha)) return;
    if (r.preTest && stillPlanned(r.preTest, key)) return;
    const have = async (sha) => (await G(r, c, ['cat-file', '-e', `${sha}^{commit}`])).code === 0;
    const shas = [key.base, key.head, ...plan.map(([, sha]) => sha)];
    if (!(await Promise.all(shas.map(have))).every(Boolean)) {
      await G(r, c, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=',
        c.remote, `refs/heads/${c.target}`, ...branches.map((b) => `refs/heads/${b}`)]);
      if (!(await Promise.all(shas.map(have))).every(Boolean)) return;
    }
    const wt = path.join(dir, 'wt', PT(r.id));
    const tmpDir = path.join(dir, 'tmp', PT(r.id));
    const drop = async () => { await G(r, c, ['worktree', 'remove', '--force', wt]); fs.rmSync(wt, { recursive: true, force: true }); await G(r, c, ['worktree', 'prune']); fs.rmSync(tmpDir, { recursive: true, force: true }); };
    const ctl = new AbortController();
    const still = () => !stopped && !ctl.signal.aborted && reqs.get(r.id) === r && r.state === 'queued';
    let done;
    const now = { ctl, ahead: new Set(plan.map(([id]) => id)), p: new Promise((res) => { done = res; }) };
    preTNow.set(r.id, now);
    const t0 = Date.now();
    try {
      await drop();
      if ((await G(r, c, ['worktree', 'add', '--detach', wt, key.base])).code !== 0) return;
      for (const [x, [, sha]] of ahead.map((y, i) => [y, plan[i]])) {
        if (!still()) return;
        const onto = await rev(r, c, 'HEAD', wt);
        const m = await mergeOnto(x, c, wt, sha, onto, `Merge ${x.branch} into ${c.target} (integration ${x.id}, predicted)`, { resolve: false });
        if (!m.ok) return;   // the request ahead will not merge as planned: no prediction
      }
      const base = await rev(r, c, 'HEAD', wt);
      const m = await mergeOnto(r, c, wt, key.head, base, `Merge ${r.branch} into ${c.target} (integration ${r.id}, tested while queued)`);
      if (!m.ok || !still()) return;
      const tree = (await git(['rev-parse', 'HEAD^{tree}'], { cwd: wt })).out.trim();
      const baseTree = (await git(['rev-parse', `${base}^{tree}`], { cwd: wt })).out.trim();
      if (!tree || !baseTree) return;
      const low = (cmd) => `nice -n 15 sh -c ${sq(cmd)}`;
      if (fs.existsSync(path.join(wt, 'package-lock.json'))) {
        const i = await run(low(INSTALL_CMD), { cwd: wt, timeoutMs: c.testTimeoutMin * 60_000, env: { CI: '1' }, signal: ctl.signal });
        if (i.code !== 0 || i.timedOut || !still()) return;
      }
      const rec = readsFile(PT(r.id));
      const res = await loggedRun(r, `${r.id}.queued.log`, low(withReads(c.test, wt, rec)), { cwd: wt, timeoutMs: c.testTimeoutMin * 60_000, signal: ctl.signal,
        env: { GHOSTY_STATE_DIR: tmpDir, CI: '1', V2_BASE_SHA: base, TEST_SLOTS: '1' } });
      const reads = takeReads(rec);
      if (!still()) return;
      if (res.code !== 0 || res.timedOut) { log('test while queued red, the turn tests again', r.id); return; }
      r.preTest = { ...key, baseTree, tree, ok: true, ms: Date.now() - t0, at: iso(), ...(reads ? { reads } : {}) };
      persist(r);
    } finally {
      await drop().catch(() => {});
      if (preTNow.get(r.id) === now) preTNow.delete(r.id);
      done();
    }
  }
  // At the turn: -> the result to reuse for the merged tree in wt, or null. A run still going for this request is stopped (the
  // turn never waits for it).
  async function queuedTest(r, c, wt, targetSha, branchSha) {
    const now = preTNow.get(r.id);
    if (now) { now.ctl.abort(); await now.p; }
    const p = r.preTest;
    if (!p?.ok || p.head !== branchSha) return null;
    const tree = async (x) => { const o = await git(['rev-parse', `${x}^{tree}`], { cwd: wt }); return o.code === 0 ? o.out.trim() : null; };
    const [b, h] = await Promise.all([tree(targetSha), tree('HEAD')]);
    return b && h && b === p.baseTree && h === p.tree ? p : null;
  }
  // x ended without a push: every stacked UI verdict built on it is dropped and reviewed again (the turn's reuse rule would refuse
  // it anyway when the visual files differ; this only gets the new review going early).
  function dropQueuedReviews(x) {
    let any = false;
    for (const y of reqs.values()) if (y !== x && y.repo === x.repo && y.uiPre?.ahead?.some(([id]) => id === x.id)) { delete y.uiPre; persist(y); any = true; }
    if (any) preReview(x.repo);
  }
  // x ended without a push: every result and run built on it (or for it) is dropped.
  function dropQueuedTests(x) {
    let any = false;
    for (const y of reqs.values()) {
      if (y.repo === x.repo && y.preTest?.ahead?.some(([id]) => id === x.id)) { delete y.preTest; persist(y); any = true; }
    }
    for (const [id, n] of preTNow) if (id === x.id || n.ahead.has(x.id)) { n.ctl.abort(); any = true; }
    if (any) preTest(x.repo);
  }

  // ---- early conflict return (2026-11-28: 113 of 169 queue minutes went on requests that could never merge) ----------------
  // At enqueue and after each push to the target, every QUEUED request is merged on paper (git merge-tree: no checkout, no ref
  // moved) and its conflicts are sorted by the real merge's own rules. Only a file outside the conventions / union / regenerate
  // files returns it early; any doubt or error leaves it queued for the real merge. Runs beside the worker, never awaited by it.
  const checks = new Map();   // repo -> { again, job }
  function precheck(repo) {
    if (stopped || !started) return;
    preReview(repo);
    preTest(repo);
    const open = checks.get(repo);
    if (open) { open.again = true; return; }
    const slot = { again: false, job: null };
    checks.set(repo, slot);
    slot.job = (async () => {
      await null;   // the caller (enqueue, the worker's push) goes on first
      do {
        slot.again = false;
        for (const r of [...reqs.values()].filter((x) => x.repo === repo && x.state === 'queued')) {
          try { await precheckOne(r); } catch (e) { log('conflict precheck failed', r.id, e?.message); }
        }
      } while (slot.again && !stopped);
    })().finally(() => checks.delete(repo));
  }
  // A revert not yet pushed changes the target in a way that can remove a conflict.
  const revertOpen = (repo) => [...reqs.values()].some((x) => x.repo === repo && x.revertOf && !FINAL.includes(x.state) && !x.pushed);
  // The remote's tips of the target and the branch. -> { target, branch } | null (either one unknown)
  async function remoteTips(r, c) {
    const want = [`refs/heads/${c.target}`, `refs/heads/${r.branch}`];
    const x = await G(r, c, ['ls-remote', c.remote, ...want], { timeoutMs: 60_000 });
    if (x.code !== 0) return null;
    const at = new Map(x.out.split('\n').map((l) => l.split('\t')).filter((p) => p.length === 2).map(([sha, ref]) => [ref, sha]));
    const [target, branch] = want.map((w) => at.get(w));
    return target && branch ? { target, branch } : null;
  }
  async function precheckOne(r) {
    const c = repoCfg(r.repo);
    const state = () => JSON.stringify([r.state, r.updatedAt, r.coalesced || 0, r.approvedBy || null]);
    const before = state();
    // untouched: anything but a still-queued request; reverts; V2 task branches (the grant is asked first)
    const mine = () => !stopped && reqs.get(r.id) === r && state() === before && !revertOpen(r.repo);
    if (!c || r.state !== 'queued' || r.revertOf || TASK_BRANCH_RE.test(r.branch) || !mine()) return;
    const tips = await remoteTips(r, c);
    if (!tips) return;
    // queue order: an approval's priority holds for its commit only
    if (hasPriority(r) && r.priority.sha !== tips.branch) { r.priority.stale = iso(); persist(r); }
    // an approval of another commit is the real flow's to answer
    if (r.approvedBy && r.approvedSha && r.approvedSha !== tips.branch) return;
    const have = async (sha) => (await G(r, c, ['cat-file', '-e', `${sha}^{commit}`])).code === 0;
    if (!(await have(tips.target)) || !(await have(tips.branch))) {
      // objects only (empty refmap, no FETCH_HEAD, no gc): the worker's refs and clone state are not touched
      const f = await G(r, c, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=',
        c.remote, `refs/heads/${c.target}`, `refs/heads/${r.branch}`]);
      if (f.code !== 0 || !(await have(tips.target)) || !(await have(tips.branch))) return;
    }
    // already merged (nothing to merge: picked early, queueOrder), or not answerable
    const anc = (await G(r, c, ['merge-base', '--is-ancestor', tips.branch, tips.target])).code;
    if (anc === 0) { if (r.inTarget?.sha !== tips.branch && mine()) { r.inTarget = { sha: tips.branch, at: iso() }; persist(r); kick(r.repo); } return; }
    if (r.inTarget) { delete r.inTarget; persist(r); }
    if (anc !== 1) return;
    // queue order: "fast" is read from the changed paths of this tip
    if (c.fastLane !== false && c.deploy?.kind !== 'self') {
      const nm = await G(r, c, ['diff', '--name-only', `${tips.target}...${tips.branch}`]);
      const names = String(nm.out || '').split('\n').filter(Boolean);
      const fast = nm.code === 0 && fastPaths(names, c);
      if (fast) r.fast = { sha: tips.branch, at: iso() }; else delete r.fast;
      if (fast && sideOn(c) && sidePaths(names, c)) { r.docsSide = { sha: tips.branch, at: iso() }; queueMicrotask(() => kickSide(r.repo)); } else delete r.docsSide;
    }
    const asked = { ...r, branchSha: tips.branch };   // r itself is written only when the request is returned
    // Moved under the check (the session's own fix, an approval): the next check or the real run decides.
    const settledStill = async () => { const again = await remoteTips(r, c); return !!again && again.target === tips.target && again.branch === tips.branch && mine(); };
    const returnNow = (reason, tail, extra) => {
      r.early = { targetSha: tips.target, branchSha: tips.branch, at: iso() };
      transition(r, 'returned', { reason, tail, branchSha: tips.branch, ...extra });
      kick(r.repo);   // the head of the queue may have changed
    };
    const files = await conflictFiles(r, c, tips);
    if (files) {
      const unowned = classify(c, files.filter((f) => !isConvention(f, c.conventions))).other;
      const lists = unowned.length ? await listMerge(r, c, unowned, tips.target, tips.branch) : new Map();
      const other = unowned.filter((f) => !lists.has(f));   // only these are the session's to resolve
      if (other.length) {
        if (!(await settledStill())) return;
        // owner 2026-12-04: a cheap resolver gets its chance at the real merge (a few hundred tokens against a session round trip of
        // ~150k). The request stays queued; if the resolution fails it comes back to its session, as before.
        if (!resolverOn(r)) {
          const at = `${c.target} ${tips.target.slice(0, 12)}`;
          returnNow(`merge conflict outside convention files: ${other.join(', ')}`,
            `found while queued (dry-run merge of ${r.branch} ${tips.branch.slice(0, 12)} into ${at}); merge ${c.remote}/${c.target} into your branch, resolve, push and request again\n${other.join('\n')}`, { conflicts: other });
          return;
        }
      }
    }
    if (r.approvedBy) return;
    // The evaluation reads the clone's tracking ref of the target, which this check never moves: behind the remote it would
    // count the target's own commits as the branch's, so then the real run asks.
    const tracked = async () => (await G(r, c, ['rev-parse', '--verify', '--quiet', `refs/remotes/${c.remote}/${c.target}`])).out.trim() === tips.target;
    if (!(await tracked())) return;
    const e = await floorOf(asked, c);
    const reasons = Array.isArray(e?.reasons) ? e.reasons : [];
    const infra = e?.verdict !== 'merge' && e?.infra?.only ? e.infra.files : null;
    const a = (await fingerprintAsk(asked, c)) || (infra ? await infraAsk(asked, c, infra, reasons) : null);
    if (!a || !(await tracked()) || !(await settledStill())) return;
    r.branchSha = tips.branch;
    recordReview(r, e); journalVerdict(r, c, e, reasons);
    if (a.item) askItem(a.item);
    returnNow(a.reason, a.tail, a.extra);
  }
  // A paper merge of the two tips. -> the conflicted files | null (clean, or not answerable)
  async function conflictFiles(r, c, tips) {
    // a merge attribute can make the real merge (in a worktree of the target) differ from this one: leave it to the real merge
    for (const sha of [tips.target, tips.branch]) {
      if ((await G(r, c, ['grep', '-q', '-E', 'merge|binary', sha, '--', ':(glob)**/.gitattributes'])).code !== 1) return null;
    }
    const m = await G(r, c, ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', tips.target, tips.branch]);
    if (m.code !== 1) return null;   // 0 = clean; anything else = no answer
    const files = [...new Set(m.out.split('\0').slice(1).filter(Boolean))];
    return files.some((f) => f.includes('~')) ? null : files;   // a renamed-aside path (file/directory conflict): the names may differ from the real merge's
  }

  // The next queued request for a repo whose settle window has ended; null while the head one is still settling.
  function nextQueued(repo) { return queueOrder(repo).find((x) => settled(x)) || null; }
  // How long until the head queued request for a repo may be picked (0 when one is ready).
  const settleWait = (repo) => { const head = queueOrder(repo)[0]; return head ? settleLeft(head) : 0; };
  // ---- picking: off-turn UI review (TASK-276 G2) and batches ---------------------------------------------------------------
  // `readiness(x)` -> { ready, visual }: may x take the turn now? A visual request whose UI verdict is not ready is not (its review
  // is in flight or planned), unless it was skipped `uiReviewMaxSkips` times. visual: true / false when the lane knows whether the
  // branch touches visual paths (r.uiNeed, set by the queued review pass), null when it does not.
  async function readiness(x, c) {
    if (!c?.uiReview || x.revertOf || (x.approvedBy && !x.ownerApproval)) return { ready: true, visual: false };
    const tips = await remoteTips(x, c).catch(() => null);
    if (!tips) return { ready: true, visual: null };
    let visual = x.uiNeed?.head === tips.branch ? x.uiNeed.visual : null;
    if (visual === null && x.state === 'queued') visual = await visualNeed(x, c, tips);
    if (!offTurnOn(c) || visual === false || (x.uiSkips || 0) >= maxSkips(c)) return { ready: true, visual };
    if (x.uiPre?.head === tips.branch && UI_VERDICTS.includes(x.uiPre.verdict)) return { ready: true, visual };
    if (preUiNow.has(x.id) || preUi.has(x.repo)) return { ready: false, visual };   // a review is running or still to be planned
    return { ready: true, visual };   // nothing is coming: the turn reviews as today
  }
  // Does the branch touch a visual path? Read here, not from the review pass: that one is serial and may be busy with a long review.
  // -> true | false | null (unknown); remembered on the request for this branch commit
  async function visualNeed(x, c, tips) {
    try {
      const have = async (sha) => (await G(x, c, ['cat-file', '-e', `${sha}^{commit}`])).code === 0;
      if (!(await have(tips.target)) || !(await have(tips.branch))) {
        await G(x, c, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=', c.remote, `refs/heads/${c.target}`, `refs/heads/${x.branch}`]);
        if (!(await have(tips.target)) || !(await have(tips.branch))) return null;
      }
      const d = await G(x, c, ['diff', '--name-only', '-z', `${tips.target}...${tips.branch}`]);
      if (d.code !== 0) return null;
      const visual = touchesVisual(c.uiReview, d.out.split('\0').filter(Boolean));
      x.uiNeed = { head: tips.branch, visual };
      return visual;
    } catch { return null; }
  }
  const uiHold = new Set();   // repos whose settled requests all wait for a UI verdict: the verdict (or a push) kicks again
  // -> { r, rd: Map(id -> readiness) } | null. First ready settled request in queue order; the ones passed over count a skip.
  async function pickNext(repo) {
    const c = repoCfg(repo);
    const rd = new Map();
    const skipped = [];
    for (const x of queueOrder(repo).filter(settled)) {
      const d = await readiness(x, c);
      if (stopped || x.state !== 'queued') continue;
      rd.set(x.id, d);
      if (d.ready) {
        for (const y of skipped) { y.uiSkips = (y.uiSkips || 0) + 1; persist(y); }
        return { r: x, rd };
      }
      skipped.push(x);
    }
    if (skipped.length) uiHold.add(repo);
    return null;
  }
  // Does the lane know, without asking the remote, that x needs no UI review? false = known not visual (or no UI review at all),
  // null = unknown or visual. r.uiNeed is read by the queued review pass or by readiness(); processBatch checks it against the tip.
  const noUiNeeded = (x, c) => !c?.uiReview || x.revertOf || (x.approvedBy && !x.ownerApproval) || x.uiNeed?.visual === false;
  // The requests that go with r in one tree: the settled ones right behind it in queue order, none needing a UI review, ordinary
  // merges only. A visual or unknown one stops the batch (it keeps its place).
  // Returns an array when nothing needs asking (no follower), else a promise: a lone request takes no extra turn of the event loop.
  function gatherBatch(r, c) {
    const max = batchMaxOf(c);
    const known = async (x) => {   // is it known that x needs no UI review? ask the remote once if not
      if (noUiNeeded(x, c)) return true;
      if (x.uiNeed?.visual === true) return false;
      const tips = await remoteTips(x, c).catch(() => null);
      return !!tips && (x.uiNeed?.head === tips.branch ? x.uiNeed.visual : await visualNeed(x, c, tips)) === false;
    };
    const basic = (x) => x.state === 'queued' && settled(x) && !x.revertOf && !TASK_BRANCH_RE.test(x.branch)
      && !isCloudRequest(x) && !x.side && !x.approvedBy && !x.inTarget && !x.docsSide;
    const fit = async (x) => basic(x) && await known(x);
    const q = queueOrder(r.repo); const i = q.indexOf(r);
    if (max <= 1 || !basic(r) || !q[i + 1] || !basic(q[i + 1])) return [r];
    return (async () => {
      if (!(await fit(r))) return [r];
      const group = [r];
      for (const x of q.slice(i + 1)) { if (group.length >= max || !(await fit(x))) break; group.push(x); }
      return group;
    })();
  }
  const kickAgain = new Set();
  function kick(repo) {
    if (stopped || !started) return;
    if (workers.has(repo)) { kickAgain.add(repo); return; }   // asked while the picker works (it may have read the queue before this one came)
    const p = (async () => {
      // a resumed running request first, then FIFO
      for (;;) {
        if (stopped) return;
        uiHold.delete(repo);
        let r = [...reqs.values()].find((x) => x.repo === repo && x.state === 'running' && !x.side && !tails.has(x.id));
        let group = null;
        if (!r) {
          const c = repoCfg(repo);
          // only the off-turn picker asks the remote (and waits); without it the pick is as synchronous as it always was
          const pick = offTurnOn(c) ? await pickNext(repo) : (() => { const x = nextQueued(repo); return x ? { r: x } : null; })();
          r = pick?.r;
          if (r && r.state === 'queued') { group = c ? gatherBatch(r, c) : [r]; if (group instanceof Promise) group = await group; }
        }
        if (!r) { if (uiHold.has(repo)) return; const wait = settleWait(repo); if (wait > 0) armSettle(repo, wait); return; }   // a queued request is still settling, or waits for its UI verdict
        if (r.state === 'queued') { for (const x of group || [r]) picked(x); queueMicrotask(() => kickSide(repo)); }   // a code turn starts: docs behind it may go beside it
        if (group && group.length > 1) await processBatch(group);
        else await processRequest(r);
        if (stopped && !FINAL.includes(r.state)) return;
      }
    })().catch((e) => log('worker died', repo, e?.message)).finally(() => { workers.delete(repo); const again = kickAgain.delete(repo); if (!stopped && (again || (!uiHold.has(repo) && settleWait(repo) <= 0 && nextQueued(repo)))) kick(repo); });
    workers.set(repo, p);
  }

  // The docs side worker: one per repo, beside the main one. It takes a queued .md-only request (r.docsSide, read by the paper merge
  // at its tip) only while a code turn is in service; an idle main worker takes it at once anyway. Its own clone: the turn's git
  // locks are never shared. A request whose tip moved, or the clone that cannot be made, stays in the normal queue.
  const sideBroken = new Map();   // repo -> time the side clone failed (retried after 30 min)
  const sideFit = (x) => x.state === 'queued' && !!x.docsSide?.sha && settled(x) && !x.revertOf && !TASK_BRANCH_RE.test(x.branch) && !(isCloudRequest(x) && !x.approvedBy);
  const codeTurn = (repo) => [...reqs.values()].some((x) => x.repo === repo && x.state === 'running' && !x.side && !tails.has(x.id));
  async function ensureSideClone(repo) {
    const c = repoCfg(repo), sc = sideCfg(c);
    if (fs.existsSync(path.join(sc.clone, '.git'))) return true;
    const url = await git(['remote', 'get-url', c.remote], { cwd: c.clone });
    if (url.code !== 0 || !url.out.trim()) return false;
    const tmpClone = `${sc.clone}.tmp-${process.pid}`;
    fs.rmSync(tmpClone, { recursive: true, force: true });
    // a local clone hardlinks the objects: seconds, and no network
    const x = await git(['clone', '-q', '--no-checkout', '--origin', c.remote, c.clone, tmpClone], { cwd: path.dirname(c.clone), timeoutMs: 15 * 60_000 });
    const y = x.code === 0 && await git(['remote', 'set-url', c.remote, url.out.trim()], { cwd: tmpClone });
    if (!y || y.code !== 0) { fs.rmSync(tmpClone, { recursive: true, force: true }); return false; }
    fs.renameSync(tmpClone, sc.clone);
    return true;
  }
  function kickSide(repo) {
    const key = `${repo}:docs`;
    if (stopped || !started || workers.has(key) || !sideOn(repoCfg(repo)) || now() - (sideBroken.get(repo) || -Infinity) < 30 * 60_000) return;
    const p = (async () => {
      for (;;) {
        if (stopped) return;
        let r = [...reqs.values()].find((x) => x.repo === repo && x.side && x.state === 'running' && !tails.has(x.id));
        if (!r) {
          if (!codeTurn(repo)) return;
          r = queueOrder(repo).find(sideFit);
          if (!r) return;
          const sha = r.docsSide.sha;
          if (!(await ensureSideClone(repo).catch(() => false))) { sideBroken.set(repo, now()); log('docs side lane: no side clone', repo); return; }
          const tips = await remoteTips(r, sideCfg(repoCfg(repo)));
          if (r.state !== 'queued' || stopped) continue;   // the main worker took it meanwhile
          if (!tips || tips.branch !== sha) { delete r.docsSide; continue; }   // moved: the next paper merge reads it again
          r.side = { at: iso(), sha }; picked(r);
        }
        await processRequest(r);
        if (stopped && !FINAL.includes(r.state)) return;
      }
    })().catch((e) => log('docs side worker died', repo, e?.message)).finally(() => { workers.delete(key); });
    workers.set(key, p);
  }

  // The service restarts with KillMode=process (sessions survive it), so the old server's lane runs keep going in
  // <state>/integration/wt: their result goes nowhere and they slow the run that replaces them (a VirtualPyTest test ran
  // twice at once after a restart, 2026-11-29). Stop only groups a lane run recorded (createDefaultRun groupsDir) whose
  // leader is the same process (start time) and still leads that group, started by another server. Never a parent, never a
  // group found by its cwd: an outside killer that signalled a parent ended the tmux server and 27 sessions (2026-11-29).
  function stopOrphanRuns() { return groupsDir ? stopOwnLeftRuns(groupsDir, { log }) : 0; }
  const api = {
    // Load the log and resume: running requests continue, queued ones start. Safe to call once.
    start() {
      load(); started = true; stopped = false; writeHold();
      if (!realertTimer) { realertTimer = setInterval(() => { realertApprovals().catch((e) => log('approval reminder failed', e?.message)); }, 60e3); realertTimer.unref?.(); }
      if (!redRunTimer) { redRunTimer = setInterval(() => { sweepRedRuns().catch((e) => log('red run check failed', e?.message)); }, 60e3); redRunTimer.unref?.(); }
      if (!retryDeployTimer) { retryDeployTimer = setInterval(() => { retryRefusedDeploys().catch((e) => log('deploy retry failed', e?.message)); }, 60e3); retryDeployTimer.unref?.(); }
      if (!mainRedTimer) { mainRedTimer = setInterval(() => { checkMainRed().catch((e) => log('main red check failed', e?.message)); }, mainRedPollMs); mainRedTimer.unref?.(); }
      for (const r of reqs.values()) if (r.state === 'running') { r.steps ||= []; }
      stopOrphanRuns();
      // a test run while queued cut by a restart left <state>/integration/wt/<id>-t: nothing waits for it
      try {
        const left = fs.readdirSync(path.join(dir, 'wt')).filter((n) => /^int-[0-9a-f]+-t$/.test(n));
        for (const n of left) fs.rmSync(path.join(dir, 'wt', n), { recursive: true, force: true });
        if (left.length) for (const c of new Set(Object.values(cfgAll().repos || {}).map((x) => x.clone))) git(['worktree', 'prune'], { cwd: c }).catch(() => {});
      } catch { /* no wt dir yet */ }
      // a live-page review cut by a restart: run it again (within two hours of the deploy; older ones are dropped)
      for (const r of reqs.values()) {
        if (r.state !== 'deployed' || r.uiLive !== 'pending') continue;
        const c = repoCfg(r.repo);
        if (!c || now() - (Date.parse(r.endedAt) || 0) > 2 * 3600e3) { delete r.uiLive; persist(r); liveUnchecked(r, !c ? 'its repo is no longer in integration.json, so the review cut by a restart was not run again' : 'a restart cut the review more than 2 h after the deploy, so it was not run again'); continue; }
        const job = reviewLive(r, c).catch((e) => log('live ui review', r.id, e?.message)).finally(() => tailJobs.delete(job));
        tailJobs.add(job);
      }
      // a test after the deploy still open at a restart (every self-deploy restarts this process): take that run's result, else run it again
      for (const repo of new Set([...reqs.values()].filter((x) => x.testAfter === 'pending').map((x) => x.repo))) testAfterSoon(repo);
      // a review after the merge cut by a restart: run it again (within two hours of the push)
      for (const r of reqs.values()) {
        if (r.uiLate !== 'pending' || !r.pushed) continue;
        const c = repoCfg(r.repo);
        if (!c?.uiReview || now() - (Date.parse(r.times?.mergedAt || r.endedAt) || 0) > 2 * 3600e3) { delete r.uiLate; persist(r); liveUnchecked(r, 'a restart cut the UI review after the merge and it was not run again'); continue; }
        startLate(r, c);
      }
      for (const repo of new Set([...reqs.values()].filter((x) => x.state === 'queued' || x.state === 'running').map((x) => x.repo))) { kick(repo); kickSide(repo); precheck(repo); }
      return this;
    },
    // Stop taking work. Does not wait for a step in flight (a hung test must not hang shutdown): await idle() for that.
    stop() { stopped = true; if (redRunTimer) { clearInterval(redRunTimer); redRunTimer = null; } if (realertTimer) { clearInterval(realertTimer); realertTimer = null; } if (mainRedTimer) { clearInterval(mainRedTimer); mainRedTimer = null; } if (retryDeployTimer) { clearInterval(retryDeployTimer); retryDeployTimer = null; } for (const t of settleTimers.values()) clearTimeout(t); settleTimers.clear(); for (const t of afterTimers.values()) clearTimeout(t); afterTimers.clear(); },
    // The approval reminders, once (the timer calls it every minute; tests call it directly).
    realertApprovals, sweepRedRuns, retryRefusedDeploys,
    aiIdle: () => Promise.all([...aiJobs]),   // the AI approver reads in flight (tests)
    // The outside-push check for main_red returns, once (the timer calls it every mainRedPollMs).
    checkMainRed,
    // Queue order of a repo's queued requests (ids), as the picker will take them.
    queueOrder: (repo) => queueOrder(repo).map((x) => x.id),
    // Resolves when every worker has gone idle (tests, graceful shutdown).
    async idle() { while (workers.size || tailJobs.size || cleanups.size || checks.size || preUi.size || preT.size || preTNow.size) await Promise.allSettled([...[...preT.values()].map((x) => x.job), ...[...preTNow.values()].map((x) => x.p), ...workers.values(), ...tailJobs, ...cleanups, ...[...checks.values()].map((x) => x.job), ...[...preUi.values()].map((x) => x.job)]); },
    // (done-check O) the session's merged requests since `sinceMs`: [{ id, repo, branch, files, subjects }] (files of the merge vs the target it joined).
    async mergedFor(session, sinceMs = 12 * 3600e3) {
      const out = [];
      for (const r of reqs.values()) {
        if (r.session !== session || !r.mergeSha || !r.targetBase || (r.state !== 'merged' && r.state !== 'deployed')) continue;
        const at = Date.parse(r.times?.mergedAt || r.endedAt || '') || 0;
        if (now() - at > sinceMs) continue;
        const c = repoCfg(r.repo); let files = [], subjects = [], patch = null;
        if (c) {
          const d = await git(['diff', '--name-only', r.targetBase, r.mergeSha], { cwd: c.clone });
          if (d.code === 0) files = d.out.split('\n').filter(Boolean);
          // proof-risk.js: the content of the web UI part of the diff (-U0, capped), to tell a cosmetic change from a fix / feature
          const ui = files.filter((f) => /(^|\/)(?:frontend|public|web|ui|client|webapp)\/.*\.(?:tsx|ts|jsx|js|mjs|vue|svelte|css|scss|html)$/i.test(f)).slice(0, 60);
          if (ui.length) { const pd = await git(['diff', '-U0', r.targetBase, r.mergeSha, '--', ...ui], { cwd: c.clone }); if (pd.code === 0) patch = pd.out.slice(0, 400000); }
          const g = await git(['log', '--format=%s', '-n', '30', `${r.targetBase}..${r.mergeSha}`], { cwd: c.clone });
          if (g.code === 0) subjects = g.out.split('\n').filter(Boolean);
        }
        out.push({ id: r.id, repo: r.repo, branch: r.branch, files, subjects, patch, mergedAt: r.times?.mergedAt || null, deployedAt: r.times?.deployedAt || r.times?.deployDoneAt || null });
      }
      return out;
    },
    // (owner 2026-12-04) what one merged request changed: the files of the merge vs the target it joined, and the -U0 diff of the
    // web UI part of it. The wake that asks a session for a browser check reads it, so a cosmetic change is not asked for one.
    // -> { files, patch } | null (nothing merged, or the clone cannot tell).
    async proofOf(id) {
      const r = reqs.get(id);
      if (!r || !r.mergeSha || !r.targetBase) return null;
      const c = repoCfg(r.repo);
      if (!c) return null;
      const d = await git(['diff', '--name-only', r.targetBase, r.mergeSha], { cwd: c.clone });
      if (d.code !== 0) return null;
      const files = d.out.split('\n').filter(Boolean);
      const ui = files.filter(isFrontendFile).slice(0, 60);
      let patch = null;
      if (ui.length) { const pd = await git(['diff', '-U0', r.targetBase, r.mergeSha, '--', ...ui], { cwd: c.clone }); if (pd.code === 0) patch = pd.out.slice(0, 400000); }
      return { files, patch };
    },
    // (tester-worker.js) what landed for a task: its merged requests, and the developer's merged since `sinceMs` whatever task they carry
    // (2026-11-30: a developer passed the earlier round's --task, and the tester was not shown the merge with the work).
    // -> oldest first [{ id, repo, branch, task, mergeSha, commits: [{ sha, message }] }]; commits = what the merge brought into its target
    async landedFor({ task = null, session = null, sinceMs = null } = {}) {
      const mergedAt = (r) => Date.parse(r.times?.mergedAt || r.endedAt || '') || 0;
      const mine = [...reqs.values()].filter((r) => r.mergeSha && !r.revertOf && !['returned_after_deploy', 'cancelled'].includes(r.state)
        && ((task && r.task === task) || (session && sinceMs != null && (r.forSession || r.session) === session && mergedAt(r) >= sinceMs)))
        .sort((a, b) => mergedAt(a) - mergedAt(b)).slice(-30);
      const out = [];
      for (const r of mine) {
        const c = repoCfg(r.repo);
        const g = c && r.targetBase ? await git(['log', '--no-merges', '--format=%H%x1f%B%x1e', '-n', '30', `${r.targetBase}..${r.mergeSha}`], { cwd: c.clone }) : null;
        const commits = g?.code === 0 ? g.out.split('\x1e').map((x) => x.trim()).filter(Boolean).map((x) => { const [sha, message = ''] = x.split('\x1f'); return { sha, message }; }) : [];
        out.push({ id: r.id, repo: r.repo, branch: r.branch, task: r.task || null, mergeSha: r.mergeSha, commits });
      }
      return out;
    },
    config: () => cfgAll(),
    repoKeys: () => Object.keys(cfgAll().repos),

    // { repo?, branch, session?, deploy?, note?, by? } -> { id, position, repo }. Throws E_INVALID / E_NOT_FOUND.
    // `owner` is set by ownerApprove() only: no HTTP body reaches this argument.
    enqueue(input = {}, owner = null, ai = null) {
      const { repos } = cfgAll();
      const key = input.repo;
      if (!key || !repos[key]) throw coded(key ? 'E_NOT_FOUND' : 'E_INVALID', key ? `repo ${key} is not configured` : 'repo required');
      const c = repos[key];
      let branch = String(input.branch ?? '').trim().replace(/^refs\/heads\//, '').replace(new RegExp(`^${c.remote}/`), '');
      if (!BRANCH_RE.test(branch) || branch.includes('..') || branch.endsWith('/') || branch.endsWith('.lock')) throw coded('E_INVALID', 'invalid branch name');
      if (branch === c.target) throw coded('E_INVALID', `the branch is the target (${c.target}): work on a branch`);
      let deployScope = null;
      if (input.deploy && c.deploy?.kind !== 'self') {   // a self deploy follows every merge: no scope to ask for
        if (!c.deploy) throw coded('E_INVALID', `repo ${key} has no deploy configured`);
        deployScope = input.deploy === true ? c.deploy.defaultScope : String(input.deploy);
        if (!SCOPES.has(deployScope)) throw coded('E_INVALID', `deploy scope must be one of ${[...SCOPES].join(', ')}`);
      }
      const session = input.session == null ? null : String(input.session).slice(0, 120);
      // --for <session>: the session that gets the wake (the route has checked it exists); the requester is told too. Absent = the requester.
      const forSession = typeof input.forSession === 'string' && /^[\w.:@-]{1,120}$/.test(input.forSession) ? input.forSession : null;
      const worktree = typeof input.worktree === 'string' && path.isAbsolute(input.worktree) ? input.worktree.slice(0, 500) : null;
      // Coalesce (2026-10-20): a second request for a branch whose first is still QUEUED updates that entry instead of queueing a
      // second merge of the same branch (one branch merged 3 times in 3 minutes restarted the target CI three times). Same repo +
      // branch + target only, and never a revert (it merges a different commit by construction).
      const open = [...reqs.values()].find((x) => x.state === 'queued' && x.repo === key && x.branch === branch && x.target === c.target && !x.revertOf);
      const bound = approvalBinding(input, claimantOf(input, session), { repo: key, branch, target: c.target }, open);   // throws before any change
      let logged = null;
      try { logged = cloudBranch(key, branch) || null; } catch (e) { log('cloud log read failed', e?.message); }
      if (logged) logged = String(logged).replace(/^cloud-/i, '').replace(/[^\w.:@-]/g, '?').slice(0, 60);
      if (open && logged && !open.cloudLog) { open.cloudLog = logged; persist(open); }
      if (open) return coalesce(open, input, { key, branch, target: c.target, session, forSession, worktree, deployScope, explicit: !!input.deploy, bound });
      const seq = Math.max(0, ...[...reqs.values()].map((x) => x.seq || 0)) + 1;
      const external = typeof input.external === 'string' && input.external.trim() ? input.external.trim().replace(/[^\w.:@ -]/g, '?').slice(0, 60) : null;   // Mac/cloud origin: nobody to wake (external-result.js)
      // Harness v2 step 1: the task id joins this request to the session's goal, deploy and done line (tasks.js); --task for a Mac / cloud request
      let task = isTaskId(input.task) ? input.task : null;
      // an earlier round's id typed again (2026-11-30: three requests filed under a finished round, its testers rechecked old lines).
      // A branch already filed under it, --follow-up and a Mac / cloud request keep it
      if (task && !external && input.followUp !== true && ![...reqs.values()].some((x) => x.task === task && x.repo === key && x.branch === branch)) {
        let current = null;
        try { current = staleTask(task, forSession || session); } catch (e) { log('task check failed', e?.message); }
        if (current) throw coded('E_INVALID', `${task} is an earlier task of this session, which is on ${current} now, and nothing of it is waiting. Drop --task to file this request under ${current}. Only if this branch fixes the work of ${task}: add --follow-up`);
      }
      if (!task) { try { task = taskOf(forSession || session) || null; } catch { task = null; } }
      const r = { id: `int-${now().toString(16)}${randomBytes(3).toString('hex')}`, seq, repo: key, branch, target: c.target, session, forSession, ...(task ? { task } : {}),
        ...(external ? { origin: 'external', externalLabel: external } : {}), ...(logged ? { cloudLog: logged } : {}),
        deployScope, deployExplicit: !!input.deploy, worktree, note: input.note ? String(input.note).slice(0, 500) : null, by: input.by ? String(input.by).slice(0, 80) : null,
        ...(typeof input.mainRedOf === 'string' ? { mainRedOf: input.mainRedOf, mainRedRetry: Number(input.mainRedRetry) || 1, ...(input.mainRedSince ? { mainRedSince: String(input.mainRedSince) } : {}) } : {}),
        state: 'queued', createdAt: iso(), updatedAt: iso(), startedAt: null, endedAt: null, step: null, steps: [], reason: null, tail: '',
        sha: null, branchSha: null, ci: null, deployed: null,
        settleUntil: quietBranch(key, branch, c.target) ? null : settleUntilOf(key), afterId: null };
      // --approved-by / --migration-applied: honoured only when the requesting session is a manager session (2026-10-20); a claim from
      // any other session is ignored and the request is evaluated as if none was given.
      const ap = applyApproval(r, input, claimantOf(input, session), bound === undefined ? reviewedSha(r) : bound);
      if (owner) {
        r.ownerApproval = { sha: owner.sha, request: owner.request, identity: owner.identity, at: iso() };
        r.approvedBy = 'owner'; r.approvedAt = r.ownerApproval.at; r.approvedSha = owner.sha;
      }
      // the AI approver's pass (aiApproveOne only, never a caller's input): bound to the commit the reviewer read
      if (ai && !owner) {
        r.approvedBy = String(ai.by).slice(0, 80); r.approvedAt = iso(); r.approvedSha = ai.sha;
        r.aiApproved = { by: r.approvedBy, sha: ai.sha, of: ai.of, steps: ai.steps || [], told: false };
      }
      try {
        const prev = Math.max(0, ...[...reqs.values()].filter((x) => session && x.session === session).map((x) => Date.parse(x.createdAt) || 0));
        const to = now(); r.usage = usage({ stateDir, session, worktree: r.worktree, from: Math.max(prev, to - 864e5), to });
      } catch (e) { log('usage attribution failed', e?.message); }
      prioritise(r, /^[0-9a-f]{7,64}$/.test(String(input.sha || '')) ? String(input.sha) : null);
      reqs.set(r.id, r); markBehind(r); persist(r);
      if (ap.honoured || owner || ai) { try { journalApproval(r, { key, branch, target: c.target }); } catch (e) { log('journal failed', e?.message); } }
      emit(r, { kind: 'queued', state: 'queued', final: false });
      const out = { id: r.id, position: ahead(r) + 1, repo: key, ...(r.task ? { task: r.task } : {}), ...(ap.refused ? { approvalIgnored: true, approvalRefused: r.approvalRefused } : {}) };
      kick(key);
      dropIdleHold(r);
      precheck(key);
      return out;
    },
    // The owner approves a held request from the dashboard (owner 2026-11-28). Only integration-routes' owner-only route calls
    // this. Bound to the commit the owner was shown: it must be the held one and still the branch's tip, else nothing is queued.
    // -> { id, position, repo, approvedSha }. Throws E_NOT_FOUND / E_INVALID / E_STATE.
    async ownerApprove(id, { sha, identity = 'dashboard' } = {}) {
      const held = () => {
        const o = reqs.get(id);
        if (!o) throw coded('E_NOT_FOUND', 'no such request');
        if (!awaitsApproval(o)) throw coded('E_STATE', 'this request is not waiting for an approval (only the latest request of a branch returned as "needs approval" is)');
        return o;
      };
      const o = held();
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(sha || ''))) throw coded('E_INVALID', 'sha required: the full commit being approved');
      if (sha !== o.branchSha) throw coded('E_STATE', `approval void: the held commit is ${o.branchSha.slice(0, 12)}, not ${sha.slice(0, 12)}`);
      const c = repoCfg(o.repo);
      if (!c) throw coded('E_NOT_FOUND', `repo ${o.repo} is not configured`);
      const tips = await remoteTips(o, c);
      if (!tips) throw coded('E_STATE', 'the branch tip cannot be read from the remote: nothing was approved, try again');
      if (tips.branch !== sha) throw coded('E_STATE', `approval void: ${o.branch} moved to ${tips.branch.slice(0, 12)} since it was held at ${sha.slice(0, 12)}; it needs a new request`);
      if (tips.target && (await G(o, c, ['merge-base', '--is-ancestor', sha, tips.target])).code === 0) throw coded('E_STATE', `${o.branch} at ${sha.slice(0, 12)} is already in ${c.target}: nothing to approve or queue`);
      held();   // again, with no await up to the enqueue: a second tap or a new request may have arrived
      const out = this.enqueue({ repo: o.repo, branch: o.branch, session: o.session, claimant: null, forSession: o.forSession, external: o.origin === 'external' ? o.externalLabel : null,
        worktree: o.worktree, deploy: o.deployExplicit ? o.deployScope : null, note: o.note, task: o.task, sha, by: 'owner' }, { sha, request: o.id, identity });
      askItem({ key: `lane:owner-approval:${out.id}`, title: `${o.repo}: the owner approved ${o.branch}`, priority: 'default', url: '/?integration=1',
        body: `The owner approved ${o.id} at ${sha.slice(0, 12)} on the dashboard; it is queued as ${out.id}. Do not approve or request it again.` });
      return { ...out, approvedSha: sha };
    },
    // The owner's one-tap revert of a merge the lane made: a request that reverts the merge commit (git revert -m 1) on the target, tests it and
    // pushes it like any merge. -> { id, position, repo }. Throws E_NOT_FOUND / E_INVALID.
    revert(id, { by = null, session = null } = {}) {
      const o = reqs.get(id);
      if (!o) throw coded('E_NOT_FOUND', `unknown request ${id}`);
      if (!o.pushed || !o.mergeSha || o.alreadyMerged || o.revertOf) throw coded('E_INVALID', `request ${id} has no merge commit of its own to revert`);
      const dup = [...reqs.values()].find((x) => x.revertOf === o.mergeSha && (x.state === 'queued' || x.state === 'running'));
      if (dup) return { id: dup.id, position: ahead(dup) + 1, repo: dup.repo, duplicate: true };
      const c = repoCfg(o.repo);
      if (!c) throw coded('E_NOT_FOUND', `repo ${o.repo} is not configured`);
      const seq = Math.max(0, ...[...reqs.values()].map((x) => x.seq || 0)) + 1;
      const r = { id: `int-${now().toString(16)}${randomBytes(3).toString('hex')}`, seq, repo: o.repo, branch: `revert-${o.mergeSha.slice(0, 12)}`, target: c.target, session: session ?? o.session,
        deployScope: null, deployExplicit: false, revertOf: o.mergeSha, revertOfRequest: o.id, worktree: null, note: `revert of ${o.branch} (${o.id})`, by: by ? String(by).slice(0, 80) : null,
        state: 'queued', createdAt: iso(), updatedAt: iso(), startedAt: null, endedAt: null, step: null, steps: [], reason: null, tail: '', sha: null, branchSha: null, ci: null, deployed: null };
      reqs.set(r.id, r); persist(r);
      emit(r, { kind: 'queued', state: 'queued', final: false });
      const out = { id: r.id, position: ahead(r) + 1, repo: r.repo };
      kick(r.repo);
      return out;
    },
    get: (id) => (reqs.has(id) ? view(reqs.get(id)) : null),
    // A light view of one request: no clone, no steps, no tail. The board asks for it per waiting session (2026-12-03, suggestion 1).
    // `session` / `forSession` say whose request it is: a card may only show the truth about its own request.
    brief: (id) => { const r = reqs.get(id); return r ? { id: r.id, state: r.state, branch: r.branch || null, sha: r.sha || null, at: r.endedAt || r.updatedAt || null, session: r.session || null, forSession: r.forSession || null } : null; },
    // every request stamped with this task, newest first (tester-worker.js openParts)
    ofTask: (task) => [...reqs.values()].filter((x) => task && x.task === task).sort((a, b) => b.seq - a.seq).map(view),
    // every request's repo, state and times (GET /api/integration/stats): no tails, no views
    records: () => [...reqs.values()].map((x) => ({ repo: x.repo, state: x.state, createdAt: x.createdAt, startedAt: x.startedAt, endedAt: x.endedAt })),
    // when this session's requests sat queued -> [[fromMs, toMs | null]] for the time box (status-honesty.js laneWaitOf)
    queueSpans: (name) => [...reqs.values()].filter((x) => (x.forSession || x.session) === name).map((x) => {
      const to = Date.parse(x.startedAt || x.endedAt || '');
      return [Date.parse(x.createdAt), Number.isFinite(to) ? to : x.state === 'queued' ? null : NaN];
    }).filter(([a, b]) => Number.isFinite(a) && (b === null || Number.isFinite(b))),
    // the checkout this service runs from, for a repo it deploys itself (dashboard-load.js)
    liveCheckoutOf: (key) => { const d = repoCfg(key)?.deploy; return d?.kind === 'self' ? d.liveCheckout : null; },
    // The self-deploy's restart really happened (restart-check.js saw ghosty-sessions start after it): r.times.liveAt = that start,
    // so `integrate status` says when the new code went live instead of only "restart scheduled" (2026-11-29: a load measurement
    // ran 5 min on the old code). Set once. -> boolean
    markLive(id, atMs) {
      const r = reqs.get(id);
      if (!r || !Number.isFinite(atMs) || r.times?.liveAt) return false;
      r.times = r.times || {}; r.times.liveAt = new Date(atMs).toISOString(); persist(r);
      return true;
    },
    retryRestart,
    afterRuns,
    // Newest first. state: one state or a comma list or an array.
    // An open approval hold stays in the list past `limit`. It is the latest request of its branch, returned as
    // needs_approval (the owner, after the hold expired, or a manager hold nobody has answered). A newer request of
    // that branch supersedes it (awaitsApproval). A state filter that does not include `returned` leaves it out, so
    // the running and queued reads stay those states only.
    list({ repo, state, limit = 50 } = {}) {
      const states = state ? (Array.isArray(state) ? state : String(state).split(',')) : null;
      const all = [...reqs.values()].filter((x) => (!repo || x.repo === repo) && (!states || states.includes(x.state))).sort((a, b) => b.seq - a.seq);
      const head = all.slice(0, Math.max(1, Math.min(500, Number(limit) || 50)));
      const seen = new Set(head.map((x) => x.id));
      const open = all.filter((x) => !seen.has(x.id) && awaitsApproval(x));
      return [...head, ...open].map(view);
    },
    // Who asked for what, newest first: the lease labels read this for every session on every poll, so it copies five
    // fields and never calls view() (list() there took half of the server's CPU, profiled 2026-12-06).
    holders() {
      return Array.from(reqs.values(), ({ id, deployId, session, forSession, mac }) => ({ id, deployId, session, forSession, mac })).reverse();
    },
    // Long-poll: resolves with the request when it is settled (final and no lane work left) or after timeoutMs.
    wait(id, timeoutMs = 30_000) {
      const r = reqs.get(id);
      if (!r) return Promise.resolve(null);
      if (requestSettled(r, repoCfg(r.repo))) return Promise.resolve(view(r));
      return new Promise((resolve) => {
        const set = waiters.get(id) || new Set(); waiters.set(id, set);
        const done = () => { clearTimeout(t); set.delete(done); if (!set.size) waiters.delete(id); resolve(view(reqs.get(id))); };
        const t = setTimeout(done, timeoutMs);
        set.add(done);
      });
    },
    // A queued request can be cancelled; a running one is past the point of a clean stop. A returned one (nothing merged) can be closed
    // too, so a redundant one stops asking for an approval or a retry (suggestion 4, 2026-12-03); merged or deployed code never is.
    cancel(id, { by } = {}) {
      const r = reqs.get(id);
      if (!r) throw coded('E_NOT_FOUND', 'no such request');
      if (r.state !== 'queued' && r.state !== 'returned') throw coded('E_STATE', `request is ${r.state}: only a queued or returned request can be cancelled`);
      transition(r, 'cancelled', { reason: `cancelled${by ? ` by ${String(by).slice(0, 80)}` : ''}` });
      return view(r);
    },
    // Repository key for a remote URL (credentials and .git/ssh spelling ignored), or null.
    async repoForUrl(url) {
      const want = normalizeRemoteUrl(url);
      if (!want) return null;
      for (const c of Object.values(cfgAll().repos)) {
        const u = await git(['remote', 'get-url', c.remote], { cwd: c.clone });
        if (u.code === 0 && normalizeRemoteUrl(u.out) === want) return c.key;
      }
      return null;
    },
    async repoForCwd(cwd) {
      if (!cwd || !path.isAbsolute(String(cwd))) return null;
      const u = await git(['remote', 'get-url', 'origin'], { cwd });
      return u.code === 0 ? this.repoForUrl(u.out) : null;
    },
  };
  return api;
}
