// A red test after the deploy returns every merge the run covered (integration-lane.js testAfterDeploy). Pure rules for two things
// (suggestions 5 and 6, 2026-11-30: three sessions were told to fix the same test; a merge stayed "returned" after its fix passed):
// one session is named to fix a shared red run and the others wait; a later green run that ran the failed test files clears them.
import { ALSO_LINE } from './scripts/test-run.js';

export const CLEAR_WITHIN_MS = 24 * 3600e3;
export const STUCK_AFTER_MS = 2 * 3600e3;
export const ownerOf = (r) => r?.forSession || r?.session || null;
export const redReturn = (r) => r?.state === 'returned_after_deploy' && r.outcome === 'test_after' && r.testAfterResult?.ok === false;
// The same red, but main was already red before this run's merges: the merge is live, no session is told to fix it (the fixer rules
// are for a red the run's own merges caused). A later green run that ran the failed test files marks it landed, as for any red.
export const mainRedReturn = (r) => r?.state === 'returned_after_deploy' && r.outcome === 'test_after_main_red' && r.testAfterResult?.ok === false;
// a red return of either kind: both are answered by a later green run that ran the failed test files
export const anyRedReturn = (r) => redReturn(r) || mainRedReturn(r);
// the same return once a later green run answered it: it keeps its red result (the task keeps its `reopened` event too)
export const clearedRed = (r) => r?.state === 'deployed' && r.outcome === 'test_after_cleared' && r.testAfterResult?.ok === false;

// The test files that failed, from node's own summary. [] = not all of the failure is in named files (cut run, install error, a failed
// plugin test, a failure with no location): such a red is never cleared by itself, because no later run can be asked to prove it.
export function provableFailures(out) {
  const text = String(out ?? '');
  const at = text.lastIndexOf('✖ failing tests:');
  if (at < 0 || /^test-run: plugin tests of .*(FAILED|cannot run)/m.test(text)) return [];
  const files = new Set();
  let located = false;
  for (const line of text.slice(at).split('\n').slice(1)) {
    const where = /^test at (?:\S*\/)?(test\/[\w./-]+\.test\.js):\d+:\d+/.exec(line);
    if (where) { files.add(where[1]); located = true; continue; }
    if (line.startsWith('test at ')) return [];
    if (line.startsWith('✖ ')) { if (!located) return []; located = false; }
  }
  return [...files].sort();
}

// scripts/test-run.js prints this line when it ends, for the files TEST_ALSO added. A runner that ignores TEST_ALSO prints none: nothing clears.
export { ALSO_LINE };
export function ranAsAsked(out) {
  const line = String(out ?? '').split('\n').findLast((l) => l.startsWith(ALSO_LINE));   // printed when the run ends
  return new Set(line ? line.slice(ALSO_LINE.length).trim().split(/\s+/) : []);
}

// the test files the next run must also run: those of every red return still young enough to be cleared
export const filesToProve = (requests, repo, now) => [...new Set(requests.filter((r) => r.repo === repo && anyRedReturn(r) && now - (Date.parse(r.testAfterResult.at) || 0) <= CLEAR_WITHIN_MS)
  .flatMap((r) => r.testAfterResult.failingFiles || []))].sort();

// A red return this green run may clear, before the git checks (its merge is in the tested commit and was not reverted)
export function mayClear(r, { repo, sha, ran, now }) {
  const t = r?.testAfterResult;
  return r?.repo === repo && anyRedReturn(r) && !!r.mergeSha && t.sha !== sha && now - (Date.parse(t.at) || 0) <= CLEAR_WITHIN_MS
    && !!t.failingFiles?.length && t.failingFiles.every((f) => ran.has(f))
    && r.uiReviewLive?.verdict !== 'fail' && !r.uiLateFail;   // a UI review that also failed is not answered by a test run
}

// An earlier return still waiting whose fixer was named for every one of these files: later merges that turn red on them wait too
export function openFixFor(requests, repo, files) {
  if (!files.length) return null;
  const named = requests.filter((r) => r.repo === repo && redReturn(r) && r.redRun?.fixer && files.every((f) => r.testAfterResult.failingFiles?.includes(f)));
  return named.at(-1)?.redRun || null;
}

// Who fixes: the newest returned merge that changed a failing test file, else the newest. candidates: oldest first, live sessions only
export function pickFixer(candidates, files) {
  const touched = candidates.filter((c) => (c.changed || []).some((f) => files.includes(f)));
  const chosen = (touched.length ? touched : candidates).at(-1);
  return chosen ? { fixer: chosen.session, fixRequest: chosen.id, why: touched.length ? 'its merge changed a failing test file' : 'its merge is the newest of the run' } : null;
}

// what the lane's message to one returned session says instead of "fix it", or '' when no one is named
export function redRunText(r) {
  const x = r?.redRun;
  if (!x?.fixer) return '';
  if (x.fixer === ownerOf(r)) {
    const others = x.waiting?.length ? ` The others are told to wait: ${x.waiting.join(', ')}.` : '';
    return ` You are named to fix this red test run (${x.why}).${others} The merge stays live: fix it on a new commit and run integrate request again.`;
  }
  const clears = r.testAfterResult?.failingFiles?.length
    ? 'When a later test run passes the failed test file(s) with your merge in it, your merge is marked landed by itself and you are told: nothing to request again.'
    : 'The failed test file could not be read from the run, so your merge is not marked landed by itself: once the fix has landed, run integrate request again.';
  return ` Not yours to fix: ${x.fixer} is named to fix this red test run (their request ${x.fixRequest}), so do not fix it or change the test. The merge stays live. ${clears} `
    + `Do not wait on it: your own work is done, so carry on or finish (owner 2026-12-03: sessions sat 10 min on a red that was not theirs). If ${x.fixer} is gone or says the fault is in your change, it is yours again.`;
}
export const waitsOnOther = (r) => !!r?.redRun?.fixer && r.redRun.fixer !== ownerOf(r) && redReturn(r);

// What the lane tells the session when the red after the deploy is main's own red: the merge is live and there is nothing to fix
// on the branch (a later green run marks it landed).
export const mainRedText = (r) => r?.outcome === 'test_after_main_red'
  ? ' Nothing to fix on your branch: the test after the deploy is red because main was already red before this merge, not because of it. The merge stays live, and the lane marks it landed when a later test run passes the failed test file(s).'
  : '';

export const clearedText = (r) => `a later test run passed with it: ${r.clearedBy.files.join(', ')} ran on ${String(r.clearedBy.sha).slice(0, 12)}, which contains your merge`;
