// Integration view (round 13, brief B): pure HTML builders for GET /api/integration/requests. No DOM, no fetch (unit tested).
// Per repo: the queue (position, branch, session, requested deploy), the running request with its current step and live output tail, recent
// results (state, sha, deploy version, reason). Queued requests can be cancelled and held returns declined, with two-tap confirmation.
// request (lane): { id, repo, branch, target, session, deployScope, deployed { id, version, env, scope }, state, sha, reason,
//                    endedAt ISO (final), createdAt/startedAt/updatedAt ISO, live { step, tail } while running, tail (final) };
// the helpers below call `normRequest` so HTML builders see `deploy`, `version`, `env`, `finishedAt`, numeric timestamps and the live tail.
import { icon } from './icons.js';
import { esc } from './escape.js';
import { fmtMin } from './format.js';
import { tap } from './two-tap.js';
export { fmtMin };
export { esc };

export const FINAL = ['merged', 'deployed', 'returned', 'merged_ci_red', 'merged_ci_superseded', 'deploy_failed', 'returned_after_deploy', 'cancelled'];
export const LABEL = { queued: 'queued', running: 'running', merged: 'merged', deployed: 'deployed', returned: 'returned', merged_ci_red: 'merged, CI red', merged_ci_superseded: 'merged, CI superseded', deploy_failed: 'merged, deploy failed', cancelled: 'cancelled', returned_after_deploy: 'returned after deploy' };
const BAD = ['returned', 'returned_after_deploy', 'merged_ci_red', 'deploy_failed'];   // a superseded run is not a failure: nothing to fix
const TAIL_LINES = 12;
const toMs = (s) => { const n = Date.parse(String(s || '')); return Number.isFinite(n) ? n : null; };

export const fmtAgo = (ms, now) => (ms == null || !Number.isFinite(Number(ms)) ? '—' : `${fmtMin(Math.max(0, (now - Number(ms)) / 60000))} ago`);
const sha12 = (s) => String(s || '').slice(0, 12);
// Duplicated from integration-notify.js (the browser cannot import Node modules): keep in sync.
export function normRequest(r) {
  if (!r || typeof r !== 'object') return r;
  const out = { ...r };
  if (out.deploy == null) out.deploy = out.deployScope ?? null;
  if (out.version == null) out.version = out.deployed?.version ?? null;
  if (out.env == null) out.env = out.deployed?.env ?? null;
  // finishedAt: number (ms) when endedAt is set, otherwise null — the view / own-jobs read it as a number or null.
  out.finishedAt = out.finishedAt == null ? (out.endedAt ? toMs(out.endedAt) : null) : out.finishedAt;
  for (const k of ['createdAt', 'startedAt', 'updatedAt']) {
    if (typeof out[k] === 'string') out[k] = toMs(out[k]);
  }
  if (out.state === 'running' && out.live && typeof out.live.tail === 'string') out.tail = out.live.tail;
  return out;
}
export const deployScope = (r) => (r.deploy && typeof r.deploy === 'object' ? r.deploy.scope : r.deploy) || null;
export const rowsOf = (data) => (Array.isArray(data) ? data : Array.isArray(data?.requests) ? data.requests : []);

// A section the reader can fold away (owner 2026-12-03: "all sections must be collapsible"). `collapsed` is the set (or array)
// of folded keys the caller remembers across repaints; a key that is absent means open. The whole summary is the tap target.
const isFolded = (collapsed, key) => (collapsed instanceof Set ? collapsed.has(key) : Array.isArray(collapsed) ? collapsed.includes(key) : false);
// For a default-closed section, membership records an explicit expansion instead; the same toggle handler still works.
export const foldHtml = (key, cls, head, body, collapsed, defaultClosed = false) =>
  `<details class="${cls} iv-fold" data-iv-fold="${esc(key)}"${isFolded(collapsed, key) !== defaultClosed ? '' : ' open'}><summary class="iv-fold-sum">${head}</summary><div class="iv-fold-body">${body}</div></details>`;

