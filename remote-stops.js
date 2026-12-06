// Intake for stops from other machines (round 9 item 1, docs/MAC-HOOK.md): the Claude Code `Stop` hook on the Mac posts the session's final
// message here, the SAME manager that watches the tmux sessions decides (stall rules, round 7/8/10 policy, countdown / cancel), and the
// hook long-polls for the answer. Routes (never public: tailnet / loopback address allowlist + bearer token of a `remote: true` client):
//   POST /api/remote/v1/stops               { machine, project, session_id, session_name?, cwd?, text, status_line?, options?, at?, stop_hook_active?,
//                                             remote_control_url?, prompt_at?, first_prompt? } -> { ok, id, session, wait_max_s, answerable }
//   GET  /api/remote/v1/stops/<id>/answer?wait=<s>   long-poll -> { ok, state: pending|answered|none, answer?, reason? }
// Answer channel (justified in docs/MAC-HOOK.md): the hook's own long-poll, returning {"decision":"block","reason":<answer>} to Claude Code.
// The session shows on the dashboard as `mac:<session_name>`; manager.js treats it like any other session (s.remote = true, no tmux).
import { projectFromCwd } from './new-session.js';
import { promptSig } from './public/prompt-sig.js';
import fs from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { computeStopState, doneWhileMessage } from './stop-state.js';
import { verificationOf, verificationMessage, timeBoxWakeMessage, laneWaitOf, blockedHonestyOf, blockedHonestyMessage, failedHonestyOf, failedHonestyMessage, doneWithOpenOf, doneWithOpenMessage, doneButFailedOf, doneButFailedMessage, doneWithoutGoalOf, doneWithoutGoalMessage, lastStatus } from './status-honesty.js';
import { answersOnlyOf } from './goal-check.js';
import { DEFAULT_CIDRS, parseCidrs, addrAllowed, readClients, clientOf, callerIdentity, readBody } from './lease-routes.js';

export const PREFIX = '/api/remote/v1';
export const MAX_BODY = 64 * 1024;
export const MAX_TEXT = 12000;                  // the tail of the final message is what matters (the question, STATUS line, options)
export const DEFAULT_WAIT_S = 45;
export const HARD_WAIT_S = 120;
const SESSION_TTL_MS = 12 * 3600e3;
const STOP_TTL_MS = 3600e3;
const RATE_PER_MIN = 30;
// Names are slugged, never rejected: "[TASK72] fix", "_proj" and non-ASCII titles arrive as they are typed on the Mac.
export const slugName = (s, fallback) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || fallback;
const GRACE_MS = 4000;          // a hook that polled and got "pending" is back within about a second; later than this it is gone
const POLL_WAIT_MS = 2500;      // an answer ready between two polls waits this long for the hook to come back
const MARGIN_MS = 5000;         // the countdown ends this long before the hook's deadline
export const HOOK_LOST = 'the Mac hook stopped waiting before the answer';
const clean = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
const slug = (s) => String(s).trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'session';
// the title part of a `mac:` row name; archive-sync.js compares it with the Claude app's session title
export const titleSlug = (t) => { const n = slugName(t, ''); return n ? slug(n) : ''; };
const tms = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? t : null; };

