// Prints 1 when every configured Claude account is used up (a limit mark still in force, or a rate file over the limit), else 0.
// scripts/manager-watch.sh uses it to stop nudging a manager that cannot take a turn until a reset (48 h wake audit, 2026-12-03:
// 10 watchdog wakes landed while all three accounts were weekly-limited and none could be acted on). Token-free; reads the same
// files the server and manager-rotation.js read.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { accountsHealth } from '../claude-accounts.js';

const stateDir = process.argv[2] || process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
process.stdout.write(accountsHealth(stateDir).allUsedUp ? '1' : '0');
