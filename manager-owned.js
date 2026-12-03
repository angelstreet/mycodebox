// A session the manager started answers to the manager (owner, 2026-11-26): "there is 2 sessiosn that you opened those should not ask me since you opened
// you need to handle them ... if there is things i need to answer it has to come from your session". So its questions and suggestions are the manager's:
// no owner push or owner ask of its own; the manager answers, and raises what only the owner may decide (scripts/manager-ask.js --source).
// It is never in NEEDS YOU, except a step only the owner can do (owner 2026-11-30, owner-step.js).
// The hard floor itself does not change. The same holds for the sessions such a session starts. Owner-started sessions: nothing changes.
// Rule text: AGENTS.md "Sessions the manager started".
// CLI (cbsession): node manager-owned.js <starter> -> the manager: prints MANAGER_RULE; another agent session: starterRule(<starter>) (owner 2026-11-30);
// exit 0; an owner start (or a shell that is no agent session): exit 1.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createSessionHistory } from './session-history.js';

export const MANAGER_ACTOR = 'manager-agent';   // `by` of the manager's own sends
export const MANAGER_NAMES = ['mm-manager', 'manager'];
const OWNER_STARTS = new Set(['owner', 'dashboard', 'v2']);
const NO_ANSWER = new Set(['', 'unknown', 'cbsession', 'host']);   // the starter was not recorded ('host' = the tick saw it first): manager-children.jsonl may know it
const STALE_MS = 86400e3;   // a manager-children line this much older than the running instance belongs to an earlier session of that name

// manager-children.jsonl is written by hand by the manager: {name|session|id, started|at|ts?}. -> Map(name -> newest time or null)
export function childrenOf(text) {
  const out = new Map();
  for (const line of String(text || '').split('\n')) {
    let r; try { r = JSON.parse(line); } catch { continue; }
    const name = r?.name || r?.session || r?.id;
    if (typeof name !== 'string' || !name) continue;
    const t = Date.parse(r.started || r.at || r.ts || '');
    const prev = out.get(name);
    out.set(name, Number.isFinite(t) ? Math.max(t, prev || 0) : prev ?? null);
  }
  return out;
}

// Pure. Who a session answers to (owner 2026-11-30: "it should not go to me nor the manager but the agent that spawned the session"): its IMMEDIATE
// spawner while that one is a live agent session; a spawner that is gone hands over to the next live one up the chain; the manager for what the
// manager spawned (directly, or under spawners that are all gone); else the owner. -> { to: 'starter', starter } | { to: 'manager' } | { to: 'owner' }
// startedBy(name): sessions.json; instanceOf(name): the latest history instance; children: childrenOf(); managers: the manager sessions;
// live(name): a local agent session that is running now (default: none, which is the chain walk of before 2026-11-30).
export function routeOf(name, { startedBy = () => null, instanceOf = () => null, children = new Map(), managers = MANAGER_NAMES, live = () => false } = {}) {
  const seen = new Set();
  let cur = name;
  while (cur && !managers.includes(cur) && !seen.has(cur) && seen.size <= 8) {
    seen.add(cur);
    const inst = instanceOf(cur);
    const by = [startedBy(cur), inst?.parent, inst?.started_by].find((b) => b && !NO_ANSWER.has(b)) || '';
    if (by === MANAGER_ACTOR || managers.includes(by)) return { to: 'manager' };
    if (OWNER_STARTS.has(by)) return { to: 'owner' };
    if (by) { if (by !== name && !seen.has(by) && live(by)) return { to: 'starter', starter: by }; cur = by; continue; }
    if (!children.has(cur)) return { to: 'owner' };
    const t = children.get(cur);
    return t == null || !inst?.start || t >= inst.start - STALE_MS ? { to: 'manager' } : { to: 'owner' };
  }
  return { to: 'owner' };
}
// Pure. The manager answers it (a manager spawn with no live spawner in between).
export const isManagerStarted = (name, facts = {}) => !!name && !(facts.managers || MANAGER_NAMES).includes(name) && routeOf(name, facts).to === 'manager';

