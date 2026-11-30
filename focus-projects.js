// Focus projects (owner 2026-11-29: "don't manage other projects, I don't want to see needs-you for them"). While it is on, a session
// of another project never reaches the owner's Needs you (cards, counts, chips, suggestions, voice queue, push / ntfy, owner asks) and
// never wakes the manager. It is a read-time filter only: nothing is deleted, answered, closed or killed, and everything comes back
// when it is switched off. Off by default. manager.json (read live):
//   "focusProjects": { "on": true, "projects": ["mycodebox", "virtualpytest*"], "assign": { "<session>": "<project>" } }
// A session's project, first hit wins: `assign` (set by hand) -> the project declared when it started (cbsession -P, POST /api/sessions
// `project`) -> what ghosty saw while it ran (git origin repo of its folder; for a Mac session the project its hook reports) -> the
// folder in its start record.
// No project known = it stays visible. The name of a session is never read as its project.
import { readFileSync, writeFileSync, renameSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { isOwnersTurn } from './public/ask-model.js';

export const FOCUS_OFF = Object.freeze({ on: false, projects: [], assign: {} });
// manager.json's object -> a safe config. On with an empty list is off: it would hide everything with a known project.
export function focusConfig(j) {
  const c = j && typeof j === 'object' ? j.focusProjects : null;
  const projects = Array.isArray(c?.projects) ? c.projects.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim().toLowerCase()) : [];
  const assign = c?.assign && typeof c.assign === 'object' && !Array.isArray(c.assign) ? c.assign : {};
  return { on: c?.on === true && projects.length > 0, projects, assign };
}
// "virtualpytest*" covers the satellite repos (virtualpytest-website, virtualpytest-internal); no other wildcard.
export const matchesProject = (project, patterns) => {
  const p = String(project || '').toLowerCase();
  return patterns.some((x) => (x.endsWith('*') ? p.startsWith(x.slice(0, -1)) : p === x));
};

// A project declared at start: a repo-like word.
export const validProject = (p) => typeof p === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(p);

// The dashboard switch: sets focusProjects.on and nothing else. The file is read at the moment of the write; one that cannot be
// parsed throws and stays as it is. false = it already was that way. On needs a project list: without one it would stay off.
export function switchFocus(file, on) {
  const j = JSON.parse(readFileSync(file, 'utf8'));
  if ((j?.focusProjects?.on === true) === on) return false;
  if (on && !focusConfig({ focusProjects: { ...j?.focusProjects, on: true } }).on) throw Object.assign(new Error('no projects listed in focusProjects'), { status: 409 });
  j.focusProjects.on = on;
  const tmp = `${file}.focus.tmp`;
  writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: statSync(file).mode & 0o777 });
  renameSync(tmp, file);
  return true;
}

// What focus keeps out of Needs you right now: stops that would be the owner's turn, parked suggestions, open questions.
// A session with a hidden question is not listed a second time as stopped (the strip shows those once too).
export function hiddenItems({ focus, status = {}, asks = [], suggestions = [] }) {
  const items = [];
  const add = (session, kind, text) => { if (focus.outOfFocus(session)) items.push({ session, project: focus.projectOf(String(session).replace(/^manager:(?=.)/, '')), kind, text: String(text || '') }); };
  for (const a of asks) add(a.session, 'question', a.question || a.what);
  for (const row of suggestions) for (const t of [row, ...(row.also || [])]) add(t.session, 'suggestion', t.text || row.text);
  const asked = new Set(items.filter((i) => i.kind === 'question').map((i) => i.session));
  for (const [name, st] of Object.entries(status)) if (!asked.has(name) && isOwnersTurn({ ...st, outOfFocus: false })) add(name, 'stopped', 'Waiting for you');
  return items.sort((a, b) => a.session.localeCompare(b.session) || a.kind.localeCompare(b.kind));
}

