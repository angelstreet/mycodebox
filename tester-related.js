// Stage 5 tester: may a later merge of a task go without a tester (2026-11-30)? Only when every line that is not deferred has passed,
// no tester is still out since that pass, and the merge changes none of the lines the tested merges wrote. Any doubt starts one.
import { execFile } from 'node:child_process';
import { redReturn, clearedRed } from './lane-red-run.js';

const key = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Pure: does a commit message name this suggestion number ("suggestion 7", "suggestions 1, 3 and 4")? -> the row that does, or null
const SUGGESTIONS_RE = /\bsuggestions?\s+#?\d+(?:(?:\s*(?:,|&|and\b|\+)\s*)+#?\d+)*/gi;
export const namingRow = (message, n) => String(message || '').split('\n')
  .find((row) => (row.match(SUGGESTIONS_RE) || []).some((m) => m.match(/\d+/g).includes(String(n)))) || null;

// Pure: the task's events in order -> the request of the latest pass when every wanted line stands passed, else null. A pass is voided
// for a line by a later hold, deferral or tester reopen of it; any other reopen after the latest pass voids all of them.
// A failed deploy is the exception when the caller passes `failed`: it says nothing about a line, so the passes stand and its request is
// listed there (those after the latest pass), for the caller to check its never-judged code. A later pass voids the older ones, as before.
// So is a return after the deploy when the caller passes `red`: only redElsewhere() and unchanged line files may then reuse the pass.
export function standingPass({ lineTexts = [], deferred = [], events = [], runs = [], failed = null, red = null } = {}) {
  const wanted = lineTexts.map((text, i) => ({ text: key(text), n: String(i + 1) })).filter((l) => !deferred.some((d) => d.line === l.n));
  const passed = new Set();
  let last = null;
  for (const e of events) {
    if (e.kind === 'tested') {
      const all = e.verdict === 'pass' ? e.covered || (runs.find((x) => x.kind === 'run' && x.request === e.request)?.lineTexts || []).map((text) => ({ text })) : [];
      const now = [...all, ...(e.passed || [])];
      if (now.length && (failed?.size || red?.size)) { passed.clear(); failed?.clear(); red?.clear(); }
      for (const l of now) passed.add(key(l.text));
      if (now.length) last = e.request;
    } else if (e.kind === 'held') for (const l of e.lines || []) passed.delete(key(l.text));
    else if (e.kind === 'deferred' && e.until) passed.delete(key(e.lineText));
    else if (e.kind === 'reopened') {
      if (e.cause === 'tester' && e.lineText) passed.delete(key(e.lineText));
      else if (failed && e.cause === 'deploy_failed' && e.request) failed.add(e.request);
      else if (red && e.cause === 'returned_after_deploy' && e.request) red.add(e.request);
      else passed.clear();
    }
  }
  return last && wanted.length && wanted.every((l) => passed.has(l.text)) ? last : null;
}

// Pure: the event that last took a standing pass away (for the run row that says why nothing was reused), else null
export function voidedBy({ lineTexts = [], deferred = [], events = [], runs = [] } = {}) {
  let stood = null, by = null;
  for (let i = 0; i < events.length; i++) {
    const now = standingPass({ lineTexts, deferred, events: events.slice(0, i + 1), runs, failed: new Set(), red: new Set() });
    if (now) by = null; else if (stood) by = events[i];
    stood = now;
  }
  return by;
}

// Pure: is this return, still open or cleared since, only a red test run after the deploy, every failure in a named test file and none of them one of `files`?
// failingFiles is absent when any failure has no file (lane-red-run.js provableFailures); a failed UI review is about what is on screen.
export const redElsewhere = (r, files) => (redReturn(r) || clearedRed(r)) && r.uiReviewLive?.verdict !== 'fail' && !r.uiLateFail
  && !!r.testAfterResult.failingFiles?.length && !r.testAfterResult.failingFiles.some((f) => files.includes(f));

