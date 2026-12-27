// Integration lane outcomes (round 13, brief B): the texts, and the `notify(request, event)` the lane calls on every transition.
// A final state becomes (1) a feed notice (kind 'integration'), (2) a manager event, (3) one line typed into the requesting codebox session when it is
// stopped (done, no draft, no menu) through the guarded send (by 'integration'). A mac: session gets (1) and (2) only: the Mac hook channel answers stops.
// The same text wakes a session whose STATUS names the request (own-jobs.js), so the two paths never disagree.
//
// request (lane): { id, repo, branch, target, session, deployScope, deployed { id, version, env, scope }, state, sha, reason, tail,
//                    endedAt (ISO, on final), createdAt/startedAt/updatedAt (ISO), live { step, tail } (while running) };
// the session side reads different names — `normRequest(r)` maps the lane shape onto the names below.
import { pendingText, liveAfterSkipText, waitLine } from './deploy-live.js';
import { followUpHint } from './tasks.js';
import { lastStatus } from './status-honesty.js';
import { redRunText, waitsOnOther, clearedText, mainRedText } from './lane-red-run.js';
export const FINAL_STATES = ['merged', 'deployed', 'returned', 'merged_ci_red', 'merged_ci_superseded', 'deploy_failed', 'returned_after_deploy', 'cancelled'];
export const isFinal = (state) => FINAL_STATES.includes(state);

// Integration notices that must NOT take a slot in the owner's push feed: a merge or a deploy is routine.
// (owner 2026-10-23: ~40 integration events in 3 h filled the 50-item feed and buried the one alert that
// mattered.) These wait for the periodic digest instead. Everything else stays an individual alert:
// returned, deploy_failed, merged_ci_red and cancelled all need the owner.
// merged_ci_superseded needs nobody: the commit is on the target and CI runs on the newer tip. It waits for the digest too.
export const QUIET_STATES = ['merged', 'deployed', 'merged_ci_superseded'];
// Info-only for a manager session that is the requester (owner 2026-12-03, wake noise): a merged / deployed / marked-landed line typed into the
// manager's own box woke it for nothing (12 of 15 `lane` wakes on 2026-12-03). It reads it from the digest / the next sweep. Anything that needs
// a decision (returned, CI red, deploy failed, conflicts, approvals) is still typed.
export const INFO_ONLY_FOR_MANAGER = ['merged', 'deployed'];
export const isInfoOnlyForManager = (state) => INFO_ONLY_FOR_MANAGER.includes(String(state || ''));
export const isQuietState = (state) => QUIET_STATES.includes(String(state || ''));
// A session that already ended its turn on `STATUS: done`. st: the status entry of a session ({ stall: { closing, excerpt } }).
// Owner 2026-12-03: a routine lane result (merged, deployed) and the restart-done notice never wake such a session again (a one-line
// CSS change was woken twice after its done line); a return, a red run or a failed deploy is still told.
export const saidDone = (st) => lastStatus(String(st?.stall?.closing || st?.stall?.excerpt || ''))?.kind === 'done';
// Owner 2026-12-06 (no ping-pong after the lane): a session that closed on `STATUS: waiting: integration <id>` with its full closing
// block (`Summary:` and `Verification:`) already said everything; a routine result (merged, deployed) for that id needs no AI round.
export const closingTextOf = (st) => String(st?.stall?.closing || st?.stall?.excerpt || '');
export function closedWaitOn(st, id) {
  const text = closingTextOf(st), s = lastStatus(text);
  if (!id || s?.kind !== 'waiting' || !new RegExp(`\\bintegration\\s+${String(id).replace(/[^\w-]/g, '')}\\b`, 'i').test(s.text || '')) return false;
  return /^\W*Summary\W*:/im.test(text) && /^\W*Verification\W*:/im.test(text) && !closingOpenItems(text);
}
// 2026-12-07 (offline-map-status-report slept after its deploy): a closing that still names open work is not settled. A Verification row that
// failed or waits on the deploy, or a closing review whose leftovers / unverified is not `none`, needs the lane result: the wake is typed.
// 2026-12-08 (offline-map-handover slept after its merge): the same holds for a free-form closing review, which never states both are `none`.
export function closingOpenItems(text) {
  const t = String(text || '');
  const review = /closing review\W*:?\s*leftovers\s+(.*?)\s*[·|,;]\s*unverified\s+(.*)$/im.exec(t);
  if (review) {
    if (!/^none\b/i.test(review[1].trim()) || !/^none\b/i.test(review[2].trim())) return true;
  } else if (/(?:^[^\w\n]*|[·|]\s*)closing[ -]review\b[^\n]*:/im.test(t)) {
    // The line the rules ask for is `leftovers none · unverified none`. Any other closing review does not say
    // that, so its lane result may still matter. A passing mention in prose (not labelled at the line/segment
    // start) is not a review and stays settled.
    return true;
  }
  const ver = /^\W*Verification\W*:([\s\S]*?)(?=^\W*(?:closing review|STATUS)\b|$(?![\s\S]))/im.exec(t);
  return !!ver && /\b(fail(?:ed|s)?|pending)\b/i.test(ver[1]);
}
// 2026-12-09 (vpt-player4-1080p30 token waste): a session that closed on `STATUS: failed` was woken twice after its last closing.
// The first wake was a stale "nothing new" for a request its own later request had made obsolete. The second was a "merged at <sha>"
// whose sha its closing already reported. Each wake cost a full closing block that said nothing new. A plain `merged` line adds nothing in two cases,
// whatever STATUS the session closed on:
//   'newer'    — nothing of this request was merged and the same session has a newer request for that branch (the lane sets `newerRequest`);
//                that request's own result is the one that counts.
//   'reported' — the closing already names this merge's sha.
// A line with an instruction in it (unapplied migrations, a superseded CI run, a merge nobody reviewed) is still typed.
export function knownResult(st, request) {
  const n = request && typeof request === 'object' ? request : null;
  if (!n || n.state !== 'merged' || n.revertOf || n.supersededBy || unappliedText(n) || notReviewed(n)) return null;
  if (n.alreadyMerged && n.newerRequest) return 'newer';
  const sha = sha12(n.sha);
  return !n.alreadyMerged && /^[0-9a-f]{12}$/i.test(sha) && closingTextOf(st).includes(sha) ? 'reported' : null;
}
const KNOWN_WHY = { newer: 'a newer request of the session covers this branch (nothing new merged here)', reported: 'the session\'s closing already reports this merge sha' };
// The lane's "nothing left to do" test: done, closed on a wait for this very request, or the result is already known (above).
export const settledFor = (st, request) => saidDone(st) || closedWaitOn(st, request?.id) || !!knownResult(st, request);
// why a routine result was not typed, for the log
export const settledWhy = (st, request) => saidDone(st) ? 'session already ended on STATUS: done'
  : closedWaitOn(st, request?.id) ? 'session closed on its wait for this integration (closing block given)'
  : KNOWN_WHY[knownResult(st, request)] || null;

