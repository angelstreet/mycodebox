import { fileURLToPath } from 'node:url';

const OPENCODE_LAUNCHER = fileURLToPath(new URL('./scripts/opencode-agent', import.meta.url));

// The bypass switch of each CLI. This file is the one place that names them: every other file takes the command from
// here, so the flag is written once and the tests can look for it in one spot.
export const BYPASS = {
  claude: '--dangerously-skip-permissions',
  codex: '--dangerously-bypass-approvals-and-sandbox',
};

// Pure launch configuration: safe to inspect without starting the server.
export function launchConfig(env = process.env) {
  return {
    host: env.HOST || '127.0.0.1',
    commands: {
      claude: env.AGENT_CMD_CLAUDE ?? `claude ${BYPASS.claude}`,
      codex: env.AGENT_CMD_CODEX ?? `codex ${BYPASS.codex}`,
      minimax: env.AGENT_CMD_MINIMAX ?? 'PATH=$HOME/.local/node-v24.21.0-linux-x64/bin:$PATH mcode',
      // OpenRouter, free models only; the script reads the key, so it never shows on the command line (scripts/opencode-agent).
      opencode: env.AGENT_CMD_OPENCODE ?? OPENCODE_LAUNCHER,
      openrouter: env.AGENT_CMD_OPENROUTER ?? fileURLToPath(new URL('./scripts/openrouter-agent', import.meta.url)),
      bash: env.AGENT_CMD_BASH ?? '',
    },
  };
}

// Owner decision (2026-10-11): dashboard sessions, resumes and the manager start with permission prompts skipped.
// minimax: the mcode TUI has no CLI flag; its full-permission mode is `permissionMode: bypassPermissions` in ~/.minimax/config.yaml (see INSTALL).
// Known switches that turn off a CLI's permission prompts or sandbox (Claude, Codex, mcode).
const BYPASS_RES = [
  /--(?:allow-)?dangerously-[\w-]+|--(?:yolo|full-auto)\b|--bypass-[\w-]+/,
  /--permission-mode(?:=|\s+)['"]?bypassPermissions\b/,
  /--permission(?:=|\s+)['"]?(?:off|full)\b/,                               // mcode
  /(?:--sandbox|(?:^|\s)-s)(?:=|\s+)?['"]?danger-full-access\b/,
  /(?:--ask-for-approval|-a)(?:=|\s+)['"]?never\b/,
  /(?:^|\s)(?:-c|--config)(?:=|\s+)['"]?approval_policy\s*=\s*\\?['"]?never\b/,   // -c approval_policy=never / ="never"
  /(?:^|\s)(?:-c|--config)(?:=|\s+)['"]?sandbox_mode\s*=\s*\\?['"]?danger-full-access\b/,
  /--approval-mode(?:=|\s+)['"]?full-auto\b/,                                // older Codex CLIs
  /sandbox_permissions\s*=[^\n]*disk-full-(?:write|read-write)-access/,
  /--settings(?:=|\s+)[^\n]*(?:bypassPermissions|"defaultMode"\s*:\s*"bypass|skipDangerousModePermissionPrompt)/,  // inline JSON
];

// True when a command line (or joined argv) carries a known bypass switch. The V2 orchestration adapters use this as a hard guard.
export function hasBypass(cmd) {
  return BYPASS_RES.some((re) => re.test(String(cmd || '')));
}
export const bypassPatterns = () => [...BYPASS_RES];

// Advisory only: the bypass flags are the default now, so only a non-loopback HOST is worth a warning.
export function launchWarnings(env = process.env) {
  const warnings = [];
  if (env.HOST && !['127.0.0.1', '::1', 'localhost'].includes(env.HOST)) {
    warnings.push('HOST overrides loopback; verify private Tailscale binding and access policy.');
  }
  return warnings;
}

// The manager runs on Sonnet (owner 2026-10-21); MANAGER_MODEL overrides (a model alias or id: letters, digits, . _ - [ ] only).
// Fixed-context trim (2026-12-03, docs/MANAGER-WAKE-AUDIT-2026-12-03.md): the manager re-reads its whole first-call context on
// every wake. Only the built-in tools it uses (48 h of transcripts), no MCP servers or claude.ai connectors, and only the skills it
// may need in the model's listing (the rest stay callable as /name). MANAGER_TRIM=0 launches untrimmed.
export const MANAGER_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Agent', 'ScheduleWakeup', 'SendMessage', 'ListAgents', 'ToolSearch', 'TaskStop', 'SendUserFile', 'Skill', 'AskUserQuestion'];
export const MANAGER_SKILLS = ['codebox-sessions', 'deploy', 'manager-resume', 'infra-connect'];
// Bundled and plugin skills that are not files in the skills dir (Claude Code 2.1.336); a name that no longer exists is ignored.
const BUILTIN_SKILLS = ['dataviz', 'update-config', 'keybindings-help', 'code-review', 'simplify', 'fewer-permission-prompts', 'claude-approvals',
  'loop', 'schedule', 'claude-api', 'workflow-authoring', 'run', 'plugin-authoring', 'init', 'security-review', 'skill-doctor',
  ...['artifact-emulator', 'built-in-browser', 'chrome-browser', 'computer-use', 'deep-research', 'docs', 'docx', 'google-workspace',
    'import-memory', 'morning', 'pdf', 'pptx', 'skill-creator', 'xlsx'].map((n) => `anthropic-skills:${n}`)];

// Settings JSON for --settings: connectors off, every skill outside MANAGER_SKILLS hidden from the model.
export function managerTrimSettings(skillNames = []) {
  const hide = [...new Set([...skillNames, ...BUILTIN_SKILLS])].filter((n) => !MANAGER_SKILLS.includes(n)).sort();
  return { disableClaudeAiConnectors: true, skillOverrides: Object.fromEntries(hide.map((n) => [n, 'user-invocable-only'])) };
}

// settingsFile: the file managerTrimSettings() was written to (scripts/manager-command.js); without it there is no trim.
export function managerCommand(env = process.env, { settingsFile = null } = {}) {
  const model = /^[\w.\-\[\]]+$/.test(env.MANAGER_MODEL || '') ? env.MANAGER_MODEL : 'sonnet';
  // MANAGER_FRESH_SESSION: manager-fresh.sh run against another tmux session (a throw-away one when the restart path is
  // verified) must not register a second remote control called "manager".
  const name = /^[\w.\-]+$/.test(env.MANAGER_FRESH_SESSION || '') ? env.MANAGER_FRESH_SESSION : 'manager';
  const trim = settingsFile && env.MANAGER_TRIM !== '0' && /^[\w./\-]+$/.test(settingsFile)
    ? ` --tools ${MANAGER_TOOLS.join(',')} --strict-mcp-config --settings ${settingsFile}` : '';
  return `${launchConfig(env).commands.claude} --model ${model}${trim} --remote-control ${name} -n ${name}`;
}
