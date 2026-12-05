// Rules executor (owner 2026-12-04: "lets just enable that not in shadow mode but enabled since manager is off ... and logs all
// managers decision so that i can evaluate later"). Acts on every new manager-feed line with the rules engine (manager-rules.js)
// and short one-shot judgement calls (manager-judgement.js), while the long-running AI manager is paused. It does not look at
// `ownerPaused`: acting while the manager is off is the point.
//
// Gate (manager.json, read on every event, default off):
//   rulesAct            true = act; false / absent = do nothing (the feed and the manager work as before)
//   rulesActRules       ["*"] (default) or a list of rule ids / judgement kinds that may act; the others are logged as "off" and go to the digest
//   rulesJudgePerHour   at most this many `claude -p` calls in any 60 minutes (default 12); over the cap the event goes to the digest
//   rulesDigestHours    the owner digest notice is sent at most this often (default 3)
//
// Every decision writes one line to manager-actions.jsonl: { at, kind:'decision', by:'rules'|'judge', session, route, rule|judge,
// event {at,key,kind,title}, action, reason, decision (one readable line), model?, verdict?, tokens?, costUsd? }.
//
// Safety: code never accepts, closes or deletes a session and never approves a merge, deploy or permission prompt. Those
// actions (accept-close, approve, start-session) and a diff-review verdict go to the owner digest instead (merges: the lane's
// own AI approver chain acts while no manager is up, integration-lane.js).
// The one start code makes (owner 2026-12-05, the builder rule): a builder session for an Opus-approved suggestion nobody builds
// (suggestion-orphan), and only where the `startBuilder` dep knows the repo (a tester's pane); every other case is an owner notice.
// The one acceptance a model may make (owner 2026-12-05, "now that manager is stopped all must be done either automatically or
// approved by an opus when required and then if he cannot answer directed to me"): the accepted final result of a stopped session
// (final-accept.js), only on an Opus or Fable verdict, recorded as by "opus-approver". A Sonnet / Haiku verdict that would accept,
// a failed judgement (no / bad JSON, error) or a needs-owner verdict climbs the doubt chain one step (Sonnet -> Opus -> Fable,
// manager-judgement.js nextModel); an owner-floor ask (owner-stop-triage.js ownerKeeps) goes straight to the owner. The end of the
// chain is one owner notice per session (6 h cooldown), not only a line in the digest. A question in a
// session the manager did not start (the owner's own chat) is the owner's: it is never answered by the judge. An event no rule
// matches is never dropped: it stays in the feed and goes to the digest.
import { decideEvent } from './manager-rules.js';
import { runJudgement, nextModel, APPROVER_MODELS } from './manager-judgement.js';
import { ownerKeeps } from './owner-stop-triage.js';

export const DEFAULTS = { rulesAct: false, rulesActRules: ['*'], rulesJudgePerHour: 12, rulesDigestHours: 3 };
export const SENDER = 'manager-rules';
export const DIGEST_KEY = 'manager-rules:digest';
const SEND_COOLDOWN_MS = 10 * 60 * 1000;   // one judge message per session per 10 min (a stop re-worded seconds later is one stop)
const OWNER_COOLDOWN_MS = 6 * 60 * 60 * 1000;   // one owner decision notice per session per 6 h
const DIGEST_MAX = 200;
const ONCE_WINDOW_MS = 15 * 60 * 1000;   // a re-sent closing block (a Stop-hook rewrite, a seconds-later re-send) is the same stop; the same words after new work are judged again

// What the manager does with an over-cap verdict (owner 2026-12-04, over-cap.js). The judge names the class; the code does
// the action, so the owner is asked only for the one class only the owner can decide. 'waste' and 'handover' have a fixed
// instruction: what the session must do is the same every time. For 'guidance' the judge writes the instruction, because
// there the right one depends on what the session is doing.
export const OVER_CAP_TEXT = {
  waste: 'Your context is over the cap: every turn re-reads it, and that is where your tokens go. Save what matters now — the goal, the open items, the files you already read — in your task notes, then continue in short steps: one question per tool call, no whole-repo reads, no re-reading what you have.',
  handover: 'Write your handover note now to `~/handovers/<your-session>-handover.md` and record it in your task doc (`docs/tasks/TASK-<n>-<slug>.md`) — open items and who waits on what, the decisions pending, the last event, what you promised — and stop there. A fresh session continues from the note with a small context; do not keep going in this conversation.',
};

