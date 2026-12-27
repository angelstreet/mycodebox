// Session cap + parking (TASK-58 C8). A parked session = its conversation id (Claude) or its cwd (MiniMax) recorded in
// parked-sessions.json, the agent exited cleanly and the tmux session removed (RAM freed); the worktree is untouched.
// Resume recreates the tmux session in the same folder and runs `claude --resume <id>` (Claude) or `mcode -c` (MiniMax).
//
// Facts come from Claude itself: ~/.claude/sessions/<pid>.json ({sessionId, cwd, name, status: idle|busy|shell, statusUpdatedAt}).
// The tmux name in that file goes stale when a session is renamed, so a pane is matched to its agent through the process tree.
// Pure helpers are exported for tests; createParking() takes its IO (tmux, ps, files, leases) as injected functions.
//
// MiniMax uses `mcode` (AGENT_CMDS.minimax in server.js: `PATH=$HOME/.local/node-v24.21.0-linux-x64/bin:$PATH mcode`).
// There's no per-pane session file for MiniMax, so parking records only the cwd / agent / args / priority; resume reuses
// `mcode -c` to continue the most recent session in that cwd.
//
// Codex (`codex`) has no per-pane file either: the pane is found through the process tree (codexPidsUnder) and the
// conversation through its rollout file under ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl — among those whose session meta
// (first line) records the pane's cwd, the one whose text is on the pane (codex-log.js; `logOf` is injected). It quits on
// `/quit` and resumes with `codex resume <sessionId>`.

import { readdir, readFile, writeFile, rename, mkdir, open, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isPriority } from './public/prio.js';
import { BARE_FLAGS } from './bare-mode.js';

export const SESSION_CAP = 10;
const DIR_TTL_MS = 5000;

// MiniMax / mcode: pids under `root` (breadth first, depth <= 8) whose args look like minimax-code / mcode.
// table = { children: Map<ppid, pid[]>, args: Map<pid, string> } from server.js's processTable().
export function minimaxPidsUnder(root, table) {
  const out = [];
  const seen = new Set();
  let level = [root];
  for (let d = 0; level.length && d < 8; d++) {
    const next = [];
    for (const p of level) {
      if (seen.has(p)) continue;
      seen.add(p);
      const a = table.args.get(p) || '';
      if (/(?:^|\/)(?:minimax-code|mcode)(?:\s|$)/.test(a)) out.push(p);
      next.push(...(table.children.get(p) || []));
    }
    level = next;
  }
  return out;
}

// The MiniMax of a pane: the first minimax-code / mcode pid in its tree. cwd comes from the pane (no session file like Claude).
export function minimaxOfPane(panePid, table, cwd) {
  for (const pid of minimaxPidsUnder(panePid, table)) {
    return { pid, cwd: cwd || null, args: table.args.get(pid) || '' };
  }
  return null;
}

// OpenCode (`opencode`): pids under `root` whose args look like the opencode CLI.
export function opencodePidsUnder(root, table) {
  const out = [], seen = new Set();
  let level = [root];
  for (let d = 0; level.length && d < 8; d++) {
    const next = [];
    for (const p of level) {
      if (seen.has(p)) continue;
      seen.add(p);
      if (/(?:^|\/)opencode(?:\s|$)/.test(table.args.get(p) || '')) out.push(p);
      next.push(...(table.children.get(p) || []));
    }
    level = next;
  }
  return out;
}

// The OpenCode of a pane: the first opencode pid in its tree, its folder from the pane, its conversation id from OpenCode's own database
// (opencode-log.js findOpencodeSession; `idOf(cwd, {pid, args})` is injected). sessionId null = none found (park then refuses, like Codex without a rollout).
export async function opencodeOfPane(panePid, table, cwd, idOf) {
  const pid = opencodePidsUnder(panePid, table)[0];
  if (!pid) return null;
  return { pid, cwd: cwd || null, args: table.args.get(pid) || '', sessionId: (cwd && idOf ? await idOf(cwd, { pid, args: table.args.get(pid) || '' }).catch(() => null) : null) || null };
}

// Claude's own session files, cached a few seconds: Map<pid, {pid, sessionId, cwd, name, status, statusUpdatedAt, ...}>.
export function createClaudeIndex({ dir, now = Date.now, ttlMs = DIR_TTL_MS }) {
  let cache = { at: 0, map: new Map() };
  async function get(force = false) {
    if (!force && now() - cache.at < ttlMs) return cache.map;
    const map = new Map();
    try {
      for (const f of await readdir(dir)) {
        if (!/^\d+\.json$/.test(f)) continue;
        try {
          const j = JSON.parse(await readFile(join(dir, f), 'utf8'));
          if (j && typeof j.sessionId === 'string' && Number.isInteger(j.pid)) map.set(j.pid, j);
        } catch { /* half-written or gone */ }
      }
    } catch { /* no dir: nothing known */ }
    cache = { at: now(), map };
    return map;
  }
  return { get };
}