// Folders that name no project: a Mac session started in one of them reports the folder as its project.
const NOT_A_PROJECT = new Set(['unknown', 'home', 'desktop', 'downloads', 'documents', 'tmp', '~', '/', '.']);
export function reportedProject(project, cwd = '') {
  const p = String(project || '').trim();
  if (!p || NOT_A_PROJECT.has(p.toLowerCase())) return null;
  const home = /^\/(?:Users|home)\/([^/]+)\/?$/.exec(String(cwd || ''));
  return home && basename(home[1]).toLowerCase() === p.toLowerCase() ? null : p;
}

// Keys that name the check first and the session after it ("done-but-failed:<session>"); every other key is "<session>:<kind>".
const CHECK_FIRST = /^(?:(?:suggestions?|goal-check|done-check|worker-auto-close[d]?)(?:-[\w-]+)?|done-but-failed|time-box|proof-risk|reflection-relay|job:unseen|health:session-closed)$/;

// The session(s) a manager event is about. Unknown words are harmless: a name with no known project stays visible.
export function eventSessions(event) {
  if (typeof event?.session === 'string' && event.session) return [event.session];
  const parts = String(event?.key || '').split(':');
  const mac = parts.indexOf('mac');
  if (mac >= 0 && parts[mac + 1]) return [`mac:${parts[mac + 1]}`];
  if (parts.length < 2) return [];
  if (CHECK_FIRST.test(parts[0])) return [parts[1]];
  if (CHECK_FIRST.test(`${parts[0]}:${parts[1]}`) && parts[2]) return [parts[2]];
  return parts[0].split('+');   // "<a>+<b>:overlap"
}

