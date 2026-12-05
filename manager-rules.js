// Manager rules engine (owner-approved suggestion of the token-usage audit, 2026-12-04).
//
// The manager (one long Claude conversation) made 1,815 logged decisions in 7 days; about 65-70 % of them follow a fixed rule and
// 25-30 % need judgement. This module is the first table as code: decideEvent(rec, facts) answers for one manager-feed line with
// no model call, or names the kind of judgement a fresh short session (manager-judgement.js) must make. Pure: no clock, no files,
// no network. It never sends or closes anything; the caller acts on the answer. See docs/MANAGER-RULES.md for the rule list.
//
//   decideEvent(rec, facts) -> { route, rule?, kind?, action?, model?, once?, why }
//     (model: the first model of the doubt chain, when it is not the kind's own; once: a key the executor judges only once per session)
//     route 'drop'     nothing to do, do not wake the manager (rule)
//     route 'rule'     code does `action` itself (rule)
//     route 'ai'       a fresh judgement session decides, `kind` is one of JUDGEMENT_KINDS (or the tiny 'ask-route' check)
//     route 'manager'  no rule and no judgement kind matched: the manager sees it as before (never silently dropped)
//
// rec = a line of manager-events.jsonl ({ kind, state, session, title, body, priority, handled, ... }).
// facts = what the caller knows about the session / world (all optional; an absent fact never makes a rule fire):
//   sessionGone, ownerInChat, timedWait, alreadyHandled   booleans: the wake would find nothing to do
//   ownerAnswer {session}                                  an owner answer to a Q-id, to pass to the asking session
//   triage {session, builder, verdict}                     an Opus suggestion triage result
//   personOnly, ownerChat                                  the ask is the owner's (permission prompt, login, the owner's own chat)
//   permission {ownWorktree, destructive}                  a permission prompt the allowlist can judge
//   doneCheck 'pass'|'fail', managerStarted, suggestionsOpen, ownerQuestionOpen, evidenceDoubt   an accepted-done candidate
//   ci {main:'red', fixOwner}                              CI state of main and who already owns the fix
//   diskPct, loadPct                                       health numbers
//   bugDrainLive                                           the bug drain is in live mode (it starts workers); absent = dry
export const JUDGEMENT_KINDS = ['diff-review', 'technical-answer', 'done-return', 'design-scope', 'over-cap'];
export const AI_KINDS = [...JUDGEMENT_KINDS, 'ask-route'];

export const DISK_ALERT_PCT = 90;
export const LIMIT_RE = /\b(?:credits?|billing|payment|invoice|budget|spend(?:ing)? limit|weekly limit|quota|rate.?limit|out of (?:credit|funds)|top.?up)\b/i;
// The body of a needs-manager event for a done whose closing review lists open items (stall.js managerAsk "said done, not fully confirmed: ...").
export const DONE_OPEN_RE = /\bsaid done, not fully confirmed:\s*(.*)$/is;
export const DESIGN_RE = /\b(?:design|architecture|scope|trade-?off|should we|which approach|option [a-d1-4]\b|no build yet|replay first)\b/i;

// Kinds the wake policy already marks `ignore` (scripts/manager-event-policy.json) plus pure notices: ghosty tells the sessions itself.
// external-result is NOT a notice: ghosty does not relay it to the Mac / cloud session (the manager did; replay 2026-12-04), see rule external-result.
const NOISE_KINDS = new Set(['told', 'daily', 'overlap', 'lease', 'jev', 'handoff', 'speed-review']);
const NOISE_PREFIXES = ['session-closed:', 'share:', 'token-budget-'];

const drop = (rule, why) => ({ route: 'drop', rule, why });
const rule = (id, action, why) => ({ route: 'rule', rule: id, action, why });
const ai = (kind, why) => ({ route: 'ai', kind, why });
const text = (rec) => `${rec.title || ''} ${rec.body || ''}`;
const isSessionKind = (k, name) => k === name || String(k).endsWith(`:${name}`);