// Pids under `root` (breadth first, depth <= 8) whose args look like claude; table = { children: Map, args: Map }.
export function claudePidsUnder(root, table) {
  const out = [];
  const seen = new Set();
  let level = [root];
  for (let d = 0; level.length && d < 8; d++) {
    const next = [];
    for (const p of level) {
      if (seen.has(p)) continue;
      seen.add(p);
      const a = table.args.get(p) || '';
      if (/(?:^|\/)claude(?:\s|$)/.test(a)) out.push(p);
      next.push(...(table.children.get(p) || []));
    }
    level = next;
  }
  return out;
}

// The Claude of a pane: the first claude-looking pid in its tree that has a Claude session file (skips `bash -c "claude ..."` wrappers).
export function claudeOfPane(panePid, table, index) {
  for (const pid of claudePidsUnder(panePid, table)) {
    const info = index.get(pid);
    if (info) return { pid, info, args: table.args.get(pid) || '' };
  }
  return null;
}

// A pane can hold only `claude attach <job>`: a client of a background session run by the Claude daemon (`claude bg-spare`), outside the
// pane's process tree, so claudeOfPane finds no session file there. The daemon's own session record names the job (jobId, the
// conversation id's first characters). Its pid is that session's own process: park stops it with `claude stop <job>`, never a signal.
export function claudeAttachedOfPane(panePid, table, index) {
  for (const pid of claudePidsUnder(panePid, table)) {
    const job = (table.args.get(pid) || '').match(/(?:^|\/)claude\s+attach\s+([0-9a-f][0-9a-f-]{5,})(?:\s|$)/i)?.[1]?.toLowerCase();
    if (!job) continue;
    for (const info of index.values()) {
      if (info && (info.jobId === job || (typeof info.sessionId === 'string' && info.sessionId.startsWith(job)))) return { pid: info.pid, info, args: table.args.get(info.pid) || '', attachJob: job };
    }
  }
  return null;
}

// Pids under `root` (breadth first, depth <= 8) whose args look like the codex CLI.
export function codexPidsUnder(root, table) {
  const out = [];
  const seen = new Set();
  let level = [root];
  for (let d = 0; level.length && d < 8; d++) {
    const next = [];
    for (const p of level) {
      if (seen.has(p)) continue;
      seen.add(p);
      const a = table.args.get(p) || '';
      if (/(?:^|\/)codex(?:\s|$)/.test(a)) out.push(p);
      next.push(...(table.children.get(p) || []));
    }
    level = next;
  }
  return out;
}

// First line of a file, read with a bounded buffer: a rollout is megabytes, its session meta is on line 1.
async function firstLine(path, maxBytes = 65536) {
  let h;
  try { h = await open(path, 'r'); } catch { return ''; }
  try {
    const b = Buffer.alloc(maxBytes);
    const { bytesRead } = await h.read(b, 0, maxBytes, 0);
    const nl = b.subarray(0, bytesRead).indexOf(0x0a);
    return b.subarray(0, nl < 0 ? bytesRead : nl).toString('utf8').trim();
  } catch { return ''; } finally { await h.close().catch(() => {}); }
}

// Session meta of one rollout file's first line: { sessionId, cwd } or null.
export function codexMetaOf(line) {
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  const p = j?.payload || j;                       // {type:'session_meta', payload:{...}}; tolerate a flat record
  const id = p?.id ?? p?.session_id ?? p?.sessionId;
  if (typeof id !== 'string' || !id) return null;
  return { sessionId: id, cwd: typeof p?.cwd === 'string' ? p.cwd : null };
}