// -> { ok: true, v } | { ok: false, error }. Everything bounded; nothing here is trusted.
export function validateStop(b, now = Date.now()) {
  if (!b || typeof b !== 'object') return { ok: false, error: 'body must be an object' };
  const str = (k, max, req = false) => {
    const v = b[k];
    if (v === undefined || v === null || v === '') return req ? Error(`${k} is required`) : undefined;
    if (typeof v !== 'string' || v.length > max) return Error(`${k} must be a string of at most ${max} characters`);
    return clean(v);
  };
  const out = {};
  for (const [k, max, req] of [['machine', 80, true], ['project', 80], ['session_id', 80, true], ['session_name', 80], ['cwd', 300], ['status_line', 300], ['remote_control_url', 300]]) {
    const v = str(k, max, req);
    if (v instanceof Error) return { ok: false, error: v.message };
    if (v !== undefined) out[k] = v;
  }
  out.machine = slugName(out.machine, 'unknown-machine');
  const fromCwd = projectFromCwd(out.cwd);   // a Claude worktree on the Mac: the repo, not the worktree name
  if (fromCwd) out.project = fromCwd;
  if (out.project) out.project = slugName(out.project, 'unknown');
  if (out.session_name) { out.session_name = slugName(out.session_name, ''); if (!out.session_name) delete out.session_name; }
  if (typeof b.text !== 'string' || !b.text.trim()) return { ok: false, error: 'text is required' };
  out.text = clean(b.text).slice(-MAX_TEXT);
  if (out.remote_control_url && !/^https:\/\/[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]+$/.test(out.remote_control_url)) delete out.remote_control_url;
  if (b.options !== undefined) {
    if (!Array.isArray(b.options) || b.options.length > 12) return { ok: false, error: 'options must be a list of at most 12' };
    out.options = b.options.map((o, i) => ({ n: Number.isInteger(o?.n) ? o.n : i + 1, text: clean(String(o?.text ?? '')).slice(0, 200), recommended: o?.recommended === true })).filter((o) => o.text);
  }
  // the session's first prompt (the hook reads it from the transcript): the goal the goal check quotes (goal-check.js)
  if (typeof b.first_prompt === 'string' && b.first_prompt.trim()) out.first_prompt = clean(b.first_prompt).slice(0, 4000);
  if (typeof b.hook_sha === 'string' && /^[0-9a-f]{64}$/.test(b.hook_sha)) out.hook_sha = b.hook_sha;   // sha256 of the Mac hook script (installed-copies-check.js)
  out.stop_hook_active = b.stop_hook_active === true;
  // the last prompt typed on the Mac (still raw): the owner's yes / no on suggestions is read from it
  if (typeof b.last_prompt === 'string' && b.last_prompt.trim()) out.last_prompt = clean(b.last_prompt).slice(0, 1000);
  if (b.prompt_interactive === true) out.prompt_interactive = true;   // the hook saw an interactive entrypoint (not `claude -p`)
  out.takes_reflect = b.takes_reflect === true;   // hook copies from 2026-11-26 wait for a flagged reflection answer under the loop guard
  const at = b.at ? tms(b.at) : null;
  out.at = at != null && Math.abs(at - now) < 10 * 60e3 ? at : now;   // the Mac's clock is only believed when close to ours
  const pa = b.prompt_at ? tms(b.prompt_at) : null;
  if (pa != null && pa <= now + 60e3) out.prompt_at = pa;
  out.project = out.project || 'unknown';
  return { ok: true, v: out };
}

// the text the stall rules read: the final message, the STATUS line when it is not in it, and the options as a menu when the text has none
export function stopText(v) {
  let t = v.text.replace(/\s+$/, '');
  if (v.status_line && !t.includes(v.status_line.trim())) t += `\n${v.status_line.trim()}`;
  if (v.options?.length >= 2 && !/^\s*\d+[.)]\s+\S/m.test(t)) t += `\n${v.options.map((o) => `  ${o.n}. ${o.text}${o.recommended && !/recommended/i.test(o.text) ? ' (recommended)' : ''}`).join('\n')}`;
  return t;
}

