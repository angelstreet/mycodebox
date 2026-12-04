#!/usr/bin/env node
// Print the MiniMax subscription access token for a Claude Code `apiKeyHelper` (unified seat minimax:main,
// docs/UNIFIED-CLAUDE-CODE.md). The token is the one the MiniMax Code CLI (`mcode`) keeps from its own login; this
// script only reads mcode's store and never writes it. When the token is about to expire it runs one tiny `mcode exec`
// so mcode refreshes the login itself, under its own lock, then reads the store again.
// Exit 0 with the token on stdout; exit 1 with a reason on stderr (never the token) when no usable login exists.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isEntry } from './is-entry.js';

const REGION = process.env.MCODE_TOKEN_REGION || 'en';
const AUTH_FILE = process.env.MCODE_AUTH_FILE || join(homedir(), '.minimax', 'auth', 'prod', REGION, 'mcode-public', 'auth.json');
const MIN_VALIDITY_MS = Number(process.env.MCODE_TOKEN_MIN_VALIDITY_MS || 60_000);
const MCODE = process.env.MCODE_BIN || 'mcode';
const REFRESH_MODEL = process.env.MCODE_REFRESH_MODEL || 'minimax/MiniMax-M3.1-Flash';

export function readToken(file = AUTH_FILE, region = REGION) {
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  const records = data && typeof data.records === 'object' ? data.records : {};
  const key = Object.keys(records).find((k) => k.startsWith(`com.minimax.mcode.oauth.prod.${region}`));
  const r = key ? records[key] : null;
  if (!r || typeof r.accessToken !== 'string' || !r.accessToken) return null;
  return { token: r.accessToken, expiresAtMs: Number(r.expiresAtMs) || 0 };
}

export const usable = (t, now = Date.now(), min = MIN_VALIDITY_MS) => !!t && t.expiresAtMs - now >= min;

function refresh() {
  // Any mcode run that reaches the backend refreshes an expired login; a one-step, no-tool prompt is the cheapest.
  const r = spawnSync(MCODE, ['exec', '--cwd', homedir(), '--model', REFRESH_MODEL, '--permission', 'off', '--max-steps', '1',
    '--timeout', '60s', 'Reply with the single word ok.'], { stdio: 'ignore', timeout: 90_000 });
  return r.status === 0;
}

function main() {
  let t = readToken();
  if (!usable(t)) { refresh(); t = readToken(); }
  if (!usable(t, Date.now(), 1)) {
    process.stderr.write('MiniMax login missing or expired and mcode could not refresh it: run `mcode login`.\n');
    process.exitCode = 1;   // not exit(): a forced exit cuts a piped stdout short
    return;
  }
  process.stdout.write(`${t.token}\n`);
}

if (isEntry(import.meta.url, process.argv[1])) main();
