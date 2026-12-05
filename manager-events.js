// AI manager event feed (TASK-44 phase ~N): one JSON line per fired alert in <stateDir>/manager-events.jsonl.
// The AI manager agent follows the file with `tail -n0 -F ...` so it wakes only when something happens,
// instead of polling. Skips events the manager must not react to (its own stops, the manager agent's own
// /api/alert calls, "done" — a turn finishing is not worth a wake).
//
// Key shapes (set by createAlerts() callers):
//   <session>:asks|waiting|done|hold|resume|...   → kind = suffix, session = prefix
//   deploy:<id>:<state>                          → kind = 'deploy', deployId, state
//   quota:<plan>:<window>                        → kind = 'quota'
//   disk:<path>                                  → kind = 'disk'
//   jev:down|up                                  → kind = 'jev' (Jev circuit breaker), state
//   lease:released|expired|narrowed              → kind = 'lease', state (written by lease-watch.js straight to the feed, no push)
//   handoff:overdue                              → kind = 'handoff', state (written by handoffs.js straight to the feed, no push)
//   <session>:leftovers                          → kind = 'leftovers', items (done-leftovers.js: a done session idle > 10 min that lists work it can do itself)
//   <session>:push                               → kind = 'push', items, pushKind (routine-ask | blocked-host), reply (owner-push.js: the manager sends the push itself)
//   <session>:bug                            → kind = 'bug', bug {id,title,endpoint,blocking,...} (found-bugs.js: a session filed a bug outside its scope; the manager sends a worker)
//   <session>:bug-unreported                 → kind = 'bug-unreported', items [sentence] (found-bugs.js detector: closing text mentions a failure but no found-bug record)
//   <TASK-NN>:orphaned-task                  → kind = 'orphaned-task', items [open rows], task {id,doc,lastSession,ownerOnly} (unfinished.js: open task rows, no live session; the manager runs scripts/resume-task)
//   <a>+<b>:overlap                          → kind = 'overlap', items [paths], overlap {pair,paths,destructive,firstSeen} (overlap-guard.js: two sessions change the same file; the manager picks the area owner)
//   <session>:no-progress                    → kind = 'no-progress', items [evidence], progress {kind, workingMin, ...} (progress-watch.js: a working session with no trace of work, or a repeated tool call)
//   <checkout>:shared-checkout-dirty         → kind = 'shared-checkout-dirty', items [paths], sharedCheckout {checkout,reasons,sig,files,sessions} (shared-checkout-guard.js: someone works in a shared checkout instead of a worktree)
//   <session>:context-advisory               → kind = 'context-advisory', advisory {findingId,avgContext,startedBy,...} (context-advisory.js: a high-avg-context waste finding; advisory, priority low)
//   openrouter:credits                           → kind = 'credits'
//   unowned:<session>:<tag>                      → kind = 'unowned', session (server.js: a session opened outside the harness)
//   manager-agent:<tag|title>                    → skipped (the agent's own POST /api/alert)
//   anything else                                → kind = 'other'
//
// Rotation: when the file would exceed maxBytes (default 8 MB: 5 MB held only 5.6 days, and the weekly rules evaluation needs 7;
// at ~0.9 MB a day .1 now holds about 9 days), it is renamed to manager-events.jsonl.1
// (overwriting the old one) before the new line is appended. We check (current size + line length) so the
// new line never lands in a file that is about to be moved.

import { join } from 'node:path';
import { mkdir, stat, rename, appendFile, readFile, writeFile, open } from 'node:fs/promises';
import { eventDoubt } from './doubt.js';
import { decideEvent } from './manager-rules.js';
import { isAdvisoryKind, MANAGER_ADVISORY_KINDS } from './advisory-kinds.js';

export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
export const FILE_NAME = 'manager-events.jsonl';
export const DEDUPE_MS = 6 * 3600 * 1000;   // the same stop re-fired inside this window is not appended again
export const FILE_NAME_OLD = 'manager-events.jsonl.1';

