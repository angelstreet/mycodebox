// Answer popup — pure model (TASK-44 phase 11).
// All queue / keep-alive / AI->button mapping / Jev line formatting live here so they can be
// unit-tested without DOM or fetch. Imported by public/ask-popup.js and test/ask-popup.test.js.
//
// Data the popup reads (from state.status / window.state via the popup):
//   st.name, st.state ('waiting'|'done'|...), st.waitReason, st.stall, st.triage, st.priority, st.lastActivitySec, st.stall.id, st.triage.ai
//
// Notes:
//   - "needs owner" is the same predicate buttons.js / app.js use (waiting + done with a question)
//   - a stall's *id* is the unit of identity across status flickers (TUI repaints can flip a session
//     to 'working' for a few seconds). When the id changes the popup treats it as a new item.
//   - the popup never sends anything itself: it calls askSend() (the existing /api/send + retry
//     path) and then POSTs /api/manager/choice for the agreement record.

// ---------- queue ----------
import { needsOwner, parseQuestionForm, parseMultiReply, formatMultiAnswer, clip } from './buttons.js';
import { displayState, displayStateOf } from './state.js';

// Same predicate renderAttention() (NEEDS YOU strip) uses: a waiting session, or a finished one whose
// closing question the AI reviewer sent to the owner (triage done / skipped / error, not pending).
// The manager's own routine stops (manager.json managerSessions): a deploy wait, "continue?", a finished step. A real owner question
// (owner_decision, permission, owner_action) or any stop with a forbidden topic stays the owner's even in the manager's session.
const MANAGER_OPERATIONAL = ['waiting_deploy', 'merge_wait', 'continue', 'stopped_short', 'done', 'background_wait', 'own_job_wait', 'menu_recommended'];
export function isManagerOperationalStop(st) {
  if (!st?.managerSession) return false;
  const c = st.stall?.case || st.triage?.case;
  return MANAGER_OPERATIONAL.includes(c) && !st.stall?.forbidden;
}
export function isOwnersTurn(st) {
  if (!st || st.hidden) return false;   // a standby manager in shadow (failover state claude) is invisible
  if (st.acceptedFinal) return false;   // recorded final: no check, and no person, is asked again (final-accept.js)
  if (st.stall?.managerSilent) return true;   // a needs-manager request the manager left unanswered for 5 min (manager-silent.js): the owner sees it with the reason
  // The manager started it, so the manager answers it, except a step only the owner can do (owner 2026-11-30: "if it needs me should see
  // needs-owner and need you"). With a question already filed ('ask') the list holds that question (unattachedAsks), not a second row.
  if (st.managerStarted) return st.ownerStep === 'line' && st.state === 'done' && displayState(st) === 'waiting';
  if (st.starter) return false;   // its live spawner answers it (owner 2026-11-30, manager-owned.js routeOf)
  if (['pending', 'manager', 'proceed', 'rewrite', 'answered'].includes(st.ownerStop)) return false;   // a needs-owner stop Opus is checking, one sent back for plain words, an answered suggestion line, a technical one the manager answers, or a minor one the session goes on with (owner-stop-triage.js)
  if (st.suggestions?.state === 'triaging' && st.state !== 'waiting') return false;   // Opus is answering its suggestions (suggestion-triage.js)
  // open suggestions never open a popup or fill NEEDS YOU (owner 2026-11-27): they are a quiet chip (parked-view.js), a yes / no each
  if (isManagerOperationalStop(st)) return false;
  if (st.stall?.escalatedTo === 'manager') return false;   // a lease or deploy stop is the manager's, never the owner's (ops-ask.js)
  if (st.state === 'waiting') return true;
  if (st.state !== 'done' || !needsOwner(st)) return false;
  // `STATUS: waiting: ... Q373` / "waiting: owner's decision" (stall.js waitsOnOwnerQuestion): the wait is the owner's answer (owner 2026-12-01)
  if (st.stall?.status === 'waiting' && st.stall.case === 'owner_decision' && !st.stall.systemWait) return true;
  // "STATUS: needs-owner" is the agent's own word: no AI reviewer has to confirm it (there is none after a restart, or with triage off).
  // A needs-owner line that is really a merge or system wait stays with the manager's rules above.
  if ((st.stall?.status === 'needs-owner' || st.stall?.status === 'needs-starter') && st.stall.case !== 'merge_wait' && !st.stall.systemWait) return true;
  return !!st.triage && st.triage.state !== 'pending';
}

