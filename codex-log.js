// A Codex conversation read from Codex's own log (a rollout .jsonl): the text as the agent wrote it. Rebuilt from the terminal, a table
// came apart (each wrapped cell line its own code box) and the alternate screen held one screen only (owner 2026-11-30: "codex reader
// display is still broken").
import { stat } from 'node:fs/promises';
import { readConversation } from './conversation.js';

// the user role also carries AGENTS.md, the environment and daemon notices: only what was typed or sent is a prompt
function typedText(p) {
  const kinds = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
  return (p.content || []).filter((c, i) => c.type === 'input_text' && (kinds ? kinds[i] === 'user.text' : !/^\s*(?:<|# AGENTS\.md )/.test(c.text || '')))
    .map((c) => c.text).join('\n').trim();
}

function commandOf(p) {
  const raw = String(p.input ?? p.arguments ?? '');
  const quoted = /\bcmd["']?\s*:\s*("(?:\\.|[^"\\])*")/.exec(raw);
  if (quoted) { try { return JSON.parse(quoted[1]); } catch { /* not a JSON string: show the input */ } }
  return raw;
}

// One log record -> the reader's text pieces, in the shape conversation.js renderRecord gives a Claude record.
export function renderCodexRecord(o) {
  const p = o?.payload;
  if (!p) return [];
  if (o.type === 'event_msg') return p.type === 'task_complete' && p.error?.message ? [`■ ${p.error.message}`] : [];   // e.g. the usage limit
  if (o.type !== 'response_item') return [];
  if (p.type === 'message' && p.role === 'user') { const t = typedText(p); return t ? [t.split('\n').map((l) => `> ${l}`).join('\n')] : []; }
  if (p.type === 'message' && p.role === 'assistant') { const t = (p.content || []).map((c) => c.text || '').join('\n').trim(); return t ? [t] : []; }
  if ((p.type === 'custom_tool_call' || p.type === 'function_call') && p.name !== 'wait') return [`\`${p.name} ${commandOf(p).replace(/\s+/g, ' ').replace(/`/g, "'").slice(0, 100)}\``];
  return [];
}
export const codexWorth = (line) => /"type":"(?:message|custom_tool_call|function_call|task_complete)"/.test(line);
export const CODEX_RECORDS = { record: renderCodexRecord, worth: codexWorth };

const readLog = (file, maxChars) => readConversation(file, { maxChars, ...CODEX_RECORDS });

// The agent's last reply: its text since the last prompt, tool lines left out.
export async function lastCodexReply(file) {
  const pieces = [];
  for (const piece of (await readLog(file, 40_000)).split('\n\n')) {
    if (piece.startsWith('> ')) pieces.length = 0;
    else if (!/^`[^\n]*`$/.test(piece)) pieces.push(piece);
  }
  return pieces.join('\n\n').trim();
}

// Letters and digits only: the terminal wraps, indents and drops the markdown marks.
const bare = (s) => String(s).toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
const PART = 20, SURE = 32;   // shorter text ("continue") could be on any session's screen

// How much of the screen this log said: the number of screen texts found in it, 0 when too little to prove anything. The screen is the
// side that is searched for (it may be scrolled back), cut at wide gaps so that a table cell is looked up on its own.
export function screenScore(logText, screen) {
  const said = bare(String(logText).split('\n').filter((l) => !/^`[^\n]*`$/.test(l)).join(' ').replace(/\]\([^)]*\)/g, ']'));
  const parts = new Set(String(screen).split('\n').flatMap((l) => l.split(/\s{2,}|[│┃|]/)).map(bare).filter((p) => p.length >= PART));
  const hits = [...parts].filter((p) => said.includes(p));
  return hits.length > 1 || hits.some((p) => p.length >= SURE) ? hits.length : 0;
}

// Which log is this pane's? A shared Codex daemon holds the files, so no process says it, and two sessions can share a folder: a log is
// used only once its text was seen on the pane, the best match first. Kept per agent process; a log that matches better (/new) replaces it.
export function createCodexLogFinder({ list, read = readLog } = {}) {
  const known = new Map();   // key -> file
  return async function find({ key, cwd, screen }) {
    const had = known.get(key);
    let best = null, top = 0;
    for (const file of await list(cwd)) {
      const score = screenScore(await read(file, 80_000).catch(() => ''), screen);
      if (score > top || (score && score === top && file === had)) { best = file; top = score; }
      if (file === had) break;   // older logs cannot replace the one already proven
    }
    if (best) { known.set(key, best); return best; }
    if (had && await stat(had).catch(() => null)) return had;   // the screen shows only tool output for now
    return null;
  };
}