export const latestInstance = (instances, name) => { let best = null; for (const i of instances) if (i.name === name && (!best || i.start >= best.start)) best = i; return best; };

// The facts read from the state dir. history / startedBy: the server's own objects; without them (a CLI) the files are read.
export function createManagerOwned({ stateDir, history = null, startedBy = null, managers = null, live = () => false, log = console } = {}) {
  const hist = history || createSessionHistory({ file: join(stateDir, 'session-history.jsonl'), readOnly: true });
  const readJson = (f) => { try { return JSON.parse(readFileSync(join(stateDir, f), 'utf8')); } catch { return null; } };
  const metaOf = startedBy || ((n) => readJson('sessions.json')?.[n]?.startedBy || null);
  const managerList = managers || (() => { const l = readJson('manager.json')?.managerSessions; return Array.isArray(l) && l.length ? l : MANAGER_NAMES; });
  const childFile = join(stateDir, 'manager-children.jsonl');
  let cache = { sig: '', map: new Map() };
  function children() {
    try { const st = statSync(childFile), sig = `${st.mtimeMs}:${st.size}`; if (sig !== cache.sig) cache = { sig, map: childrenOf(readFileSync(childFile, 'utf8')) }; }
    catch (e) { if (e.code !== 'ENOENT') log.error?.('[manager-owned] children', e.message); cache = { sig: '', map: new Map() }; }
    return cache.map;
  }
  const facts = () => ({ startedBy: metaOf, instanceOf: (n) => latestInstance(hist.instances(), n), children: children(), managers: managerList(), live });
  const owned = (name) => {
    try { return isManagerStarted(name, facts()); }
    catch (e) { log.error?.('[manager-owned]', e.message); return false; }
  };
  // the live spawner a session answers to, or null (then the manager or the owner, as before)
  owned.starterOf = (name) => {
    try { const r = name && !managerList().includes(name) ? routeOf(name, facts()) : null; return r?.to === 'starter' ? r.starter : null; }
    catch (e) { log.error?.('[manager-owned] starter', e.message); return null; }
  };
  return owned;
}

// Who an owner ask belongs to (scripts/manager-ask.js, scripts/owner-ask.js). A session the manager started never files one (caller: its
// CBSESSION_PARENT); the manager files it, naming that session (--source, or --session). The ask then sits under `manager:<source>`: the
// source session's later turns never close it (resolveMovedOn) and it shows as the manager's question. -> { session, source } | { refuse }
// The requester closes (owner 2026-11-29): the manager is told it may close a session it started only when nobody else asked for it.
// requestedBy 'owner' = the owner explicitly asked for that session: the owner closes or archives it.
export const starterCloses = ({ owned, requestedBy = null }) => !!owned && requestedBy !== 'owner';

export function ownerAskRoute(owned, { session = '', source = '', caller = '' } = {}) {
  if (caller && owned(caller)) return { refuse: 'the manager started your session: you never ask the owner. End `STATUS: needs-manager: <the owner-only item>`; the manager files it (--source)' };
  const src = String(source || '').trim() || (owned(String(session).trim()) ? String(session).trim() : '');
  return src ? { session: `manager:${src}`, source: src } : { session: String(session || '').trim(), source: '' };
}

// What such a session is told (cbsession's prompt, and under any harness text that names needs-owner).
export const MANAGER_RULE = '**The manager started your session** (owner 2026-11-26): never ask the owner and never end `STATUS: needs-owner`, whatever another line here says. Every question, decision and suggestion list ends `STATUS: needs-manager: ...`, and the manager answers it. An item only the owner may decide (money, customers, publishing, credentials, deleting data, a physical action) also ends needs-manager and says so: the manager asks the owner from its own session. The hard floor does not change.';
const SHORT_RULE = '[mycodebox: the manager started your session: read every "needs-owner" above as needs-manager. Never ask the owner; the manager answers, and asks the owner itself for an owner-only item.]';
// Pure. A harness text for such a session: the status line it is told to write is needs-manager.
export function forManagerSession(text) {
  const t = String(text || '');
  if (!/needs-owner/.test(t) || t.includes(SHORT_RULE)) return t;
  return `${t.replace(/STATUS: needs-owner/g, 'STATUS: needs-manager')} ${SHORT_RULE}`;
}

