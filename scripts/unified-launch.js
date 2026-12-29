#!/usr/bin/env node
// Print the command that starts Claude Code on a unified gateway seat, for scripts/cbsession (owner 2026-12-03: every new
// session starts on Claude Code). Same builder as the dashboard (unified-launch.js). Exit 3 with the reason on stderr
// when the seat cannot take a session now. Never prints a credential: keys and tokens are read by the child at launch.
//   unified-launch.js --seat minimax:main --name NAME --claude CMD [--model M] [--effort E] [--complex] [--extra ARGS] [--state-dir DIR] [--settings-dir DIR]
// --complex (reviewer/complex run): the AI Gateway seat uses Sonnet 5.6 on the balance pool at medium effort.
// The AI Gateway seat defaults to the Token Pass model (deepseek/deepseek-v4.1-flash) and falls back to Sonnet 5.6 on
// the balance automatically once the pass is exhausted (gatewayRoute in ai-gateway.js).
import { liveRegistry, gatewayCommand, seatRefusal } from '../unified-launch.js';
import { createAiGatewayCreditReader, gatewayRoute, parseGatewayCredits } from '../ai-gateway.js';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d = null) => { const i = args.indexOf(`--${k}`); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const seatId = opt('seat'), name = opt('name'), claude = opt('claude');
if (!seatId || !name || !claude) { console.error('usage: unified-launch.js --seat ID --name NAME --claude CMD [--model M] [--effort E] [--complex] [--extra ARGS]'); process.exit(2); }
const stateDir = opt('state-dir', process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty'));

const reg = await liveRegistry({ stateDir });
const why = seatRefusal(reg, seatId);
if (why) { console.error(`unified-launch: ${why}`); process.exit(3); }
const seat = reg.seats.find((s) => s.id === seatId);
let model = opt('model'), effort = opt('effort');
if (seat.executor === 'ai-gateway') {
  const now = Date.now();
  let credit;
  // Test fixture (never a key): AI_GATEWAY_CREDITS_FIXTURE=<raw /v1/credits JSON> skips the live read.
  const fixture = process.env.AI_GATEWAY_CREDITS_FIXTURE;
  if (fixture) {
    try { credit = { configured: true, ok: true, at: now, ...parseGatewayCredits(JSON.parse(fixture)) }; }
    catch { credit = { configured: true, ok: false, at: null, error: 'invalid credit fixture' }; }
  } else {
    try { credit = await createAiGatewayCreditReader({ stateDir, now: () => Date.now() }).read(); }
    catch { credit = { configured: true, ok: false, at: null, error: 'credit read failed' }; }
  }
  const route = gatewayRoute({ credit, now, complex: args.includes('--complex') || args.includes('--reviewer'), model });
  if (!route.ok) { console.error(`unified-launch: ${route.error}`); process.exit(3); }
  model = route.model;
  if (!effort && route.effort) effort = route.effort;
}
try {
  const { cmd } = gatewayCommand({ seat, name, model, effort, stateDir: opt('settings-dir', stateDir), keyStateDir: stateDir,
    claudeCommand: claude, extraArgs: opt('extra', '') });
  process.stdout.write(`${cmd}\n`);
} catch (e) { console.error(`unified-launch: ${e.message}`); process.exit(3); }
