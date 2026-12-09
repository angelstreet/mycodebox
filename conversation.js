// The conversation of a Claude Code session, read from its own session file (<config dir>/projects/<project>/<session id>.jsonl).
// A session in tmux's alternate screen (Claude Code fullscreen) has no scrollback, so the dashboard reader had one screenful. This text
// is loaded once into the card and scrolled locally: no request per scroll step.
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { aiSenderOf } from './public/prompt-sig.js';
import { readdirSync } from 'node:fs';

export const TAIL_BYTES = 3 * 1024 * 1024;   // the newest ~3 MB of the file: the whole of most sessions, the recent part of a long one
const ID_RE = /^[0-9a-f-]{8,64}$/i;

// -> absolute path of <id>.jsonl under one of the roots (each holds project dirs), or null
// A found path is remembered: the search tries every project dir of every root (466 dirs behind 3 roots on codebox, ~5% of the
// dashboard's main-thread CPU, 2026-11-30). One access() proves it still exists, else it is searched again. A miss is never
// remembered: a new session's file appears a moment after its id.
const foundFiles = new Map();
export async function findSessionFile(id, roots = defaultRoots()) {
  if (!ID_RE.test(String(id || ''))) return null;
  const key = [id, ...roots].join('\n'), known = foundFiles.get(key);
  if (known) { try { await fsp.access(known); return known; } catch { foundFiles.delete(key); } }
  for (const root of roots) {
    let dirs; try { dirs = await fsp.readdir(root); } catch { continue; }
    for (const d of dirs) { const f = join(root, d, `${id}.jsonl`); try { await fsp.access(f); foundFiles.set(key, f); return f; } catch { /* next */ } }
  }
  return null;
}
// A finished Claude session has no live pid to name its conversation file any more (the CLI exited, the tmux pane stays). Find it by
// the pane's own folder: the newest session files under <projects>/<cwd with / and . as ->/, the first whose last reply carries
// `match` (a line the pane shows). No match, no guess: a wrong conversation is worse than the pane's own visible window.
// Letters and digits only, both sides: the terminal hides markdown marks (a pane line reads "head b683e2985d, merge", the file has
// "head `b683e2985d`, merge") and wraps a word where the file has none. Punctuation and spacing are presentation, not identity.
const normText = (s) => String(s || '').replace(/[^\p{L}\p{N}]+/gu, '');
export async function findSessionFileForPane(cwd, match, { roots = defaultRoots(), max = 12 } = {}) {
  const needle = normText(match);
  if (!cwd || needle.length < 12) return null;   // a short "Done." would match any transcript
  const dir = String(cwd).replace(/ \(deleted\)$/, '').replace(/[/.]/g, '-');
  for (const root of roots) {
    const folder = join(root, dir);
    let files;
    try { files = (await fsp.readdir(folder)).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
    const dated = [];
    for (const f of files) { try { dated.push({ f, t: (await fsp.stat(join(folder, f))).mtimeMs }); } catch { /* gone */ } }
    dated.sort((a, b) => b.t - a.t);
    for (const { f } of dated.slice(0, max)) {
      const path = join(folder, f);
      const reply = await lastReplyText(path).catch(() => '');
      if (reply && normText(reply).includes(needle)) return path;
    }
  }
  return null;
}

export function defaultRoots(home = homedir()) { return [join(home, '.claude', 'projects'), ...accountRoots(home)]; }
function accountRoots(home) { try { return readdirSync(join(home, '.claude-accounts')).map((a) => join(home, '.claude-accounts', a, 'projects')); } catch { return []; } }

// harness notices are not the owner's words: a <task-notification> or <system-reminder> in a user turn is dropped, never shown as "You"
const strip = (s) => String(s).replace(/<(system-reminder|task-notification|cross-session-message)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<(command-[a-z-]+|local-command-[a-z-]+)>[\s\S]*?<\/\1>/g, '').trim();
function blocks(content) { return typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []; }

// A progress update is the agent thinking aloud, not its reply: a closing line it drafts there (Summary / Verification / STATUS) would
// show the owner a second closing section before the real one (owner 2026-12-05: "verification is shown twice").
const CLOSING_DRAFT = /^[*_#\s]*(?:summary|verification|status)[*_]*\s*:/i;

// A turn can hold more than one closing section: a check prompt (goal / done / status check) makes the agent rewrite the same block, and
// the reader framed every draft (owner 2026-12-05: "in reader summary is shown twice"). One closing section per turn: the last one wins.
// A section opens on Summary or Verification (a lone STATUS line opens no frame in the reader).
const CLOSING_START = /^[*_#\s]*(?:summary|verification)[*_]*\s*:/i;
const CHECK_PROMPT = /^(?:goal check|done check|status check|stop hook feedback)\s*:/i;
const isPromptPiece = (p) => /^> /.test(p);
const isThinkingPiece = (p) => / · summary$/.test(p);
const isToolPiece = (p) => /^`/.test(p);
function isCheckPrompt(piece) {
  const text = piece.split('\n').map((l) => l.replace(/^> ?/, '')).join('\n').replace(/^\s*<pasted_content\b[^>]*>\s*/i, '').trimStart();
  return CHECK_PROMPT.test(text);
}
function isClosingPiece(piece) {
  return !isPromptPiece(piece) && !isThinkingPiece(piece) && !isToolPiece(piece) && piece.split('\n').some((l) => CLOSING_START.test(l.trim()));
}
// the same reply without its closing section (the prose above it stays)
function cutClosing(piece) {
  const lines = piece.split('\n');
  const at = lines.findIndex((l) => CLOSING_START.test(l.trim()));
  return at < 0 ? piece : lines.slice(0, at).join('\n').replace(/\s+$/, '');
}
// Where a check followed a summary, a note stays in its place: with the summary cut, the check read as coming before the agent had
// answered (session botbug-sug1685, 2026-12-06: summary 19:39, check 19:41).
export const REPLACED_NOTE = '(summary sent here before the check; the newer one is below)';
const cutForCheck = (piece) => [cutClosing(piece), REPLACED_NOTE].filter(Boolean).join('\n\n');
// Newest first: once a closing section has been seen, an older reply's section is a draft it supersedes. A check prompt does not reset
// that; any other prompt opens a new turn, where an earlier turn's closing section is kept.
function dropOlderClosing(piece, state) {
  if (isPromptPiece(piece)) { if (isCheckPrompt(piece)) state.checked = state.seen; else state.seen = state.checked = false; return piece; }
  if (isClosingPiece(piece)) {
    if (state.seen) { const noted = state.checked; state.checked = false; return noted ? cutForCheck(piece) : cutClosing(piece); }
    state.seen = true;
  }
  return piece;
}

// Each piece is its own message in the reader (the pieces are joined with a blank line), but the renderer tracks one
// ``` fence across the whole text. A thinking piece cut off mid-block by the next tool call never closes its fence,
// and every piece after it was painted as code — prose in monospace, running past the card (owner 2026-12-09).
// Close what a piece leaves open, so a fence never outlives the piece that opened it. A prompt piece is quoted line
// by line and cannot open one.
export function balanceFences(piece) {
  return piece.split('\n').filter((l) => /^\s*```/.test(l)).length % 2 ? `${piece}\n\`\`\`` : piece;
}
const balancedPieces = (ps) => ps.map((p) => (isPromptPiece(p) ? p : balanceFences(p)));

// One session-file record -> the reader's text pieces: "> prompt" (also a prompt sent while the agent worked: a queued_command attachment),
// the reply text, the progress updates the terminal shows ("updates" thinking, marked "· summary"), one `tool` line per tool call.
// Other thinking is never shown (the terminal does not show it either). MiniMax marks its whole private reasoning "updates" too: it is
// not a progress update, and it buried the owner's last Summary under 16k characters (session firetvboot, 2026-12-06).
export function renderRecord(o) {
  const out = [];
  if (!o || o.isSidechain || o.isMeta) return out;
  if (o.type === 'attachment' && o.attachment?.type === 'queued_command' && typeof o.attachment.prompt === 'string') {
    const t = strip(o.attachment.prompt); if (t) out.push(t.split('\n').map((l) => `> ${l}`).join('\n'));
    return out;
  }
  if (o.type !== 'user' && o.type !== 'assistant') return out;
  for (const b of blocks(o.message?.content)) {
    if (b.type === 'text') {
      const t = strip(b.text); if (!t) continue;
      out.push(o.type === 'user' ? t.split('\n').map((l) => `> ${l}`).join('\n') : t);
    } else if (b.type === 'thinking' && o.type === 'assistant' && o.thinkingDisplay === 'updates' && !/^minimax/i.test(o.message?.model || '')) {
      const t = strip(b.thinking || '').split('\n').filter((l) => !CLOSING_DRAFT.test(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (t) out.push(`${t} · summary`);
    } else if (b.type === 'tool_use' && o.type === 'assistant') {
      const arg = b.input && (b.input.command || b.input.file_path || b.input.pattern || b.input.description || b.input.prompt || b.input.url || '');
      out.push(`\`${b.name}${arg ? ' ' + String(arg).replace(/\s+/g, ' ').slice(0, 100) : ''}\``);
      // a file sent to the owner (a picture, a mockup): one ![](path) line each, shown inline by the reader (media-links.js)
      if (b.name === 'SendUserFile' && Array.isArray(b.input?.files)) {
        const f = b.input.files.filter((x) => typeof x === 'string' && x.startsWith('/'));
        if (f.length) out.push(f.map((x) => /\.(png|jpe?g|gif|webp|svg|html?|pdf|mp4|webm)$/i.test(x)
          ? `![](${x.replace(/[()\s]/g, encodeURIComponent)})` : x).join('\n'));
      }
    }
  }
  return out;
}
// A cheap look before JSON.parse: tool results (screenshots, file dumps) are most of a session file's bytes and never shown.
const worth = (line) => line.includes('"queued_command"') || line.includes('"type":"assistant"') || (line.includes('"type":"user"') && !line.includes('"tool_result"'));

export function renderConversation(jsonl) {
  const out = [];
  let closingAt = -1;   // index in out of this turn's closing section kept so far
  let checked = false;  // a check prompt came after it
  for (const line of String(jsonl).split('\n')) {
    if (!line.trim() || !worth(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    for (const piece of renderRecord(o)) {
      // a check prompt does not open a new turn: the agent's next closing section replaces the one before it
      if (isPromptPiece(piece)) { if (isCheckPrompt(piece)) checked = closingAt >= 0; else { closingAt = -1; checked = false; } out.push(piece); continue; }
      if (isClosingPiece(piece)) {
        if (closingAt >= 0) out[closingAt] = (checked ? cutForCheck : cutClosing)(out[closingAt]);
        closingAt = out.length; checked = false;
      }
      out.push(piece);
    }
  }
  return balancedPieces(out.filter((p) => p.trim())).join('\n\n');
}

export const MAX_CHARS = 200_000;          // enough conversation for a long scroll back
// ?max=N on /api/transcript: 0 (everything) when absent or not a number, else N kept between 5 000 and MAX_CHARS
export const tailChars = (raw) => { const n = Number(raw) || 0; return n > 0 ? Math.min(MAX_CHARS, Math.max(5000, Math.round(n))) : 0; };
export const MAX_SCAN = 96 * 1024 * 1024;  // never read more than this from the end of the file
const CHUNK = 4 * 1024 * 1024;
// The newest part of the conversation: the file is read backwards in chunks until MAX_CHARS of text are found (a session file is mostly
// tool output: 3 MB from the end held 2 kB of conversation in a 20 MB file) or MAX_SCAN bytes were read.
export async function readConversation(file, { maxChars = MAX_CHARS, maxScan = MAX_SCAN, record = renderRecord, worth: keep = worth } = {}) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    let pos = size, carry = Buffer.alloc(0), chars = 0;
    const state = { seen: false };
    const pieces = [];   // newest first
    while (pos > 0 && size - pos < maxScan && chars < maxChars) {
      const start = Math.max(0, pos - CHUNK);
      const buf = Buffer.alloc(pos - start); await fh.read(buf, 0, buf.length, start);
      let data = Buffer.concat([buf, carry]);
      let nl = start > 0 ? data.indexOf(0x0a) : -1;   // the first line may continue in the previous chunk
      carry = nl >= 0 ? data.subarray(0, nl) : Buffer.alloc(0);
      const lines = data.subarray(nl + 1).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0 && chars < maxChars; i--) {
        const line = lines[i];
        if (!line || !keep(line)) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        const r = record(o);
        for (let k = r.length - 1; k >= 0; k--) {
          // newest first: the turn's last closing section is already kept, so an older draft of it is cut (owner 2026-12-05)
          const piece = dropOlderClosing(r[k], state);
          if (!piece.trim()) continue;
          pieces.push(piece); chars += piece.length + 2;
        }
      }
      pos = start;
    }
    return balancedPieces(pieces.reverse()).join('\n\n');
  } finally { await fh.close(); }
}

// The agent's last reply: its text blocks since the owner's last prompt (a queued prompt counts; harness notices, tool results and
// sidechains do not), from the newest `bytes` of the session file. The source of the owner's summary for a Claude session (docs/READER-SUMMARY.md).
export function lastReplyOf(jsonl) {
  let out = [];
  for (const line of String(jsonl).split('\n')) {
    if (!line.trim() || !worth(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain || o.isMeta) continue;
    if (o.type === 'attachment') { if (o.attachment?.type === 'queued_command' && strip(o.attachment.prompt || '')) out = []; continue; }
    const texts = blocks(o.message?.content).filter((b) => b.type === 'text').map((b) => strip(b.text)).filter(Boolean);
    if (o.type === 'user') { if (texts.length) out = []; continue; }
    if (o.type === 'assistant') out.push(...texts);
  }
  return out.join('\n\n');
}
// The owner's message that started the last turn: the newest user text (a queued prompt counts; harness notices marked isMeta, tool
// results and sidechains do not). The Stop hook and the done check judge an answer-only turn by it (owner 2026-12-06). '' when none.
export function lastPromptOf(jsonl) {
  let out = '';
  for (const line of String(jsonl).split('\n')) {
    if (!line.trim() || !worth(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain || o.isMeta) continue;
    if (o.type === 'attachment') { const q = o.attachment?.type === 'queued_command' && strip(o.attachment.prompt || ''); if (q) out = q; continue; }
    if (o.type !== 'user') continue;
    const texts = blocks(o.message?.content).filter((b) => b.type === 'text').map((b) => strip(b.text)).filter(Boolean);
    if (texts.length) out = texts.join('\n');
  }
  return out;
}
// The STATUS line of the reply that ended before the last prompt (the session's previous closing): the newest STATUS line the agent
// wrote before the newest user text. A short reply to a routine lane result may end bare when it restates that line (goal-check.js
// noticeShortReplyOf, 2026-12-09). '' when none.
export function prevStatusLineOf(jsonl) {
  let prev = '', cur = '';
  for (const line of String(jsonl).split('\n')) {
    if (!line.trim() || !worth(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain || o.isMeta) continue;
    const queued = o.type === 'attachment' && o.attachment?.type === 'queued_command' && strip(o.attachment.prompt || '');
    const texts = queued ? [queued] : blocks(o.message?.content).filter((b) => b.type === 'text').map((b) => strip(b.text)).filter(Boolean);
    if (!texts.length) continue;
    if (o.type === 'assistant') { for (const t of texts) for (const l of t.split('\n')) if (/^\W*STATUS:/i.test(l.trim())) cur = l.trim(); continue; }
    if (o.type === 'user' || queued) { prev = cur || prev; cur = ''; }
  }
  return prev;
}
export async function prevStatusLineText(file, bytes = 1024 * 1024) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat(), len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    let s = buf.toString('utf8');
    if (len < size) s = s.slice(s.indexOf('\n') + 1);
    return prevStatusLineOf(s);
  } catch { return ''; } finally { await fh?.close().catch(() => {}); }
}
// What happened since the last "Goal check:" question: every finished reply (a block with a STATUS line; a Stop hook resend does not
// erase the one before it) up to the next message a person sent, and whether there was one (`newAsk`). null: no question in this text.
// ai: prompt-senders.js shown(), so that a message a program typed (lane result, done check) does not count as a person's.
export function goalExchangeOf(jsonl, ai = []) {
  let ex = null, block = [];
  const flush = () => { const t = block.join('\n\n'); block = []; if (ex && !ex.newAsk && /^\W*STATUS:/im.test(t)) ex.replies.push(t); };
  for (const line of String(jsonl).split('\n')) {
    if (!line.trim() || !worth(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain) continue;
    const queued = o.type === 'attachment' && o.attachment?.type === 'queued_command';
    const texts = queued ? [strip(o.attachment.prompt || '')] : blocks(o.message?.content).filter((b) => b.type === 'text').map((b) => strip(b.text));
    const text = texts.filter(Boolean).join('\n');
    if (o.type === 'assistant') { if (!o.isMeta && text) block.push(text); continue; }
    if (!text || (o.type !== 'user' && !queued)) continue;
    flush();
    if (o.isMeta || /^\[request interrupted/i.test(text)) continue;
    if (/^goal check:/i.test(text)) ex = { replies: [], newAsk: false };
    else if (ex && !aiSenderOf(text, ai)) ex.newAsk = true;
  }
  flush();
  return ex;
}
export async function goalExchangeText(file, ai = [], bytes = TAIL_BYTES) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat(), len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    let s = buf.toString('utf8');
    if (len < size) s = s.slice(s.indexOf('\n') + 1);
    return goalExchangeOf(s, ai);
  } catch { return null; } finally { await fh?.close().catch(() => {}); }
}
export async function lastPromptText(file, bytes = 1024 * 1024) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat(), len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    let s = buf.toString('utf8');
    if (len < size) s = s.slice(s.indexOf('\n') + 1);
    return lastPromptOf(s);
  } catch { return ''; } finally { await fh?.close().catch(() => {}); }
}
// The answer for an unchanged file (same inode, size and mtime) is kept: the done-check asks for every stopped session's reply on
// each tick, and a stopped session's file does not change (2026-11-30: 1 MiB per call, a third of the dashboard's transcript reads).
const replyCache = new Map();   // `${file}\0${bytes}` -> { key, text }
export async function lastReplyText(file, bytes = 1024 * 1024) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size, ino, mtimeMs } = await fh.stat(), key = `${ino}:${size}:${mtimeMs}`, ck = `${file}\0${bytes}`;
    const hit = replyCache.get(ck);
    if (hit?.key === key && Date.now() - mtimeMs > 1000) return hit.text;   // a write in the same mtime tick: read again
    const len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    let s = buf.toString('utf8');
    if (len < size) s = s.slice(s.indexOf('\n') + 1);   // the first line is cut
    const text = lastReplyOf(s);
    replyCache.delete(ck); replyCache.set(ck, { key, text });
    if (replyCache.size > 300) replyCache.delete(replyCache.keys().next().value);
    return text;
  } catch { return ''; } finally { await fh?.close().catch(() => {}); }
}

// The reasoning effort Claude Code runs with ("low" ... "max"): every api-request-shape record carries `"effort":"<level>"`; the last one in the file's tail wins.
export async function effortOf(file, bytes = 256 * 1024) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat(), len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const all = [...buf.toString('utf8').matchAll(/"effort":"([a-z]{3,8})"/g)];
    return all.length ? all[all.length - 1][1] : null;
  } catch { return null; } finally { await fh?.close().catch(() => {}); }
}

