// Bots, Phase S (TASK-280): the shared setup every Hermes bot uses, plus each bot's own on top. Pure: no I/O, every rule
// is unit-tested (test/bots-shared.test.js). The service stores the shared layer in <state>/bots-shared.json (config, not
// code: the defaults below only seed that file once) and the own layer in each bot record of <state>/bots.json.
//
//   Layer   | Skills                                  | Tools (toolsets)         | Connectors (MCP)          | Personality | Models
//   Shared  | ~/hermes/shared/skills (external_dirs)  | the default on list      | shared list               | base text   | main + fallback chain
//   Own     | the profile's own skills (wins by name) | switches on / off on top | extra ones, or one off    | additions   | the bot's model replaces main
//
// Hermes keeps mcp_servers, fallback_providers and skills.external_dirs per profile only, so on every save mycodebox
// writes the merge into each profile's config.yaml and SOUL.md (profileApply). Connectors are read-only by construction:
// they run scripts/hermes/mcb_ro_mcp.py (fs | gh | http GET), which has no write tool; a connector reaches a bot only
// through its `mcp-<id>` toolset on the -t allowlist.
import { stagesOf, CLAUDE_CODE } from './bots-ladder.js';
import { createHash } from 'node:crypto';
import { TOOLSETS, PROFILE_PREFIX, ID_RE, HERMES_DEFAULTS, CLONES, MAX_GOALS, MAX_GOAL } from './bots-model.js';

export const SHARED_ROOT = '~/hermes/shared';
export const SHARED_SKILLS = `${SHARED_ROOT}/skills`;
export const SHARED_BIN = `${SHARED_ROOT}/bin`;
// `${HOME}` is expanded by Hermes when it starts an MCP server (a `~` in args is not).
export const MCP_SCRIPT = '${HOME}/hermes/shared/bin/mcb_ro_mcp.py';
export const CODEBOX_SCRIPT = '${HOME}/hermes/shared/bin/mcb_codebox_mcp.py';
// The profile .env Hermes reads for a bot is isolated from the home one, and `hermes profile create --clone` copies the
// provider keys only at creation time. A key added to the home .env later never reaches an existing profile, so a fallback
// on that provider would be skipped for a missing key. profileApply names the keys the chain needs; the host-side applier
// copies each one from the home .env into the profile .env when the profile has none (value never leaves the host).
export const PROVIDER_KEY_ENV = { minimax: 'MINIMAX_API_KEY', 'opencode-go': 'OPENCODE_GO_API_KEY', openrouter: 'OPENROUTER_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };
export { CLONES };   // the repo copies' folder (the one rule lives in bots-model.js, where a turn's cwd is built)

// Toolsets that act on the Hermes host. A read-only setup (the shared default) strips them from every bot, whatever the
// bot's own switches say.
export const WRITE_TOOLSETS = TOOLSETS.filter((t) => t.risky).map((t) => t.id);
const KNOWN = new Set(TOOLSETS.map((t) => t.id));

export const CONNECTOR_ID_RE = /^[a-z][a-z0-9]{0,19}$/;
// 'codebox' is the one connector that acts: the bot's commands, leases, branches and sessions, all through the gate on
// codebox (scripts/bot-gate.js), which holds the guards. A bot also has to be listed there (<state>/bots-gate.json).
export const KINDS = ['fs', 'gh', 'http', 'codebox'];
const TARGET_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,40}@[A-Za-z0-9][A-Za-z0-9.-]{0,100}$/;

// Attachments (2026-12-06): a file attached in the one message bar is copied to <work>/<id>/uploads on the Hermes host
// before the turn (bots-model.js uploadCommand). The one fs connector a bot has on carries that folder as a read-only
// root, so an attached .md/.txt is readable through read_file without the write-capable `file` toolset. The root name is
// what the bot passes to read_file; the absolute path in the message resolves too (mcb_ro_mcp.py).
export const UPLOADS_ROOT_NAME = 'uploads';
export const uploadsRootOf = (id) => `${HERMES_DEFAULTS.work}/${id}/${UPLOADS_ROOT_NAME}`;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const ROOT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const PATH_RE = /^~\/hermes\/[A-Za-z0-9._/-]{1,200}$/;
export const AUTH_ENV_RE = /^MCB_RO_[A-Z0-9_]{1,40}$/;   // only these names can be sent: no other secret on the VM leaves it
const BASE_RE = /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._/-]*)?$/;
const ALLOW_RE = /^\/[A-Za-z0-9._/-]{0,200}\*?$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._/:-]{0,79}$/;
export const MAX_SOUL = 20000;