// Newest file under <sessionsDir>/YYYY/MM/DD (depth <= 4), newest first by mtime.
async function rolloutFilesNewestFirst(dir, depth = 0) {
  if (depth > 4) return [];
  let names;
  try { names = await readdir(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const p = join(dir, n);
    if (CODEX_ROLLOUT_RE.test(n)) { try { out.push({ p, at: (await stat(p)).mtimeMs }); } catch { /* gone */ } }
    // The date folders are numeric segments (2026 / 10 / 20, or one dashed 2026-10-20); anything else is not a session day.
    else if (/^(?:\d{4}|\d{2}|\d{4}-\d{2}-\d{2})$/.test(n)) out.push(...await rolloutFilesNewestFirst(p, depth + 1));
  }
  return out.sort((a, b) => b.at - a.at);
}

// The newest logs that ran in `cwd` (codex-log.js picks the pane's own among them).
export async function codexRolloutsOf(sessionsDir, cwd, maxFiles = 40) {
  const want = cwd ? stripDeleted(cwd) : null;
  const out = [];
  for (const f of (await rolloutFilesNewestFirst(sessionsDir)).slice(0, maxFiles)) {
    const meta = codexMetaOf(await firstLine(f.p));
    if (meta?.cwd && stripDeleted(meta.cwd) === want) out.push(f.p);
  }
  return out;
}

// The Codex of a pane: the first codex pid in its tree plus its conversation. `logOf({ pid, cwd })` names the rollout proven to be this
// pane's (codex-log.js createCodexLogFinder); the folder alone is never enough, two sessions can share it.
// sessionId null = no rollout proven for this codex process (park then refuses, like a Claude without an id).
export async function codexOfPane(panePid, table, cwd, logOf) {
  const pid = codexPidsUnder(panePid, table)[0];
  if (!pid) return null;
  const file = await logOf({ pid, cwd: cwd || null }).catch(() => null);
  const meta = file ? codexMetaOf(await firstLine(file)) : null;
  return { pid, cwd: meta?.cwd || cwd || null, args: table.args.get(pid) || '', sessionId: meta?.sessionId || null, file: meta ? file : null };
}

// mcode keeps its own helper as a child of every MiniMax session: `node --input-type=module --eval` with an inline
// `import { spawn } from "node:child_process"`. Counted as work, it made every MiniMax park fail (2026-10-15).
const MCODE_HELPER_RE = /--input-type=module --eval\s+import \{ spawn \} from "node:child_process"/;
// A pane whose cwd no longer exists (deleted worktree) keeps that marker in the path.
const stripDeleted = (p) => String(p || '').replace(/ \(deleted\)$/, '');

// Codex (the `codex` CLI) keeps one rollout file per session under ~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl,
// like Claude's per-pane session file but with no pid in it: the pane is matched through the process tree, the conversation
// through its recorded cwd. Only the first line is read (the session meta: {type:'session_meta', payload:{id, cwd, ...}}).
export const CODEX_ROLLOUT_RE = /^rollout-[^/\\]*\.jsonl$/;

// Codex resume takes the session id as a plain positional argument after its own launch flags. A tampered stored id is
// refused here (400) rather than run, the same guard as resumeCommand's.
export function codexResumeCommand({ base, sessionId }) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(sessionId)) {
    throw Object.assign(new Error('invalid resume session id'), { status: 400 });
  }
  return `${base} resume ${sessionId}`;
}
// Codex 0.172 keeps its own app-server daemon below the TUI for as long as the session lives: a Codex park was always refused as
// "running child process" (2026-11-28). Only the daemon's two command lines; any other `codex` child is still work.
const CODEX_HELPER_RE = /^\S*codex app-server (?:daemon pid-update-loop$|--listen .*--managed-daemon(?:\s|$))/;
// Child processes of the agent pid that are not MCP servers or the agent's own helper: a running background command / job.
export function busyChildren(pid, table) {
  return (table.children.get(pid) || []).map((c) => ({ pid: c, args: table.args.get(c) || '' }))
    .filter((c) => !/mcp/i.test(c.args) && !MCODE_HELPER_RE.test(c.args.replace(/\\012|\n/g, ' ')) && !CODEX_HELPER_RE.test(c.args));
}
// Owner-forced park (owner 2026-11-22): the processes to stop are the running work under the agent pid: its busy children and
// everything below them, found by walking the pid tree (never a name pattern). MCP servers and the agent's helpers stay (they
// die with the agent). Returns [{pid, args}], parents before children.
export function ownChildTree(pid, table) {
  const out = [], seen = new Set([pid]);
  const walk = (p) => { for (const c of table.children.get(p) || []) { if (seen.has(c)) continue; seen.add(c); out.push({ pid: c, args: table.args.get(c) || '' }); walk(c); } };
  for (const c of busyChildren(pid, table)) { if (seen.has(c.pid)) continue; seen.add(c.pid); out.push(c); walk(c.pid); }
  return out;
}
// True when `pid` is still a descendant of `root` in `table` (re-checked right before SIGKILL: a pid may have been reused).
export function isDescendant(root, pid, table) {
  const par = new Map();
  for (const [pp, cs] of table.children) for (const c of cs) par.set(c, pp);
  for (let p = pid, n = 0; p && n < 64; p = par.get(p), n++) { if (p === root) return p !== pid; }
  return false;
}