export function decideEvent(rec = {}, facts = {}) {
  const kind = String(rec.kind || '');
  const f = facts || {};

  // 1. Woke up and found nothing to do (14 %): never wake for it.
  if (rec.handled) return drop('handled', `already delivered (${rec.handled})`);
  if (f.alreadyHandled) return drop('already-handled', 'the same event was already handled');
  if (f.sessionGone) return drop('session-gone', 'the session no longer exists');
  if (f.ownerInChat && f.ownerChat !== false && !f.personOnly) return drop('owner-in-chat', 'the owner is in that chat');
  if (f.timedWait) return drop('timed-wait', 'a timed wait that ends by itself');
  if (NOISE_KINDS.has(kind) || NOISE_PREFIXES.some((p) => kind.startsWith(p))) return drop('notice', `${kind} is a notice, ghosty tells the sessions itself`);

  // 2. Passing an answer on (8 %): the dashboard sends it, the lane already reports merges.
  if (kind === 'owner-answer' && f.ownerAnswer?.session) return rule('relay-owner-answer', { type: 'send', to: f.ownerAnswer.session, what: 'owner-answer' }, 'owner answers go straight to the session that asked');
  if (kind === 'integration' && /merged/i.test(`${rec.state || ''} ${text(rec)}`)) return drop('merge-notice', 'the lane reports merges to the session');
  // a Mac / cloud session's lane result: nobody relays it but the manager; the owner gets it (external-result.js also pushes after 10 min unacknowledged)
  if (kind === 'external-result') return rule('external-result', { type: 'owner', reason: 'external-result' }, 'a Mac or cloud lane result only the owner can pass on');

  // 3. Moving suggestions (8 %): Opus triage already decided.
  if (kind === 'suggestion-triaged' && f.triage) {
    const to = f.triage.verdict === 'yes' ? f.triage.builder || f.triage.session : f.triage.session;
    if (to) return rule('route-suggestion', { type: 'send', to, what: 'suggestion-triage', verdict: f.triage.verdict || null }, 'triage verdict goes to the builder (yes) or back to the session');
  }
  // An approved suggestion with nobody to build it (2026-12-05): the manager, paused, would start a builder (suggestion-builder.js).
  // Code starts one only where the executor's builder can tell the repo (a tester's pane); otherwise the owner hears of it at once.
  if (kind === 'suggestion-orphan') {
    if (!rec.session || !Number.isInteger(rec.n)) return rule('suggestion-orphan-owner', { type: 'owner-notify', reason: 'suggestion-orphan' }, 'the approved suggestion has nobody to build it');
    return rule('suggestion-orphan', { type: 'build-suggestion', session: rec.session, n: rec.n }, 'an approved suggestion has nobody to build it: start a builder');
  }

  // 4. Routing questions to the owner (12 %).
  if (isSessionKind(kind, 'asks') || isSessionKind(kind, 'waiting')) {
    if (f.personOnly) return rule('ask-person-only', { type: 'owner', reason: 'person-only' }, 'only the owner answers this');
    if (f.ownerChat) return rule('ask-owner-chat', { type: 'owner', reason: 'owner-chat' }, 'the question is in the owner\'s own chat');
    if (LIMIT_RE.test(text(rec))) return rule('ask-limit', { type: 'owner', reason: 'limit' }, 'money / credit / quota limit: owner alert');
    if (f.permission) {
      if (f.permission.ownWorktree && f.permission.destructive === false) return rule('permission-allowlist', { type: 'approve' }, 'own worktree, no deletions');
      return rule('permission-owner', { type: 'owner', reason: 'permission' }, 'a permission prompt outside the allowlist');
    }
    return ai('ask-route', 'unclear ask: a cheap Haiku check says owner or manager');
  }

  // 5. Health, disk, load and quota sweeps (3 %): threshold plus an alert.
  if (kind === 'disk' && Number.isFinite(f.diskPct)) return f.diskPct >= DISK_ALERT_PCT ? rule('disk-alert', { type: 'owner', reason: 'disk' }, `disk at ${f.diskPct} %`) : drop('disk-ok', `disk at ${f.diskPct} %`);
  if (kind === 'health' || kind === 'quota' || kind === 'credits') return rule('health-alert', { type: 'owner', reason: kind }, 'covered by ghosty-health-watch: threshold crossed, alert');
  // A quota hold and its resume (2026-12-05): the quota poll releases a hold when the window recovers (manager.js
  // reevaluateHolds) and the owner's Resume overrides it. It already pushed its own alert; nothing waits on the manager.
  if (kind === 'hold' || kind === 'resume') return drop('quota-hold', 'a quota hold ends with the quota window or the owner Resume');
  // A bug a session filed (2026-12-05). Live drain: it picks open bugs up every 3 h and a bug it cannot start wakes the manager
  // itself (bug-drain-cannot). Dry drain: nobody fixes it automatically, so the owner hears of it now, not hours later in the digest.
  if (kind === 'bug') {
    if (rec.bug?.test) return drop('bug-test', 'a test report, not a real bug');
    if (f.bugDrainLive === true) return drop('bug-drain', 'the bug drain picks open bugs up; one it cannot start tells the manager');
    return rule('bug-drain-dry', { type: 'owner-notify', reason: 'bug-drain-dry', note: 'The bug drain is in dry mode: no worker will pick this bug up automatically.' }, 'the bug drain is in dry mode: nobody starts a fixer');
  }
  // A bug the drain could not start (2026-12-05): it is blocking, or a tester filed it and no worker took it. While the AI manager
  // runs this is one urgent wake; with the manager paused the owner hears of it now, not hours later in the digest (one notice per
  // bug per 6 h). The bug id is the notice's subject: two bugs of one filing session must not collapse into one notice.
  if (kind === 'bug-drain-cannot') return rule('bug-drain-cannot', { type: 'owner-notify', reason: 'bug-drain-cannot', subject: rec.bugId || null, note: 'The bug drain could not start a worker for it: start one, or give it to a session.' }, 'the bug drain could not start a worker: the owner decides');

  // 6. CI red on main (2 %).
  if (kind === 'ci' && f.ci?.main === 'red') return f.ci.fixOwner ? drop('ci-owned', `${f.ci.fixOwner} already owns the fix`) : rule('ci-fixer', { type: 'start-session', template: 'ci-fixer' }, 'main is red and nobody owns the fix');

  // 7. Time boxes (1 %): a timer.
  if (kind === 'timebox') return rule('timebox', { type: 'send', to: rec.session || null, what: 'timebox' }, 'a timer, not a judgement');

  // 8. Accepting a done and closing the session (19 %).
  if (kind === 'done-check') {
    if (f.doneCheck === 'fail') return drop('done-check-failed', 'the done check pushes the session back itself');
    if (f.doneCheck === 'pass') {
      if (f.evidenceDoubt) return ai('done-return', 'the done check passed but the evidence may not prove the claim');
      if (f.suggestionsOpen || f.ownerQuestionOpen) return rule('done-keep-open', { type: 'keep-open' }, 'a suggestion or owner question is still open');
      if (f.managerStarted === false) return rule('done-owner-closes', { type: 'keep-open' }, 'not started by the manager: the requester closes it');
      return rule('done-accept-close', { type: 'accept-close' }, 'done check passed, nothing open, the manager started it');
    }
  }

  // A failed deploy (2026-12-05): the failure already pushed an interrupt to the owner (push.js defaultTier: deploy failed),
  // so it never waits for the digest. A host skipped for a lease, or a catch-up that already covers it, is not a failure.
  if (kind === 'deploy' && rec.state === 'failed') {
    if (/skipped \(leased\)|already covered|no new request|not requested/i.test(text(rec))) return drop('deploy-covered', 'the host was skipped for a lease or already covered by a catch-up, not failed');
    return drop('deploy-failed', 'the failed deploy already reached the owner as an interrupt push');
  }

  // A question the session put to the owner, which the owner-stop check sent on as technical (owner 2026-12-06: "stop the reviewer
  // from answering in your own chat"; 2026-12-05 the judge answered "yes, do 1, 2 and 3" in the owner's chat after "explain first").
  // No judge reads it: the owner hears of it once and answers in the chat.
  if (isSessionKind(kind, 'needs-manager') && rec.ownerAsk) return rule('owner-ask', { type: 'owner-notify', reason: 'owner-ask', note: 'The session asked you. No reviewer answers it: reply in its chat.' }, 'a question the session put to the owner is never answered by the judge');
  // A done whose closing review lists open items (owner 2026-12-06): only an Opus verdict can record it, so Sonnet is skipped, and one
  // closing text is judged once (2026-12-05: switch-failed re-sent its closing block and Sonnet ran twice before Opus accepted it).
  if (isSessionKind(kind, 'needs-manager') && DONE_OPEN_RE.test(text(rec))) {
    const open = (DONE_OPEN_RE.exec(text(rec))[1] || '').replace(/\s*\[[^\]]*\]?\s*$/, '').replace(/\s+/g, ' ').trim();
    return { ...ai('technical-answer', 'a done with open items: an Opus verdict records it or sends it back'), model: 'opus', once: `done-open:${open}` };
  }

  // The four judgement kinds.
  if ((kind === 'integration' || kind === 'deploy') && /held|approve|approval|blocked/i.test(`${rec.state || ''} ${text(rec)}`)) return ai('diff-review', 'read the diff before approving a held merge or deploy');
  if (isSessionKind(kind, 'needs-manager')) return ai(DESIGN_RE.test(text(rec)) ? 'design-scope' : 'technical-answer', 'a session needs a decision from the manager');

  // A session over its context cap (owner 2026-12-04, over-cap.js): the judge names the class (waste, guidance, handover,
  // owner) and the code does the action. The owner is asked only for the class only the owner can decide.
  if (kind === 'over-cap') return ai('over-cap', 'the session is over the context cap: judge what it needs');

  return { route: 'manager', why: `no rule for kind "${kind}"` };
}

// A summary of a list of { rec, facts } -> { total, drop, rule, ai, manager, byRule, byKind }: the measured share of decisions that need no model.
export function coverage(items = []) {
  const out = { total: 0, drop: 0, rule: 0, ai: 0, manager: 0, byRule: {}, byKind: {} };
  for (const it of items) {
    const d = decideEvent(it.rec ?? it, it.facts);
    out.total++; out[d.route]++;
    if (d.rule) out.byRule[d.rule] = (out.byRule[d.rule] || 0) + 1;
    if (d.kind) out.byKind[d.kind] = (out.byKind[d.kind] || 0) + 1;
  }
  out.noModelShare = out.total ? +((out.drop + out.rule) / out.total).toFixed(3) : 0;
  return out;
}