// The id that ties status flickers together. stall.id (the manager's stop id) wins, then triage.id.
// A waiting session the manager has not classified yet has neither: a weak id ('~' prefix) made of the
// session + its wait reason stands in, and is adopted silently when the real id arrives (no re-animation).
export function stallId(st) {
  return st?.stall?.id || st?.triage?.id || null;
}
const weakId = (name, st) => `~${name}|${String(st?.waitReason || st?.stall?.question || '').slice(0, 80)}`;

const prioRank = (p) => ({ P0: 0, P1: 1, P2: 2 }[p] ?? 2);
const byPrio = (a, b) => prioRank(a.priority) - prioRank(b.priority) || a.name.localeCompare(b.name);

// The manager's open questions (ledger asks) that no waiting session already carries. The NEEDS YOU strip
// counts them ("manager · N questions") and the answer popup lists them, so the two always agree.
export function unattachedAsks(asks, statuses, sessions) {
  const waiting = new Set((sessions || []).filter((s) => isOwnersTurn((statuses || {})[s.name])).map((s) => s.name));
  return (asks || []).filter((a) => a && !waiting.has(a.session));
}

// What a session's dot and filters show as "needs you": its own stop is the owner's turn, or it is the manager and questions of its own
// list are open (they sit in the ledger while it keeps working, so its stop alone never turned it red, owner 2026-11-29). Display only:
// isOwnersTurn stays the stop predicate, since unattachedAsks is built on it.
export function needsOwnerNow(name, statuses, sessions, asks = []) {
  if (isOwnersTurn((statuses || {})[name])) return true;
  return name === 'manager' && unattachedAsks(asks, statuses, sessions).length > 0;
}

// THE colour of a session on every surface (dot, card outline, badge, filters and counts, sort order, tile grid, bottom selector, phone):
// 'waiting' (red, needs you) whenever needsOwnerNow says so, else displayState. One rule: on 2026-11-30 the badge and the sort order read
// displayState alone, so an owner-started needs-owner stop was red in the list and "done" in its badge (test/needs-you-one-rule.test.js).
export function shownState(name, statuses, sessions, asks = []) {
  return needsOwnerNow(name, statuses, sessions, asks) ? 'waiting' : displayStateOf(name, statuses);
}

// The live queue: every session that needs the owner now, P0 first (the strip's order), then the
// manager's unattached open questions (one item each; answered by telling the manager).
// A session that stopped only to ask for the approval of its own held request: the request itself is the question (it has the
// approve button), so the popup and the tile show it once.
export function asksForHold(st, holds = []) {
  const text = [st?.ownerAsk, st?.stall?.question].filter(Boolean).join(' ');
  return holds.some((r) => r.branch && text.includes(`approve ${r.branch} on the dashboard`));
}

// holds: the integration requests waiting for the owner's approval (integration-view.js ownerHolds), one item per commit
export function buildQueue(statuses, prios, sessions, asks = [], holds = []) {
  const out = [];
  for (const s of sessions) {
    const st = statuses[s.name];
    if (!isOwnersTurn(st)) continue;
    if (asksForHold(st, holds)) continue;
    if (st?.silent) continue;   // a token ask is quiet (owner 2026-12-04): the answer popup never slides up for it
    const real = stallId(st);
    const id = real || weakId(s.name, st);
    out.push({ name: s.name, id, weak: !real, key: `${s.name}\x1f${id}`, priority: st?.priority || prios?.[s.name] || 'P2' });
  }
  for (const a of unattachedAsks(asks, statuses, sessions)) {
    const id = String(a.id || a.question || '').slice(0, 80);
    out.push({ name: `ask:${id}`, id, weak: false, key: `ask:${id}\x1f${id}`, priority: 'P2', ask: a });
  }
  for (const r of holds) out.push({ name: `lane:${r.id}`, id: r.id, weak: false, key: `lane:${r.id}\x1f${r.branchSha || ''}`, priority: 'P2', lane: r });
  return out.sort(byPrio);
}

