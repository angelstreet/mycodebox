// A Codex conversation read from Codex's own log (a rollout .jsonl): the text as the agent wrote it. Rebuilt from the terminal, a table
// came apart (each wrapped cell line its own code box) and the alternate screen held one screen only (owner 2026-11-30: "codex reader
// display is still broken").
import { stat, readFile, writeFile, rename } from 'node:fs/promises';
import { readConversation } from './conversation.js';

// the user role also carries AGENTS.md, the environment and daemon notices: only what was typed or sent is a prompt
export function typedText(p) {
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

// A process's start time (clock ticks since boot): with it, a pid used again is not taken for the same Codex.
export async function processStart(pid) {
  const s = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
  return s.slice(s.lastIndexOf(')') + 2).split(' ')[19] || '';
}

// Which log is this pane's? A shared Codex daemon holds the files, so no process says it, and two sessions can share a folder: a log is
// used only once its text was seen on the pane, and only when no other log matches as well. Kept per agent process, in `store` so that a
// dashboard restart keeps it; a log that matches better (/new) replaces it. The reader, the usage line and resume all ask here.
export function createCodexLogFinder({ list, read = readLog, store = null, max = 200 } = {}) {
  let loading = null, saving = Promise.resolve();   // key -> file
  const load = () => (loading ||= (async () => {
    try { return new Map(Object.entries(JSON.parse(await readFile(store, 'utf8')))); } catch { return new Map(); }
  })());
  const keep = (known, key, file) => {
    known.delete(key); known.set(key, file);   // newest last: the oldest is dropped first
    while (known.size > max) known.delete(known.keys().next().value);
    if (!store) return saving;
    saving = saving.then(async () => { await writeFile(`${store}.tmp`, JSON.stringify(Object.fromEntries(known))); await rename(`${store}.tmp`, store); })
      .catch((e) => console.error(`[codex-log] the log matches were not saved: ${e.message}`));
    return saving;
  };
  return async function find({ key, cwd, screen }) {
    const known = await load(), had = known.get(key);
    let top = 0, tied = [];
    for (const file of await list(cwd)) {
      const score = screenScore(await read(file, 80_000).catch(() => ''), screen);
      if (score > top) { top = score; tied = [file]; } else if (score && score === top) tied.push(file);
      if (file === had) break;   // older logs cannot replace the one already proven
    }
    const best = tied.includes(had) ? had : tied.length === 1 ? tied[0] : null;
    if (best) { if (best !== had) await keep(known, key, best); return best; }
    if (had && await stat(had).catch(() => null)) return had;   // the screen shows only tool output for now
    return null;
  };
}
