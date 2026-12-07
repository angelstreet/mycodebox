// The harness tick unticked (owner 2026-12-06; light mode 2026-12-07): Claude Code starts in a Freehand-like minimal mode.
// --safe-mode drops our layer (CLAUDE.md/AGENTS.md, hooks, plugins, skills, MCP); --tools Bash and a short, purely
// descriptive system prompt (bare-mode.md) drop Claude Code's own layer (its long prompt and preset tool suite).
// Every launch path (new session, park/resume, gateway move, gateway resume) appends the same flags.
import { fileURLToPath } from 'node:url';

export const BARE_PROMPT_FILE = fileURLToPath(new URL('./bare-mode.md', import.meta.url));
export const BARE_FLAGS = ` --safe-mode --tools Bash --system-prompt-file '${BARE_PROMPT_FILE.replaceAll("'", "'\\''")}'`;

// The owner's one workflow line (2026-12-07): a light session drops AGENTS.md, so on a repo auto ship covers it gets
// exactly this, appended to its first message, or parked as a note for the next real turn when there is no message yet.
export const BARE_SHIP_LINE = 'ship it: commit by path, push the branch, end STATUS: done';

// Pure. -> { prompt } when the ask exists | { note } when it does not | {} when this is not a light session on a shipped repo.
export function bareShip({ bare = false, repo = null, repos = [], prompt = '' } = {}) {
  if (!bare || !repo || !(repos || []).map(String).includes(String(repo))) return {};
  const ask = String(prompt ?? '').trim();
  return ask ? { prompt: `${ask}\n\n${BARE_SHIP_LINE}` } : { note: BARE_SHIP_LINE };
}