// the live output tail: the request's own, else the current (last) step's; the last lines only
export function tailOf(r) {
  const t = r.tail ?? [...(r.steps || [])].reverse().find((s) => s.tail)?.tail ?? '';
  return (Array.isArray(t) ? t.join('\n') : String(t)).split('\n').slice(-TAIL_LINES).join('\n').slice(-1500);
}
export function stepOf(r) {
  if (r.step) return typeof r.step === 'object' ? r.step.name : r.step;
  const open = (r.steps || []).filter((s) => s.startedAt != null && s.endedAt == null || s.start != null && s.end == null);
  return (open[open.length - 1] || (r.steps || [])[(r.steps || []).length - 1])?.name || null;
}

// Still waiting on a person: the owner (needsOwner, or a hold that expired to the owner) or a manager hold nobody has
// answered (ownerApprovable, or a returned needs_approval at a known commit). `returned` is a final state, so a results
// list would age it out; this keeps it in the waiting section until the API says a newer request superseded it.
export function awaitingAnswer(r) {
  if (!r || typeof r !== 'object' || r.state === 'cancelled' || r.outcome === 'superseded') return false;
  if (r.needsOwner === true || r.ownerApprovable === true) return true;
  if (r.ownerApprovable === false || r.needsOwner === false) return false;
  // a record the API has not classified: an expired-to-owner hold, or a manager hold still open
  return !!(r.ownerEscalated || r.realert?.stop === 'expired to owner')
    || (r.state === 'returned' && r.outcome === 'needs_approval' && !!r.branchSha);
}
export function ownerTurn(r) {
  return !!(r && (r.needsOwner || r.ownerEscalated || r.realert?.stop === 'expired to owner'));
}

// The requests only the owner can settle now: the filter, the answer popup and the Needs you tile all read this one rule.
export const ownerHolds = (requests = []) => requests.filter((r) => awaitingAnswer(r) && ownerTurn(r) && !r.aiReading);
// Why the AI did not pass it, one line per reviewer (its verdict, then what it read); else the lane's own reason
export function holdWhy(r) {
  return reviewsOf(r).map((x) => `${x.name || 'reviewer'}: ${[x.why, x.summary].filter(Boolean).join('. ')}`).join('\n') || firstLine(r.reason, 400);
}

export function groupByRepo(requests) {
  const repos = new Map();
  for (const raw of requests) {
    const r = normRequest(raw);   // normalise once so the sort sees numeric timestamps and the row builders see deploy / version / env
    const k = r.repo || '(unknown repo)';
    if (!repos.has(k)) repos.set(k, { repo: k, queue: [], running: [], results: [], held: [] });
    const g = repos.get(k);
    if (awaitingAnswer(r)) g.held.push(r);
    if (r.state === 'queued') g.queue.push(r); else if (r.state === 'running') g.running.push(r); else if (FINAL.includes(r.state)) g.results.push(r);
  }
  for (const g of repos.values()) {
    g.queue.sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
    g.results.sort((a, b) => (b.finishedAt ?? b.updatedAt ?? 0) - (a.finishedAt ?? a.updatedAt ?? 0));
  }
  return [...repos.values()].sort((a, b) => a.repo.localeCompare(b.repo));
}

const sessionHtml = (s) => (s ? `<a href="/?s=${encodeURIComponent(s)}" data-iv-open="${esc(s)}">${esc(s)}</a>` : '<span class="lv-k">no session</span>');
const kv = (k, v) => `<span class="lv-c"><span class="lv-k">${k}</span> ${v}</span>`;
// The lane never sets `commitUrl` (the view used to render it as a link); keep the field but render only the label.
const shaHtml = (r) => r.sha ? `<code>${esc(sha12(r.sha))}</code>` : '';

// armed: the request id whose cancel button was tapped once
export function cancelHtml(r, armed, { inline = false } = {}) {
  const held = r.state === 'returned' && awaitingAnswer(r);
  if (r.state !== 'queued' && !held) return '';
  const on = armed === r.id;
  const label = held ? 'decline' : 'cancel';
  const button = `<button class="sbtn${on ? ' danger' : ''}" data-iv-cancel="${esc(r.id)}">${icon('x', 12)} ${on ? `tap again to ${label}` : label}</button>`;
  return inline ? button : `<span class="lv-acts">${button}</span>`;
}

