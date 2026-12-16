// Claude Code reads a message that starts with "/word" as a command: an unknown one answers "Unknown command" and the whole
// message is lost (owner 2026-12-16: "/workspaces", a page of the app, killed a session's first prompt). A leading space keeps it
// plain text. Real commands stay commands: the built-ins, a plugin's "name:skill", and the skills and commands on disk.
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BUILTIN = new Set(('add-dir advisor agents autofix-pr background batch branch btw bug chrome claude-api clear code-review color compact config '
  + 'context copy cost debug deep-research desktop diff doctor effort exit export extra-usage fast feedback fewer-permission-prompts focus fork goal heapdump '
  + 'help hooks ide init insights install-github-app install-slack-app keybindings login logout loop mcp memory mobile model passes permissions plan '
  + 'plugin powerup pr-comments privacy-settings quit rc recap release-notes reload-plugins reload-skills remote-control remote-env rename resume review '
  + 'rewind run sandbox schedule security-review settings setup-bedrock setup-vertex ship simplify skills stats status statusline steward stickers stop '
  + 'tasks team-onboarding teleport terminal-setup theme tui ultraplan ultrareview update-config upgrade usage verify voice web-setup workflows').split(' '));

const onDisk = (dir) => {
  try { return readdirSync(dir).map((f) => f.replace(/\.md$/, '')); } catch { return []; }
};

export function slashSafe(text, { cwd = null, home = homedir() } = {}) {
  const t = String(text ?? '');
  const name = /^\/([\w:-]+)(?=\s|$)/.exec(t)?.[1];
  if (!name || name.includes(':') || BUILTIN.has(name)) return t;
  const known = [home, cwd].filter(Boolean).some((root) => ['skills', 'commands'].some((k) => onDisk(join(root, '.claude', k)).includes(name)));
  return known ? t : ` ${t}`;
}