// ---------------------------------------------------------------------------------------------------------------
// The seed of <state>/bots-shared.json (written once when the file is missing; the owner edits it from the Shared row).
// ---------------------------------------------------------------------------------------------------------------
export const BASE_SOUL = `You are one of the owner's mycodebox bots. You work like the owner's other sessions: you read, run, check and ship.

House rules (all bots):
- Your codebox tools are guarded. Take a lease before you drive a device and release it as soon as you are done. Code goes on your own bot/ branch, then ship_branch: never merge, deploy, restart or delete yourself. Work too big for one reply is a visible session (start_session). Without codebox tools you only read, and a change you think is needed becomes a drafted task (title, goal, done-when lines).
- The owner alone decides money, customers, deleting shared data, credentials, physical steps and force-push. A refusal is final: do not look for another way.
- A turn that changed something (a lease, a commit, a branch, a session, anything written) ends with one line: "STATUS: done — <what changed>", "STATUS: failed — <why>", "STATUS: blocked: <what stops you>", "STATUS: running: <session name>" or "STATUS: needs-owner: <the question>". A turn that only read or answered has none.
- Ground every answer in what you read: name the file and line, the commit, the issue or the endpoint you used. Say "I could not check" instead of guessing.
- Answer at the size of the question: one to three sentences for a simple one; no restating, no closing offer.
- English, plain words, short lines. Times for the owner in Paris time.
- Never print keys, tokens, IP addresses or host names.`;

// What one turn may cost (owner 2026-12-08, after turns of 150 to 390 model calls that each re-read a 120k to 220k
// prompt). Hermes ships with no cap on a turn's model calls and compacts a thread at half the model's window, which on
// a 1M window is 500k tokens: it never did. Every profile gets these instead (profileApply):
//   maxCalls          model calls in one turn; at the cap Hermes writes a summary as the reply, the owner says "continue"
//   warnAt            the share of maxCalls at which the bot is told once to wrap up
//   compressAtTokens  the thread is compacted when its prompt passes this, whatever the model's window
// The shared file may carry a `limits` object that overrides any of the three.
export const TURN_LIMITS = { maxCalls: 60, warnAt: 0.75, compressAtTokens: 80000 };
const LIMIT_RANGE = { maxCalls: [5, 500], warnAt: [0.1, 0.95], compressAtTokens: [20000, 500000] };
const limitOk = (k, v) => typeof v === 'number' && Number.isFinite(v) && v >= LIMIT_RANGE[k][0] && v <= LIMIT_RANGE[k][1] && (k === 'warnAt' || Number.isInteger(v));
export function limitsOf(shared) {
  const own = shared?.limits && typeof shared.limits === 'object' ? shared.limits : {};
  return Object.fromEntries(Object.keys(TURN_LIMITS).map((k) => [k, limitOk(k, own[k]) ? own[k] : TURN_LIMITS[k]]));
}