// What a session spawned by another agent session is told (owner 2026-11-30: "3 states: needs-owner (me), needs-manager, or needs the parent of the session").
export const STATUS_STARTER = 'needs-starter';
// What a starter never answers for the session it started (owner floor, 2026-11-30): it raises it to the owner from its own session.
export const STARTER_FLOOR = 'A starter never answers a person-only confirm (user_ok) or a hard-floor item (money, customers, publishing, credentials, data deletion, a physical action) for the session it started: it raises it to the owner from its own session.';
export const starterRule = (starter) => `**${starter} started your session** (owner 2026-11-30): it answers you, not the owner and not the manager. Every question, decision and suggestion list ends \`STATUS: needs-starter: ...\`; ghosty types it into ${starter}'s pane, and ${starter} answers here (it raises to the owner or the manager what only they may decide). A needs-owner or needs-manager line reaches ${starter} too while it runs; when it is gone, or does not answer within 30 min, your stops go to whoever is next (its own starter, the manager, else the owner). ${STARTER_FLOOR} The hard floor does not change.`;
const starterShort = (starter) => `[mycodebox: ${starter} started your session: read every "needs-owner" above as needs-starter; ${starter} answers, and raises what only the owner may decide.]`;
// Pure. A harness text for such a session: the status line it is told to write is needs-starter.
export function forStarterSession(text, starter) {
  const t = String(text || ''), short = starterShort(starter);
  if (!/needs-owner/.test(t) || t.includes(short)) return t;
  return `${t.replace(/STATUS: needs-owner/g, 'STATUS: needs-starter')} ${short}`;
}
// Pure. What ghosty types into the starter's pane when a session it spawned stops on a question (or a suggestion list). Under 800 characters.
export function starterAskText(child, starter, text, { suggestions = 0 } = {}) {
  const how = suggestions ? `answer yes / no per item: POST /api/send/${child} {"keys":"yes 1, no 2","by":"${starter}"}` : `answer it: POST /api/send/${child} {"keys":"<your answer>","by":"${starter}"}`;
  const tail = ` [${how}. Never answer a person-only confirm (user_ok) or a hard-floor item (money, customers, publishing, credentials, data deletion, a physical action) for it: raise it to the owner from your own session (scripts/manager-ask.js --source ${child}, or your own needs-owner line). If you do not answer within 30 min it goes on without you.]`;
  const what = String(text || '').replace(/\s+/g, ' ').trim();
  return `[mycodebox: ${child} (you started it) needs you: ${what}`.slice(0, Math.max(80, 800 - tail.length)) + tail;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const starter = process.argv[2] || '';
  const stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  const owned = createManagerOwned({ stateDir });
  let managers = MANAGER_NAMES;
  try { const l = JSON.parse(readFileSync(join(stateDir, 'manager.json'), 'utf8')).managerSessions; if (Array.isArray(l) && l.length) managers = l; } catch { /* default */ }
  // the manager itself -> MANAGER_RULE; another agent session (it has a history instance or a sessions.json row; an owner shell has neither) -> starterRule
  const agentSession = (n) => { try { if (JSON.parse(readFileSync(join(stateDir, 'sessions.json'), 'utf8'))?.[n]) return true; } catch { /* none */ }
    return !!latestInstance(createSessionHistory({ file: join(stateDir, 'session-history.jsonl'), readOnly: true }).instances(), n); };
  if (starter === MANAGER_ACTOR || managers.includes(starter)) process.stdout.write(`${MANAGER_RULE}\n`);
  else if (starter && !NO_ANSWER.has(starter) && !OWNER_STARTS.has(starter) && agentSession(starter)) process.stdout.write(`${starterRule(starter)}\n`);
  else if (owned(starter)) process.stdout.write(`${MANAGER_RULE}\n`);
  else process.exitCode = 1;
}