// Pure: the manager.json switch. `integrationDigest` (default true) = the quiet states go into the digest
// instead of the owner's feed; false restores one feed entry per integration event.
export const integrationDigestEnabled = (cfg = {}) => cfg.integrationDigest !== false;

const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const sha12 = (sha) => String(sha || '').slice(0, 12);
const toMs = (s) => { const n = Date.parse(String(s || '')); return Number.isFinite(n) ? n : null; };
// the first lines of the failing output: a few non-empty lines, bounded
export function tailLines(tail, { lines = 5, chars = 500 } = {}) {
  const t = (Array.isArray(tail) ? tail.join('\n') : String(tail ?? '')).split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).slice(0, lines).join('\n');
  return t.length > chars ? `${t.slice(0, chars - 1)}…` : t;
}
// A printed approval command repeats the deploy that was asked: the approval is a new request and inherits no scope, so a command
// without it merges and deploys nothing (2026-11-30). A self-deploy repo stores no scope: it deploys after every merge.
export function deployFlag(r) {
  const scope = one(r?.deployScope || r?.deploy);
  return /^(frontend|server|host|full)$/.test(scope) ? ` --deploy ${scope}` : '';
}
const scopeOf = (n) => one(n.deployed?.scope || n.deploy || n.deployScope);
const where = (r) => `${one(r.branch) || '?'} into ${one(r.target) || 'the target'}${r.sha ? ` at ${sha12(r.sha)}` : ''}`;

// The lane stores some fields under one name and the session side reads them under another (round 13 brief B review).
// Map the lane shape onto the names the session / own-jobs / view expect; do not overwrite a value the caller already set.
export function normRequest(r) {
  if (!r || typeof r !== 'object') return r;
  const out = { ...r };
  // deploy scope: the lane stores `deployScope` (and clears `deploy`); the session reads `deploy`.
  if (out.deploy == null) out.deploy = out.deployScope ?? null;
  // deployed version / env: only set when the deploy actually completed (the lane sets `deployed = { id, version, env, scope }`).
  if (out.version == null) out.version = out.deployed?.version ?? null;
  if (out.env == null) out.env = out.deployed?.env ?? null;
  // finishedAt: number (ms) when endedAt is set, otherwise null — the view / own-jobs read it as a number or null.
  out.finishedAt = out.finishedAt == null ? (out.endedAt ? toMs(out.endedAt) : null) : out.finishedAt;
  // timestamps: ISO -> ms (numbers, so fmtAgo and sort compare).
  for (const k of ['createdAt', 'startedAt', 'updatedAt']) {
    if (typeof out[k] === 'string') out[k] = toMs(out[k]);
  }
  // live output: `r.tail` is '' while running; the running step's output lives in `r.live.tail`.
  if (out.state === 'running' && out.live && typeof out.live.tail === 'string') out.tail = out.live.tail;
  return out;
}

