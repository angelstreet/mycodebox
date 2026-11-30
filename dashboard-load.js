// Has the RUNNING dashboard loaded a request's merged code? Asked each time a result is written or read, from the commit this
// process started on (RUNNING_COMMIT). A self-deploy is "deployed" before its restart runs, and times.liveAt exists only once
// restart-check.js saw and passed that restart, so neither answers it (2026-11-29: live checks ran against the old code).
export const MERGED_STATES = ['merged', 'deployed', 'merged_ci_red', 'merged_ci_superseded', 'deploy_failed', 'returned_after_deploy'];
const sha12 = (s) => String(s || '').slice(0, 12);

const WHY_NOT = {
  scheduled: '; restart pending, do not check it live yet',
  coalesced: '; restart pending, do not check it live yet',
  launch_failed: '; the restart did not launch',
  skipped: '; docs only, no restart',
};

// Pure: loaded true | false | null (not known). -> the sentence for `integrate status` and the result message
export function dashboardText({ id, loaded, running, startedAt, sha, restart }) {
  if (loaded === null) return `Running dashboard: unknown whether it has loaded the merged code ${sha12(sha)}.`;
  const runs = `runs ${sha12(running)}${Number.isFinite(startedAt) ? `, started ${new Date(startedAt).toISOString().slice(11, 19)} UTC` : ''}`;
  if (loaded) return `Running dashboard: has loaded the merged code (${runs}).`;
  const again = restart === 'skipped' ? '' : ` Read again: integrate status ${id}.`;
  return `Running dashboard: has NOT loaded the merged code ${sha12(sha)} (${runs}${WHY_NOT[restart] || ''}).${again}`;
}

// liveCheckoutOf(repoKey) -> the checkout the dashboard runs from, null for any other repo ; running() -> sha | null ;
// contains(dir, newer, older) -> true | false | null. -> async (request) => { loaded, running, sha, text } | null (not the dashboard's repo, or nothing merged)
export function createDashboardLoad({ liveCheckoutOf, running, startedAt = null, contains }) {
  return async function dashboardLoad(r) {
    const sha = r && MERGED_STATES.includes(r.state) ? r.deploySha || r.sha : null;
    const live = sha ? liveCheckoutOf(r.repo) : null;
    if (!live) return null;
    const run = running() || null;
    let loaded = null;
    if (run) { try { loaded = run === sha ? true : await contains(live, run, sha); } catch { loaded = null; } }
    return { loaded, running: run, sha, text: dashboardText({ id: r.id, loaded, running: run, startedAt, sha, restart: r.selfDeploy?.restart }) };
  };
}

// The "Running dashboard: ..." sentence inside a text written earlier, replaced by `now` (dashboardText). No sentence, or no `now`: the text as is.
const DASH_SENTENCE = /Running dashboard: (?:unknown whether it has loaded the merged code \w*\.|has NOT loaded the merged code [^\n]*?\)\.(?: Read again: integrate status [^\s.]+\.)?|has loaded the merged code \([^)\n]*\)\.)/;
export function refreshDashboardSentence(text, now) {
  const t = String(text || '');
  return now && DASH_SENTENCE.test(t) ? t.replace(DASH_SENTENCE, () => now) : t;
}

// request(id) -> the lane's request | null ; dashboardLoad(r) -> { text } | null. -> async (text, id?) => the text with its sentence read again
// now. `id`: the request, else the first request id the text names. Not a lane text, an unknown request, nothing known now: the text as is.
// Used where a lane notice is typed later than it was written: a kept wake and a send parked in the send queue (suggestion 5).
export function createFreshDashboardText({ request, dashboardLoad }) {
  return async function freshDashboardText(text, id = null) {
    if (!/Running dashboard: /.test(String(text || ''))) return text;
    const rid = id || /\b(int-[0-9a-f]{6,})\b/.exec(text)?.[1];
    const r = rid ? request(rid) : null;
    const d = r ? await dashboardLoad(r) : null;
    return refreshDashboardSentence(text, d?.text);
  };
}