const run = (cwd, args) => new Promise((resolve, reject) => execFile('git', args, { cwd, timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
  (err, out) => (err ? reject(err) : resolve(String(out)))));

// docs and tests change no behaviour a tester looks at on live dev (and the release notes are touched by almost every merge)
const CODE = ['--', '.', ':(exclude)docs', ':(exclude)test', ':(exclude,glob)**/*.md'];
const MAX_HUNKS = 400;

// -> { related: false, why, codeFree } | { related: true, why } ; codeFree = no file outside docs, test/ and *.md.
// Throws when git cannot tell (the caller then starts a tester).
// Related = adds a code file, or "touches": changes or removes a line a tested merge wrote, or inserts between two such lines (at a file's end: after one).
export async function touchesTested({ cwd, mergeSha, passSha, testedShas = [], git = run }) {
  const has = (a, b) => git(cwd, ['merge-base', '--is-ancestor', a, b]).then(() => true, (e) => { if (e.code === 1) return false; throw e; });
  const tested = new Set();
  // a returned request's merge that was never pushed is not in git: it was never tested on the target, so it is skipped
  // instead of failing the whole check (bug-9e4dd79f: one such sha turned the skip off for every later merge of its task)
  const known = (t) => git(cwd, ['cat-file', '-e', `${t}^{commit}`]).then(() => true, () => false);
  for (const t of new Set([...testedShas, passSha])) {
    if (t !== passSha && !await known(t)) continue;
    if (!await has(t, passSha)) continue;   // merged after the pass: not what was tested
    for (const c of (await git(cwd, ['rev-list', `${t}^1..${t}`])).split('\n').filter(Boolean)) tested.add(c);
  }
  if (!tested.size) throw new Error('no tested commits found');
  if (await has(mergeSha, passSha)) throw new Error('the merge is already part of what was tested');
  const range = [`${mergeSha}^1`, mergeSha];
  const numstat = await git(cwd, ['diff', '--numstat', '--no-renames', ...range, ...CODE]);   // lists mode changes and empty files too
  if (numstat.split('\n').some((l) => l.startsWith('-\t-\t'))) throw new Error('a binary file changed');
  // a new file changes no tested line but can change behaviour (a renamed one counts too, with --no-renames)
  const added = (await git(cwd, ['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--diff-filter=A', ...range, ...CODE])).split('\n').filter(Boolean);
  if (added.length) return { related: true, why: `it adds a new code file: ${added[0]}${added.length > 1 ? ` (and ${added.length - 1} more)` : ''}` };
  const diff = await git(cwd, ['-c', 'core.quotepath=off', 'diff', '-U0', '--no-renames', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', ...range, ...CODE]);
  const hunks = [];
  let file = null, header = false;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) { header = true; file = null; continue; }
    if (header && l.startsWith('--- ')) { file = l === '--- /dev/null' ? null : l.slice(6).replace(/\t$/, ''); continue; }
    const h = /^@@ -(\d+)(?:,(\d+))? /.exec(l);
    if (h) { header = false; if (file) hunks.push({ file, at: Number(h[1]), n: h[2] === undefined ? 1 : Number(h[2]) }); }
  }
  if (hunks.length > MAX_HUNKS) throw new Error(`${hunks.length} changed places, too many to check`);
  const blames = new Map();   // file -> the commit of each line before the merge
  for (const h of hunks) {
    if (!blames.has(h.file)) {
      const out = await git(cwd, ['blame', '--porcelain', range[0], '--', h.file]);
      const lines = [];
      for (const m of out.matchAll(/^([0-9a-f]{40,}) \d+ (\d+)/gm)) lines[Number(m[2]) - 1] = m[1];
      blames.set(h.file, lines);
    }
    const lines = blames.get(h.file), mine = (i) => tested.has(lines[i - 1]);
    let hit;
    if (h.n) hit = Array.from({ length: h.n }, (_, i) => h.at + i).some(mine);
    else {
      const around = [h.at, h.at + 1].filter((i) => i >= 1 && i <= lines.length);
      hit = around.length > 0 && around.every(mine);
    }
    if (hit) return { related: true, why: `it changes tested code in ${h.file} near line ${h.at}` };
  }
  return { related: false, codeFree: !numstat.trim(), why: `it changes no line the tested merges wrote (${hunks.length} changed places in ${blames.size} existing files)` };
}

const NOT_CODE = /^docs\/|\.md$/i;
const IS_TEST = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[^/]+$|(^|\/)test_[^/]+$|_test\.[^/]+$/;
const SHOWN = 6;

// The second way to reuse a pass: the passed lines' own code and test files are as they were tested, whatever else the merge changed
// and whoever else is still out (the files are compared whole, passing merge against this one, so every merge between them counts).
// A line's files are known only for a "suggestion <n> - " line: those of the commits that name it. `landed` as landedFor gives it,
// `proof` the passing verdict's. -> { files, work: [what the proof cited, per line] } when reusable, else null (`no` is told which
// check said so); throws when git cannot tell.
export async function lineFilesUnchanged({ cwd, mergeSha, passSha, lines = [], landed = [], proof = '', git = run, no = () => {} }) {
  const refuse = (why) => { no(why); return null; };
  const has = (a, b) => git(cwd, ['merge-base', '--is-ancestor', a, b]).then(() => true, (e) => { if (e.code === 1) return false; throw e; });
  const cited = new Set(String(proof).toLowerCase().match(/\b[0-9a-f]{8,40}\b/g) || []);
  const files = new Set(), seen = [];
  for (const text of lines) {
    const n = /^suggestion (\d+) - /.exec(key(text))?.[1];
    if (!n) return refuse('a line is not a suggestion line, so its files are not known');
    const work = landed.flatMap((m) => m.commits.filter((c) => namingRow(c.message, n)).map((c) => ({ ...c, request: m.id })));
    // the tester must have seen this work: its proof names one of the commits or the request that landed it
    const shown = work.find((c) => String(proof).includes(c.request) || [...cited].some((h) => c.sha.startsWith(h)));
    if (!shown) return refuse(`the passing proof cites no landed work of suggestion ${n}`);
    seen.push({ suggestion: n, sha: shown.sha.slice(0, 12), request: shown.request });
    const mine = [];
    for (const c of work) {
      if (!await has(c.sha, passSha)) return refuse(`suggestion ${n} has work newer than the pass: ${c.sha.slice(0, 12)}`);   // never tested
      const out = await git(cwd, ['-c', 'core.quotepath=off', 'diff-tree', '--no-commit-id', '--name-only', '--no-renames', '--root', '-r', c.sha]);
      mine.push(...out.split('\n').filter((f) => f && !NOT_CODE.test(f)));
    }
    if (!mine.some((f) => !IS_TEST.test(f))) return refuse(`only tests or docs name suggestion ${n}, so the code behind it is not known`);
    for (const f of mine) files.add(f);
  }
  if (!files.size) return refuse('no line to compare');
  const changed = await git(cwd, ['--literal-pathspecs', 'diff', '--name-only', '--no-renames', passSha, mergeSha, '--', ...files]);
  if (changed.trim()) return refuse(`the lines' own files changed since the pass: ${filesText(changed.trim().split('\n'))}`);
  return { files: [...files].sort(), work: seen };
}
// A separate bug fix the passes never saw (suggestion 2 of tester-6704601e8c): a commit of this merge that says it fixes something,
// changes code and names none of the task's "suggestion <n>" lines (work for a line names it). It gets its own tester, whatever lines
// it edits. -> [{ sha, subject }]; throws when git cannot tell. Work that names a line, and merges with no such commit, are repeats.
const IS_FIX = /^fix(\([^)]*\))?!?:|\bbug-[0-9a-f]{8}\b/i;
export async function separateFixes({ cwd, mergeSha, lines = [], git = run }) {
  const numbers = lines.map((t) => /^suggestion (\d+) - /.exec(key(t))?.[1]).filter(Boolean);
  const log = await git(cwd, ['log', '--no-merges', '--format=%H%x00%B%x01', `${mergeSha}^1..${mergeSha}`]);
  const found = [];
  for (const entry of log.split('\x01')) {
    const [sha, message = ''] = entry.trim().split('\x00');
    const subject = message.split('\n')[0];
    if (!sha || !IS_FIX.test(subject) || numbers.some((n) => namingRow(message, n))) continue;
    const files = (await git(cwd, ['-c', 'core.quotepath=off', 'diff-tree', '--no-commit-id', '--name-only', '--no-renames', '--root', '-r', sha])).split('\n');
    if (files.some((f) => f && !NOT_CODE.test(f) && !IS_TEST.test(f))) found.push({ sha, subject });
  }
  return found;
}

export const filesText = (files) => `${files.slice(0, SHOWN).join(', ')}${files.length > SHOWN ? ` and ${files.length - SHOWN} more` : ''}`;
