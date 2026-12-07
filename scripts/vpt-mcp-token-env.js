#!/usr/bin/env node
// Keep the VirtualPyTest MCP bearer token out of ~/.claude.json (shared-infra suggestion 2): the entries hold an
// environment reference, `Authorization: Bearer ${VPT_MCP_TOKEN:-}`, and the value lives in
// ~/.config/agent-home/secrets.env (mode 0600, never synced, never printed by this script).
//
//   node vpt-mcp-token-env.js              list the entries that still hold the token, change nothing
//   node vpt-mcp-token-env.js --apply      write the secret file and switch the entries to the reference
//
// An entry is a project MCP server whose name starts with `virtualpytest` and whose Authorization header is a
// literal `Bearer <token>`. When every entry holds the same token the file gets VPT_MCP_TOKEN; when they differ
// each gets its own name (VPT_MCP_TOKEN_VIRTUALPYTEST_PROD, ...). The edit goes through `claude mcp` (a running
// session rewrites ~/.claude.json by itself); a failed add puts the old entry back. Idempotent.
//
// The variable must be in the environment of the `claude` process: cbsession sources this file before it starts
// a session. A manual shell needs `set -a; . ~/.config/agent-home/secrets.env; set +a` first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PREFIX = 'virtualpytest';
export const BASE_VAR = 'VPT_MCP_TOKEN';
export const LITERAL_RE = /^Bearer\s+(\S+)$/;

export const secretsFile = (home = os.homedir(), env = process.env) =>
  env.AGENT_HOME_SECRETS || path.join(home, '.config', 'agent-home', 'secrets.env');

// True when the value is a literal Bearer token (not already an environment reference).
export function isLiteralBearer(value) {
  if (typeof value !== 'string' || value.includes('${')) return false;
  return LITERAL_RE.test(value);
}

// The entries of the project MCP servers named virtualpytest[..] that still hold a literal token.
export function plan(claudeJson, prefix = PREFIX) {
  const out = [];
  for (const [dir, proj] of Object.entries(claudeJson?.projects || {})) {
    for (const [name, e] of Object.entries(proj?.mcpServers || {})) {
      if (!name.startsWith(prefix) || !e || e.type !== 'http' || typeof e.url !== 'string') continue;
      const auth = e.headers?.Authorization;
      if (!isLiteralBearer(auth)) continue;
      out.push({ dir, name, url: e.url, headers: { ...e.headers }, token: LITERAL_RE.exec(auth)[1] });
    }
  }
  return out;
}

// The environment variable one entry uses: the shared name when all tokens agree, else one per server.
export function envNameFor(name, tokens) {
  if (new Set(tokens).size <= 1) return BASE_VAR;
  return `${BASE_VAR}_${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

// The variable of each entry. Names are stable; a second entry of the same server name with another token gets
// a numbered suffix so one token never overwrites another.
export function varNamesFor(entries) {
  const tokens = entries.map((e) => e.token);
  const out = new Map();
  const used = new Map();   // varName -> token
  for (const e of entries) {
    let name = envNameFor(e.name, tokens);
    if (used.has(name) && used.get(name) !== e.token) {
      let n = 2;
      while (used.has(`${name}_${n}`) && used.get(`${name}_${n}`) !== e.token) n++;
      name = `${name}_${n}`;
    }
    used.set(name, e.token);
    out.set(e, name);
  }
  return out;
}

export function envReference(varName) {
  return `Bearer \${${varName}:-}`;
}

// The new secrets file: every entry of the old one kept, the vars this run sets replaced (sorted, one per line).
const shellQuote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
export function mergeSecrets(existing, vars) {
  const ours = new Set(Object.keys(vars));
  const kept = String(existing || '').split('\n').filter((line) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    return line.trim() && !(m && ours.has(m[1]));
  });
  const added = Object.keys(vars).sort().map((k) => `export ${k}=${shellQuote(vars[k])}`);
  return [...kept, ...added].join('\n') + '\n';
}

export function writeSecrets(file, vars) {
  let existing = '';
  try { existing = fs.readFileSync(file, 'utf8'); } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, mergeSecrets(existing, vars), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

// `claude mcp add` args for one rewritten entry: the same headers, Authorization now an environment reference.
export function addArgs(entry, ref) {
  const a = ['mcp', 'add', entry.name, entry.url, '--transport', 'http', '--scope', 'local'];
  for (const [k, v] of Object.entries({ ...entry.headers, Authorization: ref })) a.push('--header', `${k}: ${v}`);
  return a;
}

function rewrite(entry, ref, run = spawnSync) {
  const cwd = entry.dir;
  const rm = run('claude', ['mcp', 'remove', entry.name, '--scope', 'local'], { cwd, encoding: 'utf8' });
  const add = run('claude', addArgs(entry, ref), { cwd, encoding: 'utf8' });
  if (add.status === 0) return true;
  // Never leave the project without its MCP entry: put the old one back, token included.
  const restore = ['mcp', 'add', entry.name, entry.url, '--transport', 'http', '--scope', 'local'];
  for (const [k, v] of Object.entries(entry.headers)) restore.push('--header', `${k}: ${v}`);
  run('claude', restore, { cwd, encoding: 'utf8' });
  return { error: (add.stderr || rm.stderr || 'claude mcp add failed').trim().split('\n').pop() };
}

// A project folder that no longer exists cannot run `claude mcp` (its cwd is gone), and no session can be holding
// that entry: rewrite the freshest ~/.claude.json directly, atomically, keeping its mode.
export function rewriteInFile(file, dir, name, ref) {
  const mode = fs.statSync(file).mode & 0o777;
  const cj = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entry = cj?.projects?.[dir]?.mcpServers?.[name];
  if (!entry) return { error: 'the entry is gone from ~/.claude.json' };
  entry.headers = { ...(entry.headers || {}), Authorization: ref };
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(cj, null, 2), { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
  return true;
}

function main() {
  const apply = process.argv.includes('--apply');
  const home = process.env.HOME || os.homedir();
  let cj;
  try { cj = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')); } catch (e) {
    console.error(`vpt-mcp-token-env: cannot read ${path.join(home, '.claude.json')}: ${e.message}`); process.exit(0);
  }
  const todo = plan(cj);
  if (!todo.length) { console.log('vpt-mcp-token-env: every virtualpytest entry already uses an environment reference'); return; }
  for (const t of todo) console.log(`${apply ? 'moving' : 'literal token'}: ${t.dir} (${t.name})`);
  if (!apply) { console.log(`${todo.length} entr${todo.length === 1 ? 'y' : 'ies'} still hold the token; run with --apply`); return; }

  const names = varNamesFor(todo);
  const vars = {};
  for (const t of todo) vars[names.get(t)] = t.token;
  const file = secretsFile(home);
  writeSecrets(file, vars);
  console.log(`wrote ${file} (mode 0600): ${Object.keys(vars).sort().join(', ')}`);

  let failed = 0;
  for (const t of todo) {
    const ref = envReference(names.get(t));
    const r = fs.existsSync(t.dir) ? rewrite(t, ref) : rewriteInFile(path.join(home, '.claude.json'), t.dir, t.name, ref);
    if (r === true) console.log(`reference set: ${t.dir} (${t.name})`);
    else { failed++; console.error(`vpt-mcp-token-env: ${t.dir} (${t.name}): ${r.error}`); }
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