export function queueRowHtml(r, { armed = null } = {}) {
  const n = normRequest(r);
  return `<div class="lv-row ticket" data-iv-focus="${esc(n.id)}" data-iv-id="${esc(n.id)}"><span class="lv-c lv-res"><b>#${esc(n.position ?? '?')} ${icon('git-branch', 13)} ${esc(n.branch)}</b><span class="lv-badge">${esc(n.id)}</span></span>`
    + `<span class="lv-c iv-story">${esc(storyOf(n))}</span>` + kv('session', sessionHtml(n.session)) + (deployScope(n) ? kv('deploy', esc(deployScope(n))) : '') + cancelHtml(n, armed) + '</div>';
}

export function runningRowHtml(r, now = Date.now()) {
  const n = normRequest(r);
  const step = stepOf(n), tail = tailOf(n);
  return `<div class="lv-row" data-iv-focus="${esc(n.id)}" data-iv-id="${esc(n.id)}"><span class="lv-c lv-res"><b>${icon('git-branch', 13)} ${esc(n.branch)} -> ${esc(n.target || '?')}</b><span class="lv-badge central">${esc(LABEL.running)}</span></span>`
    + `<span class="lv-c iv-story">${esc(storyOf(n, now))}</span>` + kv('step', `<b>${esc(step || 'starting')}</b>`) + kv('session', sessionHtml(n.session)) + (deployScope(n) ? kv('deploy', esc(deployScope(n))) : '')
    + kv('started', esc(fmtAgo(n.startedAt ?? n.createdAt, now)))
    + (tail ? `<pre class="iv-tail">${esc(tail)}</pre>` : '') + '</div>';
}

export function resultRowHtml(r, now = Date.now()) {
  const n = normRequest(r);
  const bad = BAD.includes(n.state);
  return `<div class="lv-row${bad ? ' idle' : ''} iv-${esc(n.state)}" data-iv-focus="${esc(n.id)}" data-iv-id="${esc(n.id)}"><span class="lv-c lv-res"><b>${icon('git-branch', 13)} ${esc(n.branch)}</b><span class="lv-badge ${bad ? 'legacy' : 'central'}">${esc(LABEL[n.state] || n.state)}</span></span>`
    + `<span class="lv-c iv-story">${esc(storyOf(n, now))}</span>` + kv('id', esc(n.id)) + kv('session', sessionHtml(n.session))
    + (n.sha ? kv('sha', shaHtml(n)) : '')
    + (n.version ? kv('deployed', `<a href="/?deploys=1">${esc(n.version)}</a>${n.env ? ` to ${esc(n.env)}` : ''}`) : '')
    + kv('when', esc(fmtAgo(n.finishedAt ?? n.updatedAt, now)))
    + (n.reason ? `<span class="lv-c lv-over">${bad ? icon('alert', 11) + ' ' : ''}${esc(n.reason)}</span>` : '') + '</div>';
}

// A request held as "needs approval" (the lane says which: ownerApprovable): what it waits on, the diff summary and the owner's
// button. The button carries the commit shown, and the approval counts for that commit only.
function approvalActionsHtml(n, armed, primary = false) {
  const on = armed === `approve:${n.id}`;
  return `<div class="lv-acts iv-actions" role="group" aria-label="Integration decision"><button class="sbtn${on ? ' danger' : primary ? ' primary' : ''}" data-iv-approve="${esc(n.id)}" data-iv-sha="${esc(n.branchSha || '')}">${icon('check', 12)} ${on ? `tap again to approve ${esc(sha12(n.branchSha))}` : 'approve'}</button>`
    + cancelHtml(n, armed, { inline: true }) + '</div>';
}
const heldBadge = (n) => (n.aiReading ? 'AI review' : ownerTurn(n) ? 'needs you' : 'needs approval');