export const KEEP_MS = 8000;

// Reconcile the popup's items against the live statuses. An item stays until (a) the owner answered it
// (a send to that session, from the popup or anywhere), (b) its session has been something other than
// waiting / done-needs-owner continuously for >= KEEP_MS, or (c) its stall id changed (that is a new item).
// prev = { items, answered: Map<key, ts> }. Returns { items, answered, changed, added } where `added` are
// items whose key was not in prev (the popup animates only for ids it has never shown).
export function reconcileQueue(prev, statuses, sessions, now = Date.now(), asks = [], holds = []) {
  const live = buildQueue(statuses, {}, sessions, asks, holds);
  const answered = new Map(prev.answered || []);
  for (const [k, t] of answered) if (now - t > 10 * 60 * 1000) answered.delete(k);
  const liveByKey = new Map(live.map((it) => [it.key, it]));
  const liveByName = new Map(live.map((it) => [it.name, it]));
  const next = [];
  const kept = new Set();
  for (const it of prev.items || []) {
    const cur = liveByKey.get(it.key);
    const byName = liveByName.get(it.name);
    if (cur && !answered.has(cur.key)) {
      next.push({ ...it, priority: cur.priority, ...(cur.lane ? { lane: cur.lane } : {}), nonEligibleSince: null }); kept.add(cur.key);
    } else if (cur) {
      // answered: stays gone while the same stop is still on screen
    } else if (it.weak && byName && !byName.weak && !answered.has(byName.key)) {
      next.push({ ...it, id: byName.id, key: byName.key, weak: false, priority: byName.priority, nonEligibleSince: null }); kept.add(byName.key);   // weak id upgraded in place
    } else if (byName) {
      // eligible again but under another stall id: c) it is a new item, this one is gone
    } else {
      const st = statuses[it.name];
      const sid = stallId(st);
      if (!st || (sid && sid !== it.id && !it.weak)) continue;   // session gone, or a different stop took over
      const since = it.nonEligibleSince ?? now;
      if (now - since < KEEP_MS) next.push({ ...it, nonEligibleSince: since });
    }
  }
  const added = [];
  for (const it of live) {
    if (kept.has(it.key) || answered.has(it.key)) continue;
    const item = { ...it, nonEligibleSince: null };
    next.push(item); added.push(item);
  }
  next.sort(byPrio);
  const sig = (l) => l.map((x) => x.key).join('|');
  return { items: next, answered, changed: sig(next) !== sig(prev.items || []), added };
}

// The owner answered this item (or sent to its session): it leaves the queue until its stop id changes.
export function markAnswered(prev, name, now = Date.now()) {
  const answered = new Map(prev.answered || []);
  const items = [];
  for (const it of prev.items || []) {
    if (it.name === name) answered.set(it.key, now); else items.push(it);
  }
  return { items, answered };
}

