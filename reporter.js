// Reporter intake (TASK-44 phase 8): the ghosty-reporter Claude Code plugin (claude-plugin/ghosty-reporter)
// POSTs structured session events here. This module owns the token, validates events and keeps the latest
// facts per tmux session. It is read-only for everything else: the manager and the status payload ask it,
// nothing here types into a session.
//
// Per session: { sessionId, cwd, reporterSeenAt, live, lastTurn {text, at, reason, backgroundWork, ...},
//                waiting {message, kind, at}, lastPrompt {text, at}, heardAt, agents[] }
// The facts are saved to <state>/reporter-sessions.json (0600) and restored by init(), so a ghosty restart does not forget a session's
// background tasks and scheduled wakeups. A pending permission prompt and the subagent list are not: they may have changed while it was down.

import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { normalizeUsage, addTokens } from './turn-meter.js';
import { endsHandedOver } from './stall.js';
import { maskedJson } from './mask-keys.js';

export const TOKEN_HEADER = 'x-ghosty-reporter-token';
export const TEXT_MAX = 8 * 1024;
const PEER_TEXT_MAX = 2000;           // peer messages are capped before they hit stalls.jsonl
const PEER_RING_MAX = 50;             // last 50 sent texts remembered for the dedupe ring
const PEER_DEDUPE_MS = 120_000;       // a recv that repeats a send within 2 min is the same one
const LIVE_MS = 10 * 60 * 1000;       // a reporter that was silent this long is not "live" (turns can be long: any event refreshes it)
const SAVE_MS = 500;                  // events come in bursts (turn.end + stop + agents): one write per burst
const RESTORE_MAX_MS = 24 * 3600 * 1000;   // an older saved session is dropped: its tmux name may belong to something else by now
const SAVED = ['sessionId', 'cwd', 'reporterSeenAt', 'live', 'lastTurn', 'meter', 'lastPrompt', 'heardAt', 'takesNotes', 'headless'];
const MERGE_MS = 15000;               // turn.end (turn.complete) and stop (Stop hook) of the same turn arrive within this

// Claude Code lists its own artifact live-update monitors as background tasks. They never end and nobody waits on them, so they are not
// work (owner 2026-11-26: six of them kept a needs-owner session green).
const isPassiveTask = (t) => t?.type === 'monitor' && /^live updates for artifact /.test(String(t.description || ''));

