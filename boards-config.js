// Config loaders + validation for Boards and Bots (DEV plan §2, ticket T04, criterion A6).
// Real files live in the state dir (<state>/boards.json, <state>/bots.json), never in the public repo; the committed
// config/*.example.json files hold the shape with fake values and are only used by tests. Neither file may hold a secret:
// secrets go to <state>/secrets/ (secrets-store.js) and are referenced by name (`secretRef`).
import fs from 'node:fs';
import path from 'node:path';
import { validateHermesBot, RESERVED_IDS } from './bots-model.js';
import { validateOwn } from './bots-shared.js';

export const CANONICAL = ['Backlog', 'To do', 'In progress', 'In review', 'Done'];
export const BOT_TYPES = ['native', 'local', 'remote-cli', 'webhook', 'hermes'];
export const REPLY_CHANNELS = ['http-callback', 'github-issue-comments'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const LOGIN_RE = /^[A-Za-z0-9-]{1,39}$/;
const REF_RE = /^[a-z0-9][a-z0-9._-]{0,63}:[A-Za-z0-9._-]{1,64}$/;
const SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
// A key whose name says it holds a secret, or a value shaped like one, is refused in these files.
const SECRET_KEY_RE = /^(?:token|key|apikey|api_key|secret|password|passwd|bearer|webhookkey|webhookurl|url)$/i;
const SECRET_VALUE_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|Bearer\s+\S{8,})/;

function where(p) { return p.join('.') || '(root)'; }
// Error messages quote the bad value to help the owner fix it; boards-bots-routes.js redacts every answer, so a pasted token never
// comes back in clear.

// Walk the parsed JSON and report any field that looks like it carries a secret.
function secretLeaks(v, p = [], out = []) {
  if (typeof v === 'string') { if (SECRET_VALUE_RE.test(v)) out.push(`${where(p)}: looks like a secret; store it in <state>/secrets/ and reference it with secretRef`); }
  else if (Array.isArray(v)) v.forEach((x, i) => secretLeaks(x, [...p, i], out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (SECRET_KEY_RE.test(k)) out.push(`${where([...p, k])}: secrets never live in this file; use secretRef "<file>:<entry>"`);
      else secretLeaks(x, [...p, k], out);
    }
  }
  return out;
}

function checkVersion(cfg, errs) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) { errs.push('(root): must be a JSON object'); return false; }
  if (cfg.version !== 1) errs.push(`version: must be 1 (got ${JSON.stringify(cfg.version)})`);
  return true;
}

// -> string[] of precise errors ("boards.2.repo: must be owner/name"), empty when valid.
export function validateBoards(cfg) {
  const errs = [];
  if (!checkVersion(cfg, errs)) return errs;
  if (cfg.refreshSeconds !== undefined && !(Number.isInteger(cfg.refreshSeconds) && cfg.refreshSeconds >= 15 && cfg.refreshSeconds <= 3600)) errs.push('refreshSeconds: must be an integer between 15 and 3600');
  if (!Array.isArray(cfg.boards)) { errs.push('boards: must be an array'); return errs; }
  const seen = new Set();
  cfg.boards.forEach((b, i) => {
    const at = (k) => `boards.${i}${k ? '.' + k : ''}`;
    if (!b || typeof b !== 'object') { errs.push(`${at()}: must be an object`); return; }
    if (!ID_RE.test(b.id || '')) errs.push(`${at('id')}: must be a lowercase slug (a-z, 0-9, -)`);
    else if (seen.has(b.id)) errs.push(`${at('id')}: duplicate id "${b.id}"`); else seen.add(b.id);
    if (typeof b.label !== 'string' || !b.label.trim()) errs.push(`${at('label')}: required`);
    if (!b.owner || !['user', 'org'].includes(b.owner.type)) errs.push(`${at('owner.type')}: must be "user" or "org"`);
    if (!LOGIN_RE.test(b.owner?.login || '')) errs.push(`${at('owner.login')}: must be a GitHub login`);
    if (!(Number.isInteger(b.number) && b.number > 0)) errs.push(`${at('number')}: must be a positive integer`);
    if (!REPO_RE.test(b.repo || '')) errs.push(`${at('repo')}: must be owner/name (got ${JSON.stringify(b.repo ?? null)})`);
    if (b.writable !== undefined && typeof b.writable !== 'boolean') errs.push(`${at('writable')}: must be true or false`);
    const al = b.statusAliases;
    if (!al || typeof al !== 'object' || Array.isArray(al)) errs.push(`${at('statusAliases')}: must map each of ${CANONICAL.join(', ')} to a list of option names`);
    else {
      for (const c of CANONICAL) if (!Array.isArray(al[c]) || al[c].some((n) => typeof n !== 'string' || !n.trim())) errs.push(`${at('statusAliases')}."${c}": must be a list of option names (an empty list means "not on this board")`);
      for (const k of Object.keys(al)) if (!CANONICAL.includes(k)) errs.push(`${at('statusAliases')}."${k}": unknown column; use ${CANONICAL.join(', ')}`);
      const names = CANONICAL.flatMap((c) => (Array.isArray(al[c]) ? al[c].map((n) => [c, String(n).toLowerCase()]) : []));
      const by = new Map();
      for (const [c, n] of names) { if (by.has(n) && by.get(n) !== c) errs.push(`${at('statusAliases')}: option "${n}" is mapped to both "${by.get(n)}" and "${c}"`); by.set(n, c); }
    }
  });
  errs.push(...secretLeaks(cfg));
  return errs;
}

