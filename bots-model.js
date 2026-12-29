// Bots: the pure parts (DEV plan §3, §6.4; tickets T21, T30c, T30d; criteria D4, L7, L8). No I/O here, so every rule is
// unit-tested: bot status, the thread store, the Hermes toolset allowlist and the ssh command that runs one Hermes turn.
//
// One Hermes bot = one Hermes profile `mcb-<id>` on the Hermes host; one mycodebox thread = one Hermes session (its
// session_id comes back in --usage-file and the next turn passes --resume <session_id>). `-z` approves every tool action
// by itself, so the toolset allowlist (`-t`) is the only gate on what a bot may do: only names from TOOLSETS ever reach it.
import { lastStatus } from './public/status-line.js';

export const PROFILE_PREFIX = 'mcb-';
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._/:-]{0,79}$/;
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_TEXT = 4000;
// A message longer than this is written to the uploads folder and the bot is asked to read it, like a session's long
// prompt (server.js /api/inputs): the same threshold the dashboard's text bar uses.
export const LONG_TEXT_CHARS = 1000;
export const LONG_TEXT_LINES = 50;
export const DEFAULT_TIMEOUT_S = 300;

// True when the bar would send this as a text file rather than paste it whole (server.js /api/inputs does it for sessions).
export function needsTextFile(text) {
  const s = String(text ?? '');
  return s.length > LONG_TEXT_CHARS || s.split('\n').length > LONG_TEXT_LINES;
}

// The uploads-folder name for a long message: the shape attachedUploads (and /api/upload) accept.
export function textFileName(at = Date.now(), hex = '000000') {
  return `${at}-${String(hex).slice(0, 6)}-long-text.txt`;
}

// The toolsets a bot may be given (Settings > Tools). Anything else, the messaging platforms above all, is never passed.
export const TOOLSETS = [
  { id: 'todo', label: 'Todo list', default: true },
  { id: 'memory', label: 'Memory', default: true },
  { id: 'session_search', label: 'Search past threads', default: true },
  { id: 'skills', label: 'Skills', default: true },
  { id: 'web', label: 'Web fetch' },
  { id: 'search', label: 'Web search' },
  { id: 'vision', label: 'Vision', default: true },   // an attached image is readable out of the box, like a session's
  { id: 'image_gen', label: 'Image generation' },
  { id: 'file', label: 'Files', risky: true },
  { id: 'terminal', label: 'Terminal', risky: true },
  { id: 'code_execution', label: 'Code execution', risky: true },
  { id: 'browser', label: 'Browser', risky: true },
  { id: 'computer_use', label: 'Computer use', risky: true },
  { id: 'cronjob', label: 'Scheduled jobs', risky: true },
  { id: 'delegation', label: 'Delegation', risky: true },
];
export const DEFAULT_TOOLSETS = TOOLSETS.filter((t) => t.default).map((t) => t.id);
const ALLOWED = new Set(TOOLSETS.map((t) => t.id));

// The models offered in Settings (per call, `-m`). The provider is the Hermes profile's own (its key lives on the VM).
// `context` is the model's window (models.dev, 2026-12-06): a model without one shows its used tokens alone.
export const MODELS = [
  { id: 'MiniMax-M3', label: 'MiniMax M3', provider: 'minimax', context: 1_000_000 },   // M3.1-Flash removed (owner 2026-12-17)
  { id: 'MiniMax-M2.7-highspeed', label: 'MiniMax M2.7 highspeed', provider: 'minimax', context: 204_800 },
];
// Ids a bot can never take: `shared` is the Shared row (/api/bots/shared), `watcher` is the heartbeat route (/api/bots/watcher/heartbeat).
export const RESERVED_IDS = ['shared', 'watcher'];
const CONNECTOR_RE = /^[a-z][a-z0-9]{0,19}$/;
export const DEFAULT_MODEL = MODELS[0].id;
export const contextWindowOf = (model) => MODELS.find((m) => m.id === model)?.context || null;

// -> the toolsets in the canonical order, unknown names dropped, never empty (an empty list falls back to the defaults).
export function allowedToolsets(list) {
  const want = new Set((Array.isArray(list) ? list : []).filter((x) => ALLOWED.has(x)));
  const out = TOOLSETS.map((t) => t.id).filter((id) => want.has(id));
  return out.length ? out : [...DEFAULT_TOOLSETS];
}
export function badToolsets(list) { return (Array.isArray(list) ? list : []).filter((x) => !ALLOWED.has(x)); }

export const profileOf = (id) => `${PROFILE_PREFIX}${id}`;
export const isModel = (m) => typeof m === 'string' && MODEL_RE.test(m);
export const isSessionId = (s) => typeof s === 'string' && SID_RE.test(s);