// ---------- AI -> button mapping ----------
// Does the AI's proposed reply map to a button? Returns the button id or null.
//   yesno  : a reply starting with yes/continue/ok -> 'yes'; no/stop -> 'no'. Anything else -> null.
//   menu   : the option whose number or label matches the proposal. The proposal may be
//            "2" / "option 2" / "Release APK" — match by number first, then by case-insensitive
//            trimmed text against the option label.
//   either / open : the AI's proposal lives on its own button (id 'ai'). Claude's own dim suggestion is never a button. For an either question with parsed
//            lettered/phrase alternatives, the proposal may start with a letter ("A" / "B") or
//            name one of the phrases — match that alts-button too (it's flagged `ai: true` by
//            buttons.js so the popup can highlight it).
const YES_RE = /^\s*(?:yes|y|continue|go|ok(?:ay)?|sure|do it)\b/i;
const NO_RE  = /^\s*(?:no|n|stop|don't|dont|cancel|skip|abort)\b/i;
const normText = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

export function mapAiToButton(buttonList, kind, proposedReply) {
  if (!buttonList || !buttonList.length) return null;
  const ai = String(proposedReply || '').trim();
  if (!ai) return null;
  if (kind === 'yesno') {
    if (YES_RE.test(ai)) return 'yes';
    if (NO_RE.test(ai)) return 'no';
    return null;
  }
  if (kind === 'menu') {
    // match by number prefix: "option 2", "2.", "2)", "2 - ", "2 · ", "2 Release APK", or bare "2".
    // The reviewer may propose just the number on its own, so a trailing separator is optional.
    const numMatch = ai.match(/^\s*option\s+(\d+)|^(\d+)(?:[.\-)\]:|·•]\s+|\s+|$)/);
    if (numMatch) {
      const n = numMatch[1] || numMatch[2];
      const cand = buttonList.find((b) => b.id === `o${n}`);
      if (cand) return cand.id;
    }
    const aiN = normText(ai);
    // strip option number prefix from the candidate label ("2 · Release APK" -> "release apk").
    // Matches "1.", "1)", "1 -", "1 - ", "1 · " too — buttons.js uses " · " (middle dot) but the
    // prefix may be other separators depending on the agent's prompt.
    const matchByLabel = buttonList.find((b) => {
      const labelN = normText(b.label.replace(/^\s*\d+\s*[.\-)\]:|·•]\s*/, ''));
      return labelN && labelN === aiN;
    });
    return matchByLabel ? matchByLabel.id : null;
  }
  // either with parsed alts: id 'oA'/'oB'/... marked ai:true, OR match the letter/phrase.
  const aiFlag = buttonList.find((b) => b.ai);
  if (aiFlag) return aiFlag.id;
  const letterMatch = ai.match(/^\s*([A-D])\b/);
  if (letterMatch) {
    const cand = buttonList.find((b) => b.id === `o${letterMatch[1]}`);
    if (cand) return cand.id;
  }
  // either / open: the AI's proposal is a button called 'ai' (set by buttons.js), text-on-it.
  const aiBtn = buttonList.find((b) => b.id === 'ai');
  if (aiBtn && aiBtn.text && normText(aiBtn.text) === normText(ai)) return 'ai';
  return null;
}
// Whether the proposed highlight should be shown: the button exists, has no `confirm` (i.e. it is
// not on a forbidden topic) and the AI didn't say the owner must answer.
export function shouldHighlight(button, triage) {
  if (!button || button.confirm) return false;
  if (triage?.ai?.owner_needed || triage?.ai?.forbidden) return false;
  return true;
}

// ---------- Jev line ----------
// Format the Jev probabilities for the bottom line. `st.stall.jev.probabilities` is
// { continue: 0..1, take_recommended: 0..1, ask_owner: 0..1 } (some may be missing).
// We show only options with probability > 0; renamed to friendlier labels.
// Returns '' when there is nothing to show.
const JEV_LABEL = { continue: 'continue', take_recommended: 'recommended', ask_owner: 'ask you' };
export function jevLine(jev) {
  if (!jev) return '';
  const p = jev.probabilities || {};
  const parts = [];
  for (const k of ['continue', 'take_recommended', 'ask_owner']) {
    if (Number.isFinite(p[k]) && p[k] > 0) parts.push(`${JEV_LABEL[k] || k} ${Math.round(p[k] * 100)}%`);
  }
  return parts.length ? `Jev: ${parts.join(' \u00b7 ')}` : '';
}

// ---------- Why (expandable AI + Jev opinion) ----------
// Plain English for the Jev choice keys, used in the expanded Why section.
const JEV_PLAIN = { continue: 'continue', take_recommended: 'take recommended', ask_owner: 'ask you' };

