#!/usr/bin/env node
// For scripts/cbsession: prints SEAT=, MODEL= and REASON= lines (shell-quoted) for a session that asked for the OpenCode
// seat. Never fails the start: any error prints the OpenCode seat unchanged.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chooseOpencodeFallback } from '../seat-fallback.js';

const stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
const q = (s) => `'${String(s ?? '').replace(/'/g, `'\\''`)}'`;
let r = { seat: 'opencode-go:main', model: null, reason: 'no reading' };
try {
  let plans = [], at = 0;
  try { const j = JSON.parse(readFileSync(join(stateDir, 'quota-windows.json'), 'utf8')); plans = (j.plans || []).map((p) => ({ ...p, at: j.at })); at = j.at; } catch { /* no snapshot: a start is never blocked */ }
  let minimaxReady = true;
  try {
    const { liveRegistry, seatRefusal } = await import('../unified-launch.js');
    minimaxReady = !seatRefusal(await liveRegistry({ stateDir }), 'minimax:main');
  } catch { /* cannot tell: cbsession reports a refusal itself */ }
  r = chooseOpencodeFallback({ plans, minimaxReady });
} catch { /* keep the OpenCode seat */ }
process.stdout.write(`FB_SEAT=${q(r.seat)}\nFB_MODEL=${q(r.model)}\nFB_REASON=${q(r.reason)}\n`);