// A new id from a label: "Ops assistant" -> "ops-assistant", made unique against `taken`.
export function slugOf(label, taken = []) {
  let base = String(label || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'bot';
  if (!/^[a-z0-9]/.test(base)) base = `b${base}`;
  const t = new Set([...taken, ...RESERVED_IDS]);
  if (!t.has(base)) return base;
  for (let i = 2; ; i++) if (!t.has(`${base}-${i}`)) return `${base}-${i}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Status (D4): working while a turn runs; done when a reply arrived and the bot was not opened since; failed when the
// last turn failed and nothing newer; idle otherwise.
// ---------------------------------------------------------------------------------------------------------------
export function statusOf(st = {}) {
  if (runsOf(st).length) return 'working';
  if (st.lastError && !(st.lastSeenAt && st.lastSeenAt >= st.lastErrorAt)) return 'failed';
  if ((st.unread || 0) > 0) return 'done';
  return 'idle';
}

// A turn a server restart cut off is sent again once (owner-approved suggestion 2026-12-07): the owner message is kept,
// so a reply is not lost like the 18:53 one; a second cut fails it with Retry instead of looping.
export const MAX_TURN_RESENDS = 1;
export const canResend = (running) => !!running && (Number(running.attempt) || 0) < MAX_TURN_RESENDS;
// Only a turn with no acting connector on is resent automatically (same owner-approved suggestion): the codebox connector
// can have written before the restart cut its turn (shipped a branch), so sending that message again could repeat the
// write. A turn that might have acted fails instead, and its bubble offers Retry, which is the owner's decision.
export const isWriteConnector = (c) => c?.kind === 'codebox';
export const canAutoResend = (running, connectors = []) => canResend(running) && !(Array.isArray(connectors) ? connectors : []).some(isWriteConnector);

// Parallel turns (owner 2026-12-07): one running turn per thread, up to MAX_PARALLEL_TURNS per bot. A bot with an
// acting connector keeps one at a time: its threads share the repo copy and its leases.
export const MAX_PARALLEL_TURNS = 3;
export const maxTurnsOf = (connectors = []) => (connectors.some(isWriteConnector) ? 1 : MAX_PARALLEL_TURNS);
// The running turns of a state. A state written before parallel turns holds one object instead of a list.
export const runsOf = (st) => (Array.isArray(st?.running) ? st.running : st?.running ? [st.running] : []);

// The state after an event. Pure: returns a new object. Events: send, started, reply, mirrored, fail, stopped, seen. An event with a
// `thread` touches only that thread's turn.
export function nextState(st = {}, ev = {}) {
  const s = { unread: 0, ...st };
  const mine = (r) => ev.thread === undefined || r.thread === ev.thread;
  const left = () => { const l = runsOf(s).filter((r) => !mine(r)); return l.length ? l : null; };
  if (ev.type === 'send') return { ...s, running: [...runsOf(s).filter((r) => r.thread !== ev.thread), { thread: ev.thread, msgId: ev.msgId, at: ev.at, attempt: Number(ev.attempt) || 0 }] };
  if (ev.type === 'started') return s.running ? { ...s, running: runsOf(s).map((r) => (mine(r) ? { ...r, started: true, deadline: ev.deadline, model: ev.model || null, launchToolsets: ev.launchToolsets || null, sessionId: ev.sessionId || null, parallel: !!ev.parallel, fallback: !!ev.fallback } : r)) } : s;
  if (ev.type === 'reply') return { ...s, running: left(), unread: s.unread + 1, lastReplyAt: ev.at, lastError: null, lastErrorAt: null };
  if (ev.type === 'mirrored') return { ...s, unread: s.unread + ev.count, lastReplyAt: ev.at };   // answers given outside the dashboard: no turn here ends
  if (ev.type === 'fail') return { ...s, running: left(), unread: s.unread + 1, lastError: ev.reason, lastErrorAt: ev.at };
  if (ev.type === 'stopped') return { ...s, running: left() };   // the owner stopped it: no unread, no error
  if (ev.type === 'seen') return { ...s, unread: 0, lastSeenAt: ev.at, ...(runsOf(s).length ? {} : { lastError: null, lastErrorAt: null }) };
  return s;
}

// ---------------------------------------------------------------------------------------------------------------
// Threads (store: <state>/bots/<id>/threads.json = {threads:[{id,title,sessionId,createdAt,lastAt}]}; a rename changes
// only the title)
// ---------------------------------------------------------------------------------------------------------------
export const titleOf = (text) => { const t = String(text || '').replace(/\s+/g, ' ').trim(); return t.length > 40 ? `${t.slice(0, 39).trimEnd()}…` : t || 'New thread'; };

// A thread name the owner typed: one line, whitespace collapsed, at most MAX_TITLE characters.
export const MAX_TITLE = 80;
export const cleanTitle = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
// Rename in place: the thread keeps its id, session and lastAt (renaming does not reorder the list).
export function renameThread(store, threadId, title) {
  return { threads: (store?.threads || []).map((t) => (t.id === threadId ? { ...t, title: cleanTitle(title) } : t)) };
}

// Close = hide from the list; the messages and the Hermes session stay on disk.
export function closeThread(store, threadId, at) {
  return { threads: (store?.threads || []).map((t) => { if (t.id !== threadId) return t; const { queue: _, ...rest } = t; return { ...rest, closedAt: at }; }) };
}

export function addThread(store, { id, text, at }) {
  const threads = [...(store?.threads || [])];
  threads.unshift({ id, title: titleOf(text), sessionId: null, createdAt: at, lastAt: at });
  return { threads };
}
// `toolsets`: the -t list of a launched (not resumed) session, kept with it for resumeSessionId().
export function touchThread(store, threadId, { at, sessionId, toolsets } = {}) {
  return { threads: (store?.threads || []).map((t) => (t.id !== threadId ? t : { ...t, lastAt: at || t.lastAt, ...(isSessionId(sessionId) ? { sessionId, ...(Array.isArray(toolsets) ? { toolsets } : {}) } : {}) })) };
}
// After a reply from a model that does not hold the thread's Hermes session, that session lacks the exchange: drop it, so
// the next turn starts a new one and is handed the recent messages (`handover`).
export function setHandover(store, threadId, on) {
  return { threads: (store?.threads || []).map((t) => {
    if (t.id !== threadId) return t;
    const { handover, ...rest } = t;
    if (!on) return rest;
    const { sessionId, toolsets, ...bare } = rest;
    return { ...bare, handover: true };
  }) };
}
// The queue (owner 2026-12-08, as in ChatGPT/Claude Code): a message sent while its thread answers (or while the bot
// answers its most threads) waits in the thread's `queue` [{id, text, at}], not in messages.jsonl, so it lands in the
// thread after the reply it waited for. Each queued message is its own turn, oldest first.
export const MAX_QUEUE = 20;
export const queueOf = (store, threadId) => findThread(store, threadId)?.queue || [];
export function setQueue(store, threadId, queue) {
  return { threads: (store?.threads || []).map((t) => {
    if (t.id !== threadId) return t;
    const { queue: _, ...rest } = t;
    return queue.length ? { ...rest, queue } : rest;
  }) };
}
// The thread whose queued message runs next: the one whose head has waited longest, among open threads not running.
export function nextQueued(store, busy = new Set()) {
  const ready = (store?.threads || []).filter((t) => !t.closedAt && t.queue?.length && !busy.has(t.id));
  ready.sort((a, b) => String(a.queue[0].at).localeCompare(String(b.queue[0].at)));
  return ready[0] || null;
}
export const findThread = (store, threadId) => (store?.threads || []).find((t) => t.id === threadId) || null;
export const sortedThreads = (store) => [...(store?.threads || [])].filter((t) => !t.closedAt).sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));

// ---------------------------------------------------------------------------------------------------------------
// The Hermes bot record kept in <state>/bots.json (no secret in it).
// ---------------------------------------------------------------------------------------------------------------
export function validateHermesBot(b) {
  const errs = [];
  if (!ID_RE.test(b?.id || '')) errs.push('id: must be a lowercase slug (a-z, 0-9, -)');
  else if (RESERVED_IDS.includes(b.id)) errs.push(`id: "${b.id}" is reserved`);
  if (typeof b?.label !== 'string' || !b.label.trim() || b.label.length > 60) errs.push('label: required, at most 60 characters');
  if (b?.project !== undefined && b.project !== null && (typeof b.project !== 'string' || b.project.length > 60)) errs.push('project: a project name or empty');
  if (b?.model !== undefined && !isModel(b.model)) errs.push('model: letters, digits and . _ / : - only');
  if (b?.provider !== undefined && !PROVIDER_RE.test(b.provider)) errs.push('provider: a lowercase provider id');
  if (b?.toolsets !== undefined) {
    if (!Array.isArray(b.toolsets) || !b.toolsets.length) errs.push('toolsets: a non-empty list');
    else { const bad = badToolsets(b.toolsets); if (bad.length) errs.push(`toolsets: not allowed: ${bad.join(', ')}`); }
  }
  if (b?.profile !== undefined && b.profile !== profileOf(b.id)) errs.push(`profile: must be ${profileOf(b?.id || '<id>')}`);
  return errs;
}

// A bot's own colour (owner 2026-12-06): its icon in the session list and its reply bubbles, so its answers stand apart from
// the owner's orange ones. Picked in Settings from this list; a bot without one gets a stable colour from its id.
export const BOT_COLORS = ['#c08cf0', '#6aa8ff', '#4fd6c8', '#f06ba8', '#9fd66a', '#e6c84f', '#7ad0ff', '#b0b8ff'];
export function colorOf(b) {
  if (BOT_COLORS.includes(b?.color)) return b.color;
  let h = 0; for (const c of String(b?.id || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return BOT_COLORS[h % BOT_COLORS.length];
}

// The Settings patch the owner may send -> {ok, patch} | {ok:false, errors}. Only these keys are ever written.
// A bot's own goals (owner 2026-12-06): at most 10 one-line bullets, shown in the panel's Goals tab and written into SOUL.md.
export const MAX_GOALS = 10, MAX_GOAL = 200;
export const cleanGoals = (v) => (Array.isArray(v) ? v : String(v ?? '').split('\n'))
  .map((g) => String(g).replace(/<!--|-->/g, '').replace(/\s+/g, ' ').trim().replace(/^([-*•]|\d+[.)])(\s+|$)/, '')).filter(Boolean);

export function settingsPatch(body = {}) {
  const patch = {}, errors = [];
  if ('label' in body) { const l = String(body.label ?? '').trim(); if (!l || l.length > 60) errors.push('name: required, at most 60 characters'); else patch.label = l; }
  if ('project' in body) { const p = String(body.project ?? '').trim(); if (p.length > 60) errors.push('project: at most 60 characters'); else patch.project = p || null; }
  if ('model' in body) { if (!isModel(body.model)) errors.push('model: not a model name'); else patch.model = body.model; }
  if ('color' in body) { if (!BOT_COLORS.includes(body.color)) errors.push('color: pick one of the offered colours'); else patch.color = body.color; }
  if ('goals' in body) {
    const g = cleanGoals(body.goals);
    if (g.length > MAX_GOALS) errors.push(`goals: at most ${MAX_GOALS}`);
    else if (g.some((x) => x.length > MAX_GOAL)) errors.push(`goals: at most ${MAX_GOAL} characters each`);
    else patch.goals = g;
  }
  if ('toolsets' in body) {
    const bad = badToolsets(body.toolsets);
    if (!Array.isArray(body.toolsets) || !body.toolsets.length) errors.push('tools: at least one');
    else if (bad.length) errors.push(`tools: not allowed: ${bad.join(', ')}`);
    else patch.toolsets = allowedToolsets(body.toolsets);
  }
  // The own layer on top of the shared setup (checked in full by bots-shared.js validateOwn when the record is saved).
  for (const k of ['connectors', 'connectorsOff']) if (k in body) { if (!Array.isArray(body[k])) errors.push(`${k}: a list`); else patch[k] = body[k]; }
  if ('repo' in body) patch.repo = body.repo || null;
  return errors.length ? { ok: false, errors } : { ok: true, patch };
}

// ---------------------------------------------------------------------------------------------------------------
// Remote commands. Every value placed in a command is validated first (slug, model, session id, toolset names) and
// single-quoted on top; the message text never enters the command: it goes in on stdin (`-z "$(cat)"`).
// ---------------------------------------------------------------------------------------------------------------
export const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export const HERMES_DEFAULTS = { home: '~/hermes/home', bin: '~/hermes/venv314/bin/hermes', work: '~/hermes/work', python: '~/hermes/venv314/bin/python', shared: '~/hermes/shared', claude: '~/.local/bin/claude', webPort: 9120 };
// The folder the repo copies live in on the Hermes host (one per repo, the same one the fs connector mounts). A turn
// starts inside the bot's own copy of the repo, so the repo's rules file (AGENTS.md) loads and the bot works under the
// same rules as a session (TASK-280 Phase A, step 1).
export const CLONES = '~/hermes/work/repos';
export const CLONE_RE = new RegExp(`^${CLONES.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[A-Za-z0-9._-]{1,64}$`);
// `~/x` -> `"$HOME"/'x'`: the home expands on the remote, the rest stays quoted.
export function remotePath(p) {
  const s = String(p);
  if (s === '~') return '"$HOME"';
  if (s.startsWith('~/')) return `"$HOME"/${sq(s.slice(2))}`;
  return sq(s);
}
function env(h) { return `HERMES_HOME=${remotePath(h.home)}`; }
function need(ok, what) { if (!ok) throw Object.assign(new Error(`invalid ${what}`), { status: 400 }); }

// Whether the bot's repo copy exists on the Hermes host: the fs connector mounts it and a turn starts in it. The answer
// is `yes` or `no`; anything else (host down, no such command) stays unknown and is never reported as missing.
export function repoPresentCommand(clone) {
  need(CLONE_RE.test(clone || ''), 'repo clone');
  return `[ -d ${remotePath(clone)} ] && echo yes || echo no`;
}
export function repoPresent(stdout) {
  const v = String(stdout || '').trim();
  return v === 'yes' ? true : v === 'no' ? false : null;
}

// -> the -t list of a turn: the allowlisted built-in toolsets plus `mcp-<id>` for every connector on.
export function turnToolsets(toolsets, connectors = []) { return [...allowedToolsets(toolsets), ...connectors.map((c) => `mcp-${c}`)]; }
// -> the session a thread's next turn resumes, or null to launch a new one. A resumed session keeps the toolsets of its
// launch, so a thread whose launch had a toolset that is now off starts a new session: switching a tool off always holds.
export function resumeSessionId(thread, toolsets) {
  if (!thread?.sessionId) return null;
  if (Array.isArray(thread.toolsets) && thread.toolsets.some((t) => !toolsets.includes(t))) return null;
  return thread.sessionId;
}

// One Hermes turn. -> the remote shell string (the ssh argument). The output is: reply text, then a `__MCB_RC=<n>` line,
// then the --usage-file JSON (absent when Hermes was killed by the timeout).
// `connectors`: the ids of the bot's connectors that are on; each is reachable only through its `mcp-<id>` toolset here.
// `repo`: the bot's own copy of the repo (the folder the fs connector mounts). The turn starts there, so the repo's rules
// file (AGENTS.md) loads and the bot works under the same rules as a session (TASK-280 Phase A, step 1). Without a repo
// the turn starts in the bot's work folder, as before.
// A turn that runs commands is longer than one that only reads (a live device probe took 400 s).
export const ACT_TIMEOUT_S = 900;
// turnTimeout is how long a turn may go with no tool call ending, not how long it may run: a turn that keeps working
// runs up to the hard cap (owner 2026-12-08: a turn was reported failed at 15 min and worked on until 5 h 14).
export const MAX_TURN_S = 8 * 3600;
export const IDLE_RC = 98;
// sh -c IDLE_WATCH sh <idle seconds> <tool log dir> <command...>: runs the command, stops it after that long with no
// write in the dir (any session of the profile, so a subagent's calls count) and exits IDLE_RC.
const IDLE_WATCH = 'I=$1; D=$2; shift 2; "$@" & P=$!; L=$(date +%s); while kill -0 $P 2>/dev/null; do sleep 1; '
  + 'A=$(find "$D" -name "*.jsonl" -printf "%T@\\n" 2>/dev/null | sort -n | tail -n 1); A=${A%.*}; [ -n "$A" ] && [ "$A" -gt "$L" ] && L=$A; '
  + `[ $(($(date +%s) - L)) -lt "$I" ] || { kill $P 2>/dev/null; wait $P; exit ${IDLE_RC}; }; done; wait $P`;
export const turnTimeout = (connectors = [], base) => (connectors.some((c) => c.kind === 'codebox') ? Math.max(base, ACT_TIMEOUT_S) : base);
export function turnCommand({ id, model = DEFAULT_MODEL, provider = 'minimax', toolsets, connectors = [], sessionId = null, timeoutS = DEFAULT_TIMEOUT_S, maxS = MAX_TURN_S, repo = null, parallel = false }, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  need(isModel(model), 'model');
  need(PROVIDER_RE.test(provider), 'provider');
  need(sessionId === null || isSessionId(sessionId), 'session id');
  need(Number.isInteger(timeoutS) && timeoutS > 0 && timeoutS <= 3600, 'timeout');
  need(Number.isInteger(maxS) && maxS > 0 && maxS <= 86400, 'max turn time');
  need(Array.isArray(connectors) && connectors.every((c) => CONNECTOR_RE.test(c)), 'connector ids');
  need(repo === null || repo === undefined || CLONE_RE.test(repo), 'repo clone');
  const ts = turnToolsets(toolsets, connectors);
  const work = `${remotePath(h.work)}/${sq(id)}`;
  // The folder the turn runs in: the repo copy when the bot has one, the work folder otherwise. A copy that is not on the
  // host (never cloned, deleted) falls back to the work folder, so the turn still answers instead of failing.
  const cwd = repo ? `{ cd ${remotePath(repo)} 2>/dev/null || cd ${work}; }` : `cd ${work}`;
  // Hermes freezes provider, model and toolsets at a session's launch and refuses a resume that passes any that differ
  // (exit 2, "creation overrides are unsupported on resume"): a resumed turn sends none of them. A narrowed toolset list
  // is honoured by resumeSessionId(), which starts a new session instead of resuming.
  const launch = sessionId ? ['--resume', sq(sessionId)] : ['--provider', sq(provider), '-m', sq(model), '-t', sq(ts.join(','))];
  const args = ['-p', sq(profileOf(id)), ...launch, '--usage-file', '"$U"', '-z', '"$M"'];
  // The tool log (scripts/hermes/mcb_tool_log.py, a post_tool_call hook) is one file per Hermes session in the profile's
  // folder, handed back after the usage. A bot that runs one turn at a time owns the whole folder (subagent calls are in
  // it too); a parallel turn touches only its own session's file, whose id a new session reports in the usage file.
  const dir = toolLogDir(id, h);
  const before = parallel ? `{ find ${dir} -type f -mmin +1440 -delete 2>/dev/null; ${sessionId ? `rm -f ${dir}/${sq(`${sessionId}.jsonl`)}` : 'true'}; }` : `rm -rf ${dir}`;
  const sid = parallel ? `S=$(grep -o '"session_id": *"[A-Za-z0-9._-]*"' "$U" 2>/dev/null | head -n 1 | cut -d '"' -f 4); S=\${S:-${sessionId ? sq(sessionId) : ''}}; ` : '';
  const after = parallel ? `[ -n "$S" ] && { tail -c ${TOOL_LOG_MAX} ${dir}/"$S".jsonl; rm -f ${dir}/"$S".jsonl; } 2>/dev/null; true`
    : `cat ${dir}/*.jsonl 2>/dev/null | tail -c ${TOOL_LOG_MAX}; rm -rf ${dir}`;
  return `M=$(cat) && T=$(date +%s) && U=$(mktemp) && ${before} && mkdir -p ${work} && ${cwd} && ${env(h)} HERMES_ACCEPT_HOOKS=1 sh -c ${sq(IDLE_WATCH)} sh ${timeoutS} ${dir} timeout -k 30 ${maxS} ${remotePath(h.bin)} ${args.join(' ')}; R=$?; X=; case $R in ${IDLE_RC}|124|137) printf %s "$M" | ${stopAgent(id, '"$T"', h)} || X=1;; esac; echo; echo "__MCB_RC=$R"; cat "$U" 2>/dev/null; ${sid}rm -f "$U"; echo; echo "__MCB_TOOLS"; ${after}; [ -z "$X" ] || { echo; echo ${STOP_FAILED}; }`;
}
// The same turn on the host's Claude Code (bots-ladder.js `claude-code`): same input and same output as turnCommand.
export function claudeTurnCommand({ id, turnId, model, connectors = [], web = false, timeoutS = DEFAULT_TIMEOUT_S, maxS = MAX_TURN_S, repo = null, parallel = false }, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  need(TURN_ID_RE.test(turnId || ''), 'turn id');
  need(isModel(model), 'model');
  need(Number.isInteger(timeoutS) && timeoutS > 0 && timeoutS <= 3600, 'timeout');
  need(Number.isInteger(maxS) && maxS > 0 && maxS <= 86400, 'max turn time');
  need(Array.isArray(connectors) && connectors.every((c) => CONNECTOR_RE.test(c)), 'connector ids');
  need(repo === null || repo === undefined || CLONE_RE.test(repo), 'repo clone');
  const work = `${remotePath(h.work)}/${sq(id)}`, dir = toolLogDir(id, h);
  const cwd = repo ? `{ cd ${remotePath(repo)} 2>/dev/null || cd ${work}; }` : `cd ${work}`;
  const args = ['--profile', `${remotePath(h.home)}/profiles/${sq(profileOf(id))}`, '--model', sq(model), '--claude', remotePath(h.claude),
    '--connectors', sq(connectors.join(',')), ...(web ? ['--web'] : []), '--idle', timeoutS, '--max', maxS, '--log', `${dir}/${sq(`claude-${turnId}.jsonl`)}`];
  return `${parallel ? 'true' : `rm -rf ${dir}`} && mkdir -p ${work} && ${cwd} && ${remotePath(h.python)} ${remotePath(h.shared)}/bin/mcb_claude_turn.py ${args.join(' ')}`;
}
// Killing the CLI only detaches it: the agent works on in the gateway until it is interrupted (scripts/hermes/
// mcb_stop_turn.py). The message goes on stdin, `since` is the turn's start in epoch seconds.
const STOP_FAILED = '__MCB_STOP_FAILED';
const stopAgent = (id, since, h) => `HERMES_HOME=${remotePath(h.home)}/profiles/${sq(profileOf(id))} timeout 30 ${remotePath(h.python)} ${remotePath(h.shared)}/bin/mcb_stop_turn.py ${since} >&2`;
const toolLogDir = (id, h) => `${remotePath(h.shared)}/toollog/${sq(profileOf(id))}`;
export const TOOL_LOG_MAX = 200000;

// ---------------------------------------------------------------------------------------------------------------
// Detached turns (owner 2026-12-07: a bot is not tied to the dashboard, like a session). The turn runs on the Hermes
// host in its own session (setsid), its output goes to <turns>/<turnId>/out, and the dashboard only reads that file: a
// dashboard restart reattaches instead of losing the turn. Files: in (the message), pid, out.tmp -> out (renamed last,
// so `out` is the done mark), err. The dashboard deletes the folder once the reply is stored; a week-old one is swept.
// ---------------------------------------------------------------------------------------------------------------
export const TURN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;   // the owner message id (a UUID)
export const TURNS_DIR = '~/hermes/turns';
const turnDir = (turnId, h) => { need(TURN_ID_RE.test(turnId || ''), 'turn id'); return `${remotePath(h.turns || TURNS_DIR)}/${sq(turnId)}`; };
// `body` = turnCommand(): it reads the message on stdin and prints reply, __MCB_RC, usage, __MCB_TOOLS. -> prints
// `__MCB_STARTED=<pid>` once the turn runs on its own; the ssh can then close without touching it.
export function turnStartCommand(turnId, body, h = HERMES_DEFAULTS) {
  const d = turnDir(turnId, h), root = remotePath(h.turns || TURNS_DIR);
  const inner = `D="$1"; cat /proc/sys/kernel/random/boot_id > "$D/boot" 2>/dev/null; echo $$ > "$D/pid"; ( ${body} ) < "$D/in" > "$D/out.tmp" 2> "$D/err"; mv -f "$D/out.tmp" "$D/out"`;
  return `D=${d}; mkdir -p ${root} && chmod 700 ${root} && find ${root} -mindepth 1 -maxdepth 1 -mmin +10080 -exec rm -rf {} + 2>/dev/null; `
    + `mkdir -p "$D" && cat > "$D/in" || exit 1; (setsid nohup sh -c ${sq(inner)} sh "$D" </dev/null >/dev/null 2>&1 &); `
    + `i=0; while [ ! -s "$D/pid" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done; [ -s "$D/pid" ] || exit 1; echo "__MCB_STARTED=$(cat "$D/pid")"`;
}
export const turnStarted = (stdout) => /^__MCB_STARTED=\d+$/m.test(String(stdout || ''));
// Waits up to `waitS` for the turn, then prints `__MCB_TURN=<done|running|lost|unknown>`; `done` is followed by the
// turn output. `lost` = the process is gone with no output (the Hermes host rebooted); `unknown` = no such turn there.
export const WAIT_S = 50;
const SAME_BOOT = '[ "$(cat "$D/boot" 2>/dev/null)" = "$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)" ]';
export function turnWaitCommand(turnId, waitS = WAIT_S, h = HERMES_DEFAULTS) {
  need(Number.isInteger(waitS) && waitS >= 0 && waitS <= 600, 'wait');
  const d = turnDir(turnId, h);
  // a pid from before a host reboot may belong to another process now: the boot id says the turn is gone
  return `D=${d}; [ -d "$D" ] || { echo __MCB_TURN=unknown; exit 0; }; ${SAME_BOOT} || { [ -f "$D/out" ] || { echo __MCB_TURN=lost; exit 0; }; }; i=0; `
    + `while [ ! -f "$D/out" ]; do kill -0 "$(cat "$D/pid" 2>/dev/null)" 2>/dev/null || { [ -f "$D/out" ] && break; echo __MCB_TURN=lost; exit 0; }; `
    + `[ $i -ge ${waitS * 2} ] && { echo __MCB_TURN=running; exit 0; }; sleep 0.5; i=$((i+1)); done; echo __MCB_TURN=done; cat "$D/out"`;
}
// -> {state, stdout} | {state:'error', reason} when the ssh itself failed (the turn may still be running).
export function parseWait({ stdout = '', stderr = '', sshCode = 0, timedOut = false } = {}) {
  const s = String(stdout || '');
  const m = /^__MCB_TURN=(done|running|lost|unknown)\n?/m.exec(s);
  if (!m || timedOut || sshCode !== 0) return { state: 'error', reason: timedOut ? 'timeout' : lastLine(stderr) || `exit ${sshCode}` };
  return { state: m[1], stdout: m[1] === 'done' ? s.slice(m.index + m[0].length) : '' };
}
// Kills the whole turn (its session: `timeout` puts Hermes in a process group of its own, so a group kill would miss it).
export function turnKillCommand(turnId, id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  const d = turnDir(turnId, h);
  return `D=${d}; ${SAME_BOOT} || exit 0; P=$(cat "$D/pid" 2>/dev/null); [ -n "$P" ] && pkill -KILL -s "$P" 2>/dev/null; `
    + `[ -f "$D/in" ] && ${stopAgent(id, '"$(stat -c %Y "$D/in")"', h)} < "$D/in"; true`;
}
export function turnAckCommand(turnId, h = HERMES_DEFAULTS) { return `rm -rf ${turnDir(turnId, h)}`; }
// Live progress (owner 2026-12-07): the tool-log hook appends one JSON line per tool call while the turn runs. The
// dashboard gets the tool name, its status and timing, and (owner 2026-12-08) the run_command line and the error text;
// every other argument stays on the host. A parallel turn reads its session's file; a new session has no id yet, so it
// reads the files written since the turn started, minus the other threads'.
export const PROGRESS_LOG_MAX = 40000;
export function progressCommand(id, { parallel = false, sessionId = null, turnId = null, others = [] } = {}, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  need([sessionId, ...others].every((x) => x === null || isSessionId(x)), 'session id');
  const dir = toolLogDir(id, h), tail = `tail -c ${PROGRESS_LOG_MAX}`;
  if (!parallel) return `cat ${dir}/*.jsonl 2>/dev/null | ${tail}; true`;
  if (sessionId) return `${tail} ${dir}/${sq(`${sessionId}.jsonl`)} 2>/dev/null; true`;
  const skip = others.map((x) => ` ! -name ${sq(`${x}.jsonl`)}`).join('');
  return `find ${dir} -name '*.jsonl' -newer ${turnDir(turnId, h)}/in${skip} -exec cat {} + 2>/dev/null | ${tail}; true`;
}
// Same closing (Phase A step 4): a turn that changed something ends with a STATUS line. The calls that certainly do:
// a branch shipped, a session started, a lease taken, a commit. A turn that did and says nothing gets a line that says so.
export function changedBy(tools = []) {
  const did = [];
  for (const c of tools) {
    if (c.error || (c.status && c.status !== 'ok')) continue;   // refused or failed: nothing changed
    const args = String(c.args || '');
    const m = /(?:^|_)(ship_branch|start_session|close_session|lease|run_command)$/.exec(c.tool || '');
    if (!m) continue;
    if (m[1] === 'ship_branch') did.push('shipped a branch');
    else if (m[1] === 'start_session') did.push('started a session');
    else if (m[1] === 'close_session') did.push('closed a session');
    else if (m[1] === 'lease' && /"action":\s*"claim"/.test(args)) did.push('took a lease');
    else if (m[1] === 'run_command' && /\bgit\b[^"]*\bcommit\b/.test(args)) did.push('committed code');
  }
  return [...new Set(did)];
}
export function closeReply(reply, tools = []) {
  const did = changedBy(tools);
  if (!did.length || lastStatus(reply)) return reply;
  return `${reply}\n\nSTATUS: blocked: the bot gave no status line; it ${did.join(', ')}. Check before relying on it.`;
}
// The log's lines -> the calls; a line cut by the size cap, or anything that is not a call, is skipped.
export function parseToolLog(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.startsWith('{')) continue;
    let c; try { c = JSON.parse(line); } catch { continue; }
    if (typeof c?.tool === 'string') out.push(c);
  }
  // several session files (subagents) are concatenated: back in the order the calls ended
  return out.sort((a, b) => (Number(a.end) || 0) - (Number(b.end) || 0));
}
// The command a call ran (owner 2026-12-08: the owner must see what failed, not only that it did). Only the `command`
// field of a run_command leaves the host; the rest of the arguments, tokens above all, stays there. One bounded line.
export const CMD_PREVIEW_MAX = 240;
export function commandOf(args) {
  let a; try { a = JSON.parse(String(args || '')); } catch { return null; }
  const cmd = typeof a?.command === 'string' ? a.command : '';
  const line = cmd.replace(/\s+/g, ' ').trim();
  return line ? line.slice(0, CMD_PREVIEW_MAX) : null;
}
// The error text of a failed call, one bounded line; null when the call carries none.
export const ERR_PREVIEW_MAX = 400;
export function errorOf(c) {
  const err = typeof c?.error === 'string' ? c.error.replace(/\s+/g, ' ').trim() : '';
  return err ? err.slice(0, ERR_PREVIEW_MAX) : null;
}
// The log tail -> what the working bubble shows: the last tool calls (name, command, status, error), the turn's clock and
// its margin before the host's timeout. Unknown values are null, never guessed (a turn that has not called a tool yet
// has no lastAt).
export function progressOf(text, { now = Date.now(), startedAt = null, deadline = null } = {}) {
  const steps = parseToolLog(text).map((c) => ({
    tool: String(c.tool || ''),
    status: typeof c.status === 'string' ? c.status : null,
    ms: Number.isFinite(Number(c.ms)) ? Number(c.ms) : null,
    at: Number.isFinite(Number(c.end)) ? Number(c.end) : null,
    cmd: commandOf(c.args),
    err: errorOf(c),
  }));
  const last = steps.filter((x) => x.at).at(-1) || null;
  return {
    steps: steps.slice(-8),
    toolCount: steps.length,
    lastTool: last?.tool || null,
    lastAt: last?.at ? new Date(last.at).toISOString() : null,
    idleS: last?.at ? Math.max(0, Math.round((now - last.at) / 1000)) : null,
    elapsedS: Number.isFinite(startedAt) ? Math.max(0, Math.round((now - startedAt) / 1000)) : null,
    leftS: Number.isFinite(deadline) ? Math.max(0, Math.round((deadline - now) / 1000)) : null,
  };
}
// Attachments (TASK-280, one message bar): the bar adds `@<path>` for a file the dashboard's upload saved on the codebox
// (<ms>-<hex>[-stem].<ext> in the uploads folder). The Hermes host cannot read the codebox, so each one is copied into the
// bot's work folder before the turn and the bot gets that path. Only names of that exact shape, directly in `dir`.
export const UPLOAD_NAME_RE = /^\d{10,16}-[0-9a-f]{6}(?:-[A-Za-z0-9._-]{1,80})?\.[A-Za-z0-9]{1,8}$/;
export function attachedUploads(text, dir) {
  const out = [], seen = new Set(), d = String(dir || '').replace(/\/+$/, '');
  if (!d) return out;
  for (const m of String(text || '').matchAll(/(^|\s)@(\/\S+)/g)) {
    const p = m[2], i = p.lastIndexOf('/'), name = p.slice(i + 1);
    if (p.slice(0, i) !== d || !UPLOAD_NAME_RE.test(name) || seen.has(p)) continue;
    seen.add(p); out.push({ token: `@${p}`, file: p, name });
  }
  return out;
}
// -> the remote shell string that stores stdin as <work>/<id>/uploads/<name> and prints `__MCB_UP=<absolute path>`.
export function uploadCommand(id, name, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  need(UPLOAD_NAME_RE.test(name || ''), 'upload name');
  return `D=${remotePath(h.work)}/${sq(id)}/uploads && mkdir -p "$D" && cat > "$D"/${sq(name)} && cd "$D" && echo "__MCB_UP=$PWD/"${sq(name)}`;
}
export const uploadedPath = (stdout) => (/^__MCB_UP=(\/\S+)$/m.exec(String(stdout || '')) || [])[1] || null;
const profileDir = (id, h) => `${remotePath(h.home)}/profiles/${sq(profileOf(id))}`;
export function profileCreateCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  // --clone keeps the provider keys of the default profile; the bundled skills it copies are removed (a profile starts with
  // its own skills only, the shared ones come from skills.external_dirs). Hermes does not seed them again.
  return `${env(h)} ${remotePath(h.bin)} profile create ${sq(profileOf(id))} --clone --no-alias && find ${profileDir(id, h)}/skills -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +`;
}
export function profileDeleteCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  return `${env(h)} ${remotePath(h.bin)} profile delete -y ${sq(profileOf(id))} && rm -rf ${remotePath(h.work)}/${sq(id)}`;
}
// A bot's turns run in the host gateway, which keeps each profile's MCP servers in memory and reconciles them on its own
// housekeeping tick (up to two 60 s ticks after a new profile is served). A one-shot `/reload mcp` on the profile pulls its
// connectors in now, so the first message is not answered without tools. The confirmation prompt is off in every profile
// (bots-shared.js profileApply), or a one-shot turn would stop at it.
export function mcpReloadCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  return `${env(h)} timeout 120 ${remotePath(h.bin)} -p ${sq(profileOf(id))} -z ${sq('/reload mcp')}`;
}
// -> {ok, detail}: one line of Hermes' answer for the create response. The command's exit code is 0 even when it reports a
// connector that did not connect, so the text decides. Informational only: a failed reload never fails the creation.
export function reloadResult({ stdout = '', stderr = '', sshCode = 0, timedOut = false } = {}) {
  const out = String(stdout || '').trim();
  const detail = (out.split('\n').map((l) => l.trim()).filter(Boolean).pop() || (timedOut ? 'timeout' : lastLine(stderr) || `exit ${sshCode}`)).slice(0, 200);
  const ok = sshCode === 0 && !timedOut && !/reload failed|did not connect/i.test(out);
  return { ok, detail };
}
// Read-only views. Memory: MEMORY.md and USER.md; skills: every SKILL.md path under skills/ (category/name).
export function memoryReadCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  const d = profileDir(id, h);
  return `test -d ${d} || { echo "__MCB_NOPROFILE"; exit 3; }; for f in MEMORY.md USER.md; do echo "__MCB_FILE=$f"; head -c 20000 ${d}/memories/$f 2>/dev/null; echo; done`;
}
export function memoryClearCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  const d = profileDir(id, h);
  return `test -d ${d} || exit 3; for f in MEMORY.md USER.md; do test -f ${d}/memories/$f && : > ${d}/memories/$f; done; true`;
}
export function skillsListCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  const d = profileDir(id, h);
  const list = `find -L . -maxdepth 4 -name SKILL.md -printf '%h\\n' 2>/dev/null | sort | head -500`;
  return `test -d ${d} || exit 3; echo __MCB_SRC=own; (cd ${d}/skills && ${list}); echo __MCB_SRC=shared; (cd ${remotePath(h.shared)}/skills 2>/dev/null && ${list}); true`;
}
// The skills of the shared folder every bot mounts (the Shared row's Skills tab).
export function sharedSkillsCommand(h = HERMES_DEFAULTS) {
  return `cd ${remotePath(h.shared)}/skills 2>/dev/null || exit 0; echo __MCB_SRC=shared; find -L . -maxdepth 4 -name SKILL.md -printf '%h\\n' 2>/dev/null | sort | head -500`;
}
// The shared setup -> one profile: the applier reads profileApply() JSON on stdin (exit 3 = no such profile).
export function applyCommand(h = HERMES_DEFAULTS) {
  return `${env(h)} ${remotePath(h.python)} ${remotePath(h.shared)}/bin/mcb_profile_apply.py`;
}
// A text file a bot named in its reply, for the file panel (owner 2026-12-07: links and files in a bot reply open like a
// session's). The bot's files are on the Hermes host, so the host reads it: stdin {path, dirs, max} -> one JSON line,
// {path, name, b64, size} or {status, error}. A relative path is tried in each folder of `dirs` (the folder of the open
// document, the bot's repo copy, its work folder). Only a regular file under the home folder, in no hidden folder; the
// name rules (text file, no secret-like name) are checked by the dashboard before and after (file-view.js viewNameError).
const FILE_READ_PY = [
  'import json,os,sys,base64',
  'a=json.load(sys.stdin);h=os.path.realpath(os.path.expanduser("~"))',
  'def out(o):print(json.dumps(o));sys.exit(0)',
  'p=a["path"]',
  'p=os.path.join(h,p[2:]) if p.startswith("~/") else p',
  'c=[p] if os.path.isabs(p) else [os.path.join(os.path.expanduser(d),p) for d in a["dirs"] if d]',
  'f=next((x for x in c if os.path.isfile(x)),None)',
  'f or out({"status":404,"error":"no such file on the bot host"})',
  'f=os.path.realpath(f)',
  'f.startswith(h+"/") or out({"status":403,"error":"outside the home folder"})',
  'any(x.startswith(".") for x in f[len(h)+1:].split("/")) and out({"status":403,"error":"hidden folder"})',
  'os.path.isfile(f) or out({"status":404,"error":"not a file"})',
  'fh=open(f,"rb");b=fh.read(int(a["max"]));fh.close()',
  'out({"path":f,"name":os.path.basename(f),"b64":base64.b64encode(b).decode(),"size":os.stat(f).st_size})',
].join('\n');
export function fileReadCommand(h = HERMES_DEFAULTS) { return `${remotePath(h.python)} -c ${sq(FILE_READ_PY)}`; }
// The folders a relative path is looked for in, first match wins.
export function fileDirs(id, { repo = null, base = '' } = {}, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  return [String(base || '').startsWith('/') ? base : '', repo && CLONE_RE.test(repo) ? repo : '', `${h.work}/${id}`].filter(Boolean);
}

// The host-side scripts (scripts/hermes/*.py) go to <shared>/bin on stdin; the shared folders are made on the way.
export const HOST_SCRIPTS = ['mcb_ro_mcp.py', 'mcb_profile_apply.py', 'mcb_tool_log.py', 'mcb_codebox_mcp.py', 'mcb_stop_turn.py', 'mcb_claude_turn.py'];
export function installCommand(name, h = HERMES_DEFAULTS) {
  need(HOST_SCRIPTS.includes(name), 'script');
  const s = remotePath(h.shared);
  return `mkdir -p ${s}/bin ${s}/skills ${s}/docs && cat > ${s}/bin/${sq(name)}.mcb-tmp && mv ${s}/bin/${sq(name)}.mcb-tmp ${s}/bin/${sq(name)} && chmod 755 ${s}/bin/${sq(name)}`;
}
// Health and routines in one ssh call: the gateway's /api/status (loopback, no sign-in), the profile's scheduler
// heartbeat (epoch seconds, written every minute) and its scheduled jobs (cron/jobs.json).
export function healthCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  need(Number.isInteger(h.webPort), 'web port');
  const d = profileDir(id, h);
  return `test -d ${d} || exit 3; echo "__MCB_NOW=$(date +%s)"; echo "__MCB_BEAT=$(head -c 40 ${d}/cron/ticker_heartbeat 2>/dev/null)"; echo __MCB_STATUS; curl -s -m 5 http://127.0.0.1:${h.webPort}/api/status; echo; echo __MCB_JOBS; head -c 400000 ${d}/cron/jobs.json 2>/dev/null; true`;
}
export const BEAT_STALE_S = 180;
const jsonOr = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
// -> {status:'ok'|'warn'|'down', checks:[{label, ok, detail}], routines:[...]}
export function parseHealth(stdout, clean = (s) => s) {
  const out = String(stdout || '');
  const num = (k) => parseFloat((new RegExp(`^__MCB_${k}=([0-9.]+)`, 'm').exec(out) || [])[1]);
  const [, statusText = '', jobsText = ''] = /__MCB_STATUS\n([\s\S]*?)\n__MCB_JOBS\n?([\s\S]*)$/.exec(out) || [];
  const st = jsonOr(statusText, null);
  const text = (v, n = 200) => (v ? clean(String(v)).slice(0, n) : null);
  const raw = jsonOr(jobsText.trim() || '[]', null);
  const jobs = Array.isArray(raw) ? raw : raw?.jobs;
  const routines = (Array.isArray(jobs) ? jobs : []).filter((j) => j && typeof j === 'object').slice(0, 100).map((j) => ({
    id: String(j.id || ''), name: text(j.name || j.id, 80) || 'routine', schedule: text(j.schedule_display, 80),
    enabled: j.enabled !== false && j.state !== 'paused', nextRunAt: j.next_run_at || null, lastRunAt: j.last_run_at || null,
    lastStatus: text(j.last_status, 40), lastError: text(j.last_error),
  }));
  const age = Math.round(num('NOW') - num('BEAT'));
  const beating = Number.isFinite(age) && age <= BEAT_STALE_S;
  const gatewayUp = !!st && st.gateway_running !== false;
  const failed = routines.filter((r) => r.enabled && r.lastStatus && !/^(ok|success)$/i.test(r.lastStatus));
  const checks = [{ label: 'Hermes gateway', ok: gatewayUp, detail: st ? String(st.gateway_state || (gatewayUp ? 'running' : 'stopped')) : '/api/status does not answer' }];
  for (const [name, c] of Object.entries(st?.components || {})) {
    if (name !== 'gateway') checks.push({ label: name, ok: c?.status === 'ok', detail: text(c?.status, 40) || 'unknown' });
  }
  checks.push({ label: 'Scheduler heartbeat', ok: beating, detail: Number.isFinite(age) ? `${Math.max(0, age)} s ago` : 'no heartbeat' });
  if (!Array.isArray(jobs)) checks.push({ label: 'Routines', ok: false, detail: 'jobs.json cannot be read' });
  else if (failed.length) checks.push({ label: 'Routines', ok: false, detail: `last run failed: ${failed.map((r) => r.name).join(', ')}` });
  const status = !gatewayUp ? 'down' : checks.some((c) => !c.ok) || (st.overall && st.overall !== 'ok') ? 'warn' : 'ok';
  return { status, checks, routines };
}
export function soulReadCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  return `head -c 20000 ${profileDir(id, h)}/SOUL.md`;
}
// The new SOUL.md comes in on stdin and replaces the file atomically.
export function soulWriteCommand(id, h = HERMES_DEFAULTS) {
  need(ID_RE.test(id || ''), 'bot id');
  const d = profileDir(id, h);
  return `test -d ${d} || exit 3; cat > ${d}/SOUL.md.mcb-tmp && mv ${d}/SOUL.md.mcb-tmp ${d}/SOUL.md`;
}

// ---------------------------------------------------------------------------------------------------------------
// Parsing what came back
// ---------------------------------------------------------------------------------------------------------------
// -> {ok, reply, usage, sessionId, reason?}. `sshCode` is the ssh process exit code; `timedOut` our own kill.
export function parseTurn({ stdout = '', stderr = '', sshCode = 0, timedOut = false }) {
  const cut = stdout.lastIndexOf('\n__MCB_TOOLS');
  const tools = cut >= 0 ? parseToolLog(stdout.slice(cut)) : [];
  const answer = parseAnswer({ stdout: cut >= 0 ? stdout.slice(0, cut) : stdout, stderr, sshCode, timedOut });
  if (cut >= 0 && stdout.slice(cut).split('\n').includes(STOP_FAILED)) {
    answer.reason = `${answer.reason} (the agent could not be stopped and may still be working)`;
    answer.retry = false;   // a second model beside it could do the same work twice
  }
  return { ...answer, tools };
}
function parseAnswer({ stdout, stderr, sshCode, timedOut }) {
  if (timedOut) return { ok: false, reason: 'timeout: no answer in time', reply: '', usage: null };
  const m = /\n?__MCB_RC=(\d+)\s*\n?/.exec(stdout);
  if (!m) {
    const err = lastLine(stderr) || lastLine(stdout);
    if (sshCode === 255) return { ok: false, reason: `ssh: host unreachable${err ? ` (${err})` : ''}`, reply: '', usage: null };
    return { ok: false, reason: `no answer from Hermes (exit ${sshCode})${err ? `: ${err}` : ''}`, reply: '', usage: null };
  }
  const reply = stdout.slice(0, m.index).trim();
  const rc = Number(m[1]);
  let usage = null;
  const tail = stdout.slice(m.index + m[0].length).trim();
  if (tail) { try { usage = JSON.parse(tail); } catch { usage = null; } }
  const sessionId = isSessionId(usage?.session_id) ? usage.session_id : null;
  if (rc === IDLE_RC) return { ok: false, reason: `timeout: Hermes showed no activity for too long`, reply, usage, sessionId, retry: true };
  if (rc === 124) return { ok: false, reason: `timeout: Hermes did not finish in time`, reply, usage, sessionId };
  if (rc !== 0 || usage?.failed) return { ok: false, reason: `Hermes failed (exit ${rc})${usage?.turn_exit_reason ? `: ${usage.turn_exit_reason}` : ''}${reply ? `: ${reply.slice(0, 200)}` : lastLine(stderr) ? `: ${lastLine(stderr)}` : ''}`, reply, usage, sessionId, retry: rc !== 137 && !/max_iterations|budget/.test(usage?.turn_exit_reason || '') };
  if (!reply) return { ok: false, reason: 'Hermes returned an empty reply', reply, usage, sessionId, retry: true };
  return { ok: true, reply, usage, sessionId };
}
function lastLine(s) { return String(s || '').trim().split('\n').filter(Boolean).pop()?.slice(0, 200) || ''; }

export function parseMemory(stdout) {
  const out = { memory: '', user: '' };
  const parts = String(stdout || '').split(/^__MCB_FILE=/m).slice(1);
  for (const p of parts) {
    const nl = p.indexOf('\n'), name = p.slice(0, nl).trim(), body = p.slice(nl + 1).trim();
    if (name === 'MEMORY.md') out.memory = body; else if (name === 'USER.md') out.user = body;
  }
  return out;
}
// "./creative/p5js" -> {name:'p5js', category:'creative', source:'own'}. `__MCB_SRC=own|shared` lines switch the source;
// a shared skill whose name the bot also has is marked `shadowed` (the bot's own wins in Hermes).
export function parseSkills(stdout) {
  let source = 'own';
  const out = [];
  for (const raw of String(stdout || '').split('\n')) {
    const l = raw.trim().replace(/^\.\//, '');
    const m = /^__MCB_SRC=(own|shared)$/.exec(l);
    if (m) { source = m[1]; continue; }
    if (!l || l === '.') continue;
    const parts = l.split('/');
    out.push({ name: parts.at(-1), category: parts.length > 1 ? parts.slice(0, -1).join('/') : '', source });
  }
  const own = new Set(out.filter((s) => s.source === 'own').map((s) => s.name));
  return out.map((s) => (s.source === 'shared' && own.has(s.name) ? { ...s, shadowed: true } : s));
}

// ---------------------------------------------------------------------------------------------------------------
// Token usage (the session list's token chip, for a bot): the turns' tokens on the bot's primary model.
// ---------------------------------------------------------------------------------------------------------------
// One Hermes turn's token split, as stored on its message. Hermes writes these names in its --usage-file JSON;
// `model` is the model that actually served the turn (a fallback, when the primary one was down), and `apiCalls`
// (when Hermes reported it) is how many calls that turn made: the split is their sum, not one call's context.
export function usageOfTurn(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  const output = n(u.output_tokens), cacheRead = n(u.cache_read_tokens), cacheWrite = n(u.cache_write_tokens), apiCalls = n(u.api_calls);
  // Hermes' input_tokens is the whole prompt, cached part included: `input` here is the uncached remainder.
  const input = Math.max(0, n(u.input_tokens) - cacheRead - cacheWrite);
  return { model: isModel(u.model) ? u.model : null, input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite,
    ...(apiCalls ? { apiCalls } : {}) };
}

// The session row's token chip shape (public/usage.js `sessionTokenChip`) for one bot: the tokens of the turns that
// ran on its primary model over the last `days` UTC days, plus today's split. null when none burned a token.
// `turns`: the bot's stored messages ({ at, usage }).
export function usageSummary(turns = [], { model, days = 14, now = Date.now() } = {}) {
  const start = now - days * 86400000;
  const day = new Date(now).toISOString().slice(0, 10);
  let totalTokens = 0, todayTokens = 0, todayInput = 0, todayOutput = 0, todayCacheRead = 0, todayCacheWrite = 0;
  for (const m of turns) {
    const u = m?.usage;
    if (!u) continue;
    if (model && u.model && u.model !== model) continue;                 // a fallback model's turn is not the primary model's
    const at = Date.parse(m.at);
    if (!Number.isFinite(at) || at < start) continue;
    totalTokens += u.total;
    if (new Date(at).toISOString().slice(0, 10) === day) {
      todayTokens += u.total; todayInput += u.input; todayOutput += u.output; todayCacheRead += u.cacheRead; todayCacheWrite += u.cacheWrite;
    }
  }
  if (!totalTokens) return null;
  return { totalTokens, todayTokens, todayInput, todayOutput, todayCacheRead, todayCacheWrite, todayFresh: true, windowDays: days };
}

// The session's usage line, for a bot thread (the same shape session-usage.js gives the dock for a session):
//   context   the last turn's prompt (input + cache read + cache write) over the window of the model that served it;
//             Hermes reports a turn's counters summed over its API calls, so a multi-call turn is divided by
//             `apiCalls` (the average context it read) - never a guessed window for a model we do not know
//   session   every turn of the thread: in / out / cache, and the cache read share of what was asked
// `turns`: the thread's stored messages ({ at, usage }). null when nothing burned a token.
export function usageDetail(turns = [], { model = null } = {}) {
  const total = { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let last = null;
  for (const m of turns) {
    const u = m?.usage;
    if (!u) continue;
    total.tokens += u.total; total.input += u.input; total.output += u.output; total.cacheRead += u.cacheRead; total.cacheWrite += u.cacheWrite;
    const at = Date.parse(m.at);
    if (!last || (Number.isFinite(at) && at >= last.at)) last = { at: Number.isFinite(at) ? at : (last ? last.at : -Infinity), usage: u };
  }
  if (!total.tokens) return null;
  const served = last?.usage.model || model || null;
  const prompt = last ? last.usage.input + last.usage.cacheRead + last.usage.cacheWrite : 0;
  const used = prompt ? Math.round(prompt / (last.usage.apiCalls || 1)) : null;
  const win = used ? contextWindowOf(served) : null;
  const window = win && used <= win ? win : null;                    // a window smaller than what is in it is stale: show the tokens alone
  const asked = total.input + total.cacheRead + total.cacheWrite;
  return {
    agent: 'hermes',
    model: served,
    context: used == null ? null : { used, window, pct: window ? Math.min(100, Math.round((used / window) * 100)) : null },
    total,
    subagents: { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    cachePct: asked ? Math.floor((total.cacheRead / asked) * 100) : null,   // floor: never "100%" while something was not cached
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The Langfuse events of one turn (same project as the sessions: agent "hermes", the bot, its project and thread).
// ---------------------------------------------------------------------------------------------------------------
export function turnTraceEvents({ bot, thread, turnId, input, output, usage, error, startMs, endMs, model, tools = [] }, { uuid, hash, redact = (s) => s }) {
  const traceId = hash(`trace:hermes:${bot.id}:${thread}`).slice(0, 32);
  const stamp = new Date(endMs).toISOString();
  const project = bot.project || null;
  const u = usage || {};
  const split = usageOfTurn(u) || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const genId = hash(`gen:hermes:${turnId}`).slice(0, 32);
  // one span per tool call, under the turn: the arguments (redacted), the sizes, the time and the error
  const spans = tools.map((c, i) => {
    const end = Number.isFinite(c.end) ? c.end : endMs;
    const failed = c.error || (c.status && c.status !== 'ok');
    return { id: uuid(), type: 'span-create', timestamp: stamp, body: {
      id: hash(`tool:hermes:${turnId}:${i}`).slice(0, 32), traceId, parentObservationId: genId, name: `tool:${c.tool}`,
      startTime: new Date(end - (c.ms || 0)).toISOString(), endTime: new Date(end).toISOString(),
      input: redact(String(c.args || '')),
      ...(failed ? { level: 'ERROR', statusMessage: redact(String(c.error || c.status)).slice(0, 500) } : {}),
      metadata: { agent: 'hermes', bot: bot.id, tool: c.tool, argsBytes: c.argsBytes ?? null, resultBytes: c.resultBytes ?? null, durationMs: c.ms ?? null, status: c.status || null } } };
  });
  return [
    { id: uuid(), type: 'trace-create', timestamp: stamp, body: {
      id: traceId, name: `hermes:${bot.id}`, sessionId: traceId, timestamp: new Date(startMs).toISOString(),
      tags: ['agent:hermes', `bot:${bot.id}`, ...(project ? [`project:${project}`] : []), `thread:${thread}`, `model:${u.model || model}`],
      metadata: { agent: 'hermes', bot: bot.id, project, thread, session: `bot:${bot.id}` } } },
    { id: uuid(), type: 'generation-create', timestamp: stamp, body: {
      id: genId, traceId, name: 'hermes-turn',
      startTime: new Date(startMs).toISOString(), endTime: new Date(endMs).toISOString(), model: u.model || model,
      input: String(input || '').slice(0, 4000), output: String(output || '').slice(0, 8000),
      usageDetails: { input: split.input, output: split.output, cache_read: split.cacheRead, cache_creation: split.cacheWrite },
      ...(error ? { level: 'ERROR', statusMessage: String(error).slice(0, 500) } : {}),
      metadata: { agent: 'hermes', bot: bot.id, project, thread, hermesSession: u.session_id || null, apiCalls: u.api_calls ?? null, toolCalls: tools.length } } },
    ...spans,
  ];
}