// manager: { observe, sessionOn, setRemoteHooks, cancelAuto, forget, stallOf, triageOf, autoOf, REMOTE_PREFIX }
// goalGate / goals: goal-check.js createGoalGate / createGoalStore (optional). A done stop the gate questions or bounces is answered with the
// gate's text at once (no countdown); the manager journals the stop but schedules no answer of its own for it.
export function createRemoteStops({ manager, dir, stateDir, goalGate = null, goals = null, blockedMode = () => 'dry', stopFacts = null, stateMode = () => 'dry', timeBoxMode = () => 'dry', laneQueueOf = () => [], finalAccepted = () => false, handedOff = () => new Set(), ruleOn = () => true, suggestions = null, cidrs = process.env.LEASE_ALLOW_CIDRS, viaServe = () => false, now = Date.now, graceMs = GRACE_MS, pollWaitMs = POLL_WAIT_MS } = {}) {
  const allow = parseCidrs([...DEFAULT_CIDRS, ...String(cidrs || '').split(',')].join(','));
  const clientsFile = join(dir, 'clients.json');
  const configFile = join(stateDir, 'remote.json');   // { waitS, checkouts: { "<project>": "/abs/path/of/the/local/checkout" } }
  let ccache = { key: '', clients: [] };
  const clients = () => {
    try { const st = fs.statSync(clientsFile); const key = `${st.mtimeMs}:${st.size}`; if (key !== ccache.key) ccache = { key, clients: readClients(clientsFile) }; } catch { ccache = { key: '', clients: [] }; }
    return ccache.clients;
  };
  const config = () => {
    let j = {};
    try { j = JSON.parse(fs.readFileSync(configFile, 'utf8')) || {}; } catch { /* no file = defaults */ }
    const waitS = Math.min(HARD_WAIT_S, Math.max(1, Number(j.waitS) || DEFAULT_WAIT_S));
    return { waitS, checkouts: j.checkouts && typeof j.checkouts === 'object' ? j.checkouts : {} };
  };
  const checkoutOf = (project) => {
    const p = config().checkouts[project];
    try { return typeof p === 'string' && isAbsolute(p) && fs.statSync(p).isDirectory() ? p : null; } catch { return null; }
  };

  const boxFile = join(stateDir, 'remote-box-closed.json');   // { name: the goal `at` whose done was accepted }
  const closedBoxes = () => { try { return JSON.parse(fs.readFileSync(boxFile, 'utf8')) || {}; } catch { return {}; } };
  const closeBox = (name, at) => {
    const all = closedBoxes();
    if (!at || all[name] === at) return;
    try { fs.writeFileSync(boxFile, JSON.stringify({ ...all, [name]: at })); } catch (e) { console.error('[remote] time box', e.message); }
  };

  const sessions = new Map();   // name -> { name, machine, project, sessionId, client, lastSeen, open: stop|null, last: stop|null, lastSendAt, lastSendText, rcUrl }
  const stops = new Map();      // id -> stop (kept an hour)
  const byMid = new Map();      // the manager's pending id -> stop: every hook call is tied to its stop by this id
  const rate = new Map();       // client -> [ms]

  // ---- stop lifecycle ----
  const resolve = (stop, state, extra = {}) => {
    if (!stop || stop.state !== 'pending') return false;
    Object.assign(stop, { state, resolvedAt: now(), ...extra });
    clearTimeout(stop.grace);
    for (const w of stop.waiters) w();
    stop.waiters.clear();
    return true;
  };
  const answerOf = (stop) => (stop.state === 'answered' ? { ok: true, state: 'answered', answer: stop.answer } : { ok: true, state: stop.state, ...(stop.reason ? { reason: stop.reason } : {}) });
  // wait for the stop to resolve, `ms` to pass, or `signal.aborted` (the poll's connection closed)
  const waitFor = (stop, ms, signal) => new Promise((res) => {
    if (stop.state !== 'pending' || ms <= 0 || signal?.aborted) return res();
    const done = () => { clearTimeout(t); stop.waiters.delete(done); res(); };
    const t = setTimeout(done, ms);
    stop.waiters.add(done);
    signal?.addEventListener('abort', done, { once: true });
  });
  // The hook is gone while an answer may still be pending: the stop is resolved without an answer and the manager escalates it to the owner.
  // Escalates only when the manager holds an answer for this stop (or `force`): a stop it is still deciding reaches the owner through schedule().
  const lost = (stop, reason = HOOK_LOST, force = false) => {
    if (!stop || stop.state !== 'pending') return;
    stop.hookGone = true;
    resolve(stop, 'none', { reason });
    if (force || manager.autoOf(stop.name)?.id === stop.managerId) manager.hookLost(stop.name, stop.managerId, reason);
  };
  // a hook that is not polling must come back soon; nothing pending longer than graceMs without an open poll means it is gone
  const armGrace = (stop) => { clearTimeout(stop.grace); if (stop.state === 'pending') { stop.grace = setTimeout(() => { if (!stop.openPolls) lost(stop); }, graceMs); stop.grace.unref?.(); } };

  const stopOf = (mid) => (mid ? byMid.get(mid) || null : null);
  manager.setRemoteHooks({
    // observe's decision step finished: nothing scheduled = no answer is coming (escalated to the owner, or nothing to answer)
    settled: (_name, mid, hasAuto) => { const st = stopOf(mid); if (st && !hasAuto) resolve(st, 'none', { reason: st.needsOwner ? 'escalated to the owner' : 'no answer needed' }); },
    cancelled: (_name, reason, mid) => { const st = stopOf(mid); if (st) resolve(st, 'none', { reason: String(reason || 'cancelled').slice(0, 200) }); },
    escalated: (_name, mid, reason) => { const st = stopOf(mid); if (st) { st.needsOwner = true; st.why = String(reason || '').slice(0, 300); } },
    noAnswer: (name) => !!sessions.get(name)?.open?.noAnswer,
    // ms the countdown may run, counted from now: until the hook's deadline minus a margin; <= 0 = no time left (or the hook is gone)
    maxDelayMs: (_name, mid) => { const st = stopOf(mid); if (!st) return null; return st.hookGone ? 0 : st.deadline - now() - MARGIN_MS; },
  });

  // The manager's send path for a `mac:` session lands here (server.js guardSendKeys / guardSendKey): the answer rides the hook's long-poll.
  // Delivered only to a hook that is polling; between two polls it waits a moment, and a hook that is gone makes the stop an owner stop.
  async function deliver(name, text, mid = null) {
    const s = sessions.get(name);
    const st = mid ? stopOf(mid) : s?.open;
    if (!s || !st || st.name !== name || st.state !== 'pending') throw new Error('the Stop hook is no longer waiting for an answer');
    for (const end = now() + pollWaitMs; st.state === 'pending' && !st.openPolls && now() < end;) await waitFor(st, end - now());   // a poll opening wakes this
    if (st.state !== 'pending') throw new Error('the Stop hook is no longer waiting for an answer');
    if (!st.openPolls) { lost(st, HOOK_LOST, true); throw new Error(HOOK_LOST); }
    s.lastSendAt = now(); s.lastSendText = String(text).slice(0, 300);
    resolve(st, 'answered', { answer: String(text).slice(0, 2000) });
    return { ok: true };
  }
  const deliverKey = (name, key, mid = null) => deliver(name, `Go with option ${String(key).slice(0, 8)}.`, mid);

  // an accepted final result (final-accept.js): no check answers this session's stops; the manager keeps the stop quiet itself
  const checksOn = (name) => manager.sessionOn(name) && !finalAccepted(name);

  async function ingest(v, client) {
    const t = now();
    { try { const f = join(stateDir, 'remote-hooks-seen.json'); let o = {}; try { o = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {} o[v.machine] = { hook_sha: v.hook_sha || null, at: new Date(t).toISOString() }; fs.writeFileSync(f, JSON.stringify(o)); } catch { /* best effort */ } }
    // the title plus a fragment of the session id: two Mac sessions with the same title never share a row
    let name = `${manager.REMOTE_PREFIX}${slug(v.session_name || v.project)}-${slug(v.session_id.slice(0, 6))}`;
    const prev0 = sessions.get(name);
    if (prev0 && prev0.machine !== v.machine) name = `${name}@${slug(v.machine)}`;   // two machines using the same session name stay apart
    let s = sessions.get(name);
    const first = !s;
    if (!s) { s = { name, machine: v.machine, project: v.project, sessionId: v.session_id, client: client.name, open: null, last: null, lastSendAt: null, lastSendText: null }; sessions.set(name, s); }
    Object.assign(s, { project: v.project, lastSeen: t, client: client.name, rcUrl: v.remote_control_url || null, cwd: v.cwd || null, titleKey: v.session_name ? titleSlug(v.session_name) : null });
    // Only the deploy topic is evaluated for a Mac session (it reads origin); merge and push escalate in manager.js (remote block). A project without a
    // configured local checkout gets a path that does not exist, so every evaluation finds no repository and escalates.
    if (v.first_prompt && goals) { try { goals.capture(name, v.first_prompt, 'mac-first-prompt'); } catch { /* best effort */ } }
    // suggestions (suggestions.js): first what the owner typed since the last stop (each prompt once), then what this turn lists or answers
    if (suggestions && v.last_prompt && v.prompt_at && v.prompt_at !== s.answerPromptAt) { s.answerPromptAt = v.prompt_at; try { suggestions.ownerTyped(name, v.last_prompt, s.lastSendText ? [{ sig: promptSig(s.lastSendText), by: 'manager' }] : [], { interactive: v.prompt_interactive === true }); } catch (e) { console.error('[remote] suggestions answer', e.message); } }
    try { suggestions?.note(name, stopText(v), t); } catch (e) { console.error('[remote] suggestions', e.message); }
    // Deterministic done check (harness-done-honest 2026-11-11, the same words as done-check.js (F)): a done line that says the work is not done, or
    // lacks `goal: achieved` + evidence, is answered at once through the hook; it only refuses a done line, so it is live. Once per done line.
    let refusal = null;
    if (!v.stop_hook_active && checksOn(name)) {
      const stx = stopText(v), line = lastStatus(stx)?.line || '';
      const goal = (() => { try { return goals?.get(name)?.goal || ''; } catch { return ''; } })();
      const f = doneButFailedOf(stx, goal);
      const sig = createHash('sha1').update(line).digest('hex').slice(0, 12);
      if (f && s.honestSig !== sig) { s.honestSig = sig; refusal = { kind: 'done-but-failed', message: doneButFailedMessage(f, goal) }; }
    }
    // done only with nothing open (owner 2026-11-12): a done line whose closing review lists leftovers or anything unverified is refused once per line
    // (two or more filed ids alone are left to the fix-first push of the goal check, which names each bug's reason). A reply that only answers a
    // question may attach a note after `none` (suggestion 3, session harness-ping, 2026-12-06).
    if (!refusal && !v.stop_hook_active && checksOn(name) && ruleOn('donecheck.openItems')) {
      const stx = stopText(v), entry = (() => { try { return goals?.get(name) || null; } catch { return null; } })();
      const od = doneWithOpenOf(stx, { elsewhere: handedOff(name), answerOnly: answersOnlyOf(stx, entry) }), sig = createHash('sha1').update(lastStatus(stx)?.line || '').digest('hex').slice(0, 12);
      if (od && !(od.ids >= 2 && od.open.length === 1) && s.openSig !== sig) { s.openSig = sig; refusal = { kind: 'done-with-open', message: doneWithOpenMessage(od) }; }
    }
    // blocked is not a wait (owner 2026-11-11 evening): once per line; dry (journal only) until manager.json blockedCheck is live
    if (!refusal && !v.stop_hook_active && checksOn(name)) {
      const stx = stopText(v), ff = failedHonestyOf(stx), bf = ff ? { running: [], missing: ff.missing, text: ff.text } : blockedHonestyOf(stx), sig = createHash('sha1').update(lastStatus(stx)?.line || '').digest('hex').slice(0, 12);
      if (bf && s.blockedSig !== sig) {
        s.blockedSig = sig;
        const bm = blockedMode();
        if (bm === 'live') refusal = ff ? { kind: 'failed-without-plan', message: failedHonestyMessage(ff) } : { kind: 'blocked-not-a-wait', message: blockedHonestyMessage(bf) };
        else if (bm === 'dry') { try { fs.appendFileSync(join(stateDir, 'blocked-check.jsonl'), JSON.stringify({ at: new Date(t).toISOString(), dry: true, session: name, running: bf.running, missing: bf.missing, text: bf.text }) + '\n'); } catch {} }
      }
    }
    // Stop state from facts for a Mac stop (stop-state.js): the facts a Mac session has on this side are the lane requests / lease tickets / time its line names
    // (server.js stopFacts). Journal said / computed to stop-state.jsonl; live: a done / blocked / failed line that is really running / waiting is answered
    // through the hook with the restate message (once per line) and the goal question is not asked of it.
    let stateWaiting = false;
    if (stopFacts && stateMode() !== 'off' && !v.stop_hook_active && checksOn(name)) {
      try {
        const stx = stopText(v), ls = lastStatus(stx), said = ls?.kind || '';
        const c = computeStopState({ said, facts: await stopFacts(name, { said, text: ls?.text || '' }) });
        const sig = createHash('sha1').update(ls?.line || stx.slice(-200)).digest('hex').slice(0, 12);
        try { fs.appendFileSync(join(stateDir, 'stop-state.jsonl'), JSON.stringify({ at: new Date(t).toISOString(), session: name, said: c.said, computed: c.computed, reasons: c.reasons, mode: stateMode() }) + '\n'); } catch {}
        if (c.mismatch && stateMode() === 'live') {
          stateWaiting = true;
          if (!refusal && s.stateSig !== sig) { s.stateSig = sig; refusal = { kind: 'state-' + c.computed, message: doneWhileMessage(c) }; }
        }
      } catch (e) { console.error('[remote] stop state', e.message); }
    }
    // Goal first, verification last (docs/GOAL-RULE.md): a done line needs a `Verification:` block with one row per stored Done-when line, every row pass
    // (rows journalled to verification.jsonl); a Mac session past its time box is told once at its next stop (dry: journal only).
    let verified = false;
    if (goals && !v.stop_hook_active && checksOn(name)) {
      try {
        const entry = goals.get(name), stx = stopText(v), ls = lastStatus(stx), vj = (o) => { try { fs.appendFileSync(join(stateDir, 'verification.jsonl'), JSON.stringify({ at: new Date(t).toISOString(), session: name, ...o }) + '\n'); } catch {} };
        const sig = createHash('sha1').update(ls?.line || stx.slice(-200)).digest('hex').slice(0, 12);
        const vr = entry?.parts?.length ? verificationOf(stx, entry.parts) : null;
        if (vr) { vj({ passed: vr.passed, total: vr.total, problems: vr.problems }); if (vr.ok) verified = true; else if (!refusal && !stateWaiting && s.verifySig !== sig) { s.verifySig = sig; refusal = { kind: 'verification', message: verificationMessage(vr, entry.parts) }; } }
        // as in done-check.js: an accepted done closes the box of that task, and a done stop is never woken. Kept on disk: `sessions` is lost at each restart.
        const accepted = !!vr?.ok && !refusal && !stateWaiting && !doneWithOpenOf(stx, { elsewhere: handedOff(name), answerOnly: answersOnlyOf(stx, entry) }) && !doneButFailedOf(stx, entry.goal || '') && !doneWithoutGoalOf(stx);
        if (accepted) closeBox(name, entry.at);
        const startAt = Date.parse(entry?.at || ''), box = entry?.timeBoxMs;
        const queued = box && Number.isFinite(startAt) ? laneWaitOf(laneQueueOf(name), startAt, t, box) : 0;
        if (box && Number.isFinite(startAt) && t - startAt - queued >= box && ls?.kind !== 'done' && closedBoxes()[name] !== entry.at && !s.boxWoke && timeBoxMode() !== 'off') {
          s.boxWoke = t; vj({ timeBox: 'reached', boxMin: Math.round(box / 6e4), elapsedMin: Math.round((t - startAt) / 6e4), ...(queued >= 6e4 ? { laneWaitMin: Math.round(queued / 6e4) } : {}), dry: timeBoxMode() === 'dry' });
          if (timeBoxMode() === 'live' && !refusal) refusal = { kind: 'time-box', message: timeBoxWakeMessage(box) };
        }
      } catch (e) { console.error('[remote] verification', e.message); }
    }
    // every row passes: the goal question is skipped, only the reflection can follow, and only for a line nothing else refuses
    let allRows = false;
    try { allRows = !!verificationOf(stopText(v), goals?.get(name)?.parts || [])?.ok; } catch { /* no goal store */ }
    const lacksGoal = allRows && !v.stop_hook_active && !!doneWithoutGoalOf(stopText(v));
    let gate = null;
    // canReflect: the one answer a loop-guarded stop may get (asked once per task, so it cannot loop), when the hook says it waits for it
    if (goalGate && !refusal && !stateWaiting && !(verified && !allRows) && !lacksGoal && checksOn(name)) { try { gate = await goalGate.evaluate({ name, text: stopText(v), doneAt: t, remote: true, canAnswer: !v.stop_hook_active, canReflect: v.takes_reflect, verified: allRows }); } catch (e) { console.error('[remote] goal gate', e.message); } }
    if (gate?.kind === 'accepted') closeBox(name, goals?.get(name)?.at);
    // the goal check had nothing to say (not wired, or this done turn was already handled): a done line without `goal: achieved` + evidence is still refused, once per line
    if (!refusal && !gate && !v.stop_hook_active && checksOn(name)) {
      const stx = stopText(v), g = doneWithoutGoalOf(stx), sig = createHash('sha1').update(lastStatus(stx)?.line || '').digest('hex').slice(0, 12);
      if (g && s.honestSig !== sig) { s.honestSig = sig; refusal = { kind: 'done-without-goal', message: doneWithoutGoalMessage(g) }; }
    }
    const cwd = checkoutOf(v.project) || join(stateDir, 'remote-no-checkout');
    const base = { name, agent: 'claude', project: v.project, cwd, now: t, remote: true, machine: v.machine };

    if (s.open) resolve(s.open, 'none', { reason: 'superseded by a newer stop' });
    if (!first) {
      // the session ran again since its last stop: settle the outcome of that stop (owner reply / manager answer) like a local session
      const prevAt = s.last?.at || 0;
      const answeredAt = v.prompt_at && v.prompt_at >= prevAt ? v.prompt_at : t;
      manager.observe({ ...base, state: 'working', plain: [], raw: [], changed: true, realWork: true, lastSendAt: Math.max(s.lastSendAt || 0, v.prompt_at && v.prompt_at > prevAt ? v.prompt_at : 0) || null, lastSendText: s.lastSendText, answeredAt, rep: null });
    }
    const prevMid = manager.pendingIdOf(name);
    const id = randomUUID();
    const text = stopText(v);
    const stop = { id, name, client: client.name, at: v.at, postedAt: t, text, state: 'pending', answer: null, reason: null, waiters: new Set(), openPolls: 0, grace: null, hookGone: false, managerId: null, needsOwner: false, noAnswer: v.stop_hook_active, deadline: t + config().waitS * 1000, statusLine: v.status_line || null };
    stops.set(id, stop);
    for (const [k, o] of stops) { if (t - o.postedAt > STOP_TTL_MS) { stops.delete(k); if (o.managerId) byMid.delete(o.managerId); } else break; }
    s.open = stop; s.last = stop;
    armGrace(stop);
    if (!manager.sessionOn(name)) { resolve(stop, 'none', { reason: 'manager disabled for this session' }); }
    if (refusal && stop.state === 'pending') {
      stop.noAnswer = true; stop.goalCheck = refusal.kind;
      resolve(stop, 'answered', { answer: refusal.message.slice(0, 2000) });
      s.lastSendAt = t; s.lastSendText = refusal.message.slice(0, 300);
    }
    if (gate?.message && !gate.dry && stop.state === 'pending') {   // the goal check answers this stop itself, the manager does not
      stop.noAnswer = true; stop.goalCheck = gate.kind; stop.reflect = !!gate.reflect;
      resolve(stop, 'answered', { answer: gate.message.slice(0, 2000) });
      s.lastSendAt = t; s.lastSendText = gate.message.slice(0, 300);
      goalGate.sent(name, gate).catch((e) => console.error('[remote] goal gate sent', e.message));
    }
    const lines = text.split('\n');
    const turn = { text, at: t, reason: 'end_turn', backgroundWork: 0 };
    manager.observe({ ...base, state: 'done', plain: lines, raw: [], changed: true, realWork: false, lastSendAt: s.lastSendAt, lastSendText: s.lastSendText, rep: { turnForStop: () => turn, promptSince: () => null } });
    const mid = manager.pendingIdOf(name);   // the manager's id for this stop, set synchronously by observe
    if (mid && mid !== prevMid) { stop.managerId = mid; byMid.set(mid, stop); }
    if (stop.noAnswer && stop.state === 'pending') stop.why = 'stop_hook_active: never answered automatically';
    return { id, name, answerable: stop.state === 'answered' || !stop.noAnswer, reflect: !!stop.reflect, wait_max_s: config().waitS };
  }

  // ---- dashboard rows (no tmux) ----
  function sweep() {
    const t = now();
    for (const [name, s] of sessions) if (t - s.lastSeen > SESSION_TTL_MS) { if (s.open) resolve(s.open, 'none', { reason: 'session gone' }); sessions.delete(name); manager.forget(name); }
  }
  const names = () => { sweep(); return [...sessions.keys()]; };
  const lastText = (name) => { const t = sessions.get(name)?.last?.text; return t ? String(t) : null; };
  // A Mac session has no tmux pane: the dashboard card shows this text instead (its last stop, with where it runs), so the card is never blank.
  function paneText(name) {
    const s = sessions.get(name);
    if (!s) return null;
    const at = s.last?.at ? new Date(s.last.at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'no stop yet';
    const head = [`Mac session on ${s.machine || 'a Mac'}${s.project ? ` · ${s.project}` : ''}${s.cwd ? ` · ${s.cwd}` : ''}`, `last stop: ${at}${s.rcUrl ? ` · Remote Control: ${s.rcUrl}` : ''}`, 'No terminal here: this session runs on the Mac and reports at each stop.', ''];
    return head.concat(String(s.last?.text || '').split('\n')).join('\r\n');
  }
  function statusRows() {
    sweep();
    const t = now(), rows = {};
    for (const s of sessions.values()) {
      const open = s.open;
      const stall = manager.stallOf(s.name);
      rows[s.name] = {
        state: 'done', agent: 'claude', agentCmd: 'claude', waitReason: null, stall,
        ...(() => { const h = suggestions?.hold(s.name, s.last?.text || '', s.last?.postedAt || null); return h ? { suggestions: h } : {}; })(), triage: manager.triageOf(s.name), auto: manager.autoOf(s.name), handoffs: [],
        lastActivitySec: Math.max(0, Math.round((t - s.lastSeen) / 1000)), lastSendAt: s.lastSendAt, lastSendAck: null, workingSinceMs: null, doneAt: s.last?.postedAt || null,
        activity: null, lastMessage: (s.last?.text || '').split('\n').filter((l) => l.trim()).slice(-3).join(' ').slice(0, 300) || null, lastTurn: null, replyHash: null,
        cwd: s.cwd, repo: null, branch: null, dirty: null, project: s.project, github: false, worktree: null, contextLeft: null, model: null,
        lease: null, deployWait: null, cols: 0, rows: 0, attached: false, windows: 0, cmd: 'claude',
        remote: { machine: s.machine, waiting: !!open && open.state === 'pending', answered: s.last?.state === 'answered', needsOwner: !!s.last?.needsOwner, remoteControlUrl: s.rcUrl, stopAt: s.last?.at || null },
      };
    }
    return rows;
  }

  // ---- HTTP ----
  const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const rateOk = (client) => {
    const t = now(), a = (rate.get(client) || []).filter((x) => t - x < 60e3);
    if (a.length >= RATE_PER_MIN) { rate.set(client, a); return false; }
    a.push(t); rate.set(client, a); return true;
  };
  // -> true when the request belonged to the remote API (and has been answered)
  async function handle(req, res) {
    const url = new URL(req.url, 'http://remote.local');
    if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return false;
    if (!addrAllowed(req.socket?.remoteAddress, allow)) { send(res, 403, { ok: false, code: 'E_AUTH', error: 'source address not allowed' }); return true; }
    const auth = /^Bearer\s+(\S{8,512})$/i.exec(req.headers.authorization || '');
    const client = auth ? clientOf(clients(), auth[1]) : null;
    if (!client) { send(res, 401, { ok: false, code: 'E_AUTH', error: 'missing or invalid bearer token' }); return true; }
    if (!client.remote) { send(res, 403, { ok: false, code: 'E_AUTH', error: 'this client may not post remote stops (lease-token.js add <name> --remote)' }); return true; }
    const sub = url.pathname.slice(PREFIX.length) || '/';
    let served = false;
    try { served = !!viaServe(req); } catch { /* not served */ }
    const who = callerIdentity({ login: req.headers['tailscale-user-login'], viaServe: served, remoteAddress: req.socket?.remoteAddress, client: client.name });
    if (req.method === 'POST' && sub === '/stops') {
      let body;
      try { body = await readBody(req, MAX_BODY); } catch (e) { send(res, e.status || 400, { ok: false, code: 'E_INVALID', error: e.message }); return true; }
      if (!rateOk(client.name)) { send(res, 429, { ok: false, code: 'E_RATE', error: 'too many stops per minute' }); return true; }
      const v = validateStop(body, now());
      if (!v.ok) { send(res, 400, { ok: false, code: 'E_INVALID', error: v.error }); return true; }
      let r;
      try { r = await ingest(v.v, client); } catch (e) { console.error('[remote] ingest', who, e.message); send(res, 500, { ok: false, code: 'E_UNAVAILABLE', error: 'could not process the stop' }); return true; }
      send(res, 200, { ok: true, id: r.id, session: r.name, wait_max_s: r.wait_max_s, answerable: r.answerable, ...(r.reflect ? { reflect: true } : {}) });
      return true;
    }
    const m = /^\/stops\/([0-9a-f-]{36})\/answer$/.exec(sub);
    if (req.method === 'GET' && m) {
      const stop = stops.get(m[1]);
      if (!stop || stop.client !== client.name) { send(res, 404, { ok: false, code: 'E_NOT_FOUND', error: 'unknown stop' }); return true; }
      if (stop.state === 'pending') {
        const asked = Number(url.searchParams.get('wait'));
        const want = Number.isFinite(asked) && asked > 0 ? Math.min(asked, HARD_WAIT_S) * 1000 : 0;
        // an open poll is the hook waiting; if its connection closes first, the hook stopped waiting
        const ac = new AbortController();
        res.on('close', () => { if (!res.writableFinished) ac.abort(); });
        stop.openPolls += 1; clearTimeout(stop.grace);
        for (const w of [...stop.waiters]) w();   // wakes an answer that was waiting for the hook to come back
        try { await waitFor(stop, Math.min(want, Math.max(0, stop.deadline - now())), ac.signal); }
        finally { stop.openPolls -= 1; }
        if (ac.signal.aborted) { lost(stop); return true; }
        if (stop.state === 'pending' && now() >= stop.deadline - 50) lost(stop);   // the deadline passed with a pending answer: the owner gets it
        else armGrace(stop);
      }
      send(res, 200, answerOf(stop));
      return true;
    }
    const known = sub === '/stops' || /^\/stops\/[^/]+\/answer$/.test(sub);
    send(res, known ? 405 : 404, { ok: false, code: known ? 'E_INVALID' : 'E_NOT_FOUND', error: known ? 'method not allowed' : 'no such route' });
    return true;
  }
  // A Mac tmux name (`mac:<tmux-name>` from scripts/integrate) -> the registered `mac:<slug>-<id6>[@machine]` session of THAT client, only when exactly one
  // matches (an exact registered name wins); zero, several, or another client's session -> null. Never a local session.
  function resolveFor(name, clientName) {
    sweep();
    const n = String(name ?? '');
    if (!n.startsWith(manager.REMOTE_PREFIX) || !clientName) return null;
    const exact = sessions.get(n);
    if (exact) return exact.client === clientName ? n : null;
    const pre = `${manager.REMOTE_PREFIX}${slug(n.slice(manager.REMOTE_PREFIX.length))}-`;
    const hits = [...sessions.values()].filter((s) => s.client === clientName && s.name.startsWith(pre) && /^[A-Za-z0-9._]{1,6}(@.*)?$/.test(s.name.slice(pre.length)));
    return hits.length === 1 ? hits[0].name : null;
  }
  // The owner removes a Mac session from the list (Park on a `mac:` row: it has no tmux pane to park): a stop it still holds is closed, the row is dropped
  // here and in the manager; it comes back only if that Mac posts again.
  function drop(name) {
    const s = sessions.get(name);
    if (s?.open) resolve(s.open, 'none', { reason: 'removed by owner' });
    sessions.delete(name); manager.forget(name);
    return !!s;
  }
  // rows for archive-sync.js: a row is removed when the Claude app archived its session
  const archiveRows = () => [...sessions.values()].map((s) => ({ name: s.name, titleKey: s.titleKey || null, rcUrl: s.rcUrl || null, lastSeen: s.lastSeen }));
  const turnAt = (n) => sessions.get(n)?.last?.postedAt || null;   // which posted turn a Mac session's request belongs to (manager-events.js turnOf)
  return { turnAt, drop, archiveRows, handle, deliver, deliverKey, resolveFor, paneText, lastText, owns: (n) => String(n).startsWith(manager.REMOTE_PREFIX) && sessions.has(n), names, statusRows, config, _sessions: sessions };
}