// The session a feed item / alert is about: its own field, the ask its tag names, the ?s= of its link, else the alert key.
export function itemSession(item, { askSession = () => null } = {}) {
  if (typeof item?.session === 'string' && item.session) return item.session;
  const ask = /^ask-(Q\d+)$/.exec(String(item?.tag || ''));
  if (ask) return askSession(ask[1]) || null;
  const q = /[?&]s=([^&#]+)/.exec(String(item?.url || ''));
  if (q) { try { return decodeURIComponent(q[1]); } catch { return q[1]; } }
  return item?.key ? eventSessions({ key: item.key })[0] || null : null;
}

// config(): focusConfig of the live file. managers(): the manager's own sessions, never hidden.
// file: what ghosty saw per session, kept because suggestions and asks outlive their session (and Mac rows live in memory only).
// declaredFile: { name: { project, created } }, `created` = the tmux start time of the session it was declared for.
export function createFocus({ config = () => FOCUS_OFF, managers = () => [], file = null, declaredFile = null, askSession = () => null, log = console } = {}) {
  const load = (f) => { if (f) { try { return JSON.parse(readFileSync(f, 'utf8')) || {}; } catch (e) { if (e.code !== 'ENOENT') log.error?.('[focus] read', e.message); } } return {}; };
  const known = load(file);
  const declared = load(declaredFile);
  const saveDeclared = () => {   // written at once: nothing else can tell it again
    if (!declaredFile) return;
    try { writeFileSync(`${declaredFile}.tmp`, JSON.stringify(declared)); renameSync(`${declaredFile}.tmp`, declaredFile); } catch (e) { log.error?.('[focus] save declared', e.message); }
  };
  let dirty = false;
  function flush() {
    if (!dirty || !file) return;
    try { writeFileSync(`${file}.tmp`, JSON.stringify(known)); renameSync(`${file}.tmp`, file); dirty = false; } catch (e) { log.error?.('[focus] save', e.message); }
  }
  // What a live session shows now. null = it runs somewhere that names no project, which also forgets an earlier session of that name.
  function observe(name, project) {
    if (!name) return;
    const p = project || null;
    if ((known[name] ?? null) === p) return;
    if (p) known[name] = p; else delete known[name];
    dirty = true;
  }
  // A session starts under `name`: what an earlier one of that name declared or showed is gone; its own declaration, if any, counts.
  function declare(name, project, created = null) {
    if (!name) return;
    if (Object.hasOwn(known, name)) { delete known[name]; dirty = true; flush(); }
    if (!project && !Object.hasOwn(declared, name)) return;
    if (project) declared[name] = { project, created }; else delete declared[name];
    saveDeclared();
  }
  // What was declared for the session of this name (not `assign`, not what was seen): parking keeps it with the conversation.
  const declaredOf = (name) => (Object.hasOwn(declared, name) ? declared[name].project : null);
  // A live tmux session: one that started after the declared one (a name reused without telling ghosty) takes nothing over. An older
  // start time is a listing taken before the declared session existed.
  function seen(name, created) {
    const d = Object.hasOwn(declared, name) ? declared[name] : null;
    if (!d || !created) return;
    if (!d.created) d.created = created;
    else if (created > d.created) delete declared[name];
    else return;
    saveDeclared();
  }
  const projectOf = (name, cfg = config()) => {
    if (Object.hasOwn(cfg.assign, name)) return String(cfg.assign[name]);
    if (Object.hasOwn(declared, name)) return declared[name].project;
    return Object.hasOwn(known, name) ? known[name] : null;
  };
  function outOfFocus(session) {
    const cfg = config();
    if (!cfg.on || !session) return false;
    const name = String(session).replace(/^manager:(?=.)/, '');   // an ask the manager files about a session is that session's
    if (managers().includes(name)) return false;
    const project = projectOf(name, cfg);
    return !!project && !matchesProject(project, cfg.projects);
  }
  const visible = (session) => !outOfFocus(session);
  // a bug another project's session filed against an in-focus repo is in focus, and so is the lane result of a request for one:
  // the repo says whose work it is, not the folder the session started in
  const hidesEvent = (event) => {
    const cfg = config();
    if (!cfg.on || [event?.bug?.repo, event?.resultRepo].some((r) => r && matchesProject(r, cfg.projects))) return false;
    const s = eventSessions(event);
    return s.length > 0 && s.every(outOfFocus);
  };
  const hidesItem = (item) => config().on && outOfFocus(itemSession(item, { askSession }));
  return { observe, declare, declaredOf, seen, flush, projectOf, knows: (n) => [known, declared, config().assign].some((m) => Object.hasOwn(m, n)), outOfFocus, visible, hidesEvent, hidesItem, on: () => config().on };
}

// Sessions that are gone before ghosty ever saw them here (they closed before this ran, or a Mac row lost at a restart):
// the folder of the start record -> its repo, else the project of the Mac session's last stop record. Each name is looked up once,
// and every caller waits for it: a list read while the lookup runs must not judge a session before its project is known.
export function createFocusBackfill({ focus, cwdOf, repoOf, macProjects, log = console }) {
  const lookups = new Map();   // name -> the batch that looks it up
  async function look(todo) {
    try {
      const mac = todo.some((n) => n.startsWith('mac:')) ? await macProjects(new Set(todo.filter((n) => n.startsWith('mac:')))) : new Map();
      for (const name of todo) {
        const cwd = name.startsWith('mac:') ? null : cwdOf(name);
        const project = name.startsWith('mac:') ? mac.get(name) : cwd ? await repoOf(cwd) : null;
        if (project && !focus.knows(name)) focus.observe(name, project);
      }
    } catch (e) { log.error?.('[focus] backfill', e.message); }
    focus.flush();
  }
  return async function backfill(names) {
    const asked = [...new Set(names.map((n) => String(n || '').replace(/^manager:(?=.)/, '')))].filter(Boolean);
    const todo = asked.filter((n) => !lookups.has(n) && !focus.knows(n));
    if (todo.length) { const batch = look(todo); for (const n of todo) lookups.set(n, batch); }
    await Promise.all(asked.map((n) => lookups.get(n)));
  };
}