// Pure: classify an alert key. Exported for tests.
// Returns:
//   { kind: 'agent-skip' }                                           for manager-agent:<...>
//   { kind: 'deploy', deployId, state }                               for deploy:<id>:<state>
//   { kind: 'quota', quotaKey }                                      for quota:<...>
//   { kind: 'disk', diskPath }                                       for disk:<...>
//   { kind: 'credits', creditsKey }                                  for openrouter:<...>
//   { kind: 'suggestion-*', session, n? }                            for suggestion-orphan:<session>:<n> and its siblings
//   { kind: 'bug-drain-cannot', bugId }                              for bug-drain-cannot:<bug id>
//   { kind, session }                                                for <session>:<kind>
//   { kind: 'other' }                                                 otherwise
// A stop whose whole text is the acknowledgement of a rules-watch re-read notice (rules-watch.js TAG): not worth a wake.
// Short, no question, names the re-read of AGENTS.md or the notice's tag, and carries no needs-owner / blocked question.
export function isRulesAck(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 400 || /\?/.test(t) || /\bSTATUS:\s*(?:needs-owner|needs-manager|needs-starter|failed|blocked)\b/i.test(t)) return false;
  return /rules-watch|\b(?:re-?read|re-?reading|read|reread)\b[^.]{0,60}\bAGENTS\.md|\bAGENTS\.md\b[^.]{0,80}\b(?:re-?read|acknowledg|noted|up to date)/i.test(t);
}

// Every suggestion marker key a feed line carries: suggestions.js recorders in server.js and suggestion-triage.js.
// suggestion-orphan / suggestion-recalled / suggestions-owner-review carry "<session>:<n>"; the others carry the session.
const SUGGESTION_MARKERS = new Set(['suggestion-orphan', 'suggestion-recalled', 'suggestion-undelivered', 'suggestions-answered',
  'suggestions-dup', 'suggestions-manager', 'suggestions-owner', 'suggestions-owner-review', 'suggestions-triaged']);

export function classifyKey(key) {
  if (typeof key !== 'string' || !key) return { kind: 'other' };
  const colon = key.indexOf(':');
  if (colon < 0) return { kind: 'other' };
  const head = key.slice(0, colon);
  if (head === 'manager-agent') return { kind: 'agent-skip' };
  if (head === 'deploy') {
    const rest = key.slice(colon + 1);
    const i = rest.indexOf(':');
    if (i < 0) return { kind: 'deploy', deployId: rest, state: null };
    return { kind: 'deploy', deployId: rest.slice(0, i), state: rest.slice(i + 1) || null };
  }
  if (head === 'quota') return { kind: 'quota', quotaKey: key.slice(colon + 1) };
  if (head === 'disk') return { kind: 'disk', diskPath: key.slice(colon + 1) };
  if (head === 'jev') return { kind: 'jev', state: key.slice(colon + 1) };   // jev:down / jev:up (circuit breaker)
  if (head === 'lease') return { kind: 'lease', state: key.slice(colon + 1) };   // lease:released / expired / narrowed (never pushed)
  if (head === 'handoff') return { kind: 'handoff', state: key.slice(colon + 1) };   // handoff:overdue (never pushed)
  if (head === 'openrouter') return { kind: 'credits', creditsKey: key.slice(colon + 1) };
  // unowned:<session>:<instance tag> (server.js flagUnownedSession): the kind is 'unowned' and the session is the one opened outside the
  // harness. Read the generic way it came out the wrong way round (kind '<session>:<tag>', session 'unowned'), so a count or a policy by
  // kind missed it (2026-12-03, suggestion 3).
  if (head === 'unowned') {
    const rest = key.slice(colon + 1), i = rest.lastIndexOf(':');
    return { kind: 'unowned', session: i > 0 ? rest.slice(0, i) : rest, tag: i > 0 ? rest.slice(i + 1) : null };
  }
  // suggestion-orphan:<session>:<n> and its siblings (2026-12-05): the head is the marker and the session follows. The generic
  // reading gave kind "<session>:<n>", session "suggestion-orphan", so the orphan rule could not find the session or the item.
  // A real session whose name merely starts with "suggestion" (suggestion-backlog) is not in this list and keeps the generic reading.
  if (SUGGESTION_MARKERS.has(head)) {
    const rest = key.slice(colon + 1), i = rest.lastIndexOf(':');
    if (i > 0 && /^\d+$/.test(rest.slice(i + 1))) return { kind: head, session: rest.slice(0, i), n: Number(rest.slice(i + 1)) };
    return { kind: head, ...(rest ? { session: rest } : {}) };
  }
  // bug-drain-cannot:<bug id> (scripts/bug-drain-tick.js, 2026-12-05): the head is the marker and a bug id follows, not a session.
  // Read the generic way it came out backwards (kind "bug-1", session "bug-drain-cannot"), so the drain's escalation matched no rule
  // and waited in the digest while the manager was paused. The filing session travels on the event itself, never in this key.
  if (head === 'bug-drain-cannot') return { kind: 'bug-drain-cannot', bugId: key.slice(colon + 1) };
  // <session>:<kind> — the suffix may itself contain colons (we don't strip beyond the first).
  return { kind: key.slice(colon + 1), session: head };
}

