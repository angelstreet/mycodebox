// The right panel of a single card (owner 2026-11-30): the owner's prompts, the session's files and its web links, read from the Claude
// session file. The first read takes the newest `bytes`; after that only what was appended, so the list is stable and a poll is cheap.
import { open } from 'node:fs/promises';
import { aiSenderOf } from './public/prompt-sig.js';
import { filePathSpans } from './public/file-links.js';
import { mediaPathsIn } from './public/media-links.js';
import { summaryOf } from './public/reader-summary.js';

export const FIRST_BYTES = 32 * 1024 * 1024;
export const CAPS = { prompts: 200, files: 150, links: 80 };
const CHUNK = 4 * 1024 * 1024;
const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]|]+/g;
const strip = (s) => String(s).replace(/<(system-reminder|task-notification|cross-session-message)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<(command-[a-z-]+|local-command-[a-z-]+)>[\s\S]*?<\/\1>/g, '').trim();
const blocks = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []);
const worth = (l) => l.includes('"queued_command"') || l.includes('"type":"assistant"') || (l.includes('"type":"user"') && !l.includes('"tool_result"'));
// how a tool call relates a file to the session; a stronger one is kept: sent > edited > mentioned
const TOOL_HOW = { Edit: 'edited', Write: 'edited', MultiEdit: 'edited', NotebookEdit: 'edited', SendUserFile: 'sent' };
const RANK = { mentioned: 0, edited: 1, sent: 2 };

export const emptyState = () => ({ prompts: [], files: new Map(), links: new Map(), summary: null });

