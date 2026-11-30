// Text another session typed into a pane with raw tmux (send-keys, set-buffer + paste-buffer), read from the agents' own session files
// (owner 2026-11-30, third report: a session typed into the manager with `tmux send-keys`, the server never saw it, so no sender was
// recorded and the reader showed the note as the owner's). The send-keys guard refuses such typing now in Claude sessions; this reads
// what got through anyway: before the guard, Codex / other agents, a guard override. Each find is recorded in prompt-senders.js.
import { open, readdir, stat, realpath } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { shellSegments } from './scripts/live-checkout-guard.js';

const TYPE = /^(?:send|send-keys)$/, SETB = /^(?:setb|set-buffer)$/, PASTE = /^(?:pasteb|paste-buffer)$/;
const KEY = /^(?:Enter|C-[a-zA-Z@\[\]\\^_]|M-\S|Escape|Tab|BTab|Up|Down|Left|Right|BSpace|Space|Home|End|PPage|NPage|PageUp|PageDown|DC|IC|F\d{1,2}|KP\S*)$/;
const sessionOf = (t) => String(t || '').replace(/^=/, '').split(':')[0];

// One shell command line -> [{ target, text }]: what it typed with tmux on the default server, by target session. A private server
// (-L / -S other than default) is not an agent pane here.
export function typedTexts(cmd) {
  if (!/tmux/.test(String(cmd || ''))) return [];
  const out = [];
  let buffer = null;
  for (const { words } of shellSegments(cmd)) {
    const i = words.findIndex((w) => basename(w) === 'tmux');
    if (i < 0) continue;
    let j = i + 1, isPrivate = false;
    for (; j < words.length && /^-/.test(words[j]); j++) {
      const m = /^-([LSfcT])(.*)$/.exec(words[j]);
      if (!m) continue;
      const v = m[2] || words[++j] || '';
      if (m[1] === 'L') isPrivate = v !== 'default';
      if (m[1] === 'S') isPrivate = !/\/tmux-\d+\/default$/.test(v);
    }
    if (isPrivate) continue;
    const verb = words[j] || '', rest = words.slice(j + 1);
    let target = '', literal = false, copy = false, k = 0;
    for (; k < rest.length && /^-./.test(rest[k]); k++) {
      if (rest[k] === '--') { k++; break; }
      const f = rest[k][1], v = rest[k].slice(2);
      if ('tbcN'.includes(f)) { const val = v || rest[++k] || ''; if (f === 't') target = val; continue; }
      if (rest[k].includes('l')) literal = true;
      if (rest[k].includes('X') || rest[k].includes('H')) copy = true;
    }
    const args = rest.slice(k);
    if (TYPE.test(verb) && !copy) {
      const text = (literal ? args : args.filter((a) => !KEY.test(a))).join(literal ? ' ' : '');
      if (text.trim()) out.push({ target: sessionOf(target), text });
    } else if (SETB.test(verb)) buffer = args.join(' ');
    else if (PASTE.test(verb) && buffer) { out.push({ target: sessionOf(target), text: buffer }); buffer = null; }
  }
  return out.filter((x) => x.target);
}

// The shell commands one session-file record ran: a Claude Bash tool call, a Codex shell / exec call.
function commandsOf(o) {
  const out = [];
  if (o?.type === 'assistant') {
    for (const b of Array.isArray(o.message?.content) ? o.message.content : []) if (b.type === 'tool_use' && typeof b.input?.command === 'string') out.push(b.input.command);
  } else if (o?.type === 'response_item' && o.payload) {
    const p = o.payload;
    let a = p.arguments; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = { command: a }; } }
    const c = a?.command ?? a?.cmd ?? p.action?.command;
    if (typeof c === 'string') out.push(c); else if (Array.isArray(c)) out.push(c.at(-1));
  }
  return out.filter((c) => typeof c === 'string');
}
// who typed: the worktree the session runs in names it (cbsession's <repo>-<name>); else "another session"
function typerOf(o) {
  const cwd = o?.cwd || '';
  const b = basename(cwd).replace(/^(?:ghosty-sessions|virtualpytest|mycodebox)-/, '');
  return b && b !== basename(cwd) ? b : (b || 'another session');
}

// Reads the session files under `roots` changed within `windowMs`: the first pass from the last `firstBytes` of each file, then only what
// was appended. onTyped(target, text, by) per find. -> { scan() }
export function createRawTypingScanner({ roots, onTyped, windowMs = 2 * 86400e3, firstBytes = 16 * 1024 * 1024, now = Date.now } = {}) {
  const offsets = new Map();   // file -> bytes read
  async function files() {
    const seen = new Set(), out = [];
    const walk = async (dir, depth) => {
      let ents = []; try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const p = join(dir, e.name);
        if ((e.isDirectory() || e.isSymbolicLink()) && depth > 0) await walk(p, depth - 1);
        else if (e.name.endsWith('.jsonl')) out.push(p);
      }
    };
    for (const r of roots) { let real; try { real = await realpath(r); } catch { continue; } if (seen.has(real)) continue; seen.add(real); await walk(real, 4); }
    return out;
  }
  async function readFile(f) {
    let st; try { st = await stat(f); } catch { return; }
    if (st.mtimeMs < now() - windowMs) return;
    const from = offsets.has(f) ? offsets.get(f) : Math.max(0, st.size - firstBytes);
    if (st.size <= from) { if (st.size < from) offsets.set(f, 0); return; }
    const fh = await open(f, 'r');
    try {
      const buf = Buffer.alloc(st.size - from); await fh.read(buf, 0, buf.length, from);
      const s = buf.toString('utf8'), last = s.lastIndexOf('\n');
      offsets.set(f, from + Buffer.byteLength(s.slice(0, last + 1)));   // a half-written last line is read on the next pass
      for (const line of s.slice(0, last + 1).split('\n')) {
        if (!line.includes('tmux') || !/send-keys|set-buffer|setb|\bsend\b/.test(line)) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        for (const c of commandsOf(o)) for (const t of typedTexts(c)) onTyped(t.target, t.text, typerOf(o));
      }
    } finally { await fh.close().catch(() => {}); }
  }
  async function scan() {
    for (const f of await files()) await readFile(f).catch(() => {});
  }
  return { scan };
}