// The default fs module is node:fs/promises; tests inject a fake via { fs }.
//   annotate(event, cls) (optional): async, returns the `jev` value to put on the line (TASK-47 G10, wake-shadow.js) or
//   undefined for none. It is awaited BEFORE the serialised append chain, so one slow call never blocks other events;
//   it must answer within its own cap and never throw (a throw / reject is treated as "no annotation").
export function createManagerEvents({ stateDir, managerSessions = () => [], fs: fsMod, maxBytes = DEFAULT_MAX_BYTES, now = Date.now, annotate = null, turnOf = null, skip = null, rulesShadow = false, onRecord = null } = {}) {
  const shadowOn = () => { try { return typeof rulesShadow === 'function' ? !!rulesShadow() : !!rulesShadow; } catch { return false; } };
  const fsp = fsMod || { mkdir, stat, rename, appendFile, readFile, writeFile };
  const file = join(stateDir, FILE_NAME);
  const oldFile = join(stateDir, FILE_NAME_OLD);
  async function maybeRotate(line) {
    try {
      const st = await fsp.stat(file);
      if (st.size + Buffer.byteLength(line) >= maxBytes) await fsp.rename(file, oldFile);
    } catch { /* no file yet */ }
  }

  // record(event): event = { at, key, title, body, url, priority }
  //   at       : ISO string (optional; defaults to now())
  //   key      : the alert key
  //   title    : the alert title
  //   body     : string, truncated to 300 chars on output
  //   url      : string (default '/')
  //   priority : string (default 'default')
  // Returns true when written, false when skipped (manager session, own alert, 'done').
  let chain = Promise.resolve();   // serialise appends: stat+rename+append must not interleave across concurrent records
  async function record(event) {
    const built = build(event);
    if (!built) return false;
    if (annotate) {
      try {
        const jev = await annotate(event, built.cls);
        if (jev !== undefined) built.rec.jev = jev;
      } catch (e) { console.error('[manager-events] annotate', e.message); }
    }
    const p = chain.then(() => writeNow(built.rec));
    chain = p.catch(() => {});
    return p;
  }
  // Pure part: the record, or null for events the feed skips (manager sessions, own alerts, 'done').
  function build(event) {
    if (!event || typeof event !== 'object' || typeof event.key !== 'string') return null;
    if (skip?.(event)) return null;   // server.js: events about throwaway test sessions (check-guard.js)
    const cls = classifyKey(event.key);
    if (cls.kind === 'agent-skip') return null;
    if (cls.kind === 'done') return null;
    if ((cls.kind === 'asks' || cls.kind === 'waiting') && isRulesAck(`${event.body || ''} ${event.title || ''}`)) return null;
    // routine deploy start/done (69 % of the feed) are not events: kept only when a lease blocked the deploy; failed/orphan/approve/lease-freed pass.
    if (cls.kind === 'deploy' && (cls.state === 'start' || cls.state === 'done') && !(Array.isArray(event.blockedBy) && event.blockedBy.length)) return null;
    const sessions = managerSessions() || [];
    if (cls.session && sessions.includes(cls.session) && !MANAGER_ADVISORY_KINDS.includes(cls.kind)) return null;   // the restart advisory is ABOUT the manager and is meant for it

    const at = event.at || new Date(now()).toISOString();
    const rec = { at, key: event.key, kind: cls.kind };
    if (cls.session) rec.session = cls.session;
    else if (cls.bugId && event.session) rec.session = String(event.session);   // bug-drain-cannot: the key names the bug, the event its filing session
    if (cls.kind === 'deploy') { rec.deployId = cls.deployId; if (cls.state) rec.state = cls.state; if (Array.isArray(event.blockedBy) && event.blockedBy.length) rec.blockedBy = event.blockedBy; }
    if (cls.kind === 'jev' || cls.kind === 'lease' || cls.kind === 'handoff') rec.state = cls.state;
    if (cls.kind === 'quota') rec.quotaKey = cls.quotaKey;
    if (cls.kind === 'disk') rec.diskPath = cls.diskPath;
    if (cls.kind === 'credits') rec.creditsKey = cls.creditsKey;
    if ((cls.kind === 'leftovers' || cls.kind === 'push' || cls.kind === 'bug-unreported' || cls.kind === 'orphaned-task' || cls.kind === 'overlap' || cls.kind === 'shared-checkout-dirty' || cls.kind === 'no-progress') && Array.isArray(event.items)) rec.items = event.items.slice(0, 8).map((x) => String(x).slice(0, 200));
    if (cls.kind === 'push') { if (typeof event.pushKind === 'string') rec.pushKind = event.pushKind; if (typeof event.reply === 'string') rec.reply = event.reply.slice(0, 600); }
    if (cls.kind === 'orphaned-task' && event.task && typeof event.task === 'object') rec.task = event.task;
    if (cls.kind === 'overlap' && event.overlap && typeof event.overlap === 'object') rec.overlap = event.overlap;
    if (cls.kind === 'shared-checkout-dirty' && event.sharedCheckout && typeof event.sharedCheckout === 'object') rec.sharedCheckout = event.sharedCheckout;
    if (cls.kind === 'bug' && event.bug && typeof event.bug === 'object') rec.bug = event.bug;
    if (cls.bugId) rec.bugId = cls.bugId;
    if (cls.n !== undefined) rec.n = cls.n;   // the approved item number of a suggestion marker (suggestion-orphan:...)
    if (isAdvisoryKind(cls.kind) && event.advisory && typeof event.advisory === 'object') rec.advisory = event.advisory;
    if (cls.kind === 'no-progress' && event.progress && typeof event.progress === 'object') rec.progress = event.progress;
    if (typeof event.handled === 'string' && event.handled) rec.handled = event.handled.slice(0, 40);   // 'session': already delivered to the session (integration-notify.js); the wake filter skips it
    rec.title = typeof event.title === 'string' ? event.title : '';
    rec.body = typeof event.body === 'string' ? event.body.slice(0, 300) : '';
    rec.url = typeof event.url === 'string' ? event.url : '/';
    rec.priority = typeof event.priority === 'string' ? event.priority : 'default';
    if (event.ownerAsk === true && /(^|:)needs-manager$/.test(cls.kind)) rec.ownerAsk = true;   // a question put to the owner, sent on as technical: no judge answers it (manager-rules.js owner-ask)
    if (event.turn && typeof event.turn === 'object') rec.turn = event.turn;   // the stopped turn: { elapsedMs, tokens, status, info, line, source }
    // which stop this request belongs to (turnOf: the session's last finished turn, else the last send to it). A re-send of one stop keeps it;
    // an answer or new work ends in a new turn, so the same words are then a new request for this dedupe and the wake filter's (2026-11-29: 8 never woke).
    if (turnOf && cls.session && /(^|:)needs-manager$/.test(cls.kind)) {
      let id = null;
      // the name comes from the key: cls.session is only "mac" on mac:<name>
      try { id = turnOf(event.key.replace(/:needs-manager$/, '')); } catch (e) { console.error('[manager-events] turnOf', e.message); }
      if (Number.isFinite(id) && id > 0) rec.stopTurn = id;
    }
    // a session's question: the manager reads "in doubt: ask Opus" with the command (doubt.js); absent on owner-floor asks
    const ask = eventDoubt({ key: event.key, session: cls.session && !event.key.startsWith('mac:') ? cls.session : event.session || event.key.replace(/:[^:]+$/, ''), title: rec.title, body: String(event.body || '') });
    if (ask) rec.askOpus = ask;
    // SHADOW (manager-rules.js): what the rules engine answers from the line alone (rulesShadow: a boolean or a function, on with
    // MANAGER_RULES_SHADOW=1 or manager.json rulesAct). The executor decides again with the session's facts; the field lets a replay compare.
    if (shadowOn()) { try { const d = decideEvent(rec, {}); rec.rules = { route: d.route, ...(d.rule ? { rule: d.rule } : {}), ...(d.kind ? { kind: d.kind } : {}) }; } catch { /* shadow only */ } }
    return { rec, cls };
  }
  // Re-fired stops (a re-wrap, a restart) repeat the same session + kind + text minutes apart: skip them for 6 h.
  // The map is seeded from the file's tail on first use so a service restart does not forget it.
  const seen = new Map();   // dedupe signature -> ms of the newest appended line
  let seeded = false;
  // the metered STATUS line (elapsed / tokens differ between two sightings of one stop) is not part of the signature, unless it is all there is
  const sigText = (r) => { const t = String(r.body || r.title || ''); const rest = t.replace(/^STATUS: [^\n]*\n?/, ''); return rest.trim() ? rest : t; };
  const sigOf = (r) => [r.session || r.key, r.kind, sigText(r).replace(/\s+/g, '').slice(0, 160), r.stopTurn || ''].join('\u0000');
  async function seedSeen() {
    seeded = true;
    try {
      const lines = (await fsp.readFile(file, 'utf8')).split('\n').filter(Boolean).slice(-500);
      for (const l of lines) { try { const r = JSON.parse(l); const t = Date.parse(r.at); if (Number.isFinite(t)) seen.set(sigOf(r), t); } catch {} }
    } catch { /* no file yet */ }
  }
  async function writeNow(rec) {
    if (!seeded) await seedSeen();
    const sig = sigOf(rec), t = Date.parse(rec.at);
    const prev = seen.get(sig);
    if (prev !== undefined && Number.isFinite(t) && t - prev >= 0 && t - prev < DEDUPE_MS) return false;
    if (Number.isFinite(t)) seen.set(sig, t);
    const line = JSON.stringify(rec) + '\n';
    await fsp.mkdir(stateDir, { recursive: true });
    await maybeRotate(line);
    try {
      await fsp.appendFile(file, line);
    } catch (e) { console.error('[manager-events] append', e.message); seen.delete(sig); return null; }   // null: not written
    // the rules executor (manager-rules-exec.js) acts on each line actually written (a deduped re-fire is not a new event); never awaited
    if (onRecord) { try { Promise.resolve(onRecord(rec)).catch((e) => console.error('[manager-events] onRecord', e.message)); } catch (e) { console.error('[manager-events] onRecord', e.message); } }
    return true;
  }

  // tail({ since, limit }) → newest-last list of {at,key,...} entries strictly after `since` (ISO).
  // `since` omitted/null returns the last `limit` lines. The file is read whole; rotation keeps it small.
  async function tail({ since = null, limit = 50 } = {}) {
    const n = Math.max(1, Math.min(2000, Number(limit) || 50));
    let text = '';
    try { text = await fsp.readFile(file, 'utf8'); } catch { return []; }
    const lines = text.split('\n').filter(Boolean);
    const parsed = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    let start = 0;
    if (since) {
      const t = Date.parse(since);
      if (Number.isFinite(t)) {
        const idx = parsed.findIndex((e) => Date.parse(e.at) > t);
        start = idx >= 0 ? idx : parsed.length;
      }
    }
    return parsed.slice(start).slice(-n);
  }

  return { record, tail, file };
}