// newest = last inserted: a repeat moves to the end; the oldest fall out over twice the cap
function bump(map, key, value, cap) {
  map.delete(key); map.set(key, value);
  if (map.size > cap * 2) map.delete(map.keys().next().value);
}
function addFile(st, path, how, at) {
  if (!path || path.length > 300) return;
  // the owner types attachments as @/home/...png; drop the leading @ so the
  // stored key matches what fileUrl serves (/files/<abs>)
  if (path.startsWith('@')) path = path.slice(1);
  if (!path) return;
  const old = st.files.get(path);
  // an absolute path and the short name a reply used for it are one file
  if (how === 'mentioned' && !old) for (const [k, v] of st.files) if (k.endsWith(`/${path}`)) { bump(st.files, k, { how: v.how, at }, CAPS.files); return; }
  if (how !== 'mentioned') for (const [k, v] of st.files) if (v.how === 'mentioned' && path.endsWith(`/${k}`)) st.files.delete(k);
  bump(st.files, path, { how: old && RANK[old.how] > RANK[how] ? old.how : how, at }, CAPS.files);
}
function addText(st, text, at, { files = true } = {}) {
  for (const m of text.match(URL_RE) || []) {
    const url = m.replace(/[.,;:!?*_]+$/, '');
    if (url.length > 10 && url.length <= 600) bump(st.links, url, { at }, CAPS.links);
  }
  if (!files) return;
  const prose = text.replace(URL_RE, ' ');
  for (const f of filePathSpans(prose, { bare: false })) addFile(st, f.path, 'mentioned', at);
  for (const p of mediaPathsIn(prose, { relative: true })) addFile(st, typeof p === 'string' ? p : p.path, 'mentioned', at);
}
function addPrompt(st, raw, at) {
  const text = strip(raw).replace(/^\s*<pasted_content\b[^>]*>|<\/pasted_content\b[^>]*>\s*$/g, '').trim();
  if (!text || /^\[Request interrupted/.test(text) || /^Caveat: /.test(text)) return;
  st.prompts.push({ at, text: text.slice(0, 600) });
  if (st.prompts.length > CAPS.prompts * 3) st.prompts.splice(0, CAPS.prompts);
}
export function addLine(st, line) {
  if (!line || !worth(line)) return;
  let o; try { o = JSON.parse(line); } catch { return; }
  if (!o || o.isSidechain || o.isMeta || o.isCompactSummary) return;   // a compaction summary quotes old prompts: not one of them
  const at = o.timestamp || null;
  if (o.type === 'attachment') {
    if (o.attachment?.type === 'queued_command' && typeof o.attachment.prompt === 'string') addPrompt(st, o.attachment.prompt, at);
    return;
  }
  for (const b of blocks(o.message?.content)) {
    if (b.type === 'text') {
      if (o.type === 'user') { addPrompt(st, b.text, at); addText(st, strip(b.text), at); }
      else if (o.type === 'assistant') {
        addText(st, strip(b.text), at);
        const sum = summaryOf(b.text);   // the latest turn that ended with one: shown while the next reply is still being written
        if (sum?.lines.length) st.summary = { lines: sum.lines, at };
      }
    } else if (b.type === 'tool_use' && o.type === 'assistant') {
      const how = TOOL_HOW[b.name];
      if (!how) continue;
      const paths = b.name === 'SendUserFile' ? (Array.isArray(b.input?.files) ? b.input.files : []) : [b.input?.file_path || b.input?.notebook_path];
      for (const p of paths) if (typeof p === 'string') addFile(st, p, how, at);
    }
  }
}
// -> what the panel shows, newest first. ai: the prompt-senders list; a prompt the AI side typed is not the owner's.
export function panelView(st, ai = []) {
  return {
    prompts: st.prompts.filter((p) => !aiSenderOf(p.text, ai)).slice(-CAPS.prompts).reverse(),
    files: [...st.files].slice(-CAPS.files).reverse().map(([path, v]) => ({ path, ...v })),
    links: [...st.links].slice(-CAPS.links).reverse().map(([url, v]) => ({ url, ...v })),
    summary: st.summary,
  };
}

// The same panel from records held in memory (a cloud session has no file on this host).
export function panelOfText(jsonl, ai = []) {
  const st = emptyState();
  for (const line of String(jsonl).split('\n')) addLine(st, line);
  return panelView(st, ai);
}

export function createPanelReader({ firstBytes = FIRST_BYTES, maxSessions = 24 } = {}) {
  const cache = new Map();   // file -> { pos, carry, st, busy }
  async function advance(file, e) {
    const fh = await open(file, 'r');
    try {
      const { size } = await fh.stat();
      if (size < e.pos) { e.pos = 0; e.carry = Buffer.alloc(0); e.st = emptyState(); e.fresh = true; }
      let skipFirst = false;
      if (e.fresh && size - e.pos > firstBytes) { e.pos = size - firstBytes; skipFirst = true; }
      e.fresh = false;
      while (e.pos < size) {
        const buf = Buffer.alloc(Math.min(CHUNK, size - e.pos));
        const { bytesRead } = await fh.read(buf, 0, buf.length, e.pos);
        if (!bytesRead) break;
        e.pos += bytesRead;
        let data = Buffer.concat([e.carry, buf.subarray(0, bytesRead)]);
        if (skipFirst) { const nl = data.indexOf(0x0a); if (nl < 0) { e.carry = Buffer.alloc(0); continue; } data = data.subarray(nl + 1); skipFirst = false; }
        const end = data.lastIndexOf(0x0a);
        e.carry = Buffer.from(data.subarray(end + 1));   // a line still being written waits for its end
        if (end >= 0) for (const line of data.subarray(0, end).toString('utf8').split('\n')) addLine(e.st, line);
      }
    } finally { await fh.close(); }
  }
  async function read(file, ai = []) {
    let e = cache.get(file);
    if (!e) e = { pos: 0, carry: Buffer.alloc(0), st: emptyState(), fresh: true, busy: Promise.resolve() };
    cache.delete(file); cache.set(file, e);
    if (cache.size > maxSessions) cache.delete(cache.keys().next().value);
    const run = e.busy.then(() => advance(file, e));   // two readers of one file take turns
    e.busy = run.catch(() => {});
    await run;
    return panelView(e.st, ai);
  }
  return { read };
}
