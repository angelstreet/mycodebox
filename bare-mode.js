// The harness tick unticked (owner 2026-12-06; light mode 2026-12-07): Claude Code starts in a Freehand-like minimal mode.
// --safe-mode drops our layer (CLAUDE.md/AGENTS.md, hooks, plugins, skills, MCP); --tools Bash and a short, purely
// descriptive system prompt (bare-mode.md) drop Claude Code's own layer (its long prompt and preset tool suite).
// Every launch path (new session, park/resume, gateway move, gateway resume) appends the same flags.
import { fileURLToPath } from 'node:url';

export const BARE_PROMPT_FILE = fileURLToPath(new URL('./bare-mode.md', import.meta.url));
export const BARE_FLAGS = ` --safe-mode --tools Bash --system-prompt-file '${BARE_PROMPT_FILE.replaceAll("'", "'\\''")}'`;