// Who made a suggestion, in plain words: the paid reviewer / Jev, or the free MiniMax fallback.
export function sourceLabel(source) {
  if (!source) return '';
  if (source === 'minimax-fallback') return 'MiniMax, free fallback';
  if (source === 'openrouter') return 'OpenRouter';
  if (source === 'jev') return 'Jev';
  return String(source);
}
// A failure or skip reason, short and plain (the raw text stays in stalls.jsonl).
export function shortReason(why) {
  const w = String(why || '').trim();
  if (!w) return '';
  if (/\b402\b|credit/i.test(w)) return 'no OpenRouter credit';
  if (/not JSON|not a valid choice|empty answer|no answer/i.test(w)) return 'answer was not readable';
  if (/timeout/i.test(w)) return w.match(/timeout after \d+\s*s/i)?.[0] || 'timed out';
  if (/paused after 3 failures/i.test(w)) return 'paused after 3 failures';
  if (/daily (?:cap|budget)/i.test(w)) return 'daily cap reached';
  if (/busy/i.test(w)) return 'busy with another ask';
  if (/not configured/i.test(w)) return 'not configured';
  if (/fallback is off/i.test(w)) return 'fallback is off';
  if (/breaker|Jev down/i.test(w)) return 'Jev is down';
  return w.length > 60 ? `${w.slice(0, 57)}...` : w;
}

// Returns { ai: { present, label, conf, reasoning, source, missing }, jev: { present, choice, label, probs, source, missing } }
// for the expandable "Why" section. When a model gave no answer, `missing` says what really happened (still reading, failed + reason,
// skipped + reason, not needed), so the owner never reads "not run yet" for a call that ran and failed.
export function whyModel(st) {
  const tr = st?.triage || null;
  const ai = tr?.ai || null;
  const jev = st?.stall?.jev || null;
  const note = st?.stall?.jevNote || null;
  const aiMissing = !tr ? 'not run for this ask'
    : tr.state === 'pending' ? 'reading the stop...'
    : tr.state === 'error' ? `failed: ${shortReason(tr.error) || 'no answer'}${tr.source ? ` (${sourceLabel(tr.source)})` : ''}`
    : tr.state === 'skipped' ? `skipped: ${shortReason(tr.skipped) || 'no reason given'}`
    : 'no answer';
  const aiOut = ai
    ? {
        present: true,
        label: (ai.proposed_reply && !ai.owner_needed) ? ai.proposed_reply : 'yours to decide',
        conf: Number.isFinite(ai.confidence) ? ai.confidence : null,
        reasoning: ai.owner_needed ? (ai.owner_needed_why || 'needs owner') : (ai.reasoning || ''),
        source: sourceLabel(tr.source),
      }
    : { present: false, label: '', conf: null, reasoning: '', source: '', missing: aiMissing };
  const jevMissing = !note ? 'not asked'
    : note.status === 'not-needed' ? 'not needed: the rules decided'
    : note.status === 'failed' ? `failed: ${shortReason(note.why) || 'no answer'}`
    : `not asked: ${shortReason(note.why) || 'skipped'}`;
  const jevOut = jev
    ? {
        present: true,
        source: sourceLabel(jev.source),
        choice: jev.choice || null,
        label: jev.choice ? (JEV_PLAIN[jev.choice] || jev.choice) : '',
        probs: {
          continue: Number.isFinite(jev.probabilities?.continue) ? jev.probabilities.continue : 0,
          take_recommended: Number.isFinite(jev.probabilities?.take_recommended) ? jev.probabilities.take_recommended : 0,
          ask_owner: Number.isFinite(jev.probabilities?.ask_owner) ? jev.probabilities.ask_owner : 0,
        },
      }
    : { present: false, choice: null, label: '', probs: { continue: 0, take_recommended: 0, ask_owner: 0 }, source: '', missing: jevMissing };
  return { ai: aiOut, jev: jevOut };
}

// Was Jev's call `continue` or `take_recommended`? Owner agrees when they picked the highlighted
// (positive) answer — Yes for a yes/no, the AI's button for a menu/either.
export function jevAgreesOwner(jevChoice, ownerButtonId, aiButtonId) {
  if (!jevChoice) return null;
  if (jevChoice === 'continue' || jevChoice === 'take_recommended') {
    // agree when the owner picked the AI's highlighted button, OR yes (yesno default positive)
    if (ownerButtonId === 'yes' || ownerButtonId === 'continue') return true;
    if (aiButtonId && ownerButtonId === aiButtonId) return true;
    return false;
  }
  if (jevChoice === 'ask_owner') {
    // agree when the owner did NOT just rubber-stamp the AI: they picked something else OR replied.
    return ownerButtonId === 'reply' || ownerButtonId !== aiButtonId;
  }
  return null;
}
// ---------- Details (last ~300 characters of the stop's closing text) ----------
// Prefers stall.excerpt, else stall.question. Returns '' when there is none. Starts with '…' when cut.
export const DETAILS_CHARS = 300;
export function detailsText(stall, max = DETAILS_CHARS) {
  const t = String(stall?.closing || stall?.excerpt || stall?.question || '').replace(/\r/g, '').trim();
  if (!t) return '';
  return t.length > max ? `…${t.slice(-max).trimStart()}` : t;
}