// Newest activity of a Claude session in ms: Claude's own idle/busy stamp, or the reporter's last turn / prompt, whichever is later.
export function lastActivityOf({ info, reporterAt }) {
  const a = Number(info?.statusUpdatedAt) || 0;
  const b = Number(reporterAt) || 0;
  if (!a && !b) return null;
  return b > a ? { at: b, source: 'reporter' } : { at: a, source: 'claude' };
}

// A watcher: Claude's own Monitor / background `until ...; do sleep` poll loop (a bash -c from its shell-snapshots). It waits for
// something and does no work, and a finished session leaves it behind for hours (2026-10-20: it kept Claude at status "shell").
export const isWatcher = (args) => {
  const a = String(args || '').replace(/\\012|\n/g, ' ');
  return /shell-snapshots\/snapshot-/.test(a) && /\b(?:until|while)\b[^;]*;\s*do\b/.test(a);
};

// Remote Control (claude.ai / app) ends with a system line in the transcript when the session was archived or ended there.
// Claude also clears bridgeSessionId in its session file. A later "/remote-control is active" line means it was reconnected.
const RC_GONE = /"subtype":"informational","content":"Remote Control disconnected [^"]*ended or archived[^"]*\(code 4090\)/;
const RC_ACTIVE = /"subtype":"bridge_status","content":"\/remote-control is active/;
export function rcArchivedInTail(text) {
  const s = String(text || '');
  const gone = s.search(RC_GONE);
  if (gone < 0) return false;
  let last = -1;
  for (const m of s.matchAll(new RegExp(RC_ACTIVE, 'g'))) last = m.index;
  return last < gone;
}
// Claude's project folder name: the cwd with every non-alphanumeric turned into "-".
export const transcriptFile = (projectsDir, cwd, sessionId) => join(projectsDir, String(cwd || '').replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// A local CLI menu (/model, /config) reads as "waiting" and blocked a seat move (owner 2026-12-06). It asks the agent nothing:
// close it with Escape and look again. A question or a permission prompt has another waitingFor and is left alone.
export async function closeLocalDialog(facts, { escape, reread, waitMs = 1500, tries = 4 }) {
  const info = facts.claude?.info;
  if (info?.status !== 'waiting' || info.waitingFor !== 'dialog open' || facts.reporterWaiting) return facts;
  await escape();
  let next = facts;
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, waitMs));
    next = await reread();
    if (next.claude?.info.status === 'idle') return { ...next, state: ['waiting', 'working'].includes(next.state) ? 'idle' : next.state };   // the board lags: Claude's own idle wins
  }
  return next;
}

// Same launch as the session had: ghosty's claude command (AGENT_CMDS.claude, which carries the bypass flag by default; recorded args never add one) + the model the old process had + --resume.
// Remote Control always comes back under the session name (owner, 2026-10-15: every session has it), unless the base command already sets it.
export function resumeCommand({ base, args, name, sessionId, model: modelOverride, effort }) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(sessionId)) {
    throw Object.assign(new Error('invalid resume session id'), { status: 400 });
  }
  if (effort !== undefined && effort !== null && !['low', 'medium', 'high', 'max'].includes(effort)) {
    throw Object.assign(new Error('invalid effort level'), { status: 400, reason: 'unsupported-effort' });
  }
  const parts = [base];
  const model = /--model[= ]([A-Za-z0-9._\[\]-]+)/.exec(args || '');
  const useModel = modelOverride || (model && model[1]);
  if (useModel && !/--model\b/.test(base)) parts.push('--model', useModel);
  if (effort && !/--effort\b/.test(base)) parts.push('--effort', effort);
  if (name && !/--remote-control\b/.test(base)) parts.push('--remote-control', shq(name), '-n', shq(name));
  parts.push('--resume', sessionId);
  return parts.join(' ');
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Leases (vpt-lease list) that belong to this session: agent / purpose / resource mentions its tmux name or its Claude name.
export function leasesOfSession(leases, names) {
  const keys = names.map(norm).filter((k) => k.length >= 4);
  return (leases || []).filter((l) => { const hay = norm(`${l.agent} ${l.purpose} ${l.id}`); return keys.some((k) => hay.includes(k)); });
}

// Cap view: live Claude sessions and, when over the cap, the idle-longest ones as parking candidates.
export function capView({ sessions, cap = SESSION_CAP, now = Date.now() }) {
  const live = sessions.filter((s) => s.agent === 'claude' && s.state !== 'offline');
  const over = Math.max(0, live.length - cap);
  const idleLongest = live
    .filter((s) => s.state === 'idle' || s.state === 'done')
    .sort((a, b) => (a.lastActivity ?? 0) - (b.lastActivity ?? 0))
    .map((s) => ({ name: s.name, lastActivity: s.lastActivity ?? null, idleMin: s.lastActivity ? Math.round((now - s.lastActivity) / 60000) : null, rssMb: s.rssMb ?? null }));
  return { cap, live: live.length, over, candidates: over ? idleLongest.slice(0, Math.max(over + 3, 5)) : [] };
}