// The manager agent's own action log (<stateDir>/manager-actions.jsonl, one JSON line per wake/event/decision; the agent
// writes it, ghosty only reads). Newest last; entries strictly after `since` (ISO); bad lines skipped; missing file = [].
// Only the last maxBytes of the file are read, so a huge log never loads whole.
export const ACTIONS_FILE = 'manager-actions.jsonl';
export async function readActions({ stateDir, since = null, limit = 100, maxBytes = 1024 * 1024 } = {}) {
  const n = Math.max(1, Math.min(1000, Number(limit) || 100));
  let text = '';
  try {
    const fh = await open(join(stateDir, ACTIONS_FILE), 'r');
    try {
      const { size } = await fh.stat();
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, size - len);
      text = buf.toString('utf8');
      if (size > len) text = text.slice(text.indexOf('\n') + 1);   // drop the partial first line
    } finally { await fh.close(); }
  } catch { return []; }
  let rows = text.split('\n').filter(Boolean).map((l) => { try { const r = JSON.parse(l); return r && typeof r === 'object' ? r : null; } catch { return null; } }).filter(Boolean);
  const t = since ? Date.parse(since) : NaN;
  if (Number.isFinite(t)) rows = rows.filter((r) => Date.parse(r.at) > t);
  return rows.slice(-n);
}