// ---------- multi-question form ----------
// The closing text carries >= 2 numbered questions that each have parsed "(1) a, (2) b" options (stall.closing is the
// long closing text, stall.excerpt the 16-line tail). The AI reviewer's per-question picks are optional:
// triage.ai.picks = { "1": "2", ... } or, when absent, proposed_reply written as "1: 2, 2: 1". No picks -> nothing highlighted.
// -> { questions: [{ n, label, options: [{ n, text, short, recommended, ai }], aiPick }], aiPicks } | null
export function multiFormModel(stall, triage) {
  const qs = parseQuestionForm(stall?.closing || stall?.excerpt || stall?.question || '');
  if (!qs) return null;
  const ai = triage?.ai || null;
  let picks = {};
  if (ai && !ai.owner_needed && !ai.forbidden) {
    if (ai.picks && typeof ai.picks === 'object' && !Array.isArray(ai.picks)) for (const [k, v] of Object.entries(ai.picks)) picks[String(k)] = String(v);
    else picks = parseMultiReply(ai.proposed_reply);
  }
  const questions = qs.map((q) => {
    const pick = q.options.some((o) => String(o.n) === picks[q.n]) ? picks[q.n] : null;
    return { n: q.n, label: clip(q.label, 80), options: q.options.map((o) => ({ n: String(o.n), text: o.text, short: clip(o.text, 24), recommended: o.recommended, ai: pick === String(o.n) })), aiPick: pick };
  });
  const aiPicks = {};
  for (const q of questions) if (q.aiPick) aiPicks[q.n] = q.aiPick;
  return { questions, aiPicks };
}

// The send string: "1: 1, 2: 1, 3: 1" (question order; unpicked questions are left out).
export const multiSendText = (picks, form) => formatMultiAnswer(picks, form.questions);
export const multiComplete = (picks, form) => form.questions.every((q) => picks[q.n] != null);

// What kind of sensitive topic did the forbidden-word filter hit? Shown as a badge on the popup and in the confirmation.
export function topicLabel(word) {
  const w = String(word || '');
  if (/deploy|update_core|rollout|systemctl|pm2|restart/i.test(w)) return 'Deployment';
  if (/push|merge/i.test(w)) return 'Push to main';
  if (/delet|remov|rm -r|drop|prune|truncate|migrat|reset/i.test(w)) return 'Delete / data';
  if (/credential|password|passphrase|secret|token|bearer|api|ssh|private key|\.env/i.test(w)) return 'Credentials';
  if (/money|pay|purchase|buy|billing|invoice|credit/i.test(w)) return 'Money';
  if (/customer/i.test(w)) return 'Customer';
  return 'Sensitive';
}

// The wording of the second-tap confirmation, by the kind of sensitive topic the filter hit.
export function confirmText(word) {
  const w = String(word || '');
  if (/deploy|update_core|rollout|systemctl|pm2|restart/i.test(w)) return 'Confirm this deployment?';
  if (/push|merge/i.test(w)) return 'Confirm this push?';
  if (/delet|remov|rm -r|drop|prune|truncate|migrat|reset/i.test(w)) return 'Confirm this delete?';
  if (/credential|password|passphrase|secret|token|bearer|api|ssh|private key|\.env/i.test(w)) return 'Confirm: credentials?';
  if (/money|pay|purchase|buy|billing|invoice|credit/i.test(w)) return 'Confirm this payment?';
  if (/customer/i.test(w)) return 'Confirm: customer?';
  return 'Confirm this action?';
}
