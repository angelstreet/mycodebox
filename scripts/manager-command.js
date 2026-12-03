// Default skips permission prompts (owner decision 2026-10-11); AGENT_CMD_CLAUDE wins verbatim.
// Print only to the calling script; diagnostics never contain command contents.
// The command runs on the active Claude account (claude-accounts.js); an AGENT_CMD_CLAUDE that picks its own config dir wins.
// It also writes the manager's trim settings (launch-config.js managerTrimSettings) to the state dir; a failed write launches untrimmed.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { managerCommand, managerTrimSettings, launchWarnings } from '../launch-config.js';
import { activeAccount, launchPrefix } from '../claude-accounts.js';
for (const warning of launchWarnings()) console.error(`[launch] ${warning}`);
const stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
// MANAGER_FRESH_ACCOUNT: the account manager-rotation.js moves the manager to (it wins over the active one).
const account = activeAccount(stateDir, { id: process.env.MANAGER_FRESH_ACCOUNT || null });
let settingsFile = null;
if (process.env.MANAGER_TRIM !== '0') {
  const skillsDir = join(account?.configDir || join(homedir(), '.claude'), 'skills');
  let skills = [];
  try { skills = readdirSync(skillsDir).filter((n) => !n.startsWith('.')); } catch { /* no skills dir: only the built-in names */ }
  try {
    mkdirSync(stateDir, { recursive: true });
    const file = join(stateDir, 'manager-launch-settings.json');
    writeFileSync(file, `${JSON.stringify(managerTrimSettings(skills), null, 1)}\n`);
    settingsFile = file;
  } catch (e) { console.error(`[launch] manager trim settings not written (${e.code || 'error'}): launching untrimmed`); }
}
const cmd = managerCommand(process.env, { settingsFile });
process.stdout.write(`${/\bCLAUDE_CONFIG_DIR=/.test(cmd) ? '' : launchPrefix(account)}${cmd}`);
