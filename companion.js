// Companion mode (owner 2026-12-31): the light screen + audio view of the dashboard. This module is the server side: the three lists
// (Needs you, Running, Done), what was Cleared or kept for Later, the Brainstorm bot and "new task". Pure functions first (unit
// tested), then createCompanion(deps). Answers never go through here: they use /api/voice/answer and /api/send, with their guards.
//   GET  /api/companion                     -> { need, later, run, done, projects, favProjects, topProjects }
//   POST /api/companion/clear { id }        -> { ok }
//   POST /api/companion/later { id }        -> { ok }     (unlater { id }: back to Needs you)
//   POST /api/companion/brainstorm { turns: [{ who: 'you'|'bot', text }] }       -> { say }
//   POST /api/companion/brainstorm/end { turns }                                 -> { ok, note: [lines] }
//   POST /api/companion/task { project, text }                                   -> { ok, name }
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { plainSpeech, trimTo } from './voice.js';
import { summaryOf } from './public/reader-summary.js';
import { lastStatus, headlineOf } from './public/status-line.js';

export const DONE_TTL_MS = 24 * 3600 * 1000;   // a finished result stays in Done this long unless it is cleared
export const MARK_TTL_MS = 7 * 24 * 3600 * 1000;
const SAY_MAX = 140, MORE_MAX = 260;
const WAIT_CASES = new Set(['background_wait', 'own_job_wait', 'needs_manager']);

export const spokenName = (session) => String(session || '').replace(/[-_]+/g, ' ').trim();
const clean = (t, max) => trimTo(plainSpeech(String(t ?? '').replace(/\bSTATUS\s*:.*$/is, ' ')), max);

