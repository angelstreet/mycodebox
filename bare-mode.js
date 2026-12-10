// The harness tick unticked (owner 2026-12-06; light mode 2026-12-07): Claude Code starts in a Freehand-like minimal mode.
// --safe-mode drops our layer (CLAUDE.md/AGENTS.md, hooks, plugins, skills, MCP); --tools Bash and a short, purely
// descriptive system prompt (bare-mode.md) drop Claude Code's own layer (its long prompt and preset tool suite).
// Every launch path (new session, park/resume, gateway move, gateway resume) appends the same flags.
import { fileURLToPath } from 'node:url';

export const BARE_PROMPT_FILE = fileURLToPath(new URL('./bare-mode.md', import.meta.url));
export const BARE_FLAGS = ` --safe-mode --tools Bash --system-prompt-file '${BARE_PROMPT_FILE.replaceAll("'", "'\\''")}'`;

// The owner's one workflow line (2026-12-07): a light session drops AGENTS.md, so on a repo the lane knows it gets
// exactly one ship line, appended to its first message, or parked as a note for the next real turn when there is no message yet.
// It names main (owner 2026-12-08): the bare 'ship it' line left a session asking "say ship it and I'll file the integration"
// instead of pushing, because nothing said that its STATUS: done stop is the merge.
// Every lane repo, not only the auto ship ones (owner 2026-12-09): a light session on another repo got no line at all and ended
// "Nothing is committed yet (branch feat/fullcreen). Should I commit and open a PR?". The line names the worktree, the merge to
// main and the deploy, for every agent that can start without the harness (Claude, and Codex, MiniMax, OpenCode, OpenRouter on their seats).
const BARE_SHIP_HEAD = 'when you finish a change, ship it yourself, without asking (no PR, no question): work in this git worktree, never the main checkout; run the tests you touched; commit by path; to sync with main, merge it, never rebase a pushed branch; push the branch';
// An auto ship repo (auto-ship.js): the STATUS: done stop files the lane request, which merges into main and deploys.
export const BARE_SHIP_LINE = `${BARE_SHIP_HEAD}; end STATUS: done (that stop merges the branch into main and deploys it)`;
// Any other lane repo: the session files the request itself, with the deploy scope when the change must reach a running service.
export const BARE_SHIP_LANE_LINE = `${BARE_SHIP_HEAD}; merge it into main with \`integrate request <branch>\`, adding \`--deploy frontend|server|host|full\` when the change must be deployed; wait with \`integrate wait <id>\` (in the background); end STATUS: done once it is merged (and deployed)`;

// Pure. -> { prompt } when the ask exists | { note } when it does not | {} when this is not a light session in a lane repo.
export function bareShip({ bare = false, repo = null, repos = [], prompt = '' } = {}) {
  if (!bare || !repo) return {};
  const line = (repos || []).map(String).includes(String(repo)) ? BARE_SHIP_LINE : BARE_SHIP_LANE_LINE;
  const ask = String(prompt ?? '').trim();
  return ask ? { prompt: `${ask}\n\n${line}` } : { note: line };
}