export function defaultShared() {
  return {
    version: 1,
    skillsDir: SHARED_SKILLS,
    readOnly: true,
    toolsets: ['todo', 'memory', 'session_search', 'skills', 'vision'],   // vision: an attached image is readable out of the box (owner 2026-12-06)
    soul: BASE_SOUL,
    connectors: [
      { id: 'housedocs', label: 'House rules (read)', kind: 'fs', roots: [{ name: 'house', path: `${SHARED_ROOT}/docs` }] },
      { id: 'github', label: 'GitHub (read)', kind: 'gh', repo: '{repo}' },
      { id: 'langfuse', label: 'Langfuse (read own traces)', kind: 'http', base: 'https://langfuse.invalid', allow: ['/api/public/traces'], enabled: false,
        note: 'needs a Langfuse read key on the Hermes host: owner decision' },
    ],
    models: {
      main: { provider: 'minimax', model: 'MiniMax-M3' },
      // A rate limit is usually account-wide (MiniMax throttles every model on the same key), so the chain leaves the
      // provider: Sonnet on the host's own Claude Code login, then Codex (owner 2026-12-08). Hermes switches only up to
      // the `claude-code` entry; the dashboard runs the rest and skips a full plan before sending (bots-ladder.js).
      fallbacks: [
        { provider: 'minimax', model: 'MiniMax-M3.1-Flash', enabled: true },
        { provider: 'claude-code', model: 'claude-sonnet-5-5', enabled: true, note: 'the host\'s Claude Code on its subscription, only the bot\'s connectors' },
        { provider: 'openai-codex', model: 'gpt-5.5', enabled: true },
      ],
    },
    // Hermes applies this as `agent.api_max_retries`, which also bounds the rebuilt-message restarts that walk the
    // fallback chain: one restart per fallback. 1 could not reach a second fallback, so a MiniMax-wide 429 ended the
    // turn on the Flash rung without ever trying OpenCode Go. Keep it at least the number of enabled fallbacks.
    retriesBeforeFallback: 2,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Validation (a connector becomes a command line on the Hermes host: every field is checked before it is written)
// ---------------------------------------------------------------------------------------------------------------
export function validateConnector(c, at = 'connector') {
  const e = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return [`${at}: must be an object`];
  if (!CONNECTOR_ID_RE.test(c.id || '')) e.push(`${at}.id: a lowercase name (a-z, 0-9, at most 20, starts with a letter)`);
  if (typeof c.label !== 'string' || !c.label.trim() || c.label.length > 60) e.push(`${at}.label: required, at most 60 characters`);
  if (!KINDS.includes(c.kind)) { e.push(`${at}.kind: one of ${KINDS.join(', ')}`); return e; }
  if (c.enabled !== undefined && typeof c.enabled !== 'boolean') e.push(`${at}.enabled: true or false`);
  if (c.note !== undefined && (typeof c.note !== 'string' || c.note.length > 200)) e.push(`${at}.note: at most 200 characters`);
  if (c.kind === 'fs') {
    if (!Array.isArray(c.roots) || !c.roots.length || c.roots.length > 5) e.push(`${at}.roots: 1 to 5 {name, path}`);
    else c.roots.forEach((r, i) => {
      if (!ROOT_NAME_RE.test(r?.name || '')) e.push(`${at}.roots.${i}.name: a lowercase name`);
      if (r?.path !== '{clone}' && !PATH_RE.test(r?.path || '')) e.push(`${at}.roots.${i}.path: "{clone}" or a folder under ~/hermes/`);
      if (/(^|\/)\.\.(\/|$)/.test(r?.path || '')) e.push(`${at}.roots.${i}.path: no ..`);
    });
    if (c.git !== undefined && typeof c.git !== 'boolean') e.push(`${at}.git: true or false`);
  }
  if (c.kind === 'gh' && c.repo !== '{repo}' && !REPO_RE.test(c.repo || '')) e.push(`${at}.repo: "{repo}" or owner/name`);
  if (c.kind === 'codebox' && !TARGET_RE.test(c.target || '')) e.push(`${at}.target: user@host of the codebox, as the Hermes host reaches it`);
  if (c.kind === 'http') {
    if (!BASE_RE.test(c.base || '')) e.push(`${at}.base: an http(s) URL`);
    const paths = (l, min) => Array.isArray(l) && l.length >= min && l.length <= 30 && l.every((p) => typeof p === 'string' && ALLOW_RE.test(p) && !p.includes('..'));
    if (!paths(c.allow, c.auth ? 0 : 1)) e.push(`${at}.allow: 1 to 30 paths like /api/health or /api/leases*`);
    if (c.auth !== undefined) {
      // a read token: only its env NAME is stored here; the value stays in the profile's .env on the VM
      const a = c.auth || {};
      if (!AUTH_ENV_RE.test(a.env || '')) e.push(`${at}.auth.env: an env var name MCB_RO_<NAME> (the token stays on the VM)`);
      if (a.header !== undefined && (!/^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(a.header) || ['host', 'cookie', 'content-length'].includes(a.header.toLowerCase()))) e.push(`${at}.auth.header: a header name`);
      if (a.scheme !== undefined && !/^[A-Za-z]{1,20}$/.test(a.scheme)) e.push(`${at}.auth.scheme: a word such as Bearer`);
      if (!paths(a.allow, 1)) e.push(`${at}.auth.allow: 1 to 30 paths read with the token`);
      const extra = Object.keys(a).filter((k) => !['env', 'header', 'scheme', 'allow'].includes(k));
      if (extra.length) e.push(`${at}.auth: unknown ${extra.join(', ')} (never put a token here)`);
    }
  }
  return e;
}

function validateModel(m, at) {
  const e = [];
  if (!m || typeof m !== 'object') return [`${at}: {provider, model}`];
  if (!PROVIDER_RE.test(m.provider || '')) e.push(`${at}.provider: a lowercase provider id`);
  if (!MODEL_RE.test(m.model || '')) e.push(`${at}.model: a model name`);
  if (m.enabled !== undefined && typeof m.enabled !== 'boolean') e.push(`${at}.enabled: true or false`);
  if (m.note !== undefined && (typeof m.note !== 'string' || m.note.length > 200)) e.push(`${at}.note: at most 200 characters`);
  return e;
}

const idsUnique = (list, at) => { const s = new Set(), e = []; for (const c of list || []) { if (s.has(c?.id)) e.push(`${at}: duplicate id "${c.id}"`); s.add(c?.id); } return e; };

export function validateShared(cfg) {
  const e = [];
  if (!cfg || typeof cfg !== 'object') return ['shared: must be an object'];
  if (cfg.version !== 1) e.push('version: must be 1');
  if (cfg.skillsDir !== SHARED_SKILLS) e.push(`skillsDir: must be ${SHARED_SKILLS}`);
  if (typeof cfg.readOnly !== 'boolean') e.push('readOnly: true or false');
  if (!Array.isArray(cfg.toolsets) || cfg.toolsets.some((t) => !KNOWN.has(t))) e.push('toolsets: known toolset ids only');
  if (typeof cfg.soul !== 'string' || cfg.soul.length > MAX_SOUL) e.push(`soul: text, at most ${MAX_SOUL} characters`);
  if (!Array.isArray(cfg.connectors) || cfg.connectors.length > 20) e.push('connectors: a list (at most 20)');
  else { cfg.connectors.forEach((c, i) => e.push(...validateConnector(c, `connectors.${i}`))); e.push(...idsUnique(cfg.connectors, 'connectors')); }
  e.push(...validateModel(cfg.models?.main, 'models.main'));
  if (cfg.models?.main?.provider === CLAUDE_CODE) e.push(`models.main.provider: ${CLAUDE_CODE} is a fallback only`);
  if (!Array.isArray(cfg.models?.fallbacks) || cfg.models.fallbacks.length > 5) e.push('models.fallbacks: a list (at most 5)');
  else cfg.models.fallbacks.forEach((f, i) => e.push(...validateModel(f, `models.fallbacks.${i}`)));
  if (cfg.limits !== undefined) {
    if (!cfg.limits || typeof cfg.limits !== 'object' || Array.isArray(cfg.limits)) e.push('limits: an object');
    else for (const [k, v] of Object.entries(cfg.limits)) {
      if (!LIMIT_RANGE[k]) e.push(`limits.${k}: unknown`);
      else if (!limitOk(k, v)) e.push(`limits.${k}: ${LIMIT_RANGE[k][0]} to ${LIMIT_RANGE[k][1]}`);
    }
  }
  if (cfg.retriesBeforeFallback !== undefined && !(Number.isInteger(cfg.retriesBeforeFallback) && cfg.retriesBeforeFallback >= 0 && cfg.retriesBeforeFallback <= 5)) e.push('retriesBeforeFallback: 0 to 5');
  return e;
}

// The own-layer fields of a Hermes bot record (checked by validateHermesBot through boards-config.js).
export function validateOwn(b) {
  const e = [];
  for (const k of ['toolsetsOn', 'toolsetsOff']) if (b[k] !== undefined && (!Array.isArray(b[k]) || b[k].some((t) => !KNOWN.has(t)))) e.push(`${k}: known toolset ids only`);
  if (b.connectors !== undefined) {
    if (!Array.isArray(b.connectors) || b.connectors.length > 10) e.push('connectors: a list (at most 10)');
    else { b.connectors.forEach((c, i) => e.push(...validateConnector(c, `connectors.${i}`))); e.push(...idsUnique(b.connectors, 'connectors')); }
  }
  if (b.connectorsOff !== undefined && (!Array.isArray(b.connectorsOff) || b.connectorsOff.some((x) => !CONNECTOR_ID_RE.test(x)))) e.push('connectorsOff: connector ids');
  if (b.soulOwn !== undefined && (typeof b.soulOwn !== 'string' || b.soulOwn.length > MAX_SOUL)) e.push(`soulOwn: text, at most ${MAX_SOUL} characters`);
  if (b.goals !== undefined && (!Array.isArray(b.goals) || b.goals.length > MAX_GOALS || b.goals.some((g) => typeof g !== 'string' || g.length > MAX_GOAL))) e.push(`goals: at most ${MAX_GOALS} lines of ${MAX_GOAL} characters`);
  if (b.repo !== undefined && b.repo !== null) {
    if (!REPO_RE.test(b.repo?.github || '')) e.push('repo.github: owner/name');
    if (!PATH_RE.test(b.repo?.clone || '') || !String(b.repo.clone).startsWith(`${CLONES}/`)) e.push(`repo.clone: a folder under ${CLONES}/`);
  }
  return e;
}

// ---------------------------------------------------------------------------------------------------------------
// The merge
// ---------------------------------------------------------------------------------------------------------------
// The own switches of a legacy record (a full `toolsets` list from before Phase S) against the shared list.
function ownSwitches(shared, bot) {
  if (bot.toolsetsOn || bot.toolsetsOff || !Array.isArray(bot.toolsets)) return { on: bot.toolsetsOn || [], off: bot.toolsetsOff || [] };
  return overridesFrom(shared, bot.toolsets);
}

// -> [{id, label, risky, on, source}] in the canonical order. source: 'shared' (the shared list decides), 'own' (the bot's
// switch decides), 'blocked' (a write toolset while the setup is read-only: off for every bot).
export function toolsetView(shared, bot = {}) {
  const base = new Set(shared.toolsets || []);
  const { on, off } = ownSwitches(shared, bot);
  const onS = new Set(on), offS = new Set(off);
  return TOOLSETS.map((t) => {
    if (shared.readOnly && WRITE_TOOLSETS.includes(t.id)) return { ...t, on: false, source: 'blocked' };
    if (onS.has(t.id) && !base.has(t.id)) return { ...t, on: true, source: 'own' };
    if (offS.has(t.id) && base.has(t.id)) return { ...t, on: false, source: 'own' };
    return { ...t, on: base.has(t.id), source: 'shared' };
  });
}

// A full list chosen in the bot's Tools tab -> the own switches against the shared list (only the differences are kept).
export function overridesFrom(shared, list) {
  const want = new Set((list || []).filter((t) => KNOWN.has(t)));
  const base = new Set(shared.toolsets || []);
  return { on: TOOLSETS.map((t) => t.id).filter((id) => want.has(id) && !base.has(id)), off: TOOLSETS.map((t) => t.id).filter((id) => base.has(id) && !want.has(id)) };
}

// -> [{...connector, source:'shared'|'own', on, off?:'bot'|'shared'|'repo'|'clone', inert?:'gate'}]. An own connector
// with a shared id replaces it. The first fs connector on for a bot also carries its uploaded files (`uploads: true`), a
// read-only root outside the shared/own lists: the setup cannot switch it off.
// `codeboxGate` (the ids bots-gate.json lists, or null when not checked) marks a codebox connector `inert:'gate'` for a
// bot that is not listed: the connector is on and starts, but its every call is refused until the bot is listed. The view
// says so instead of leaving a bare "on".
// `repoReady: false` comes from the host (the bot's repo copy is not there): an `fs` connector on `{clone}` is then off
// with off:'clone' until the copy exists, so a turn never reaches for a root that is not mounted. A `gh` connector only
// needs the owner/name, not the local copy, and stays on.
export function connectorView(shared, bot = {}, codeboxGate = null, { repoReady = true } = {}) {
  const own = bot.connectors || [];
  const ownIds = new Set(own.map((c) => c.id));
  const offIds = new Set(bot.connectorsOff || []);
  const needsRepo = (c) => (c.kind === 'gh' && c.repo === '{repo}') || (c.kind === 'fs' && c.roots.some((r) => r.path === '{clone}'));
  const gateOk = codeboxGate == null || (typeof codeboxGate.has === 'function' ? codeboxGate.has(bot.id) : Array.isArray(codeboxGate) && codeboxGate.includes(bot.id));
  const needsClone = (c) => c.kind === 'fs' && (c.roots || []).some((r) => r.path === '{clone}');
  const row = (c, source) => {
    const why = c.enabled === false ? 'disabled' : offIds.has(c.id) ? 'bot'
      : needsRepo(c) && !bot.repo ? 'repo'
      : needsClone(c) && repoReady === false ? 'clone' : null;
    const inert = c.kind === 'codebox' && !gateOk ? { inert: 'gate' } : {};
    return { ...c, source, on: !why, ...(why ? { off: why } : {}), ...inert };
  };
  const rows = [...(shared.connectors || []).filter((c) => !ownIds.has(c.id)).map((c) => row(c, 'shared')), ...own.map((c) => row(c, 'own'))];
  if (!ID_RE.test(bot?.id || '')) return rows;
  const host = rows.find((c) => c.on && c.kind === 'fs' && !(c.roots || []).some((r) => r?.name === UPLOADS_ROOT_NAME));
  return host ? rows.map((c) => (c === host ? { ...c, uploads: true } : c)) : rows;
}

// One connector -> its Hermes mcp_servers entry, placeholders resolved with the bot's repo.
export function mcpEntry(c, bot = {}) {
  // a command may wait for a lease or run for minutes
  if (c.kind === 'codebox') return { command: 'python3', args: [CODEBOX_SCRIPT, '--bot', bot.id, '--target', c.target], timeout: 300, connect_timeout: 20 };
  const fill = (s) => String(s).replace('{clone}', bot.repo?.clone || '').replace('{repo}', bot.repo?.github || '');
  let args;
  if (c.kind === 'fs') {
    const roots = c.roots.flatMap((r) => ['--root', `${r.name}=${fill(r.path)}`]);
    if (c.uploads && ID_RE.test(bot?.id || '')) roots.push('--root', `${UPLOADS_ROOT_NAME}=${uploadsRootOf(bot.id)}`);
    args = ['fs', ...roots, ...(c.git ? ['--git'] : [])];
  }
  else if (c.kind === 'gh') args = ['gh', '--repo', fill(c.repo)];
  else {
    args = ['http', '--base', c.base, ...c.allow.flatMap((p) => ['--allow', p])];
    if (c.auth) {
      args.push('--auth-env', c.auth.env, ...c.auth.allow.flatMap((p) => ['--auth-allow', p]));
      if (c.auth.header) args.push('--auth-header', c.auth.header);
      if (c.auth.scheme) args.push('--auth-scheme', c.auth.scheme);
      // Hermes fills ${VAR} from the profile's .env when it starts the server; unset, the literal stays and the script refuses
      return { command: 'python3', args: [MCP_SCRIPT, ...args], env: { [c.auth.env]: `\${${c.auth.env}}` }, timeout: 60, connect_timeout: 20 };
    }
  }
  return { command: 'python3', args: [MCP_SCRIPT, ...args], timeout: 60, connect_timeout: 20 };
}

// -> {main, fallbacks:[{...,enabled}], source} — the bot's own model replaces the shared main; the fallbacks are shared.
export function modelChain(shared, bot = {}) {
  const m = shared.models || {};
  const main = bot.model ? { provider: bot.provider || m.main?.provider || 'minimax', model: bot.model } : { ...m.main };
  const source = bot.model && bot.model !== m.main?.model ? 'own' : 'shared';
  return { main, source, fallbacks: (m.fallbacks || []).map((f) => ({ ...f, enabled: f.enabled !== false })) };
}

// The goals block of SOUL.md: the bot's own goals, and where its repo keeps the project's (read when asked, they evolve).
// It is generated, so the markers let a pull from Hermes drop it instead of copying it into the personality.
const GOALS_RE = /\n*<!-- mcb-goals -->[\s\S]*?<!-- \/mcb-goals -->\n*/g;
export function goalsBlock(bot = {}) {
  const own = bot.goals || [];
  if (!own.length && !bot.repo) return '';
  const lines = ['## Your goals', '', ...(own.length ? own.map((g) => `- ${g}`) : ['No goals of your own are set yet.'])];
  if (bot.repo) lines.push('', 'The project\'s goals are separate and change over time. When asked about goals, also read them from your repo now: docs/goals/README.md or docs/GOALS.md (else follow AGENTS.md or docs/INDEX.md). Say which are yours and which are the project\'s.');
  return `<!-- mcb-goals -->\n${lines.join('\n')}\n<!-- /mcb-goals -->`;
}

// How a bot asks the owner to choose (owner 2026-12-08): the dashboard turns this block into a dialog of buttons
// (public/bot-choices.js). Its shape is Claude Code's AskUserQuestion input, so nothing new to learn. Generated like the
// goals block: every profile gets it, and a pull from Hermes drops it.
const CHOICES_RE = /\n*<!-- mcb-choices -->[\s\S]*?<!-- \/mcb-choices -->\n*/g;
export const CHOICES_BLOCK = `<!-- mcb-choices -->
## Asking the owner to choose

When you need the owner to pick between options, end your reply with one fenced block the dashboard shows as buttons (the owner can always type another answer):

\`\`\`choices
{"questions":[{"question":"Public or private repo?","header":"Visibility","multiSelect":false,"options":[{"label":"Private","description":"flip to public later"},{"label":"Public"}]}]}
\`\`\`

Valid JSON on its own lines; 1 to 6 questions, 2 to 8 options each, labels of a few words, the recommended option first. multiSelect true lets the owner pick several. The answer comes back as your next message: the picked label, or one "<header>: <answer>" line per question. Do not repeat the options as a list in the text above the block.
<!-- /mcb-choices -->`;

// What keeps a turn cheap (owner 2026-12-08): every model call re-reads the whole thread, so a bot that polls or reads
// whole files pays the thread again each time. Generated like the choices block: every profile gets it, a pull drops it.
const COST_RE = /\n*<!-- mcb-cost -->[\s\S]*?<!-- \/mcb-cost -->\n*/g;
export const COST_BLOCK = `<!-- mcb-cost -->
## Keeping a turn cheap

Each of your tool calls makes the model read this whole thread again, so the number of calls is what a turn costs.

- Never poll. To wait for a job, use one run_command that blocks until it ends (timeout_s up to 240), for example: until [ -f done.flag ]; do sleep 5; done. Not finished after two such waits: stop, and end with "STATUS: running: <what runs, and the one command that checks it>". The owner will ask again.
- Read what you need, not the file: search first, then read_file with offset and limit around the hit. Ask a command for its last lines or a count, not its full output.
- Batch. Calls that do not depend on each other go out together in one step: several entries in the calls list of tool_call, or several tool calls in one message. Three files to read or three searches is one step, not three. Shell steps that belong together are one run_command joined with && (lint, test and build in one), and one edit per file, not five.
- Skills are long: view a skill once, only when the task needs it, and never list all skills to look around.
- Work that needs more than about 40 tool calls is a visible session (start_session), not this reply.
<!-- /mcb-cost -->`;

export function soulOf(shared, bot = {}) {
  const own = String(bot.soulOwn || '').trim();
  // soulFull = edited whole in Hermes: the profile's text is the bot's, the shared base is not prepended
  const base = bot.soulFull ? '' : String(shared.soul || '').trim();
  return `${[base, goalsBlock(bot), CHOICES_BLOCK, COST_BLOCK, own && (bot.soulFull ? own : `## This bot\n\n${own}`)].filter(Boolean).join('\n\n')}\n`;
}

const sha = (t) => createHash('sha1').update(String(t)).digest('hex');
// Two-way sync of one field between a bot record (own) and its Hermes profile (theirs), against base = what mycodebox last
// wrote into the profile. Hermes changed it and mycodebox did not: Hermes wins; both changed: the newer edit wins; no base
// (a profile written before this rule): mycodebox wins as before. -> {value, source: 'own'|'hermes'}
export function mergeField({ base, own, theirs, ownAt = 0, theirsAt = 0 }) {
  if (base === undefined || theirs === undefined || theirs === base || theirs === own) return { value: own, source: 'own' };
  if (own === base) return { value: theirs, source: 'hermes' };
  return theirsAt > ownAt ? { value: theirs, source: 'hermes' } : { value: own, source: 'own' };
}

// A bot + what the profile holds now ({model, soul, modelAt, soulAt}, times in ms) -> {bot, pulled:[...]}: the bot record with
// the Hermes-side edits taken in (model, personality). `applied` is the baseline: what the last push wrote.
export function reconcileBot(shared, bot, cur) {
  const ap = bot.applied || {};
  const at = bot.ownAt || {};
  const next = { ...bot };
  const pulled = [];
  const m = mergeField({ base: ap.model, own: modelChain(shared, bot).main.model, theirs: cur?.model || undefined, ownAt: at.model, theirsAt: cur?.modelAt });
  if (m.source === 'hermes') {
    if (m.value === shared.models?.main?.model) delete next.model; else next.model = m.value;
    pulled.push('model');
  }
  const s = mergeField({ base: ap.soul, own: sha(soulOf(shared, bot)), theirs: typeof cur?.soul === 'string' ? sha(cur.soul) : undefined, ownAt: at.soul, theirsAt: cur?.soulAt });
  if (s.source === 'hermes') {
    const text = cur.soul.replace(GOALS_RE, '\n\n').replace(CHOICES_RE, '\n\n').replace(COST_RE, '\n\n').trim(), base = String(shared.soul || '').trim();
    if (base && text.startsWith(base)) { next.soulOwn = text.slice(base.length).replace(/^\s*## This bot\s*/, '').trim(); delete next.soulFull; }
    else { next.soulOwn = text; next.soulFull = true; }
    pulled.push('personality');
  }
  return { bot: next, pulled };
}

// What the profile holds after a push of this bot: the baseline for the next merge.
export const appliedOf = (shared, bot) => ({ model: modelChain(shared, bot).main.model, soul: sha(soulOf(shared, bot)) });   // soul as a hash: bots.json stays small

// -> the toolsets passed with -t on each turn: the effective built-in toolsets plus `mcp-<id>` for every connector on.
export function effectiveToolsets(shared, bot = {}) {
  const ts = toolsetView(shared, bot).filter((t) => t.on).map((t) => t.id);
  return [...ts, ...connectorView(shared, bot).filter((c) => c.on).map((c) => `mcp-${c.id}`)];
}

// -> the JSON the host-side applier (scripts/hermes/mcb_profile_apply.py) reads on stdin for one profile.
export function profileApply(shared, bot) {
  if (!ID_RE.test(bot?.id || '')) throw new Error('invalid bot id');
  const chain = modelChain(shared, bot);
  // Hermes switches only within the ladder's first stage; the later ones are the dashboard's (bots-ladder.js)
  const [main, ...inTurn] = stagesOf(chain)[0].kind === 'hermes' ? stagesOf(chain)[0].models : [chain.main];
  const later = stagesOf(chain).slice(1).filter((s) => s.kind === 'hermes').flatMap((s) => s.models);
  const limits = limitsOf(shared);
  const servers = {};
  const checkEnv = [];
  for (const c of connectorView(shared, bot)) if (c.on) { servers[c.id] = mcpEntry(c, bot); if (c.auth) checkEnv.push(c.auth.env); }
  return {
    profile: `${PROFILE_PREFIX}${bot.id}`,
    checkEnv,   // the host answers which of these names are set (never a value)
    // key names (never values) the chain runs on: the applier seeds a missing one in the profile .env from the home one
    seedEnv: [...new Set([main, ...inTurn, ...later].map((m) => m.provider)
      .map((p) => PROVIDER_KEY_ENV[p]).filter(Boolean))],
    set: {
      'skills.external_dirs': [shared.skillsDir || SHARED_SKILLS],
      mcp_servers: servers,
      model: { default: chain.main.model, provider: chain.main.provider },
      fallback_providers: inTurn,
      'agent.api_max_retries': Number.isInteger(shared.retriesBeforeFallback) ? shared.retriesBeforeFallback : 1,
      // the cost of one turn (TURN_LIMITS): a cap on its model calls with a wrap-up notice, and a compaction point in tokens
      'agent.max_turns': limits.maxCalls,
      'agent.budget_warning_ratio': limits.warnAt,
      'compression.threshold_tokens': limits.compressAtTokens,
      // mycodebox issues `/reload mcp` on a new bot (bots-service create): the prompt would stop it in a one-shot turn
      'approvals.mcp_reload_confirm': false,
      'hooks.post_tool_call': [{ command: `${SHARED_BIN}/mcb_tool_log.py`, timeout: 10 }],
    },
    soul: soulOf(shared, bot),
  };
}

// The Shared row's patch -> {ok, patch} | {ok:false, errors}. Only these keys are ever written.
export function sharedPatch(cur, body = {}) {
  const next = { ...cur };
  // known ids are put in the canonical order; an unknown one is kept so validateShared refuses the patch
  if ('toolsets' in body) next.toolsets = Array.isArray(body.toolsets) && body.toolsets.every((t) => KNOWN.has(t)) ? TOOLSETS.map((t) => t.id).filter((id) => body.toolsets.includes(id)) : body.toolsets;
  if ('soul' in body) next.soul = String(body.soul ?? '');
  if ('connectors' in body) next.connectors = body.connectors;
  if ('readOnly' in body) next.readOnly = body.readOnly;
  if ('models' in body) next.models = body.models;
  if ('retriesBeforeFallback' in body) next.retriesBeforeFallback = body.retriesBeforeFallback;
  if ('limits' in body) next.limits = body.limits;
  const errors = validateShared(next);
  return errors.length ? { ok: false, errors } : { ok: true, patch: next };
}