// The model of the last reply, read like effortOf: "claude-opus-5-5-20260101" reads as "Opus 5.5", like the footer says it;
// another provider's id stays as it is. A session without the harness has no footer to name it.
export async function modelUsedOf(file, bytes = 256 * 1024) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat(), len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const id = [...buf.toString('utf8').matchAll(/"model":"([A-Za-z0-9][\w.:/\[\]-]*)"/g)].at(-1)?.[1];
    if (!id) return null;
    const m = /^claude-(opus|sonnet|haiku|fable)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(id);
    return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
  } catch { return null; } finally { await fh?.close().catch(() => {}); }
}

// Task documents the session itself wrote: a Write / Edit of <...>/docs/tasks/*.md in the tail of its file -> absolute paths (newest last, unique).
export async function taskDocsWritten(file, bytes = TAIL_BYTES) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat(), len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const out = new Set();
    for (const m of buf.toString('utf8').matchAll(/"file_path":"((?:\/[^"\\]+)+\/docs\/tasks\/[^"\\\/]+\.md)"/gi)) { out.delete(m[1]); out.add(m[1]); }
    return [...out];
  } catch { return []; } finally { await fh?.close().catch(() => {}); }
}

// taskDocsWritten, read incrementally (2026-11-30: the doc buttons re-read the newest 3 MB of every session file every 30 s, the largest
// disk reader left): the offset of every match is kept, only bytes appended since the last call are scanned (from `overlap` before the
// old end, so a match cut by the old end is found whole), and matches that left the window are dropped. Same result as
// taskDocsWritten(file, bytes) on the same file; an unchanged file is not read; a rewritten or shorter file is read again in full.
// Decoded as latin1 so an index is a byte offset: the pattern's own characters are ASCII, and UTF-8 bytes of a path never match them.
const TASK_DOC_RE = /"file_path":"((?:\/[^"\\]+)+\/docs\/tasks\/[^"\\\/]+\.md)"/gi;
export function createTaskDocsReader(bytes = TAIL_BYTES, { overlap = 64 * 1024, maxFiles = 500 } = {}) {
  const state = new Map();   // file -> { ino, mtimeMs, size, hits: Map(offset -> path) }
  return async function read(file) {
    let fh;
    try {
      fh = await fsp.open(file, 'r');
      const st = await fh.stat(), size = st.size, start = Math.max(0, size - bytes);
      let e = state.get(file);
      if (!e || e.ino !== st.ino || size < e.size || (size === e.size && e.mtimeMs !== st.mtimeMs)) e = { ino: st.ino, mtimeMs: st.mtimeMs, size: 0, hits: new Map() };
      if (size !== e.size) {
        const from = Math.max(start, e.size - overlap), buf = Buffer.alloc(size - from);
        const { bytesRead } = await fh.read(buf, 0, buf.length, from);
        for (const m of buf.subarray(0, bytesRead).toString('latin1').matchAll(TASK_DOC_RE)) e.hits.set(from + m.index, Buffer.from(m[1], 'latin1').toString('utf8'));
        e.size = from + bytesRead; e.mtimeMs = st.mtimeMs;
      }
      for (const k of e.hits.keys()) if (k < start) e.hits.delete(k);
      state.delete(file); state.set(file, e);
      if (state.size > maxFiles) state.delete(state.keys().next().value);
      const out = new Set();
      for (const [, p] of [...e.hits].sort((x, y) => x[0] - y[0])) { out.delete(p); out.add(p); }
      return [...out];
    } catch { return []; } finally { await fh?.close().catch(() => {}); }
  };
}

// Timeline of one Claude session from its file: the owner's prompts and the STATUS lines the agent wrote, with their times (newest last, at most `limit`).
export async function timelineOf(file, { bytes = TAIL_BYTES, limit = 120 } = {}) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat(), len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const out = [];
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.includes('"timestamp"') || !(line.includes('"type":"user"') || line.includes('"type":"assistant"'))) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }   // the first line of a tail can be cut
      const at = Date.parse(r.timestamp); if (!at) continue;
      const parts = blocks(r.message?.content);
      if (r.type === 'user' && !r.isMeta) {
        const t = strip(parts.filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
        if (t && !t.startsWith('[Request interrupted')) out.push({ at, kind: 'prompt', text: t.replace(/\s+/g, ' ').slice(0, 220) });
      } else if (r.type === 'assistant') {
        for (const b of parts) {
          if (b.type !== 'text') continue;
          const m = /^\s*STATUS:\s*(.+)$/m.exec(b.text || '');
          if (m) out.push({ at, kind: 'status', text: m[1].replace(/\s+/g, ' ').slice(0, 260) });
        }
      }
    }
    return out.slice(-limit);
  } catch { return []; } finally { await fh?.close().catch(() => {}); }
}

