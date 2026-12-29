#!/usr/bin/env node
// Print the command that starts Claude Code on a unified gateway seat, for scripts/cbsession (owner 2026-12-03: every new
// session starts on Claude Code). Same builder as the dashboard (unified-launch.js). Exit 3 with the reason on stderr
// when the seat cannot take a session now. Never prints a credential: keys and tokens are read by the child at launch.
//   unified-launch.js --seat minimax:main --name NAME --claude CMD [--model M] [--extra ARGS] [--state-dir DIR] [--settings-dir DIR]
import { liveRegistry, gatewayCommand, seatRefusal } from '../unified-launch.js';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d = null) => { const i = args.indexOf(`--${k}`); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const seatId = opt('seat'), name = opt('name'), claude = opt('claude');
if (!seatId || !name || !claude) { console.error('usage: unified-launch.js --seat ID --name NAME --claude CMD [--model M] [--extra ARGS]'); process.exit(2); }
const stateDir = opt('state-dir', process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty'));

const reg = await liveRegistry({ stateDir });
const why = seatRefusal(reg, seatId);
if (why) { console.error(`unified-launch: ${why}`); process.exit(3); }
try {
  const { cmd } = gatewayCommand({ seat: reg.seats.find((s) => s.id === seatId), name, model: opt('model'), stateDir: opt('settings-dir', stateDir), keyStateDir: stateDir,
    claudeCommand: claude, extraArgs: opt('extra', '') });
  process.stdout.write(`${cmd}\n`);
} catch (e) { console.error(`unified-launch: ${e.message}`); process.exit(3); }