export function heldRowHtml(r, { armed = null, collapsed = null } = {}) {
  const n = normRequest(r);
  const tail = tailOf(n);
  const fk = `row:${n.id}`;
  const feedback = reviewerFeedbackHtml(n);
  const diagnostics = kv('id', esc(n.id)) + kv('commit', `<code>${esc(sha12(n.branchSha))}</code>`) + kv('session', sessionHtml(n.session)) + (deployScope(n) ? kv('deploy', esc(deployScope(n))) : '')
    + (n.reason ? `<span class="lv-c lv-over">${icon('alert', 11)} ${esc(n.reason)}</span>` : '')
    + reviewDetailHtml(n) + (tail ? `<pre class="iv-tail">${esc(tail)}</pre>` : '');
  return `<div class="lv-row idle iv-held" data-iv-focus="${esc(n.id)}" data-iv-id="${esc(n.id)}"><span class="lv-c lv-res"><b>${icon('git-branch', 13)} ${esc(n.branch)} -> ${esc(n.target || '?')}</b><span class="lv-badge legacy">${heldBadge(n)}</span></span>`
    + `<span class="lv-c iv-story">${esc(storyOf(n))}</span>`
    + approvalActionsHtml(n, armed)
    + (n.reason && !feedback ? `<span class="lv-c lv-over iv-why">${icon('alert', 11)} ${esc(firstLine(n.reason, 240))}</span>` : '')
    + (feedback ? foldHtml(`${fk}:reviews`, 'lv-sub iv-feedback', '<h4 class="lv-h">Reviewer feedback</h4>', `<ul class="iv-reviews">${feedback}</ul>`, collapsed) : '')
    + foldHtml(`${fk}:technical`, 'lv-sub iv-technical', '<h4 class="lv-h">Technical details</h4>', diagnostics, collapsed, true) + '</div>';
}

export function viewHtml(data, { now = Date.now(), armed = null, limit = 8, focus = null, collapsed = null, needsOnly = false } = {}) {
  if (data && data.ok === false) return `<div class="sheet-empty" role="alert">${esc(data.error || 'integration lane unavailable')}</div>`;
  const picked = focus ? rowsOf(data).find((r) => r?.id === focus) : null;
  if (picked) return focusHtml(picked, now, collapsed, armed);
  const groups = groupByRepo(needsOnly ? ownerHolds(rowsOf(data)) : rowsOf(data));
  if (needsOnly && !groups.length) return '<div class="sheet-empty">Nothing needs you</div>';
  if (!groups.length) return '<div class="sheet-empty">No integration requests yet. A session hands off with <code>integrate request &lt;branch&gt;</code>.</div>';
  return groups.map((g) => {
    const rk = `repo:${g.repo}`;
    const heldLabel = g.held.some(ownerTurn) ? 'needs you' : 'waiting for approval';
    const held = g.held.length ? foldHtml(`${rk}:held`, 'lv-sub', `<h4 class="lv-h">${icon('alert', 12)} ${heldLabel} (${g.held.length})</h4>`, g.held.map((r) => heldRowHtml(r, { armed, collapsed })).join(''), collapsed) : '';
    const running = g.running.length ? foldHtml(`${rk}:running`, 'lv-sub', `<h4 class="lv-h">${icon('timer', 12)} running (${g.running.length})</h4>`, g.running.map((r) => runningRowHtml(r, now)).join(''), collapsed) : needsOnly ? '' : '<div class="sheet-empty">nothing running</div>';
    const queue = g.queue.length ? foldHtml(`${rk}:queue`, 'lv-sub', `<h4 class="lv-h">${icon('timer', 12)} queue (${g.queue.length})</h4>`, g.queue.map((r) => queueRowHtml(r, { armed })).join(''), collapsed) : '';
    const results = g.results.length > g.held.length ? foldHtml(`${rk}:results`, 'lv-sub', '<h4 class="lv-h">recent results</h4>', g.results.filter((r) => !awaitingAnswer(r)).slice(0, limit).map((r) => resultRowHtml(r, now)).join(''), collapsed) : '';
    return foldHtml(rk, 'lv-env', `<h3 class="lv-h">${icon('git-branch', 13)} ${esc(g.repo)}</h3>`, held + running + queue + results, collapsed);
  }).join('');
}

export { tap };   // the two-tap rule (two-tap.js)
export function approveRequest(id, sha) {
  return actionRequest(id) && /^[0-9a-f]{40,64}$/.test(String(sha || '')) ? { url: `/api/integration/requests/${encodeURIComponent(id)}/owner-approve`, body: { sha } } : null;
}
export function actionRequest(id) {
  return /^[\w.-]{1,64}$/.test(String(id || '')) ? { url: `/api/integration/requests/${encodeURIComponent(id)}/cancel`, body: {} } : null;
}