export const isLoopback = (addr) => /^(?:127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(String(addr || ''));

// The log row for a `late` report that reached ghosty, applied or not (stalls.jsonl): are real restarts' lost replies recovered?
// No reply text. `r`: what ingest() answered. null for every other event.
export function lateRecord(ev, r) {
  if (ev?.event !== 'late') return null;
  const name = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
  return { type: 'late-report', session: name(ev.session, 200), of: name(ev.of, 20), ago: Number.isFinite(ev.ago) ? ev.ago : null,
    applied: !r?.ignored, why: r?.ignored || null };
}

export function createReporter({ stateDir, now = () => Date.now(), saveMs = SAVE_MS } = {}) {
  const tokenFile = join(stateDir, 'reporter.token');
  const sessionsFile = join(stateDir, 'reporter-sessions.json');
  let saveTimer = null, writing = Promise.resolve();
  let token = '';
  const sessions = new Map();

  async function init() {
    await mkdir(stateDir, { recursive: true });
    try { token = (await readFile(tokenFile, 'utf8')).trim(); } catch {}
    if (!token) {
      token = randomBytes(32).toString('hex');
      await writeFile(tokenFile, token + '\n', { mode: 0o600 });
    }
    try { await chmod(tokenFile, 0o600); } catch {}
    await restore();
    return tokenFile;
  }

  async function restore() {
    let saved;
    try { saved = JSON.parse(await readFile(sessionsFile, 'utf8')); } catch { return; }   // none yet, or damaged: start empty
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
    for (const [name, v] of Object.entries(obj(saved?.sessions) || {})) {
      if (sessions.has(name) || !obj(v) || !(now() - v.reporterSeenAt < RESTORE_MAX_MS)) continue;   // an event that already arrived is newer
      const s = slot(name);
      for (const k of SAVED) if (v[k] !== undefined) s[k] = v[k];
      for (const k of ['lastTurn', 'meter', 'lastPrompt']) s[k] = obj(s[k]);
    }
  }
  // Write what is pending now (shutdown, tests). Never throws: a full disk must not stop the intake.
  function flush() {
    if (!saveTimer) return writing;
    clearTimeout(saveTimer); saveTimer = null;
    const data = maskedJson({ v: 1, sessions: Object.fromEntries([...sessions].map(([n, s]) => [n, Object.fromEntries(SAVED.map((k) => [k, s[k]]))])) });
    writing = writing.then(async () => { await writeFile(`${sessionsFile}.tmp`, data, { mode: 0o600 }); await rename(`${sessionsFile}.tmp`, sessionsFile); })
      .catch((e) => console.error('[reporter] save', e.message));
    return writing;
  }
  const save = () => { if (!saveTimer) { saveTimer = setTimeout(flush, saveMs); saveTimer.unref?.(); } };

  function tokenOk(given) {
    if (!token || typeof given !== 'string') return false;
    const a = Buffer.from(given), b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  const str = (v, max = TEXT_MAX) => (typeof v === 'string' ? v.slice(0, max) : '');
  const slot = (name) => {
    let s = sessions.get(name);
    if (!s) { s = { sessionId: null, cwd: null, reporterSeenAt: 0, live: false, lastTurn: null, meter: null, waiting: null, lastPrompt: null, agents: [] }; sessions.set(name, s); }
    return s;
  };
  const peerSends = [];   // ring of recent peer.send texts for the dedupe pass: [{ text: full 200 head, at: ms }]
  const peerRemember = (head, at) => {
    peerSends.push({ text: head, at });
    if (peerSends.length > PEER_RING_MAX) peerSends.shift();
  };
  const peerMatches = (head, at) => {
    for (let i = peerSends.length - 1; i >= 0; i--) {
      const e = peerSends[i];
      if (at - e.at > PEER_DEDUPE_MS) { peerSends.splice(0, i + 1); break; }
      if (e.text.length >= 20 && head.includes(e.text)) return true;   // the recv wraps the sent text in an envelope
    }
    return false;
  };
  const peerHead = (text) => text.slice(0, 200);
  const isDupPeer = (text, at) => text.length >= 20 && peerMatches(text, at);

  // Why a `late` end-of-turn report must not be applied (null: it is still the newest thing known). `s`: the session's facts.
  function lateRefusal(ev, s, t) {
    if ((ev.of !== 'turn.end' && ev.of !== 'stop') || ev.agentId || !Number.isFinite(ev.ago) || ev.ago < 0) return 'bad late report';
    if (!s) return null;
    const at = t - ev.ago;
    if (s.sessionId && !s.live) return 'session ended';
    if (s.sessionId && ev.sessionId && s.sessionId !== ev.sessionId) return 'another conversation';
    if ((s.heardAt ?? 0) > at || (s.lastPrompt?.at ?? 0) > at || (s.waiting?.at ?? 0) > at) return 'newer activity';
    const lt = s.lastTurn;
    if (!lt) return null;
    // the other report of this same turn (turn.end and stop come in pairs) may be there already, on time or late
    const has = ev.of === 'stop' ? lt.stopAt : lt.ended;
    const a = String(lt.text || '').trim(), b = str(ev.text).trim();   // a newer turn also lacks its other report: the text tells them apart
    if (Math.abs(lt.at - at) < MERGE_MS && !has && (a.includes(b) || b.includes(a))) return null;
    if (lt.at > at) return 'newer turn';
    return has && at - lt.at < MERGE_MS && lt.text === str(ev.text) ? 'already reported' : null;
  }

  // Returns { ok, ignored? } or throws {status}. `ev` is the parsed JSON body.
  function ingest(ev) {
    if (!ev || typeof ev !== 'object' || ev.v !== 1 || typeof ev.event !== 'string') throw Object.assign(new Error('bad event'), { status: 400 });
    if (typeof ev.session !== 'string' || !ev.session) return { ok: true, ignored: 'not in tmux' };
    // a headless child's prompt (ask-opus run from inside the pane) is not a reply to this session: it must not touch its facts
    if (ev.event === 'prompt' && ev.headless === true) return { ok: true, ignored: 'headless prompt' };
    // A headless child of a pane whose own session is live replaces none of its facts: not the turn, the meter or its life.
    // A pane that runs only a headless agent keeps reporting.
    const headless = ev.headless === true || (ev.event === 'session.start' && ev.interactive === false);
    const own = sessions.get(ev.session);
    if (headless && own?.live && !own.headless && own.sessionId && ev.sessionId && own.sessionId !== ev.sessionId) return { ok: true, ignored: 'headless child' };
    // A message whose own report was lost, told again with its age: only that it arrived. It says nothing else about
    // the session (not that it is live, not which conversation), since the session may have moved on or ended.
    if (ev.event === 'heard') {
      if (headless) return { ok: true, ignored: 'headless prompt' };
      const s = slot(ev.session);
      if (!s.reporterSeenAt) s.reporterSeenAt = now();   // a restart keeps only sessions seen lately
      s.heardAt = Math.max(s.heardAt ?? 0, now() - (Number.isFinite(ev.ago) && ev.ago > 0 ? ev.ago : 0));
      save();
      return { ok: true };
    }
    // A lost end of turn, told again with its age: applied as of when the turn ended, and only while nothing newer is known.
    let event = ev.event, t = now();
    if (event === 'late') {
      const why = headless ? 'headless prompt' : lateRefusal(ev, own, t);
      if (why) return { ok: true, ignored: why };
      event = ev.of;
      t -= ev.ago;
    }
    const s = slot(ev.session);
    s.reporterSeenAt = now();
    if (typeof ev.sessionId === 'string' && ev.sessionId) s.headless = headless || (s.headless === true && s.sessionId === ev.sessionId);
    if (typeof ev.sessionId === 'string' && ev.sessionId) {
      if (s.sessionId && s.sessionId !== ev.sessionId && event !== 'session.end') { s.lastTurn = null; s.meter = null; s.waiting = null; s.lastPrompt = null; s.agents = []; }   // /clear or resume: a new conversation
      s.sessionId = ev.sessionId;
    }
    if (typeof ev.cwd === 'string' && ev.cwd) s.cwd = ev.cwd.slice(0, 500);
    s.live = event !== 'session.end';
    switch (event) {
      case 'session.start': s.waiting = null; if (s.lastTurn) { s.lastTurn.crons = 0; s.lastTurn.backgroundWork = 0; } break;   // a fresh start: old crons / tasks died with the old process
      case 'session.end': s.live = false; s.waiting = null; s.takesNotes = false; break;
      case 'notes.take': s.takesNotes = true; break;   // this plugin's prompt hook delivers parked notes (session-notes.js)
      case 'notes.ack': break;
      case 'prompt':
        s.heardAt = t;   // any prompt reached it, a background task's notice too: the summary reminder holds after it
        // A turn is metered from the prompt that starts it; a prompt typed mid-turn joins the running one.
        if (ev.midTurn !== true || !s.meter || s.meter.endAt) s.meter = { startAt: t, endAt: null, tokens: null, durationMs: null };
        if (ev.synthetic === true) break;   // a background task waking the session, not the owner: not a reply
        s.lastPrompt = { text: str(ev.text), at: t };
        s.waiting = null;
        break;
      case 'turn.end': {
        // tokens of the running turn: the session's own responses and its subagents' (a turn that ended is not added to)
        if (!s.meter) s.meter = { startAt: null, endAt: null, tokens: null, durationMs: null };
        if (!s.meter.endAt) {
          s.meter.tokens = addTokens(s.meter.tokens, normalizeUsage(ev.usage));
          if (!ev.agentId) { s.meter.endAt = t; s.meter.durationMs = Number.isFinite(ev.durationMs) && ev.durationMs >= 0 ? ev.durationMs : null; }
        }
        if (ev.agentId) break;   // a subagent's turn is not the session's turn
        const prev = s.lastTurn;
        const merge = prev && prev.stopAt && t - prev.stopAt < MERGE_MS;
        s.lastTurn = { text: str(ev.text), at: t, ended: true, reason: str(ev.reason, 20) || null, usage: ev.usage && typeof ev.usage === 'object' ? ev.usage : null,
          backgroundWork: merge ? prev.backgroundWork : null, crons: merge ? prev.crons : 0, stopAt: merge ? prev.stopAt : null };
        s.waiting = null;
        break;
      }
      case 'stop': {
        if (ev.agentId) break;
        const prev = s.lastTurn;
        const merge = prev && !prev.stopAt && t - prev.at < MERGE_MS;
        const tasks = Array.isArray(ev.background) ? ev.background : [];
        const n = Math.max(0, (Number.isFinite(ev.backgroundWork) ? Math.floor(ev.backgroundWork) : 0) - tasks.filter(isPassiveTask).length);
        s.lastTurn = { ...(merge ? prev : { reason: null, usage: null }), text: str(ev.text) || (merge ? prev.text : ''), at: merge ? prev.at : t, backgroundWork: n, stopAt: t,
          background: tasks.filter((x) => !isPassiveTask(x)).slice(0, 20), crons: Number(ev.crons) || 0 };
        s.waiting = null;
        break;
      }
      case 'waiting':
        s.waiting = { message: str(ev.message, 1000), kind: str(ev.kind, 40), tool: ev.tool ? str(ev.tool, 80) : null, at: t };
        break;
      case 'agents':
        s.agents = Array.isArray(ev.agents)
          ? ev.agents.slice(0, 50).map((a) => ({ id: str(a?.id, 80), type: str(a?.type, 60), status: str(a?.status, 30), description: str(a?.description, 200) }))
          : [];
        break;
      case 'peer.send': {
        const text = str(ev.text, PEER_TEXT_MAX);
        if (!text) return { ok: true, ignored: 'empty peer text' };
        peerRemember(peerHead(text), t);
        return { ok: true, peer: { type: 'peer', from: ev.session, to: str(ev.to, 200), text, at: new Date(t).toISOString() } };
      }
      case 'peer.recv': {
        const text = str(ev.text, PEER_TEXT_MAX);
        if (!text) return { ok: true, ignored: 'empty peer text' };
        s.heardAt = t; save();   // also when the feed drops it as a duplicate of the send: the session still got it
        if (isDupPeer(text, t)) return { ok: true, ignored: 'duplicate peer' };
        return { ok: true, peer: { type: 'peer', from: null, to: ev.session, text, at: new Date(t).toISOString() } };
      }
      default: return { ok: true, ignored: 'unknown event' };
    }
    save();
    return { ok: true };
  }

  const liveOf = (s) => !!s && s.live && now() - s.reporterSeenAt < LIVE_MS;
  const attached = (s) => !!s && s.live;   // no session.end seen, however long it has been quiet

  // The newest finished turn of this session if it belongs to the current stop. `stopSince` = when the
  // manager first saw the session stopped. A newer prompt than the turn, or a turn that ended long before
  // the stop began, belongs to something else.
  // Not liveOf: a finished session is silent by nature, and after LIVE_MS its turn fell back to the pane scrape, where a long STATUS line
  // wraps and was missed (2026-11-26 ghosty: no_status, its open suggestions never pushed). The turn stays until a newer prompt, the
  // session's end, or the manager ending the stop (the pane worked again).
  function turnForStop(name, stopSince) {
    const s = sessions.get(name);
    if (!attached(s) || !s.lastTurn) return null;
    const lt = s.lastTurn;
    if (s.lastPrompt && s.lastPrompt.at > lt.at) return null;
    if (stopSince && lt.at < stopSince - 20000) return null;
    return lt;
  }

  // A waiting report that still stands: nothing happened since, and the pane has been still ever since.
  function waitingNow(name, paneChangedAt) {
    const s = sessions.get(name);
    if (!liveOf(s) || !s.waiting) return null;
    const w = s.waiting;
    if (s.lastTurn && s.lastTurn.at > w.at) return null;
    if (s.lastPrompt && s.lastPrompt.at > w.at) return null;
    if (paneChangedAt && paneChangedAt > w.at + 3000) return null;   // the pane moved on: it was answered
    return w;
  }

  // When a prompt or another session's message last reached it, however it got there (ms epoch), or null.
  const messageAt = (name) => sessions.get(name)?.heardAt ?? null;

  // The latest prompt text the owner submitted after `since` (ms epoch).
  function promptSince(name, since) {
    const s = sessions.get(name);
    if (!liveOf(s) || !s.lastPrompt || s.lastPrompt.at < since) return null;
    return s.lastPrompt;
  }

  const agentSummary = (s) => {
    const by = {};
    for (const a of s.agents) by[a.status] = (by[a.status] || 0) + 1;
    return { count: s.agents.length, by };
  };

  // Small view for the status payload.
  function summary(name) {
    const s = sessions.get(name);
    // A session sleeping on a cron / wakeup / background task is silent by design (a 30 min loop outlasts LIVE_MS);
    // it stays reported until session.end, else the dashboard shows it done (blue) between runs.
    const pending = !!s && s.live && ((s.lastTurn?.crons ?? 0) > 0 || (s.lastTurn?.backgroundWork ?? 0) > 0);
    if (!liveOf(s) && !pending) return null;
    return {
      seenAt: s.reporterSeenAt,
      turnAt: s.lastTurn?.at ?? null,
      backgroundWork: s.lastTurn?.backgroundWork ?? 0,
      crons: s.lastTurn?.crons ?? 0,
      waiting: s.waiting ? { message: s.waiting.message.slice(0, 200), at: s.waiting.at } : null,
      agents: agentSummary(s),
      agentList: s.agents.slice(0, 12).map((a) => ({ type: a.type, status: a.status, description: a.description.slice(0, 80) })),
    };
  }

  // The metered turn of a session, once it has ended: { endAt, elapsedMs, tokens, text }. null while running / unknown.
  // elapsedMs = prompt received -> turn end (the hook's own durationMs when the prompt was not seen); tokens null without usage.
  function meterOf(name) {
    const s = sessions.get(name);
    const m = s?.meter;
    if (!liveOf(s) || !m || !m.endAt) return null;
    const elapsedMs = m.startAt ? m.endAt - m.startAt : m.durationMs;
    return { endAt: m.endAt, elapsedMs: Number.isFinite(elapsedMs) ? elapsedMs : null, tokens: m.tokens, text: s.lastTurn?.text || '' };
  }

  function detail(name) {
    const s = sessions.get(name);
    return s ? { session: name, live: liveOf(s), sessionId: s.sessionId, cwd: s.cwd, reporterSeenAt: s.reporterSeenAt, lastTurn: s.lastTurn, waiting: s.waiting, lastPrompt: s.lastPrompt, agents: s.agents } : null;
  }

  // Activity for lease binding: the last finished turn (turn.complete) and whether a newer prompt means a turn is running.
  // { turnAt, promptAt, working, backgroundWork } or null when the reporter never reported this session (then nobody may act on idleness).
  // backgroundWork is what may be called "still running": none for a turn that ended on a hand-over STATUS line, so no reader of it can
  // overrule a done / needs-owner / blocked line. summary() keeps the raw count (a real job still protects its leases).
  function activityOf(name) {
    const s = sessions.get(name);
    if (!s || (!s.lastTurn && !s.lastPrompt)) return null;
    const turnAt = s.lastTurn?.at ?? 0, promptAt = s.lastPrompt?.at ?? 0;
    const n = s.lastTurn?.backgroundWork ?? 0;
    return { turnAt, promptAt, working: promptAt > turnAt, backgroundWork: n && !endsHandedOver(String(s.lastTurn.text || '').split('\n')) ? n : 0 };
  }

  // The finished turn when it ended on a hand-over STATUS line (done / needs-owner / needs-manager / blocked / failed) and nothing started since:
  // no newer prompt, and no newer turn running (a background subagent's result wakes the session with a synthetic prompt, which only opens
  // a new meter). null otherwise. server.js reads a pane that only spins for background subagents under such a turn as stopped.
  function handedOverTurn(name) {
    const s = sessions.get(name);
    const lt = attached(s) ? s.lastTurn : null;
    if (!lt || (s.lastPrompt && s.lastPrompt.at > lt.at)) return null;
    if (s.meter && !s.meter.endAt && s.meter.startAt && s.meter.startAt > lt.at) return null;
    return endsHandedOver(String(lt.text || '').split('\n')) ? lt : null;
  }

  // Newest event time of a session that was a turn end or a prompt (ms), or 0.
  const lastActivity = (name) => { const s = sessions.get(name); return s ? Math.max(s.lastTurn?.at || 0, s.lastTurn?.stopAt || 0, s.lastPrompt?.at || 0) : 0; };

  const prune = (liveNames) => { for (const k of [...sessions.keys()]) if (!liveNames.has(k)) { sessions.delete(k); save(); } };

  // true = the agent's own hook delivers parked notes, so ghosty never appends them to a message
  const takesNotes = (name) => !!sessions.get(name)?.takesNotes;

  return { init, flush, tokenOk, ingest, takesNotes, summary, detail, meterOf, turnForStop, handedOverTurn, waitingNow, promptSince, messageAt, activityOf, prune, lastActivity, liveOf: (n) => liveOf(sessions.get(n)), attached: (n) => attached(sessions.get(n)), tokenFile };
}
