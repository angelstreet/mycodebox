// An OpenCode conversation read from OpenCode's own database (~/.local/share/opencode/opencode.db, tables session / message / part),
// like the Claude, Codex and MiniMax readers read their own files. Rebuilt from the terminal, the reader showed the boxed screen
// (owner 2026-12-02, an OpenCode session shown as raw pane text). Read-only; the database belongs to OpenCode.
import { join } from 'node:path';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

export const OPENCODE_DB = join(homedir(), '.local', 'share', 'opencode', 'opencode.db');

const quote = (t) => t.split('\n').map((l) => `> ${l}`).join('\n');
const strip = (s) => String(s || '').replace(/<(system-reminder)[^>]*>[\s\S]*?<\/\1>/g, '').trim();
const toolArg = (i = {}) => String(i.command || i.filePath || i.path || i.pattern || i.query || i.description || i.url || '').replace(/\s+/g, ' ').replace(/`/g, "'").slice(0, 100);

// One message {role, parts:[part data]} -> the reader's text pieces: "> prompt", reply text, one `tool arg` line per tool call.
// Reasoning, step markers, patches and tool output are left out.
export function renderOpencodeMessage({ role, parts }) {
  const out = [];
  for (const p of parts || []) {
    if (p?.type === 'text' && !p.synthetic) {
      const t = role === 'user' ? strip(p.text) : String(p.text || '').trim();
      if (t) out.push(role === 'user' ? quote(t) : t);
    } else if (p?.type === 'tool' && role === 'assistant') {
      const a = toolArg(p.state?.input);
      out.push(`\`${p.tool}${a ? ' ' + a : ''}\``);
    }
  }
  return out;
}

export function renderOpencodeConversation(messages, maxChars = 0) {
  const text = messages.flatMap(renderOpencodeMessage).join('\n\n');
  return maxChars && text.length > maxChars ? text.slice(text.length - maxChars) : text;
}

async function open(dbPath) {
  if (!existsSync(dbPath)) return null;
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(dbPath, { readOnly: true });
}
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };

// When a process started (ms since the epoch), from /proc; null when unreadable.
export async function processStartMs(pid) {
  try {
    const st = (await readFile(`/proc/${pid}/stat`, 'utf8')); const ticks = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[19]);
    const btime = Number((await readFile('/proc/stat', 'utf8')).match(/^btime (\d+)/m)?.[1]);
    return ticks && btime ? btime * 1000 + (ticks / 100) * 1000 : null;
  } catch { return null; }
}

// The session of a pane. Two panes can share a folder (owner 2026-12-02: two OpenCode sessions showed one conversation), so the folder
// alone is not enough: `-s <id>` on the command line is the session; else the session created closest after the process started
// (OpenCode creates it within seconds); else the newest top-level, unarchived session of the folder. -> id | null
export async function findOpencodeSession(cwd, { dbPath = OPENCODE_DB, args = '', startMs = null } = {}) {
  const db = await open(dbPath);
  if (!db) return null;
  try {
    const given = String(args).match(/(?:^|\s)(?:-s|--session)[ =](ses_[A-Za-z0-9]+)/)?.[1];
    if (given && db.prepare('SELECT 1 FROM session WHERE id = ?').get(given)) return given;
    const rows = db.prepare('SELECT id, time_created AS t FROM session WHERE directory = ? AND parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC').all(cwd);
    if (startMs) {
      // Only a session created *after* the process started is this pane's: a session created before it belongs to another pane
      // that shared the folder (owner 2026-12-03: seven panes shared this repo folder and the grok-bot pane was given the
      // conversation of the pane that had run two seconds earlier, so the panel read another session's prompts and reply).
      const near = rows.map((r) => ({ id: r.id, d: r.t - startMs })).filter((r) => r.d >= 0 && r.d <= 120e3).sort((x, y) => x.d - y.d)[0];
      if (near) return near.id;
    }
    return rows[0]?.id || null;
  } finally { db.close(); }
}

export async function opencodeMessages(id, dbPath = OPENCODE_DB) {
  const db = await open(dbPath);
  if (!db) return [];
  try {
    const parts = new Map();
    for (const r of db.prepare('SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created, id').all(id)) {
      const d = json(r.data);
      if (d) (parts.get(r.message_id) || parts.set(r.message_id, []).get(r.message_id)).push(d);
    }
    return db.prepare('SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id').all(id)
      .map((m) => { const d = json(m.data); return { role: d?.role, parts: parts.get(m.id) || [], at: d?.time?.created ?? null }; }).filter((m) => m.role);
  } finally { db.close(); }
}

export async function readOpencodeLog(id, { maxChars = 0, dbPath = OPENCODE_DB } = {}) {
  return renderOpencodeConversation(await opencodeMessages(id, dbPath), maxChars);
}

// The newest reply of the last turn: the text parts after the last user message.
export async function lastOpencodeReply(id, dbPath = OPENCODE_DB) {
  const msgs = await opencodeMessages(id, dbPath);
  const from = msgs.map((m) => m.role).lastIndexOf('user') + 1;
  return msgs.slice(from).flatMap((m) => (m.role === 'assistant' ? m.parts.filter((p) => p.type === 'text').map((p) => String(p.text || '').trim()) : [])).filter(Boolean).join('\n\n');
}