export function settingsOf(cfg = {}) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const list = Array.isArray(c.rulesActRules) ? c.rulesActRules.map(String) : DEFAULTS.rulesActRules;
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return { act: c.rulesAct === true, rules: list, perHour: num(c.rulesJudgePerHour, DEFAULTS.rulesJudgePerHour), digestHours: num(c.rulesDigestHours, DEFAULTS.rulesDigestHours) };
}
export const allowed = (s, id) => s.rules.includes('*') || s.rules.includes(id);

// Total tokens of a `claude -p --output-format json` reply (input + cache + output), or null.
export function tokensOf(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const n = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'].reduce((a, k) => a + (Number(usage[k]) || 0), 0);
  return n || null;
}

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const eventOf = (rec) => ({ at: rec.at, key: rec.key, kind: rec.kind, title: clip(rec.title, 160) });
const sessionOf = (rec) => (rec.session && !['health', 'suggestions-owner'].includes(rec.session) ? (String(rec.key || '').startsWith('mac:') ? `mac:${rec.key.split(':')[1]}` : rec.session) : null);

// deps:
//   config()                       -> manager.json object
//   appendAction(rec)              writes one line to manager-actions.jsonl
//   send(session, text)            -> Promise: types text to the session (the dashboard send path with all its guards)
//   ownerNotice({title, body})     the owner push (one alert)
//   exec(args)                     -> Promise<stdout> of `claude ...args` (judgement); null = judgement calls are logged as skipped
//   facts(rec)                     -> Promise<{ sessionGone?, managerStarted?, ownerChat? }> about the event's session
//   digestStore {load, save}       optional persistence of the pending digest across restarts
//   acceptFinal(session, note)     -> Promise: records the accepted final result as by "opus-approver" (throws while a manager can answer);
//                                  null = an accept verdict goes to the owner
//   startBuilder(session, n)       -> Promise<{ started, name?, builder? } | { started:false, why, skip? }>: starts a builder for an
//                                  approved suggestion with nobody to build it; null = no builder runner (owner notice)
export const APPROVER = 'opus-approver';
export function createRulesExecutor({ config = () => ({}), appendAction, send, ownerNotice, exec = null, facts = async () => ({}), now = Date.now, log = console, digestStore = null, acceptFinal = null, startBuilder = null } = {}) {
  const calls = [];   // ms of judgement calls in the last hour
  const lastSend = new Map();
  const lastOwner = new Map();   // session -> ms of the last owner decision notice
  const lastNotice = new Map();   // notice key -> ms of the last owner-notify (kept apart from the decision notices)
  const judgedOnce = new Map();   // session -> { key, at }: the `once` key of its last judged closing text (manager-rules.js decideEvent)
  let digest = { items: [], lastSent: 0 };
  try { const d = digestStore?.load(); if (d && Array.isArray(d.items)) digest = { items: d.items.slice(-DIGEST_MAX), lastSent: Number(d.lastSent) || 0 }; } catch { /* fresh */ }
  const saveDigest = () => { try { digestStore?.save(digest); } catch (e) { log.error?.('[rules-exec] digest save', e.message); } };

  const write = (rec, base, extra) => {
    const line = { at: new Date(now()).toISOString(), kind: 'decision', session: sessionOf(rec) || rec.session || 'all', event: eventOf(rec), ...base, ...extra };
    line.decision = clip(`${line.by === 'judge' ? `judge ${line.judge}` : `rule ${line.rule || line.route}`}: ${line.action}${line.reason ? ` (${line.reason})` : ''}`, 300);
    try { appendAction(line); } catch (e) { log.error?.('[rules-exec] append', e.message); }
    return line;
  };
  const toDigest = (rec, why) => {
    digest.items.push({ at: rec.at, session: sessionOf(rec) || rec.session || null, kind: rec.kind, title: clip(rec.title, 120), why: clip(why, 120) });
    if (digest.items.length > DIGEST_MAX) digest.items = digest.items.slice(-DIGEST_MAX);
    saveDigest();
  };
  const capOk = (s) => { const t = now(); while (calls.length && t - calls[0] > 3600e3) calls.shift(); return calls.length < s.perHour; };

  async function sendTo(session, text) {
    const t = now(), prev = lastSend.get(session);
    if (prev && t - prev < SEND_COOLDOWN_MS) return { ok: false, why: 'cooldown: a message was sent to this session less than 10 min ago' };
    try { await send(session, text); lastSend.set(session, t); return { ok: true }; } catch (e) { return { ok: false, why: clip(e.message || e, 160) }; }
  }

  // The end of the doubt chain: the owner hears of it once per session (6 h), with what the last model said.
  async function toOwner(rec, base, meta, why) {
    const session = sessionOf(rec);
    toDigest(rec, `owner decides: ${clip(why, 90)}`);
    if (!session) return write(rec, base, { ...meta, action: 'owner: listed in the digest', reason: why });
    if (now() - (lastOwner.get(session) || 0) < OWNER_COOLDOWN_MS) return write(rec, base, { ...meta, action: 'owner: notice already sent for this session', reason: why });
    lastOwner.set(session, now());
    try {
      await ownerNotice({ key: `manager-rules:owner-decision:${session}`, title: `${session}: a decision is yours`, url: `/?s=${encodeURIComponent(session)}`,
        body: `${clip(meta.message || why || 'the AI judges could not decide this one.', 400)}\n\n${clip(rec.title, 120)}. Opus could not answer it (the AI manager is paused). Nothing was sent to the session.` });
    } catch (e) { log.error?.('[rules-exec] owner notice', e.message); }
    return write(rec, base, { ...meta, action: 'owner: one notice, listed in the digest', reason: why });
  }

  // An owner notice now, not hours later in the digest (2026-12-05: a bug nobody fixes while the drain is dry). One per reason
  // and subject per 6 h; the event is also listed in the digest so a cooled-down notice still leaves its line.
  async function ownerNotify(rec, base, a, why) {
    const subject = a.subject || sessionOf(rec) || rec.session || rec.kind || 'event';
    const key = `${a.reason || 'notice'}:${subject}`;
    toDigest(rec, `owner notice (${a.reason || 'rule'}): ${clip(why, 80)}`);
    if (now() - (lastNotice.get(key) || 0) < OWNER_COOLDOWN_MS) return write(rec, base, { action: 'owner: notice already sent, listed in the digest', reason: why });
    lastNotice.set(key, now());
    const title = String(rec.title || '').includes(subject) ? clip(rec.title, 160) : `${subject}: ${clip(rec.title, 140)}`;
    let sent = true;
    try {
      await ownerNotice({ key: `manager-rules:${a.reason || 'notice'}:${subject}`, title, body: [clip(rec.body, 300), a.note].filter(Boolean).join('\n\n'), url: rec.url || '/' });
    } catch (e) { sent = false; log.error?.('[rules-exec] owner notice', e.message); }
    return write(rec, base, { action: sent ? `owner: one notice (${a.reason || 'rule'}), listed in the digest` : 'owner: notice failed, listed in the digest', reason: why });
  }

  // The one session code may start (owner 2026-12-05 builder rule): a builder for an approved suggestion nobody builds.
  // The dep decides whether it can (the item's repo is known from the session's pane); a refusal is an owner notice, never silence.
  async function buildSuggestion(rec, base, a, why) {
    if (!startBuilder) return ownerNotify(rec, base, { reason: 'suggestion-build-failed', note: `No builder started for ${a.session} suggestion ${a.n}: no builder runner is wired.` }, why);
    try {
      const r = await startBuilder(a.session, a.n);
      if (r?.skip) return write(rec, base, { action: `none (${r.why})`, reason: why });
      if (!r?.started) throw new Error(r?.why || 'no builder started');
      return write(rec, base, { action: `builder ${r.name ? `(${r.name}) ` : ''}started for ${a.session} suggestion ${a.n}${r.builder ? ` on ${r.builder}` : ''}`, reason: why });
    } catch (e) {
      const m = clip(e.message || e, 160);
      return ownerNotify(rec, base, { reason: 'suggestion-build-failed', note: `No builder started for ${a.session} suggestion ${a.n}: ${m}` }, `the builder could not start (${m})`);
    }
  }

  async function judge(rec, kind, f, s, by = 'judge', model = null) {
    const base = { by, route: 'ai', judge: kind };
    if (!allowed(s, kind)) { toDigest(rec, `judgement ${kind} is off`); return write(rec, base, { action: 'digest', reason: `${kind} not in rulesActRules` }); }
    if (!exec) { toDigest(rec, `judgement ${kind} not run`); return write(rec, base, { action: 'digest', reason: 'no judgement runner' }); }
    if (!capOk(s)) { toDigest(rec, `judgement cap ${s.perHour}/h reached`); return write(rec, base, { action: 'digest', reason: `cap of ${s.perHour} calls per hour reached` }); }
    calls.push(now());
    let usage = null;
    const r = await runJudgement({ kind, event: rec, facts: f, model, exec: async (args) => { const out = await exec(args); try { usage = JSON.parse(out).usage || null; } catch { /* plain */ } return out; } });
    const meta = { model: r.model, verdict: r.verdict || null, tokens: tokensOf(usage), ...(Number.isFinite(r.costUsd) ? { costUsd: +r.costUsd.toFixed(5) } : {}), ...(r.message ? { message: clip(r.message, 500) } : {}) };
    const session = sessionOf(rec);
    const approver = APPROVER_MODELS.has(String(r.model || '').toLowerCase());
    const accepts = r.verdict === 'accept-final' || (kind === 'done-return' && r.verdict === 'accept');
    // the doubt chain (see the header): a failure, a needs-owner that is not an owner floor, or an accept a non-approver model made
    const floor = r.verdict === 'needs-owner' ? ownerKeeps(`${rec.title || ''} ${rec.body || ''}`) : null;
    const climb = kind !== 'over-cap' && kind !== 'ask-route' && (r.error || (r.verdict === 'needs-owner' && !floor) || (accepts && !approver));
    if (climb) {
      const why = r.error ? `judgement failed: ${r.error}` : accepts ? `${r.model} would accept: an Opus verdict records it` : `${r.model} says needs-owner: ${clip(r.reason, 120)}`;
      const next = nextModel(r.model);
      if (next) { write(rec, base, { ...meta, action: `escalated to ${next}`, reason: why }); return judge(rec, kind, f, s, by, next); }
      return toOwner(rec, base, meta, why);
    }
    if (r.error) { toDigest(rec, `judgement ${kind} failed: ${r.error}`); return write(rec, base, { ...meta, action: 'digest', reason: `judgement failed: ${r.error}` }); }
    if (floor) return toOwner(rec, base, meta, `owner floor (${floor.what}: "${floor.words}")`);
    if (accepts) {
      if (!session || !acceptFinal) return toOwner(rec, base, meta, `${r.model} accepts the result, but it cannot be recorded here`);
      try { await acceptFinal(session, clip(`${r.model}: ${r.reason || r.message || 'accepted'}`, 280)); }
      catch (e) { return toOwner(rec, base, meta, `${r.model} accepts the result; the record was refused: ${clip(e.message || e, 120)}`); }
      return write(rec, base, { ...meta, action: `accepted as final by ${APPROVER} (${r.model}); passed`, reason: r.reason });
    }
    // A session over its context cap (owner 2026-12-04): the judge names the class, the code acts. Only the class "owner"
    // reaches the owner, and it reaches them once, with the question the judge wrote.
    if (kind === 'over-cap') {
      const v = r.verdict;
      if (v === 'owner') {
        if (!session) { toDigest(rec, 'judge over-cap: the owner decides, but there is no session to ask about'); return write(rec, base, { ...meta, action: 'digest', reason: r.reason }); }
        toDigest(rec, `judge over-cap: the owner decides (${clip(r.reason, 80)})`);
        const prev = lastOwner.get(session) || 0;
        if (now() - prev < OWNER_COOLDOWN_MS) {
          return write(rec, base, { ...meta, action: 'owner: notice already sent for this session', reason: r.reason });
        }
        lastOwner.set(session, now());
        try {
          await ownerNotice({
            key: `manager-rules:owner-decision:${session}`,
            title: `${session}: a decision is yours`,
            body: `${clip(r.message || r.reason || 'only the owner can decide what this session does next.', 400)}\n\nIt is over its context cap (${clip(rec.title, 120)}). Nothing was sent to it: it keeps running until you answer.`,
            url: `/?s=${encodeURIComponent(session)}`,
          });
        } catch (e) { log.error?.('[rules-exec] owner notice', e.message); }
        return write(rec, base, { ...meta, action: 'owner: one notice, listed in the digest', reason: r.reason });
      }
      const text = v === 'guidance' ? r.message : OVER_CAP_TEXT[v];
      if (!session || !text) { toDigest(rec, `judge over-cap: ${v}, nothing to send`); return write(rec, base, { ...meta, action: 'digest', reason: r.reason || 'no session or no message' }); }
      const sent = await sendTo(session, `[ghosty over-cap judge (${v})] ${clip(text, 900)}`);
      if (!sent.ok) toDigest(rec, `judge over-cap (${v}) not sent: ${sent.why}`);
      return write(rec, base, { ...meta, action: sent.ok ? `sent to ${session}` : `not sent (${sent.why}), digest`, reason: r.reason });
    }
    if (kind === 'ask-route') {
      if (r.verdict === 'owner') { toDigest(rec, 'the judge says the owner answers'); return write(rec, base, { ...meta, action: 'owner: already alerted, listed in the digest', reason: r.reason }); }
      write(rec, base, { ...meta, action: 'manager: technical answer next', reason: r.reason });
      return judge(rec, 'technical-answer', f, s);
    }
    if (kind === 'diff-review' || r.verdict === 'needs-owner') {
      toDigest(rec, `judge ${kind}: ${r.verdict}${r.reason ? ` (${clip(r.reason, 80)})` : ''}`);
      return write(rec, base, { ...meta, action: 'digest (code never approves or accepts)', reason: r.reason });
    }
    if (!session || !r.message) { toDigest(rec, `judge ${kind}: ${r.verdict}, nothing to send`); return write(rec, base, { ...meta, action: 'digest', reason: r.reason || 'no session or no message' }); }
    const sent = await sendTo(session, `[ghosty rules judge (${kind}), the AI manager is paused] ${r.message}`);
    if (!sent.ok) toDigest(rec, `judge answer not sent: ${sent.why}`);
    return write(rec, base, { ...meta, action: sent.ok ? `sent to ${session}` : `not sent (${sent.why}), digest`, reason: r.reason });
  }

  async function handle(rec) {
    if (!rec || typeof rec !== 'object' || String(rec.key || '').startsWith('manager-rules:')) return null;
    let s;
    try { s = settingsOf(config()); } catch { return null; }
    if (!s.act) return null;
    let f = {};
    try { f = (await facts(rec)) || {}; } catch { f = {}; }
    const d = decideEvent(rec, f);
    const id = d.rule || d.kind || d.route;
    try {
      if (d.route === 'drop') return write(rec, { by: 'rules', route: 'drop', rule: d.rule }, { action: 'none (dropped)', reason: d.why });
      if (d.route === 'manager') { toDigest(rec, 'no rule matched'); return write(rec, { by: 'rules', route: 'manager' }, { action: 'digest (no rule matched; kept in the feed)', reason: d.why }); }
      if (d.route === 'ai') {
        // one judgement per closing text (decideEvent `once`): a re-sent closing block of the same stop is not judged again
        const who = sessionOf(rec) || rec.session || '';
        if (d.once) {
          if (f.acceptedFinal) return write(rec, { by: 'rules', route: 'drop', rule: 'already-accepted' }, { action: 'none (dropped)', reason: 'the result is already accepted as final' });
          const prev = judgedOnce.get(who);
          if (prev?.key === d.once && now() - prev.at < ONCE_WINDOW_MS) return write(rec, { by: 'rules', route: 'drop', rule: 'judged-once' }, { action: 'none (dropped)', reason: 'this closing text was already judged' });
          judgedOnce.set(who, { key: d.once, at: now() });
        }
        return judge(rec, d.kind, f, s, 'judge', d.model || null);
      }
      const base = { by: 'rules', route: 'rule', rule: d.rule };
      if (!allowed(s, id)) { toDigest(rec, `rule ${id} is off`); return write(rec, base, { action: 'digest', reason: `${id} not in rulesActRules` }); }
      const a = d.action || {};
      if (a.type === 'owner') { toDigest(rec, `owner (${a.reason || id})`); return write(rec, base, { action: 'owner: the alert already reached the owner, listed in the digest', reason: d.why }); }
      if (a.type === 'owner-notify') return ownerNotify(rec, base, a, d.why);
      if (a.type === 'build-suggestion') return buildSuggestion(rec, base, a, d.why);
      if (a.type === 'keep-open') return write(rec, base, { action: 'none (session kept open)', reason: d.why });
      if (a.type === 'send' && a.to) {
        const sent = await sendTo(a.to, `[ghosty rules, the AI manager is paused] ${clip(rec.title, 200)}${rec.body ? ` — ${clip(rec.body, 400)}` : ''}`);
        if (!sent.ok) toDigest(rec, `rule ${id} send failed: ${sent.why}`);
        return write(rec, base, { action: sent.ok ? `sent to ${a.to}` : `not sent (${sent.why}), digest`, reason: d.why });
      }
      // accept-close, approve, start-session: never done by code (safety), the owner decides from the digest
      toDigest(rec, `rule ${id} wants ${a.type || 'an action'}: owner decides`);
      return write(rec, base, { action: `digest (${a.type || 'action'} is never done by code)`, reason: d.why });
    } catch (e) { log.error?.('[rules-exec]', e.message); return null; }
  }

  // Called on a timer: one owner notice with every pending item, at most every rulesDigestHours.
  async function digestTick() {
    let s;
    try { s = settingsOf(config()); } catch { return null; }
    if (!digest.items.length || now() - digest.lastSent < s.digestHours * 3600e3) return null;
    const items = digest.items;
    const bySession = new Map();
    for (const it of items) { const k = it.session || it.kind; bySession.set(k, [...(bySession.get(k) || []), it]); }
    const lines = [...bySession].slice(0, 25).map(([k, xs]) => `${k}: ${xs.length} — ${clip(xs.at(-1).title, 70)} (${xs.at(-1).why})`);
    const notice = { title: `Rules digest: ${items.length} event(s) for you while the AI manager is paused`, body: `${lines.join('\n')}${bySession.size > 25 ? `\n+${bySession.size - 25} more` : ''}` };
    try { await ownerNotice(notice); } catch (e) { log.error?.('[rules-exec] digest notice', e.message); return null; }
    digest = { items: [], lastSent: now() };
    saveDigest();
    write({ key: DIGEST_KEY, kind: 'digest', title: notice.title, session: 'all' }, { by: 'rules', route: 'digest' }, { action: `owner digest sent (${items.length} items, ${bySession.size} sessions)`, reason: `at most every ${s.digestHours} h` });
    return notice;
  }

  return { handle, digestTick, pending: () => digest.items.slice() };
}