// Milestones of a request and the time between them (ISO strings from the lane: createdAt, startedAt, endedAt and r.times set where the
// state changes). -> { events: [{ key, label, at (ISO) }], durations: [{ label, ms }], text } ; text is one line for `integrate status`.
const EVENTS = [['queued', 'queued', (r) => r.createdAt], ['started', 'started', (r) => r.startedAt], ['merged', 'merged', (r) => r.times?.mergedAt],
  ['ci', 'CI done', (r) => r.times?.ciDoneAt], ['deploy_requested', 'deploy requested', (r) => r.times?.deployRequestedAt], ['deployed', 'deployed', (r) => r.times?.deployDoneAt || r.times?.deployedAt],
  ['live', 'live', (r) => r.times?.liveAt], ['returned', 'returned', (r) => r.times?.returnedAt], ['ended', 'ended', (r) => r.endedAt]];
const DURATIONS = [['queue wait', 'queued', 'started'], ['merge', 'started', 'merged'], ['CI', 'merged', 'ci'], ['deploy', 'deploy_requested', 'deployed'], ['to live', 'deployed', 'live'], ['total', 'queued', 'ended']];
export const fmtMs = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`; };
export function timeline(r) {
  const raw = r || {};
  const at = {}, events = [];
  for (const [key, label, get] of EVENTS) { const v = get(raw); if (v && toMs(v) != null) { at[key] = v; if (key !== 'ended' || !(at.returned || at.deployed)) events.push({ key, label, at: v }); } }
  const durations = [];
  for (const [label, a, b] of DURATIONS) if (at[a] && at[b] && toMs(at[b]) >= toMs(at[a])) durations.push({ label, ms: toMs(at[b]) - toMs(at[a]) });
  const hhmm = (v) => String(v).slice(11, 19);
  const text = [events.map((e) => `${e.label} ${hhmm(e.at)}`).join(' > '), durations.length ? `(${durations.map((d) => `${d.label} ${fmtMs(d.ms)}`).join(', ')})` : ''].filter(Boolean).join(' ');
  return { events, durations, text };
}

// a UI review answer is the table the session fixes from: more lines than a test tail
const UI_LINES = { lines: 18, chars: 2600 };
// Live truth (deploy-live.js, owner 2026-11-25): a deployed request whose host restart was deferred is NOT live. The notify path attaches `liveTruth`.
const liveSuffix = (n, id) => (n.liveTruth?.state === 'pending'
  ? ` — ${pendingText(n.liveTruth)}. Continue now if none of those hosts are needed. Otherwise end on ${waitLine(`integration ${id}`, n.liveTruth)} and you are woken when it is live. Append “ · hosts host-a,host-b” with just the required host names to wait only for them. Do not claim a fleet-wide deploy yet`
  : n.liveTruth?.state === 'live' && n.liveTruth.skipped?.length ? ` — ${liveAfterSkipText(n.liveTruth)}` : '');

// a merge or a deploy whose UI review left something out says so: it is not a reviewed pass
const notReviewed = (n) => {
  const u = [n.uiReviewLive, n.uiReview].find((x) => x?.verdict === 'partial');
  if (!u && n.uiReview?.verdict === 'pending') return ' UI review: not ready at the merge, it runs now on the pushed merge; a fail reopens your task (you are told).';
  return u ? ` UI review: NOT fully reviewed, not a pass: ${one(u.summary)}.` : '';
};

// a review that did not run judged nothing: the session must not go looking for a fault in its branch (2026-11-26)
const cannotNext = (u) => (u.broke
  ? 'The reviewer itself broke: this is not your branch, do not change it for this. The manager is told; run integrate request again once the reviewer is fixed.'
  : 'The review judged nothing. If the reason names your code (the preview does not build), fix that; if not, leave your branch as it is and run integrate request again. The manager is told.');

// The manager's event for a review that did not run, before the merge or on the live pages, else null. The key and the body
// hold no request id, so the event file keeps the first one and drops its repeats (manager-events.js dedupe).
export function reviewCannotEvent(r) {
  const before = r?.state === 'returned' && r.uiReview?.verdict === 'cannot';
  const u = before ? r.uiReview : r?.uiReviewLive?.verdict === 'cannot' ? r.uiReviewLive : null;
  if (!u) return null;
  return { key: 'ui-review:ui-review-cannot', priority: 'high', url: '/?integration=1',
    title: u.broke ? 'The UI reviewer is broken' : 'A UI review could not run',
    body: `${before ? 'before a merge' : 'on the live pages'}: ${one(u.summary)}`.slice(0, 300) };
}

// -> the line for the session (and the own-job wake), or null when the state is not final
// A return that waits on an approval: nothing to fix, and only a manager session's request carries one. A working session that
// passed --approved-by itself was ignored (approvalRefused) and, told "run integrate request again", went round the queue a second
// time for the same return (2026-11-28): say who approves and what to do instead.
export const approvalNextText = (n) => approvalNext(n);
function approvalNext(n) {
  // suggestion 2: a destructive migration waits on the owner's tap; a manager approval does not cover it
  // owner 2026-12-04: a critical-path change (stream, thumbnails, archive, script runs) waits on the owner's tap too
  // owner 2026-12-05: with the manager gone, the AI approver chain reads a critical-path hold too; the owner only gets it if every reviewer refuses
  if (Array.isArray(n.criticalPaths) && n.criticalPaths.length && n.aiApprover) return `The lane gets this approval itself: an AI reviewer (Opus, then Sonnet) reads this commit's diff (${n.criticalPaths.slice(0, 5).join(', ')}${n.criticalPaths.length > 5 ? ', ...' : ''} are critical files) and the first pass queues it again, approved for this commit only; if every reviewer refuses it goes to the owner with their reasons. Nothing to fix and nothing to ask: do not request it again. End the turn STATUS: waiting: approval of ${one(n.branch) || 'the branch'}; you are told when it merges or comes back.`;
  if (Array.isArray(n.criticalPaths) && n.criticalPaths.length) return `Only the owner approves a change to critical files (${n.criticalPaths.slice(0, 5).join(', ')}${n.criticalPaths.length > 5 ? ', ...' : ''}), on the dashboard (Integration), for this commit only; --approved-by manager does not cover it. Do not request it again: once approved it is queued by itself. A new commit needs a new approval. End the turn STATUS: needs-owner: approve ${one(n.branch) || 'the branch'} on the dashboard (Integration)? [1 approve / 2 decline], with one plain line above it on what the change does and why the reviewers refused; only needs-owner reaches the owner as a question (owner 2026-12-11), waiting does not.`;
  if (Array.isArray(n.destructiveMigrations) && n.destructiveMigrations.length) return `Only the owner approves a destructive migration, on the dashboard (Integration), for this commit only; --approved-by manager does not cover it. Do not request it again: once approved it is queued by itself. To merge without the owner, make the migration additive. End the turn STATUS: needs-owner: approve ${one(n.branch) || 'the branch'} on the dashboard (Integration)? [1 approve / 2 decline], with one plain line above it on what the change does and why the reviewers refused; only needs-owner reaches the owner as a question (owner 2026-12-11), waiting does not.`;
  // owner 2026-12-04: an agent's own change to an approvable path that no AI reviewer passed: the owner has it, the session may fix it
  // owner 2026-12-11: a hold that only the owner can open ends needs-owner, never waiting: the reader shows waiting as no question, so the
  // owner never saw the ask (session node3-to-dell-infra, fix/m175q-box-launcher). waiting stays for a hold the lane clears itself.
  // no reviewer could run (an infrastructure failure): the lane reads it again itself; nothing to fix or ask
  if (n.aiRetry) return `No AI reviewer could run (try ${n.aiRetry.tries} of ${n.aiRetry.of}: a missing CLI, a usage limit or no answer, not a refusal of the code); the lane reads this commit again in ${n.aiRetry.mins} min and merges it on a pass; after the last try the owner has it. Nothing to fix and nothing to ask: do not request it again. End the turn STATUS: waiting: approval of ${one(n.branch) || 'the branch'}; you are told when it merges or comes back.`;
  if (Array.isArray(n.aiRefused) && n.aiRefused.length) return `No AI reviewer passed this commit (${n.aiRefused.map((t) => `${one(t.name)}: ${one(t.why)}`).join('; ').slice(0, 600)}); nothing was merged and the owner has it with their reasons. If a reviewer named a real problem, fix it and request again (a new commit is read again); otherwise do not request it again. End the turn STATUS: needs-owner: approve ${one(n.branch) || 'the branch'} on the dashboard (Integration)? [1 approve / 2 decline], with one plain line above it on what the change does and why the reviewers refused; only needs-owner reaches the owner as a question (owner 2026-12-11), waiting does not.`;
  // owner 2026-12-04: an infra hold the AI approver covers needs nothing from the session: the lane gets the approval itself
  if (n.aiApprover && Array.isArray(n.infraPaths) && n.infraPaths.length) return `The lane gets this approval itself: a chain of AI reviewers (Opus, then Sonnet, Codex, MiniMax, OpenCode DeepSeek) reads this commit's diff and the first pass queues it again, approved for this commit only; if every reviewer refuses it goes to the owner with their reasons. Nothing to fix and nothing to ask: do not request it again. End the turn STATUS: waiting: approval of ${one(n.branch) || 'the branch'}; you are told when it merges or comes back.`;
  const ignored = n.approvalRefused ? 'Your --approved-by was ignored: an agent session cannot approve. ' : '';
  return `${ignored}The owner approves it on the dashboard (Integration); a hold nobody answers is sent to the owner by the lane. Do not request it again. This is a decision, not a fix, and it is the owner's: end the turn STATUS: needs-owner: approve ${one(n.branch) || 'the branch'} on the dashboard (Integration)? [1 approve / 2 decline], with one plain line above it on what the change does and why the reviewers refused; only needs-owner reaches the owner as a question (owner 2026-12-11), waiting does not. Do not go looking for another fix for this branch.`;
}
// owner 2026-12-27: a refusal by a reviewer that read the change is the session's to fix or explain; the owner is not asked yet
export function clarifyNext(n) {
  const q = n.aiClarify || {};
  return `Nothing was merged and the owner was not asked: this is yours to settle with the reviewer.${q.summary ? ` It said: ${one(q.summary)}` : ''}${q.ask ? ` It asks: ${one(q.ask)}` : ''} For each point, check it against your diff, then either fix it (restore what should not have gone, or split unrelated work out), or, if the change is right, explain its intent and name the file and function in your diff that shows it. Words never clear a removed or weakened check: the diff itself must show the same protection, so restore it or move it in this branch. Put the explanation in the commit message (no code to change: git commit --allow-empty), push, and run integrate request again; the reviewer reads the new commit, your messages and its earlier findings. Do not ask the owner: it goes to them by itself when the rounds are used up or nobody answers.`;
}
const liveSince = (n) => `live since ${String(n.times.liveAt).slice(11, 19)} UTC (ghosty-sessions restarted)`;
// the lane's "restart scheduled / pending" note is stale once the restart is seen: the live time takes its place on the first line
const selfNote = (n, sd) => (n.times?.liveAt && /^restart /.test(sd.note || '') ? liveSince(n) : sd.note);
// The restart of a self-deploy comes after this line is sent: say when it happened once known, else where to read it, so a session
// does not measure the old code (2026-11-29).
function restartWhen(n, sd, id) {
  if (n.dashboard) return ` ${n.dashboard.text}`;   // dashboard-load.js: read from the running process, not from the restart's plan
  if (n.times?.liveAt) return /^restart /.test(sd.note || '') ? '' : ` ${liveSince(n).replace(/^l/, 'L')}.`;   // already said in the note's place
  if (sd.restart !== 'scheduled' && sd.restart !== 'coalesced') return '';
  return ` Not live until the restart: integrate status ${id} shows "live" with its time. You are told when the restart is done, so do not write STATUS: waiting for it; end now or carry on.`;
}
export function integrationText(r) {
  const s = stateText(r);
  const u = s ? unappliedText(r) : '';
  const t = u ? s.replace(/^[^\n]*/, (l) => `${l}${u}`) : s;
  if (!t || !r.dashboard || t.includes(r.dashboard.text)) return t;
  const [first, ...rest] = t.split('\n');   // the first line is all that `integrate status` and the feed show
  return [`${first} ${r.dashboard.text}`, ...rest].join('\n');
}
const hint = (r) => (followUpHint(r.task) ? ` ${followUpHint(r.task)}` : '');
// suggestion 3: the merge brought migration files the lane never applies; the session applies them (unless the manager attested it)
const MERGED_STATES = ['merged', 'deployed', 'merged_ci_red', 'merged_ci_superseded', 'deploy_failed', 'returned_after_deploy'];
export function unappliedText(n) {
  const f = Array.isArray(n?.unappliedMigrations) ? n.unappliedMigrations : [];
  if (!f.length || n.alreadyMerged || n.migrationApplied || n.clearedBy || !MERGED_STATES.includes(n.state)) return '';
  return ` Migration ${f.map(one).join(', ')} merged but NOT applied: the lane never applies migrations. Apply ${f.length > 1 ? 'them' : 'it'} to each database that runs this code, then check.`;
}
function stateText(r) {
  if (!r || !isFinal(r.state)) return null;
  const n = normRequest(r);
  const id = one(n.id);
  const reason = one(n.reason) || 'no reason recorded';
  const rollback = n.rollback ? ` Rollback: ${one(n.rollback)}` : '';
  const sd = n.selfDeploy && typeof n.selfDeploy === 'object' ? n.selfDeploy : null;
  // a merge whose CI run was cancelled by a newer commit on the target: the session must not chase it again
  const unseen = notReviewed(n);
  const sup = (n.supersededBy ? ` Your commit was superseded by ${sha12(n.supersededBy)}; CI runs on the newer tip, nothing to fix, do not branch again.` : '') + unseen;
  // the branch tip was already on the target (a request sent before its commit was pushed, or a re-request): nothing of the session's
  // was merged. Said first and plainly: "merged <branch> at <someone else's sha>" read as "my fix shipped" (stb3 review 2026-11-13)
  const none = n.alreadyMerged && !n.revertOf ? `nothing new: ${one(n.branch) || '?'}${n.branchSha ? ` at ${sha12(n.branchSha)}` : ''} is already in ${one(n.target) || 'the target'}, no commit of yours was merged (just committed? push the branch, check git status, request again)` : '';
  switch (n.state) {
    case 'merged': if (none) return `Integration ${id}: ${none}.${sup}`;
      return `Integration ${id}: merged ${where(n)}.${sup}`;
    case 'deployed': if (n.clearedBy) return `Integration ${id}: marked landed, ${clearedText(n)}. Its return after the deploy is withdrawn and the task reopen it caused is closed. Nothing to request again.`;
      if (sd) return `Integration ${id}: merged ${where(n)}, deployed live ghosty at ${sha12(sd.newSha)} (was ${sha12(sd.prevSha)})${sd.note ? `, ${one(selfNote(n, sd))}` : ''}.${restartWhen(n, sd, id)}${rollback}${sup}`;
      if (none) return `Integration ${id}: ${none}; redeployed ${one(n.target) || 'the target'} as ${one(n.version) || 'the same version'} to ${one(n.env) || 'the environment'}${scopeOf(n) ? ` (scope ${scopeOf(n)})` : ''}, with no new code of yours.${sup}`;
      return `Integration ${id}: merged ${where(n)}, deployed ${one(n.version) || 'the new version'} to ${one(n.env) || 'the environment'}${scopeOf(n) ? ` (scope ${scopeOf(n)})` : ''}${liveSuffix(n, id)}.${sup}`;
    case 'returned_after_deploy':
      return `Integration ${id}: merged ${where(n)}${n.state === 'returned_after_deploy' && (n.deployed || n.selfDeploy) ? ' and deployed' : ''}, then returned ${waitsOnOther(r) ? 'with other merges' : 'to you'}: ${reason.replace(waitsOnOther(r) ? /; fix forward on a new branch/ : /$^/, '').replace(/[.\s]+$/, '')}.${mainRedText(r) || redRunText(r) || ' The merge stays live: fix it on a new commit and run integrate request again.'}${waitsOnOther(r) ? '' : hint(r)}\n${tailLines(n.tail, UI_LINES)}`;
    case 'returned': {
      const t = tailLines(n.tail, n.outcome === 'ui_review' ? UI_LINES : undefined);
      const next = n.outcome === 'ui_review' && n.uiReview?.verdict === 'cannot' ? cannotNext(n.uiReview) : n.outcome === 'ai_clarify' ? clarifyNext(n) : n.outcome === 'needs_approval' ? approvalNext(n) : n.outcome === 'main_red_stopped' ? 'Nothing to fix on your branch: request it again once main is green, no rebase or force-push needed.' : n.outcome === 'main_red' ? 'Nothing to fix on your branch and nothing to do: the lane queues it again by itself when main moves (you are woken with that result); do not rebase, force-push or request it again.' : 'Fix it on your branch and run integrate request again.';
      return `Integration ${id} (${one(n.branch) || '?'}) returned: ${reason.replace(/[.\s]+$/, '')}. ${next}${t ? `\n${t}` : ''}`;
    }
    case 'merged_ci_red': return `Integration ${id}: merged ${where(n)} but CI is red (${reason.replace(/[.\s]+$/, '')}). The merge stays on ${one(n.target) || 'the target'}; the manager decides, do not revert it yourself.`;
    case 'merged_ci_superseded': return `Integration ${id}: merged ${where(n)}, but its CI run was superseded by ${sha12(n.supersededBy) || 'a newer commit'} on ${one(n.target) || 'the target'}. CI runs on the newer tip: nothing to fix, do not branch again.${n.deployHeld ? ' The deploy you asked for waits for the newer tip CI.' : ''}`;
    case 'deploy_failed': return `Integration ${id}: merged ${where(n)} but the ${sd ? 'live ghosty ' : ''}${scopeOf(n) ? `${scopeOf(n)} ` : ''}deploy failed (${reason.replace(/[.\s]+$/, '')}). The manager decides what happens next.${rollback}${hint(r)}`;
    case 'cancelled': return r.outcome === 'superseded' && r.reason ? `Integration ${id} cancelled: ${r.reason}.` : `Integration ${id} cancelled.`;
    default: return null;
  }
}