// The sentences of a finished turn: its Summary lines, else the STATUS headline, else its first line of prose.
export function resultLines(text) {
  const sum = summaryOf(text)?.lines || [];
  if (sum.length) return sum.map((l) => plainSpeech(l)).filter(Boolean);
  const st = lastStatus(text);
  const head = st ? plainSpeech(String(headlineOf(st.text) || '').replace(/^STATUS\s*:\s*/i, '').replace(/^[a-z-]+\s*(?::|·|—|-)\s*/i, '')) : '';
  if (head) return [head];
  const first = String(text || '').split('\n').map((l) => l.trim()).find((l) => l && !/^[|#>`]|^STATUS\s*:/i.test(l));
  return first ? [plainSpeech(first)] : [];
}

// A published page in the text (/p/<slug>/) needs eyes: the card offers Open and Later. -> the path on this dashboard, or null.
export const lookLink = (text) => /(?<![\w.])\/p\/[a-z0-9][a-z0-9_-]*\/?/i.exec(String(text || ''))?.[0] || null;

const statusKind = (st) => String(st?.lastTurn?.status || st?.stall?.status || '').toLowerCase();

// One "needs you" card from a voice queue item (voice.js) and the session's status row.
export function needCard(item, st = null, text = '') {
  const lines = resultLines(text);
  let say = clean(item.question, SAY_MAX);
  const info = st?.lastTurn?.info;
  if (item.kind === 'stop' && statusKind(st) === 'needs-owner' && info && String(info).length > say.length / 2 && /^\W*[-*]|\bSTATUS\s*:/.test(st?.stall?.question || '')) say = clean(info, SAY_MAX);
  if (!say) say = clean(lines[0] || 'Waiting for you', SAY_MAX);
  const rec = (item.options || []).find((o) => o.recommended);
  const context = lines.find((l) => l && !say.startsWith(l.slice(0, 40))) || '';
  const hint = rec ? `Advice: ${trimTo(rec.label, 80)}.` : trimTo(context, MORE_MAX);
  return {
    id: item.id, session: item.session, name: spokenName(item.session), kind: item.kind, at: item.at || 0, say, hint,
    options: (item.options || []).map((o) => ({ n: o.n, label: o.label, recommended: !!o.recommended })),
    link: lookLink(`${text}\n${st?.stall?.excerpt || ''}`),
    ...(item.draft ? { draft: true } : {}),
    // a prompt or menu on the terminal takes a choice, never free text
    ...(st?.state === 'waiting' ? { menu: true } : {}),
  };
}

const skipSession = (st, name, managers) => !st || managers.has(name) || st.managerSession || st.hidden || st.standby || st.bot;

export function isRunning(st) {
  if (st.state === 'working') return true;
  const s = st.stall;
  if (!s) return false;
  if (WAIT_CASES.has(s.case) && st.state !== 'waiting' && statusKind(st) !== 'failed') return true;
  if (s.case === 'needs_starter' && st.starter) return true;
  return ['running', 'waiting'].includes(statusKind(st)) && st.state !== 'waiting';
}

export function runRow(name, st, goal = '', now = Date.now()) {
  const waiting = st.state !== 'working';
  const mins = st.workingSinceMs ? Math.max(0, Math.round((now - st.workingSinceMs) / 60000)) : null;
  const say = clean(goal, SAY_MAX) || (waiting ? clean(st.stall?.question, SAY_MAX) : '') || (waiting ? 'Waiting' : 'Working');
  const state = waiting ? 'Waiting on another job' : mins == null ? 'Working' : mins < 1 ? 'Just started' : `${mins} min in`;
  return { id: `run:${name}`, session: name, name: spokenName(name), say, more: `${state}.` };
}

export function doneRecord(name, st, text) {
  const at = st.doneAt || st.lastActivity || 0;
  const lines = resultLines(text);
  const failed = ['failed', 'blocked'].includes(statusKind(st));
  const say = trimTo(`${failed ? 'Failed: ' : ''}${lines[0] || clean(st.stall?.question, SAY_MAX) || 'Finished'}`, SAY_MAX);
  return { id: `done:${name}:${at}`, session: name, name: spokenName(name), at, say, more: trimTo(lines.slice(1, 4).join(' '), MORE_MAX), ...(failed ? { failed: true } : {}) };
}

// A session with a finished turn that is neither running nor waiting for the owner.
export const isDone = (st) => !!st.doneAt && st.state !== 'working' && st.state !== 'waiting' && !isRunning(st);

export function createCompanion(deps) {
  const now = deps.now || Date.now;
  const file = deps.file;
  let mem = null;
  const load = () => {
    if (mem) return mem;
    let j = {};
    try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { j = {}; }
    mem = { cleared: j.cleared || {}, later: j.later || {}, done: j.done || {} };
    return mem;
  };
  const save = () => {
    const s = load(), t = now();
    for (const k of ['cleared', 'later']) for (const [id, at] of Object.entries(s[k])) if (t - at > MARK_TTL_MS) delete s[k][id];
    for (const [id, r] of Object.entries(s.done)) if (t - r.at > DONE_TTL_MS) delete s.done[id];
    try { writeFileSync(`${file}.tmp`, JSON.stringify(s), { mode: 0o600 }); renameSync(`${file}.tmp`, file); } catch (e) { console.error('[companion] save', e.message); }
  };
  const texts = new Map();   // session -> { key, text }: one read of a session's last reply per finished turn
  async function textOf(name, st) {
    const key = `${st?.doneAt || ''}:${st?.stall?.id || ''}:${st?.replyHash || ''}`;
    const hit = texts.get(name);
    if (hit && hit.key === key) return hit.text;
    let text = '';
    try { text = await deps.replyText(name, st) || ''; } catch (e) { console.error('[companion] reply text', name, e.message); }
    texts.set(name, { key, text });
    return text;
  }

  // Remember finished results, so one stays in Done after its session is closed. Called on a timer and on every read.
  async function observe(status) {
    const s = load(), managers = new Set(deps.managerSessions?.() || []);
    let changed = false;
    for (const [name, st] of Object.entries(status || {})) {
      if (skipSession(st, name, managers) || !isDone(st)) continue;
      const id = `done:${name}:${st.doneAt || st.lastActivity || 0}`;
      if (s.done[id] || s.cleared[id] || now() - (st.doneAt || 0) > DONE_TTL_MS) continue;
      s.done[id] = doneRecord(name, st, await textOf(name, st));
      changed = true;
    }
    if (changed) save();
  }

  async function view() {
    const status = await deps.status() || {};
    await observe(status);
    const s = load(), managers = new Set(deps.managerSessions?.() || []);
    const items = await deps.queue();
    const cards = [];
    for (const item of items) cards.push(needCard(item, status[item.session], item.kind === 'stop' ? await textOf(item.session, status[item.session]) : ''));
    const need = cards.filter((c) => !s.later[c.id]), later = cards.filter((c) => s.later[c.id]);
    const asking = new Set(cards.filter((c) => c.kind === 'stop').map((c) => c.session));
    const run = [];
    for (const [name, st] of Object.entries(status)) {
      if (skipSession(st, name, managers) || asking.has(name) || !isRunning(st)) continue;
      run.push(runRow(name, st, deps.goalOf?.(name) || '', now()));
    }
    const done = Object.values(s.done)
      .filter((r) => !s.cleared[r.id] && now() - r.at <= DONE_TTL_MS)
      // a live session shows only its latest result, and none while it works again or asks something
      .filter((r) => { const st = status[r.session]; return r.note || !st || (!asking.has(r.session) && isDone(st) && r.id === `done:${r.session}:${st.doneAt || st.lastActivity || 0}`); })
      .sort((a, b) => b.at - a.at)
      .map((r) => ({ ...r, ...(!r.note && !status[r.session] ? { closed: true } : {}) }));
    const states = Object.fromEntries(Object.entries(status).map(([name, st]) => [name, st.state]));
    return { need, later, run, done, states, ...(await deps.projects?.() || { projects: [], favProjects: 0, topProjects: 0 }) };
  }

  function mark(kind, id) {
    load()[kind][String(id)] = now();
    save();
  }

  const turnsText = (turns) => (Array.isArray(turns) ? turns : []).slice(-40)
    .map((t) => `${t?.who === 'bot' ? 'You (the bot)' : 'Owner'}: ${String(t?.text || '').slice(0, 1500)}`).join('\n');

  async function brainstorm(turns) {
    const r = await deps.ask(`${turnsText(turns)}\n\nYour next line:`, { system: BRAINSTORM_SYSTEM });
    if (!r.ok) throw Object.assign(new Error(`the bot did not answer: ${r.error}`), { status: 502 });
    return trimTo(plainSpeech(r.text), 500);
  }

  async function endBrainstorm(turns) {
    if (!(turns || []).some((t) => t?.who === 'you' && String(t.text || '').trim())) return [];
    const r = await deps.ask(turnsText(turns), { system: NOTE_SYSTEM });
    // the owner's words are kept even when the note cannot be written
    const lines = r.ok ? r.text.split('\n').map((l) => plainSpeech(l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, ''))).filter(Boolean).slice(0, 8)
      : turns.filter((t) => t.who === 'you').map((t) => trimTo(t.text, 200)).slice(-8);
    if (!lines.length || /^none\.?$/i.test(lines[0])) return [];
    const at = now(), id = `note:${at}`;
    load().done[id] = { id, note: true, session: 'brainstorm', name: 'Brainstorm', at, say: `${lines.length} ${lines.length === 1 ? 'idea' : 'ideas'} kept as a note`, more: lines.join(' ') };
    save();
    return lines;
  }

  // Handled here: everything under /api/companion. -> { status, body } | null
  async function route({ method, path, readBody, owner = false, screen = false }) {
    const ok = (body) => ({ status: 200, body: { ok: true, ...body } });
    const bad = (status, error) => ({ status, body: { ok: false, error } });
    try {
      if (method === 'GET' && path === '/api/companion') return ok(await view());
      if (method !== 'POST') return null;
      if (!owner && !screen) return bad(403, 'Companion mode is used from the dashboard only');
      const body = await readBody() || {};
      if (path === '/api/companion/clear' || path === '/api/companion/later') {
        if (!body.id) return bad(400, 'id required');
        mark(path.endsWith('clear') ? 'cleared' : 'later', body.id);
        return ok({});
      }
      if (path === '/api/companion/unlater') { delete load().later[String(body.id)]; save(); return ok({}); }
      if (path === '/api/companion/brainstorm') return ok({ say: await brainstorm(body.turns) });
      if (path === '/api/companion/brainstorm/end') return ok({ note: await endBrainstorm(body.turns) });
      if (path === '/api/companion/task') {
        const text = String(body.text || '').trim();
        if (!text || !body.project) return bad(400, 'project and text required');
        // as POST /api/sessions: the owner's rights only from an approved screen
        return ok({ name: await deps.startTask(String(body.project), text, { owner }) });
      }
      return null;
    } catch (e) { return bad(e.status || 500, e.message); }
  }

  return { view, observe, route };
}

const BRAINSTORM_SYSTEM = `You brainstorm aloud with the owner of a software fleet who is walking or driving. Everything you write is read out by a voice.
Answer with one to three short plain sentences: react to what was said, add one idea or one doubt, and end with one question.
No lists, no markdown, no links, no talk about how to answer or stop. With no conversation yet, ask what is on their mind.`;
const NOTE_SYSTEM = `From this brainstorm, write the ideas and decisions worth keeping, one per line, plain short sentences, at most 8 lines, no heading.
If there is nothing worth keeping, write: none`;

// The New task picker: favorite projects first, then by last session started there, then the rest by name.
// roots = Map(name -> checkout); favDirs = the starred paths of the New session picker; sessions = session history.
export function orderProjects({ roots, favDirs = [], sessions = [], top = 10, recent = 5 }) {
  const names = [...roots.keys()].sort();
  // the checkout a folder belongs to: itself, inside it, or a "<checkout>-branch" worktree beside it (longest wins)
  const projectOf = (cwd) => names.filter((n) => { const r = roots.get(n); return cwd === r || cwd?.startsWith(`${r}/`) || cwd?.startsWith(`${r}-`); })
    .sort((a, b) => roots.get(b).length - roots.get(a).length)[0];
  const favs = [...new Set(favDirs.map((d) => names.find((n) => roots.get(n) === d)).filter(Boolean))];
  const used = [...new Set([...sessions].sort((a, b) => b.start - a.start).map((s) => projectOf(s.cwd)).filter(Boolean))].filter((n) => !favs.includes(n));
  const projects = [...new Set([...favs, ...used, ...names])];
  const lead = favs.length + Math.min(recent, used.length);
  return { projects, favProjects: favs.length, topProjects: Math.min(top, lead || top) };
}

// A session name from the task's first words, not taken yet.
export function taskName(text, taken = new Set()) {
  const base = String(text || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
    .filter((w) => w && !['the', 'a', 'an', 'to', 'please', 'can', 'you', 'and', 'of', 'in', 'on'].includes(w)).slice(0, 4).join('-').slice(0, 34) || 'task';
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  return name;
}