// readConversation's text, reading only what was appended since the last call for the same file and maxChars (2026-11-30: the reader
// re-scanned other sessions' files backwards in 4 MiB chunks each time they grew, a third of the dashboard's disk reads). Each kept
// record is a rendered line with its byte offset; the oldest are dropped once the newer ones hold maxChars. A new inode, a shorter file,
// or changed first bytes or bytes before the read offset (a rewrite) read the file again from the end. A file whose first scan stopped
// on maxScan before maxChars is read in full each time (readConversation). -> { read(file, { maxChars, maxScan }) => Promise<string> }
export function createConversationReader({ maxEntries = 40, record = renderRecord, worth: keep = worth } = {}) {
  const states = new Map();   // `${file}\0${maxChars}\0${maxScan}` -> state
  const MARK = 128;
  const bytesAt = async (fh, pos, len) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.toString('latin1', 0, bytesRead); };
  const render = (line) => { if (!line || !keep(line)) return null; let o; try { o = JSON.parse(line); } catch { return null; } const pieces = record(o); if (!pieces.length) return null; let chars = 0; for (const p of pieces) chars += p.length + 2; return { pieces, chars }; };
  // the first read: backwards from the end like readConversation, keeping each record's offset. -> { recs (oldest first), offset, bounded }
  async function scanBack(fh, size, maxChars, maxScan) {
    let pos = size, carry = Buffer.alloc(0), chars = 0, offset = null;
    const recs = [];   // newest first
    while (pos > 0 && size - pos < maxScan && chars < maxChars) {
      const start = Math.max(0, pos - CHUNK);
      const buf = Buffer.alloc(pos - start); await fh.read(buf, 0, buf.length, start);
      const data = Buffer.concat([buf, carry]);
      const nl = start > 0 ? data.indexOf(0x0a) : -1;
      carry = nl >= 0 ? data.subarray(0, nl) : Buffer.alloc(0);
      let end = data.length;   // lines of data[nl + 1 .. end), newest first; data index i is file offset start + i
      for (;;) {
        const b = data.lastIndexOf(0x0a, end - 1);
        const a = Math.max(b, nl) + 1;
        if (offset === null) offset = start + a;   // the newest line: the text after the last newline ('' when the file ends with one)
        else if (chars < maxChars) { const r = render(data.toString('utf8', a, end)); if (r) { recs.push({ start: start + a, ...r }); chars += r.chars; } }
        if (a <= nl + 1 || chars >= maxChars) break;
        end = a - 1;
      }
      pos = start;
    }
    // the text after the last newline (if any) is rendered by every read, never kept
    return { recs: recs.reverse(), offset: offset ?? size, bounded: pos > 0 && chars < maxChars };
  }
  async function step(st, file, maxChars, maxScan) {
    const fh = await fsp.open(file, 'r');
    try {
      const { size, ino } = await fh.stat();
      if (st.ino !== ino || size < st.offset || (st.offset > 0 && (await bytesAt(fh, 0, st.head.length) !== st.head || await bytesAt(fh, st.offset - st.mark.length, st.mark.length) !== st.mark))) {
        const s = await scanBack(fh, size, maxChars, maxScan);
        Object.assign(st, { ino, recs: s.recs, offset: s.offset, bounded: s.bounded });
      } else if (size > st.offset) {
        const buf = Buffer.alloc(size - st.offset), got = buf.subarray(0, (await fh.read(buf, 0, buf.length, st.offset)).bytesRead);
        const last = got.lastIndexOf(0x0a);
        for (let a = 0, b = last >= 0 ? got.indexOf(0x0a) : -1; b !== -1 && b <= last; a = b + 1, b = got.indexOf(0x0a, a)) {
          const r = render(got.toString('utf8', a, b)); if (r) st.recs.push({ start: st.offset + a, ...r });
        }
        st.offset += last + 1;
      }
      if (st.bounded) { st.recs = []; return null; }   // readConversation reads it
      st.head = await bytesAt(fh, 0, Math.min(MARK, st.offset)); st.mark = await bytesAt(fh, Math.max(0, st.offset - MARK), Math.min(MARK, st.offset));
      // drop the oldest records the newer ones make unneeded
      let sum = 0, keep = st.recs.length;
      while (keep > 0 && sum < maxChars) sum += st.recs[--keep].chars;
      if (keep > 0) st.recs.splice(0, keep);
      let frag = null;   // the text after the last newline, as readConversation renders it
      if (size > st.offset) { const fb = Buffer.alloc(size - st.offset); const { bytesRead } = await fh.read(fb, 0, fb.length, st.offset); frag = render(fb.toString('utf8', 0, bytesRead)); }
      // the same choice as readConversation: newest first until maxChars, inside the scanned window; the same one closing section per turn
      const floor = size - Math.ceil(maxScan / CHUNK) * CHUNK;
      const flat = []; let chars = 0;
      const state = { seen: false };
      const addPieces = (ps) => { for (let k = ps.length - 1; k >= 0; k--) { const p = dropOlderClosing(ps[k], state); if (p.trim()) flat.push(p); } };
      if (frag) { addPieces(frag.pieces); chars += frag.chars; }
      for (let i = st.recs.length - 1; i >= 0 && chars < maxChars; i--) {
        if (floor > 0 && st.recs[i].start <= floor) break;
        addPieces(st.recs[i].pieces); chars += st.recs[i].chars;
      }
      return balancedPieces(flat.reverse()).join('\n\n');
    } finally { await fh.close(); }
  }
  return {
    async read(file, { maxChars = MAX_CHARS, maxScan = MAX_SCAN } = {}) {
      const key = `${file}\0${maxChars}\0${maxScan}`;
      let st = states.get(key);
      if (!st) {
        st = { ino: null, offset: 0, head: '', mark: '', recs: [], bounded: false, chain: Promise.resolve() };
        states.set(key, st);
        if (states.size > maxEntries) states.delete(states.keys().next().value);
      }
      const p = st.chain.then(() => step(st, file, maxChars, maxScan));
      st.chain = p.catch(() => {});
      try {
        const text = await p;
        return text === null ? readConversation(file, { maxChars, maxScan, record, worth: keep }) : text;
      } catch (e) { states.delete(key); throw e; }
    },
  };
}