export const fmtIdle = (min) => (min == null ? 'unknown' : min >= 2880 ? `${Math.round(min / 1440)}d` : min >= 120 ? `${Math.round(min / 60)}h` : `${min}m`);

// Manual park notes (read-only): object keyed by session name. Tolerant of a missing or malformed file
// — the file is hand-written by other tools and may be absent or contain rows that are not objects.
export async function readManualNotes(file) {
  let j;
  try { j = JSON.parse(await readFile(file, 'utf8')); } catch { return []; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return [];
  const out = [];
  for (const [session, v] of Object.entries(j)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    let parkedAt = null;
    if (typeof v.parkedAt === 'string') {
      const t = Date.parse(v.parkedAt);
      if (Number.isFinite(t)) parkedAt = t;
    }
    out.push({
      session,
      parkedAt,
      how: typeof v.how === 'string' ? v.how : '',
      resume: typeof v.resume === 'string' ? v.resume : '',
    });
  }
  out.sort((a, b) => (b.parkedAt ?? 0) - (a.parkedAt ?? 0));
  return out;
}

export function createParking({ file, tmux, exitWaitMs = 30000, pollMs = 500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }) {
  // tmux = { exists(name), kill(name), sendText(name, text), sendEnter(name), sendKey(name, key)?, sendCtrlC(name)?, create(name, cwd) }
  let data = { parked: {} };
  let loaded = false;
  // A pane whose only command was the agent closes with it: that exit worked, there is nothing left to kill.
  const closePane = async (name) => { try { await tmux.kill(name); } catch (e) { if (await tmux.exists(name)) throw e; } };
  // A stop leaves the prompt the agent preserved in its input box (a usage-limit stop does: "Your prompt is preserved").
  // The quit command typed into that box is appended to the draft and submitted, so the agent never quits and the park
  // hangs or times out (2026-12-03, the arduino-q park). Clear the box first. Ctrl-U empties it in every agent (verified
  // live on Claude Code 2.1.335, MiniMax mcode 0.6.3, OpenCode 1.18.32 and Codex 0.172); two Escapes clear only Claude's
  // box and flash its rewind hint on an empty one, and MiniMax, OpenCode and Codex keep their draft through Escape.
  // An empty box is unaffected, so this is safe before every quit.
  const clearBox = async (name) => {
    if (typeof tmux.sendKey !== 'function') return;
    try { await tmux.sendKey(name, 'C-u'); await sleep(150); } catch { /* the pane is gone */ }
  };
  async function load() {
    if (loaded) return;
    loaded = true;
    try { const j = JSON.parse(await readFile(file, 'utf8')); if (j && typeof j.parked === 'object') data = { parked: j.parked }; } catch { /* first run */ }
  }
  // One write at a time: parks of several sessions at once (a shared usage limit) share the .tmp file, and the second rename failed ENOENT.
  let saving = Promise.resolve();
  function save() {
    const run = saving.then(async () => {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(data, null, 2) + '\n');
      await rename(tmp, file);
    });
    saving = run.catch(() => {});
    return run;
  }
  const err = (status, message, reasons) => Object.assign(new Error(message), { status, reasons });
  const parking = {
    async list() { await load(); return Object.values(data.parked).sort((a, b) => b.parkedAt - a.parkedAt); },
    // The owner clears a parked entry from the list (the X on a Parked row): only the record that lets Resume find the conversation goes, the
    // conversation file and the worktree are untouched. Returns the removed record, or null when there was none.
    async forget(name) {
      await load();
      if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(name)) throw err(400, 'invalid session name');
      if (!Object.hasOwn(data.parked, name)) return null;
      const rec = data.parked[name];
      delete data.parked[name];
      await save();
      return rec;
    },
    async get(name) { await load(); return Object.hasOwn(data.parked, name) ? data.parked[name] : null; },
    // facts = { claude: {pid, info, args}|null, minimax: {pid, cwd, args}|null, codex: {pid, cwd, args, sessionId}|null, state, attached, reporterWaiting, backgroundWork, busy[], leases[]|null, rssMb, priority }
    // Exactly one of facts.claude / facts.minimax / facts.codex is set; either way, the same idle / busy / lease checks apply. Returns the list of reasons
    // the session may not be parked (empty = ok).
    checks(facts) {
      const r = [];
      const agent = facts.claude ? 'claude' : facts.codex ? 'codex' : facts.opencode ? 'opencode' : facts.minimax ? 'minimax' : null;
      // Dead session: no agent process left in the pane (it exited or crashed, the pane is a bare shell). Parkable
      // only when the caller says so with facts.dead — a pane we know nothing about is still refused.
      if (!agent && !facts.dead) return ['no Claude, Codex, MiniMax or OpenCode process in this pane'];
      // Per-agent prerequisite checks (Claude and Codex know their own idle / sessionId; MiniMax is idle by the board's `state`).
      // "shell" = the turn is over and only background shells are left; they count below, so only watchers are forgiven.
      const work = (facts.busy || []).filter((c) => !(agent === 'claude' && isWatcher(c.args)));
      if (agent === 'claude') {
        const st = facts.claude.info.status;
        if (st !== 'idle' && !(st === 'shell' && !work.length)) r.push(`Claude status is "${st}", not idle`);
        if (!facts.claude.info.sessionId) r.push('no resumable session id');
      }
      // Codex has no idle stamp of its own (the board's `state` covers it), but resume needs its conversation id.
      if (agent === 'codex' && !facts.codex.sessionId) r.push('no resumable codex session id');
      if (agent === 'opencode' && !facts.opencode.sessionId) r.push('no resumable opencode session id');
      // Shared checks (busy children / lease held / not idle).
      if (facts.state && !['idle', 'done'].includes(facts.state)) r.push(`board state is ${facts.state}`);
      if (facts.attached) r.push('a terminal is attached');
      if (facts.reporterWaiting) r.push('a permission prompt / question is pending');
      // The reporter's job count includes the watchers: when the tree shows only watchers (or status shell without work), they are not work.
      if (facts.backgroundWork > 0 && !(agent === 'claude' && !work.length && (facts.busy?.length || facts.claude.info.status === 'shell'))) r.push(`${facts.backgroundWork} background job(s) reported`);
      if (work.length) r.push(`running child process: ${work[0].args.slice(0, 80)}`);
      if (facts.leases == null) r.push('could not read vpt-lease (cannot prove no lease is held)');
      else if (facts.leases.length) r.push(`holds vpt-lease: ${facts.leases.map((l) => l.id).join(', ')}`);
      return r;
    },
    // Records the session, exits the agent with /exit, kills the tmux session only once the agent process is gone ( Claude: refuses if it
    // doesn't exit within the wait; MiniMax: falls back to Ctrl-C twice when /exit didn't take effect, then kills the tmux session anyway).
    // force (owner-initiated): only "no agent / no session id" refuse; busy, running children, jobs, leases, an attached terminal
    // do not. `interrupt()` runs before /exit (Escape + kill of the agent's own children) and returns what it killed.
    // keepDraft() true = the input box holds a person's unsent text: the /exit typed here would be added to it and submit it.
    // stopBackground(job, pid): a `claude attach <job>` pane (facts.claude.attachJob) has no agent of its own to /exit; the
    // background session is stopped with `claude stop <job>` (its conversation is kept) and the pane closed once its pid is gone.
    async park(name, facts, { claudeAlive, readPane, busyNow, force = false, interrupt = null, keepDraft = null, stopBackground = null }) {
      await load();
      let killed = [];
      let reasons = this.checks(facts);
      if (force) reasons = reasons.filter((x) => /^no (Claude, Codex|resumable)/.test(x));
      if (reasons.length) throw err(409, `not parked: ${reasons.join('; ')}`, reasons);
      const guardDraft = async () => {
        if (facts.dead || !keepDraft || !(await keepDraft())) return;
        const why = "a person's unsent text is in the input box";
        throw err(409, `not parked: ${why}`, [why]);
      };
      await guardDraft();
      // Dead session: the agent is already gone, so there is nothing to /exit and nothing to wait for. Record the
      // same shape as a Claude park (so resume is unchanged: new tmux + `claude --resume <id>`) with dead:true, then
      // kill the bare-shell pane. sessionId may be null when no conversation was found; resume then refuses.
      if (facts.dead && !facts.claude && !facts.minimax && !facts.codex && !facts.opencode) {
        const rec = { session: name, cwd: facts.cwd || null, sessionId: facts.sessionId || null, claudeName: name, args: '', priority: facts.priority || null, rssMb: facts.rssMb ?? null, lastActivity: null, parkedAt: now(), dead: true, ...(facts.noHarness ? { noHarness: true } : {}) };
        data.parked[name] = rec;
        await save();
        await closePane(name);
        return rec;
      }
      let rec;
      if (force && interrupt) {
        try { killed = (await interrupt()) || []; } catch { killed = []; }
        await guardDraft();   // the interrupt takes seconds: someone may have typed meanwhile
      }
      if (facts.claude) {
        const { info, args } = facts.claude;
        rec = { session: name, cwd: info.cwd, sessionId: info.sessionId, claudeName: info.name || name, args: args.slice(0, 400), priority: facts.priority || null, rssMb: facts.rssMb ?? null, lastActivity: info.statusUpdatedAt || null, parkedAt: now(), ...(facts.noHarness ? { noHarness: true } : {}), ...(facts.seat ? { seat: facts.seat } : {}) };
        data.parked[name] = rec;
        await save();                       // the id is on disk before anything is closed
        if (facts.claude.attachJob) {
          let gone = false;
          try {
            if (typeof stopBackground !== 'function') throw new Error('no way to stop a background session');
            await stopBackground(facts.claude.attachJob, facts.claude.pid);
            for (const t0 = now(); now() - t0 < exitWaitMs; await sleep(pollMs)) if (!(await claudeAlive(facts.claude.pid))) { gone = true; break; }
          } catch (e) {
            delete data.parked[name];
            await save();
            throw err(500, `background session ${facts.claude.attachJob} not stopped: ${String(e?.message || e).slice(0, 160)}; session left running, nothing killed`);
          }
          if (!gone) {
            delete data.parked[name];
            await save();
            throw err(500, 'the background session did not stop within the wait; session left running, nothing killed');
          }
          await closePane(name);
          return killed.length ? { ...rec, killed } : rec;
        }
        await clearBox(name);               // a preserved prompt (usage-limit stop) would swallow /exit
        await tmux.sendText(name, '/exit');
        await sleep(300);
        await tmux.sendEnter(name);
        const t0 = now();
        let gone = false;
        let menu = false;
        while (now() - t0 < exitWaitMs) {
          if (!(await claudeAlive(facts.claude.pid))) { gone = true; break; }
          // /exit with background shells opens "Background work is running: 1. Exit and stop tasks / 2. Move to background / 3. Stay".
          if (readPane && !menu && /Background work is running/.test(await readPane(name).catch(() => ''))) {
            menu = true;
            const now_ = busyNow ? await busyNow() : (facts.busy || []);
            const real = now_.filter((c) => !isWatcher(c.args));
            if (force) await tmux.sendText(name, '1');           // owner forced: exit and stop the tasks
            else if (!real.length) await tmux.sendText(name, '1');   // only watcher loops: stopping them loses nothing
            else {
              await tmux.sendText(name, '3');                    // Stay: the session keeps running untouched
              delete data.parked[name];
              await save();
              throw err(409, `not parked: background work is running: ${real[0].args.slice(0, 80)}`, [`running background work: ${real[0].args.slice(0, 80)}`]);
            }
          }
          await sleep(pollMs);
        }
        if (!gone) {
          delete data.parked[name];
          await save();
          throw err(500, 'Claude did not exit within the wait; session left running, nothing killed');
        }
        await closePane(name);
        if (killed.length) rec = { ...rec, killed };
      } else {
        // MiniMax and Codex: park = record {agent, cwd, args, priority, rssMb, parkedAt} (+ sessionId for Codex, which
        // resumes with `codex resume <id>`); the exit keystroke, the wait, the Ctrl-C fallback and the kill are the same.
        const m = facts.codex || facts.opencode || facts.minimax;
        const agent = facts.codex ? 'codex' : facts.opencode ? 'opencode' : 'minimax';
        rec = { session: name, agent, cwd: m.cwd || null, ...(facts.codex || facts.opencode ? { sessionId: m.sessionId } : {}), args: (m.args || '').slice(0, 400), priority: facts.priority || null, rssMb: facts.rssMb ?? null, parkedAt: now(), ...(facts.noHarness ? { noHarness: true } : {}) };
        data.parked[name] = rec;
        await save();
        await clearBox(name);               // a preserved prompt (usage-limit stop) would swallow the quit command
        await tmux.sendText(name, agent === 'codex' ? '/quit' : '/exit');   // Codex quits on /quit, Claude on /exit
        await sleep(300);
        await tmux.sendEnter(name);
        const t0 = now();
        let gone = false;
        while (now() - t0 < exitWaitMs) {
          if (!(await claudeAlive(m.pid))) { gone = true; break; }
          await sleep(pollMs);
        }
        if (!gone && typeof tmux.sendCtrlC === 'function') {
          await tmux.sendCtrlC(name);
          await tmux.sendCtrlC(name);
        }
        await closePane(name);
      }
      return rec;
    },
    // Recreates the tmux session in the recorded folder and starts the agent. Claude: resumeCommand(base, rec.args, rec.claudeName, rec.sessionId).
    // MiniMax: `${base} -c` (reuses AGENT_CMDS.minimax + ' -c' to continue the latest session in the recorded cwd).
    // Codex: `${base} resume <sessionId>` (codexResumeCommand: its launch flags, then the conversation id).
    async resume(name, { base, start, validate = async () => {}, model, effort }) {
      await load();
      if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(name)) throw err(400, 'invalid session name');
      const rec = Object.hasOwn(data.parked, name) ? data.parked[name] : undefined;
      if (!rec) throw err(404, 'not parked');
      // The saved priority is applied after the agent starts: a tampered value must fail before any tmux session exists.
      if (rec.priority !== undefined && rec.priority !== null && !isPriority(rec.priority)) throw err(400, 'invalid saved priority');
      await validate(rec);
      if (await tmux.exists(name)) throw err(409, 'a tmux session with that name already exists');
      // A session started without the harness (session-meta noHarness) keeps it across park/resume: Claude Code comes back
      // in the light mode of bare-mode.js, so the resumed conversation still runs without our layer or Claude Code's own.
      let baseCmd = base;
      if (rec.noHarness === true && !rec.agent && !/\s--safe-mode\b/.test(baseCmd)) baseCmd += BARE_FLAGS;
      let cmd;
      if (rec.agent === 'minimax') cmd = `${base} -c`;
      else if (rec.agent === 'opencode') { if (!/^ses_[A-Za-z0-9]{6,60}$/.test(rec.sessionId || '')) throw err(400, 'this parked OpenCode session has no valid conversation id to resume'); cmd = `${base} -s ${rec.sessionId}`; }
      else if (rec.agent === 'codex') cmd = codexResumeCommand({ base, sessionId: rec.sessionId });
      else if (!rec.sessionId) throw err(400, 'this parked session has no conversation id to resume (the agent had already died); start a new session in its folder instead');
      else cmd = resumeCommand({ base: baseCmd, args: rec.args, name: rec.claudeName, sessionId: rec.sessionId, model, effort });
      await tmux.create(name, rec.cwd);
      await start(name, rec, cmd);
      delete data.parked[name];
      await save();
      return { ...rec, cmd };
    },
  };
  // A park types /exit, then Enter, then closes the pane. A restart in between left /exit unsent in the box and the session marked parked (owner,
  // 2026-11-30: "archive failed"), so shutdown waits for idle() first.
  const running = new Set();
  const parkNow = parking.park.bind(parking);
  parking.park = (...args) => {
    const p = parkNow(...args);
    const done = p.catch(() => {}).then(() => running.delete(done));
    running.add(done);
    return p;
  };
  parking.idle = async (timeoutMs = 45000) => {
    let timer;
    const late = new Promise((r) => { timer = setTimeout(r, timeoutMs, false); });
    const all = (async () => { while (running.size) await Promise.all(running); return true; })();
    try { return await Promise.race([all, late]); } finally { clearTimeout(timer); }
  };
  return parking;
}
// Auto-park sessions archived in the Claude app (Remote Control). One pass over the live panes:
//   panes: [{ name, claude: {pid, info} }]; tailOf(info) -> transcript tail text; factsOf(name); park(name); notice({session, parked, reasons}).
// Archived = the Claude sessions API says `archived` for its bridge id (cloudArchived(info), archive-sync.js), OR no bridge in Claude's
// session file AND the 4090 line in the transcript (rcArchivedInTail). A session that is not parkable yet (turn running, lease held)
// is retried on the next pass; its refusal is announced once per reason set.
export async function autoParkArchived({ panes, tailOf, factsOf, park, checks, notice, seen, skip = () => false, cloudArchived = () => false }) {
  const out = [];
  for (const { name, claude } of panes) {
    if (!claude || skip(name)) continue;
    if (!(claude.info.bridgeSessionId && cloudArchived(claude.info))) {
      if (claude.info.bridgeSessionId) continue;
      let tail = '';
      try { tail = await tailOf(claude.info); } catch { continue; }
      if (!rcArchivedInTail(tail)) continue;
    }
    const facts = await factsOf(name);
    const reasons = checks(facts);
    if (reasons.length) {
      const key = reasons.join('|');
      if (seen.get(name) !== key) { seen.set(name, key); await notice({ session: name, parked: false, reasons }); }
      continue;
    }
    try { await park(name); seen.delete(name); out.push(name); await notice({ session: name, parked: true, reasons: [] }); }
    catch (e) { const key = `err:${e.message}`; if (seen.get(name) !== key) { seen.set(name, key); await notice({ session: name, parked: false, reasons: [e.message] }); } }
  }
  return out;
}