// the title / body / priority of the feed notice and the manager event
export function integrationNotice(r) {
  const n = normRequest(r);
  const id = one(n.id), what = `${one(n.branch) || '?'} -> ${one(n.target) || '?'}`;
  const title = {
    merged: `Integration ${id} merged: ${what}`, deployed: n.clearedBy ? `Integration ${id} marked landed: ${what}` : `Integration ${id} deployed${n.liveTruth?.state === 'pending' ? ', NOT live yet' : ''}: ${what}`, returned: `Integration ${id} returned: ${what}`,
    merged_ci_red: `Integration ${id} merged, CI red: ${what}`, merged_ci_superseded: `Integration ${id} merged, CI superseded: ${what}`, deploy_failed: `Integration ${id} merged, deploy failed: ${what}`, cancelled: `Integration ${id} cancelled: ${what}`,
    returned_after_deploy: `Integration ${id} returned after ${n.deployed || n.selfDeploy ? 'deploy' : 'merge'} (${String(n.outcome || '').startsWith('test_after') ? 'tests' : 'UI review'}): ${what}`,
  }[n.state] || `Integration ${id}: ${n.state}`;
  const t = n.state === 'returned' ? tailLines(n.tail, { lines: 3, chars: 240 }) : '';
  const body = [integrationText(r)?.split('\n')[0], t].filter(Boolean).join('\n').slice(0, 600);
  return { title: title.slice(0, 160), body, priority: n.state === 'merged_ci_red' || n.state === 'deploy_failed' ? 'high' : 'default' };
}

