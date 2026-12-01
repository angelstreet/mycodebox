// A MiniMax (mcode / minimax-code) conversation read from mcode's own session file
// (~/.minimax/v2/sessions/YYYY/MM/DD/<time>-session_<id>/messages.jsonl). Rebuilt from the terminal, the reader showed the raw screen,
// spinner lines ("Loading 12min44s ... Alt+Enter queue") and the dock text (owner, three reports, 2026-12-01).
// No process or env names the session dir, so the match is by text seen on the pane, like a Codex log (codex-log.js createCodexLogFinder).
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readConversation } from './conversation.js';

// harness text in a user turn is not what the owner typed
const strip = (s) => String(s)
  .replace(/<(system-reminder|background-task-finished|task-notification)[^>]*>[\s\S]*?<\/\1>/g, '').trim();
const parts = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []);
const quote = (t) => t.split('\n').map((l) => `> ${l}`).join('\n');

// One messages.jsonl record -> the reader's text pieces (the shape conversation.js renderRecord gives): "> prompt", reply text,
// one `tool arg` line per tool call. Thinking, tool results and runtime notices are left out.
export function renderMinimaxRecord(o) {
  const m = o?.message, out = [];
  if (!m) return out;
  if (m.role === 'user') {
    for (const b of parts(m.content)) { const t = b.type === 'text' ? strip(b.text) : ''; if (t) out.push(quote(t)); }
  } else if (m.role === 'assistant') {
    for (const b of parts(m.content)) {
      if (b.type === 'text') { const t = String(b.text || '').trim(); if (t) out.push(t); }
      else if (b.type === 'toolCall') {
        const a = b.arguments || {}, arg = a.command || a.path || a.file_path || a.pattern || a.query || a.description || a.url || '';
        out.push(`\`${b.name}${arg ? ' ' + String(arg).replace(/\s+/g, ' ').replace(/`/g, "'").slice(0, 100) : ''}\``);
      }
    }
  }
  return out;
}
export const minimaxWorth = (line) => line.includes('"role":"user"') || line.includes('"role":"assistant"');
export const MINIMAX_RECORDS = { record: renderMinimaxRecord, worth: minimaxWorth };

export const readMinimaxLog = (file, maxChars) => readConversation(file, { maxChars, ...MINIMAX_RECORDS });

// The newest session files, newest first (the day directories are named by date, the session directories start with their time).
export async function minimaxSessionFiles(root = join(homedir(), '.minimax', 'v2', 'sessions'), { limit = 30, days = 3 } = {}) {
  const ls = async (d) => (await readdir(d).catch(() => [])).sort().reverse();
  const out = [];
  let seen = 0;
  for (const y of await ls(root)) for (const mo of await ls(join(root, y))) for (const d of await ls(join(root, y, mo))) {
    if (seen++ >= days) return out;
    const day = join(root, y, mo, d), found = [];
    for (const s of await ls(day)) { const f = join(day, s, 'messages.jsonl'); const st = await stat(f).catch(() => null); if (st) found.push({ f, t: st.mtimeMs }); }
    found.sort((a, b) => b.t - a.t);
    for (const x of found) { out.push(x.f); if (out.length >= limit) return out; }
  }
  return out;
}