export function validateBots(cfg, { allowReserved = false } = {}) {
  const errs = [];
  if (!checkVersion(cfg, errs)) return errs;
  if (!Array.isArray(cfg.bots)) { errs.push('bots: must be an array'); return errs; }
  const seen = new Set();
  cfg.bots.forEach((b, i) => {
    const at = (k) => `bots.${i}${k ? '.' + k : ''}`;
    if (!b || typeof b !== 'object') { errs.push(`${at()}: must be an object`); return; }
    if (!ID_RE.test(b.id || '')) errs.push(`${at('id')}: must be a lowercase slug (a-z, 0-9, -)`);
    else if (seen.has(b.id)) errs.push(`${at('id')}: duplicate id "${b.id}"`);
    else { seen.add(b.id); if (!allowReserved && RESERVED_IDS.includes(b.id) && b.type !== 'hermes') errs.push(`${at('id')}: "${b.id}" is reserved`); }   // Hermes bots check it in validateHermesBot
    if (typeof b.label !== 'string' || !b.label.trim()) errs.push(`${at('label')}: required`);
    if (!BOT_TYPES.includes(b.type)) { errs.push(`${at('type')}: must be one of ${BOT_TYPES.join(', ')}`); return; }
    if ((b.type === 'native' || b.type === 'local') && !(typeof b.agent === 'string' && /^[a-z0-9-]+$/.test(b.agent))) errs.push(`${at('agent')}: required (the agent CLI: claude, codex, minimax, opencode)`);
    if (b.type === 'remote-cli') {
      // OpenClaw over SSH (Phase E / TE1): one OpenClaw agent per mycodebox bot, because the CLI ignores --session-id.
      if (!SSH_HOST_RE.test(b.sshHost || '')) errs.push(`${at('sshHost')}: required, an ssh alias (letters, digits, . _ -)`);
      if (b.cli !== 'openclaw') errs.push(`${at('cli')}: must be "openclaw" (the only remote CLI evaluated so far)`);
      if (!ID_RE.test(b.remoteAgent || '')) errs.push(`${at('remoteAgent')}: required, the dedicated remote agent id (never the owner's "main")`);
      else if (b.remoteAgent === 'main') errs.push(`${at('remoteAgent')}: "main" is the owner's own chat session; create a dedicated agent`);
    }
    if (b.type === 'hermes') {
      // One Hermes profile per bot on the Hermes host (DEV plan §6.4); `host` is an ssh alias, default GHOSTY_HERMES_HOST.
      for (const e of validateHermesBot(b)) { if (allowReserved && /^id: ".*" is reserved$/.test(e)) continue; errs.push(`${at()}.${e}`); }
      for (const e of validateOwn(b)) errs.push(`${at()}.${e}`);
      if (b.host !== undefined && !SSH_HOST_RE.test(b.host)) errs.push(`${at('host')}: an ssh alias (letters, digits, . _ -)`);
    }
    if (b.type === 'webhook') {
      if (!REF_RE.test(b.secretRef || '')) errs.push(`${at('secretRef')}: required, "<secrets file>:<entry>" (the URL and key live in <state>/secrets/)`);
      if (b.replyChannel !== undefined && !REPLY_CHANNELS.includes(b.replyChannel)) errs.push(`${at('replyChannel')}: must be one of ${REPLY_CHANNELS.join(', ')}`);
      // A Grok Bot agent (webhook-bots.js): project null = under Bots, else its project group; model/badge = the row's label.
      if (b.project !== undefined && b.project !== null && !(typeof b.project === 'string' && b.project.trim() && b.project.length <= 60)) errs.push(`${at('project')}: null or a project name (at most 60 characters)`);
      for (const k of ['model', 'badge']) if (b[k] !== undefined && !(typeof b[k] === 'string' && b[k].trim() && b[k].length <= 40)) errs.push(`${at(k)}: a short label (at most 40 characters)`);
      if (b.callbackUrl !== undefined) { let ok = false; try { ok = /^https?:$/.test(new URL(b.callbackUrl).protocol); } catch {} if (!ok) errs.push(`${at('callbackUrl')}: an http(s) URL (leave it out to use <public URL>/api/bots/<id>/reply)`); }
      if (b.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(b.color))) errs.push(`${at('color')}: a #rrggbb colour`);
    }
    if (b.roles !== undefined && (typeof b.roles !== 'object' || Array.isArray(b.roles) || Object.values(b.roles).some((v) => typeof v !== 'string'))) errs.push(`${at('roles')}: must map a role name to a provider id`);
  });
  errs.push(...secretLeaks(cfg));
  return errs;
}

// Load <state>/<name>.json. A missing file is an empty, valid config (the feature shows its empty state).
// -> {ok:true, config, missing?} | {ok:false, errors:[...]}
function load(stateDir, name, empty, validate) {
  const file = path.join(stateDir, name);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return { ok: true, config: empty, missing: true };
    return { ok: false, errors: [`${name}: unreadable (${err.code})`] };
  }
  let cfg;
  try { cfg = JSON.parse(text); } catch (err) { return { ok: false, errors: [`${name}: not valid JSON (${err.message})`] }; }
  const errors = validate(cfg).map((e) => `${name}: ${e}`);
  return errors.length ? { ok: false, errors } : { ok: true, config: cfg };
}

export const loadBoards = (stateDir) => load(stateDir, 'boards.json', { version: 1, refreshSeconds: 60, boards: [] }, validateBoards);
export const loadBots = (stateDir) => load(stateDir, 'bots.json', { version: 1, bots: [] }, validateBots);