// Final states the requesting session acts on by itself once told (fix and request again; nothing to fix; it asked for the cancel):
// the manager event is marked handled when the line reached, or is kept for, the session. merged_ci_red and deploy_failed stay the
// manager's (the merge is on the target and needs a decision); merged / deployed are routine already (the filter drops them).
export const SESSION_OWNED_STATES = ['returned', 'returned_after_deploy', 'merged_ci_superseded', 'cancelled'];

// deps: { status: (session) => { state, stall } | undefined, isRemote: (session) => bool, canSend: (status) => bool, send: (session, text) => Promise,
//         feed: (item) => void, digest: (item) => void, quiet: (state) => bool, managerEvent: (event) => Promise, afterSend: (session, request) => void, log }
// feed: the owner's push feed (one item, one bell slot). digest: the periodic digest (no slot now).
// defer: (session, request, text) => bool; keeps the wake for the next stop of a session that is not stopped / not listed now (pending-wakes.js).
//   When it takes the wake, afterSend runs at once (the own-job watch is not needed: the pending wake owns the delivery).
// quiet: the server decides which states are quiet (manager.json integrationDigest, default on).
export function createIntegrationNotify({ liveTruth = async () => null, hasHostWait = () => false, dashboardLoad = async () => null, status = () => undefined, isRemote = () => false, canSend = () => false, settled = () => false, isManager = () => false, send = async () => {}, feed = () => {}, digest = () => {}, quiet = () => false, managerEvent = async () => {}, onMerged = () => {}, afterSend = () => {}, defer = null, log = () => {} } = {}) {
  const done = new Set();   // `${id}:${state}`: a transition is told once per process
  return async function notify(request, event = {}) {
    try {
      if (!request || !isFinal(request.state)) return { told: false };
      if (request.state === 'deployed') { try { const t = await liveTruth(request); if (t) request = { ...request, liveTruth: t }; } catch { /* no statement: the plain text */ } }
      try { const d = await dashboardLoad(request); if (d) request = { ...request, dashboard: d }; } catch { /* no statement */ }
      // the outcome counts: a main-red return restated as main_red_stopped is a new instruction, not a repeat
      const key = `${request.id}:${request.state}:${request.outcome || ''}`;
      if (done.has(key)) return { told: false, dup: true };
      done.add(key);
      if (done.size > 2000) done.delete(done.values().next().value);
      const session = request.session ? String(request.session) : '';
      // the session's branch is on the target: an owner ask it still has open was acted on (owner-asks.js resolveMovedOn, bug-71b3ff6a)
      if (session && (request.state === 'merged' || request.state === 'deployed') && !request.alreadyMerged) { try { onMerged(session, request); } catch { /* best effort */ } }
      const n = integrationNotice(request);
      const url = session ? `/?s=${encodeURIComponent(session)}` : '/?integration=1';
      const item = { title: n.title, body: n.body, url: '/?integration=1', tag: `integration-${request.id}`, priority: n.priority, kind: 'integration', state: request.state, requestId: request.id, session,
  branch: one(request.branch) || '?', target: one(request.target) || '?' };
      try {
        // a quiet state (merged, deployed) waits for the digest: it must not take a slot in the owner's feed
        // what the UI review sends back is the session's to fix: the owner is not woken for it
        if (quiet(request.state) || request.outcome === 'ui_review' || request.outcome === 'ai_clarify') digest(item); else feed(item);
      } catch (e) { log({ type: 'integration_feed_failed', id: request.id, error: e.message }); }
      const cannot = reviewCannotEvent(request);
      if (cannot) await Promise.resolve(managerEvent(cannot)).catch((e) => log({ type: 'integration_event_failed', id: request.id, error: e.message }));
      const managerEventOf = (handled) => ({ key: `integration:${request.id}:${request.state}`, title: n.title, body: n.body, url, priority: n.priority, ...(session ? { session } : {}), ...(handled ? { handled } : {}) });
      // Who is told: the session named by `--for` (forSession) first, then the requester, once each. Without --for it is the requester only.
      const forSession = request.forSession ? String(request.forSession) : '';
      const targets = [...new Set([forSession, session].filter(Boolean))];
      const tell = async (target) => {
        let sent = false, why = 'no session', kept = false;
        if (request.state === 'cancelled') why = request.outcome === 'superseded' ? `cancelled (superseded: merged through ${request.supersededBy})` : 'cancelled (the session asked for it)';
        else if (target && isManager(target) && isInfoOnlyForManager(request.state)) {
          why = 'manager session (info only: digest and the next sweep, no wake)';
          try { afterSend(target, request); } catch { /* best effort */ }
        } else if (target) {
          if (isRemote(target)) why = 'remote session (feed and manager only)';
          // A scoped watch owns the wake, including when a different session follows the same deploy fleet-wide.
          else if (request.state === 'deployed' && hasHostWait(target, request.id)) why = 'required hosts watched by own-jobs';
          else if (isQuietState(request.state) && settled(status(target), request)) why = settledWhy(status(target), request) || 'session settled';
          else {
            const st = status(target);
            const wait = !st || !(await canSend(st, target));
            if (wait) {
              why = !st ? 'session not listed' : 'session not stopped (own-job wake or the next stop covers it)';
              try { kept = !!(defer && defer(target, request, integrationText(request))); } catch (e) { log({ type: 'integration_defer_failed', id: request.id, error: String(e?.message || e).slice(0, 160) }); }
              if (kept) { why += '; kept for the next stop'; try { afterSend(target, request); } catch { /* best effort */ } }
            } else {
              await send(target, integrationText(request));
              sent = true; why = 'sent';
              try { afterSend(target, request); } catch { /* best effort */ }
            }
          }
        }
        log({ type: 'integration_notify', id: request.id, state: request.state, session: target || null, for: forSession || null, sent, why, event: event?.kind || null });
        return { sent, why, kept };
      };
      const results = [];
      for (const t of targets.length ? targets : ['']) { try { results.push({ session: t, ...(await tell(t)) }); } catch (e) { results.push({ session: t, sent: false, why: 'failed', error: e }); } }
      // Pass-through (owner, 2026-11-02; DeepSeek review P2): a session-owned outcome that reached (or is kept for) every target is
      // marked `handled: "session"`, so the wake filter does not wake the manager for it; the pending wake's drop writes its own event.
      const handled = SESSION_OWNED_STATES.includes(request.state) && targets.length > 0 && results.every((r) => r.sent || r.kept) ? 'session' : null;
      await Promise.resolve(managerEvent(managerEventOf(handled))).catch((e) => log({ type: 'integration_event_failed', id: request.id, error: e.message }));
      if (results[0].error) throw results[0].error;   // the first target's failure is the notify's failure (the requester was still tried)
      const { sent, why } = results[0];
      return { told: true, sent, why, ...(results.length > 1 ? { also: results.slice(1) } : {}) };
    } catch (e) {
      log({ type: 'integration_notify_failed', id: request?.id, error: String(e?.message || e).slice(0, 200) });
      return { told: false, error: e.message };
    }
  };
}
