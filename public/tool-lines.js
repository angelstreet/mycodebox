// A tool call line in the reader text, one per line between backticks (owner 2026-11-22: consecutive ones are one collapsed group).
// Two writers: the session file (conversation.js: `Bash cd …`) and the pane fallback when no session file is found (server.js
// transcriptOf: `Bash(cd …`, cut at 100 chars so the ")" is often missing). Both are tool lines (owner 2026-11-23).
// Codex and OpenCode name their tools in lower case (owner 2026-12-02: Codex `exec ...` lines stayed ungrouped); only these known names count,
// so a line holding only `npm test` in a reply is still text.
const LOWER_TOOLS = 'exec|exec_command|shell|local_shell|apply_patch|update_plan|write_stdin|view_image|web_search|bash|read|grep|glob|edit|write|list|patch|webfetch|task|todowrite|todoread|skill|lsp';
export const TOOL_LINE = new RegExp('^`([A-Z][A-Za-z]+|mcp__[\\w-]+|(?:' + LOWER_TOOLS + '))(?:[ (][^`]*)?`$');
export const toolName = (line) => TOOL_LINE.exec(String(line).trim())?.[1] || '';