// ----- Readable view (owner 2026-11-29: "if I select a particular integration I am not able to understand what it is doing") -----
// One plain sentence per request (what it is, where it stands, what happens next) and its steps as a checklist in plain words.
export const STEP_TEXT = {
  fetch: 'get the branch', resolve: 'find the commit to merge', worktree: 'prepare a clean copy', precheck: 'quick safety checks',
  install: 'install packages', merge: 'merge it with main', test: 'run the tests', evaluate: 'check the change is safe to merge',
  'ui-review': 'review the screens it changes', 'ai-review': 'review the change', push: 'publish it on main', 'ci-tip': 'wait for the GitHub checks',
  deploy: 'deploy it', 'deploy-pull': 'download it on the server', 'deploy-install': 'install it on the server',
  'deploy-syntax': 'check the server code starts', 'deploy-check': 'check the live version is the new one',
  'registry-install': 'install the lease files', 'ui-review-live': 'look at the live screens',
};
const stepText = (name) => STEP_TEXT[name] || String(name || 'starting').replace(/-/g, ' ');
const WHERE = { frontend: 'the web pages', server: 'the server', host: 'the lab hosts', full: 'everything (pages, server, hosts)', self: 'the dashboard' };
const span = (a, b) => (a != null && b != null && b >= a ? fmtMin((b - a) / 60000) : null);
// A restarted request (the lane restarted mid-step) keeps the steps of its earlier tries: a try starts again at a "get the branch"
// that follows a step which never ended. -> { steps (the last try), tries (the earlier ones, oldest first) }
export function lastTry(steps = []) {
  const tries = [[]];
  steps.forEach((x, i) => {
    const prev = steps[i - 1];
    if (x?.name === 'fetch' && prev && (prev.endedAt ?? prev.end) == null) tries.push([]);
    tries.at(-1).push(x);
  });
  return { steps: tries.at(-1), tries: tries.slice(0, -1) };
}
const firstLine = (s, n = 160) => { const t = String(s || '').split('\n').map((x) => x.trim()).find(Boolean) || ''; return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export function storyOf(raw, now = Date.now()) {
  const r = normRequest(raw);
  const who = r.session ? `from the session ${r.session}` : 'with no session';
  const where = WHERE[deployScope(r)] || (r.env === 'live' ? WHERE.self : r.env) || null;
  const end = r.finishedAt ?? r.updatedAt;
  const took = span(r.createdAt, end), waited = span(r.createdAt, r.startedAt), worked = span(r.startedAt, end);
  const timing = took ? ` It took ${took}${waited && worked ? ` (${waited} waiting in line, ${worked} of checks)` : ''}.` : '';
  if (awaitingAnswer(r) && r.destructiveMigrations?.length) return `A change ${who} removes or rewrites database data (${r.destructiveMigrations.join(', ')}) and waits for your approval before it can merge. The lane does not run it on any database.`;
  if (awaitingAnswer(r) && r.aiReading) return `A change ${who} touches a critical path: an AI reviewer (Opus, then Sonnet) is reading it now. It merges if a reviewer passes it; if every reviewer refuses, it comes to you.`;
  if (awaitingAnswer(r)) return `A change ${who} waits for your approval before it can merge.`;
  switch (r.state) {
    case 'queued': return `A change ${who}, waiting in line (number ${r.position ?? '?'}). When its turn comes it is tested and merged into ${r.target || 'main'}${where ? `, then deployed to ${where}` : ''}.`;
    case 'running': return `A change ${who}, being checked now: ${stepText(stepOf(r))} (step ${lastTry(r.steps).steps.length || 1}). Started ${fmtAgo(r.startedAt ?? r.createdAt, now)}${waited ? ` after ${waited} in line` : ''}.${where ? ` If everything passes it goes live on ${where}.` : ' If everything passes it is merged into main.'}`;
    case 'deployed': return `Done: merged into ${r.target || 'main'} and live on ${where || r.env || 'its server'} ${fmtAgo(end, now)}.${timing}`;
    case 'merged': return `Done: merged into ${r.target || 'main'} ${fmtAgo(end, now)}${where ? '' : '; nothing to deploy'}.${timing}`;
    case 'merged_ci_superseded': return `Done: merged into ${r.target || 'main'} ${fmtAgo(end, now)}; a newer merge replaced its GitHub check.${timing}`;
    case 'merged_ci_red': return `Merged into ${r.target || 'main'}, but the GitHub checks failed afterwards. The session must fix it.`;
    case 'deploy_failed': return `Merged into ${r.target || 'main'}, but the deploy to ${where || 'its server'} failed.`;
    case 'returned_after_deploy': return `Merged, then sent back to ${r.session || 'its author'}: its UI review failed after the ${r.deployed || r.selfDeploy ? 'deploy' : 'merge'}. The merge stays; the task is reopened with its developer.`;
    case 'returned': return `Sent back to ${r.session || 'its author'}, nothing merged: it failed at "${stepText((r.steps || []).filter((s) => s.ok === false).at(-1)?.name || r.step)}". The session fixes it and asks again.`;
    case 'cancelled': return `Cancelled ${fmtAgo(end, now)}; nothing was merged.`;
    default: return `${LABEL[r.state] || r.state}.`;
  }
}

// the steps the lane ran, in order: done / failed / running now, each with its time
export function stepsHtml(raw, now = Date.now()) {
  const r = normRequest(raw);
  const { steps, tries } = lastTry(r.steps || []);
  if (!steps.length) return r.state === 'queued' ? '<div class="sheet-empty">no step yet: it waits in line</div>' : '';
  const list = (ss, last) => `<ol class="iv-steps">${ss.map((x) => {
    const a = toMs(x.startedAt ?? x.start), b = toMs(x.endedAt ?? x.end);
    const st = b == null ? (last && r.state === 'running' ? 'now' : 'stopped') : x.ok === false ? 'fail' : 'ok';
    const mark = st === 'ok' ? icon('check', 12) : st === 'fail' ? icon('x', 12) : icon('timer', 12);
    const time = b != null ? span(a, b) || '' : st === 'now' ? `running ${fmtAgo(a, now).replace(' ago', '')}` : 'stopped';
    return `<li class="is-${st}">${mark} <span>${esc(stepText(x.name))}</span><span class="dim">${esc(time)}</span></li>`;
  }).join('')}</ol>`;
  return list(steps, true) + (tries.length ? `<details class="iv-earlier"><summary class="dim">restarted ${tries.length === 1 ? 'once' : `${tries.length} times`} (the lane restarted during a step): the earlier ${tries.length === 1 ? 'try' : 'tries'}</summary>`
    + tries.map((t) => list(t, false)).join('') + '</details>' : '');
}

// Total elapsed time of the request: from when it was created (or its first step) to now while running, to its end once finished.
export function totalElapsed(r, now = Date.now()) {
  const n = normRequest(r);
  const from = n.createdAt ?? n.startedAt ?? toMs((n.steps || [])[0]?.startedAt ?? (n.steps || [])[0]?.start);
  const to = n.finishedAt ?? now;
  return span(from, to);
}

const REVIEW_CONCERNS = {
  'runs-downloaded-code': 'Executes downloaded code.', 'downloaded-code': 'Executes downloaded code.',
  'weakens-gate': 'Weakens a safety check.', 'self-approval': 'Changes its own approval rules.', unclear: 'Needs clarification.',
};
function reviewConcern(x) {
  const flags = /^flags:\s*(.+)/i.exec(x.why || '');
  if (flags) return [...new Set(flags[1].split(',').map((s) => REVIEW_CONCERNS[s.trim()] || s.trim().replace(/-/g, ' ')))].join(' ');
  if (/usage limit/i.test(x.why || '')) return 'Usage limit reached.';
  if (/timeout|timed out/i.test(x.why || '')) return 'Review timed out.';
  if (/^no answer/i.test(x.why || '')) return 'No verdict returned.';
  return firstLine(x.summary || x.why || 'No explanation supplied.', 2000);
}
const reviewsOf = (r) => {
  const reviews = Array.isArray(r.aiReview?.steps) && r.aiReview.steps.length ? r.aiReview.steps : r.aiRefused;
  return Array.isArray(reviews) ? reviews.filter((x) => x && typeof x === 'object') : [];
};
// Short concerns are scannable; the full reviewer explanation is shown in the expanded section and under technical details.
function reviewerFeedbackHtml(r) {
  return reviewsOf(r).map((x) => {
    const unavailable = x.ran === false || /^no answer|^cannot run/i.test(x.why || '');
    const label = x.pass ? 'Approved' : unavailable ? 'Unavailable' : 'Changes requested';
    const mark = x.pass ? 'check' : unavailable ? 'x' : 'alert';
    return `<li class="iv-review"><div class="iv-review-head"><b>${esc(x.name || 'Reviewer')}</b><span class="iv-review-state">${icon(mark, 12)} ${label}</span></div>`
      + `<p>${esc(reviewConcern(x))}</p></li>`;
  }).join('');
}

const reviewDetailHtml = (r) => reviewsOf(r).map((x) => `<p class="iv-diagnostic"><b>${esc(x.name || 'Reviewer')}:</b> ${esc(firstLine(x.summary || x.why || 'No explanation supplied.', 600))}</p>`).join('');

// The decision comes first. Diagnostics start folded and remain toggleable across polling repaints.
export function focusHtml(raw, now = Date.now(), collapsed = null, armed = null) {
  const r = normRequest(raw);
  const waiting = awaitingAnswer(r);
  const tail = r.state === 'running' || BAD.includes(r.state) ? tailOf(r) : '';
  const fk = `focus:${r.id}`;
  const badge = waiting ? heldBadge(r) : (LABEL[r.state] || r.state);
  const feedback = reviewerFeedbackHtml(r);
  const story = storyOf(r, now);
  const facts = `<dl class="iv-facts"><div><dt>Session</dt><dd>${sessionHtml(r.session)}</dd></div><div><dt>Request</dt><dd>${esc(r.id)}</dd></div>`
    + (r.task ? `<div><dt>Task</dt><dd>${esc(r.task)}</dd></div>` : '')
    + (r.branchSha || r.sha ? `<div><dt>Commit</dt><dd><code>${esc(sha12(r.branchSha || r.sha))}</code></dd></div>` : '')
    + (r.version ? `<div><dt>Version</dt><dd>${esc(r.version)}</dd></div>` : '') + '</dl>';
  const diagnostics = facts + reviewDetailHtml(r) + (r.reason ? `<p class="iv-diagnostic">${esc(r.reason)}</p>` : '')
    + (tail ? `<pre class="iv-tail">${esc(tail)}</pre>` : '');
  const total = totalElapsed(r, now);
  const checksHead = `<h4 class="lv-h">Checks</h4>${total ? `<span class="dim iv-total">total ${esc(total)}</span>` : ''}`;
  return `<section class="lv-env iv-focus" data-iv-id="${esc(r.id)}"><div class="iv-focus-top"><button class="sbtn" data-iv-focus="">${icon('chevron-left', 12)} all requests</button>`
    + `<span class="lv-badge">${icon(waiting || BAD.includes(r.state) ? 'alert' : r.state === 'running' || r.state === 'queued' ? 'timer' : r.state === 'cancelled' ? 'x' : 'check', 12)} ${esc(badge)}</span></div>`
    + `<header class="iv-heading"><p class="iv-project">${esc(r.repo)}</p><h3 class="iv-title">${esc(r.branch)}</h3><p class="iv-story">${esc(story)}</p></header>`
    + (waiting ? approvalActionsHtml(r, armed, true) : '')
    + (r.reason && !feedback ? `<p class="iv-why lv-over">${icon('alert', 12)} ${esc(firstLine(r.reason, 400))}</p>` : '')
    + (feedback ? foldHtml(`${fk}:reviews`, 'lv-sub iv-feedback', '<h4 class="lv-h">Reviewer feedback</h4>', `<ul class="iv-reviews">${feedback}</ul>`, collapsed) : '')
    + foldHtml(`${fk}:steps`, 'lv-sub', checksHead, stepsHtml(r, now), collapsed, r.state !== 'running')
    + foldHtml(`${fk}:technical`, 'lv-sub iv-technical', '<h4 class="lv-h">Technical details</h4>', diagnostics, collapsed, true) + '</section>';
}
