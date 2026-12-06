// The conversation a pane runs, per agent: the id the usage tailer names its trace with
// (traceIdOf(agent, sessionId), usage/lf-common.js).
//
// A resumed session runs the conversation it had before, and that conversation's last turn can still be older than the
// new tmux session (the agent has not answered yet): without the live conversation, the token chip of the session list
// stays empty (owner 2026-12-06: "when i resume a session i should still see the token").
//
// claude:   the transcript's session id (the dashboard reads ~/.claude/sessions/<pid>.json).
// codex:    the conversation the pane runs: `codex resume <id>` names it on the command line, and the rollout of the
//           pane names it the way the tailer reads it (the last session_meta: session_id || id).
// opencode: the id of the session in OpenCode's own database (`opencode -s ses_xxx` names it).
// minimax:  the session folder's id (`mcode -c` names none: the pane's conversation is the one whose text it shows).
// A pane runs a top-level conversation, and that is the id the tailer names the trace with (a child session's trace is
// its root's). A session that runs another conversation keeps the empty chip it had before: no wrong number.
import { open } from 'node:fs/promises';

// Codex names the conversation it resumes on the command line: `codex resume <id>`.
export const codexIdFromArgs = (args) => {
  const m = /(?:^|\s)resume(?:\s+|=)([A-Za-z0-9][A-Za-z0-9_-]{3,80})(?:\s|$)/.exec(String(args || ''));
  return m ? m[1] : null;
};

// OpenCode names the session it runs on the command line: `opencode -s ses_xxx`.
export const opencodeIdFromArgs = (args) => {
  const m = /(?:^|\s)(?:-s|--session)[ =](ses_[A-Za-z0-9]+)/.exec(String(args || ''));
  return m ? m[1] : null;
};

// The conversation a Codex rollout names, read the way the tailer reads it (usage/ingest.js codexReader): the last
// session_meta of the file wins, and its session_id (the conversation) comes before its id (the rollout). A rollout of a
// forked conversation names the conversation it came from in session_id and the fork in id: the tailer names the trace
// after the conversation, so the chip follows the same id.
export const codexConversationId = (text) => {
  let id = null;
  for (const line of String(text || '').split('\n')) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o?.type !== 'session_meta') continue;
    const p = o.payload || o;
    const v = p.session_id || p.id;
    if (typeof v === 'string' && v) id = v;
  }
  return id;
};

// The conversation a Codex rollout names, read from the file: its head (a rollout writes its session meta at the start)
// and its tail (a rollout that was continued writes a second meta further down).
export const rolloutConversationId = async (file, { head = 512 * 1024, tail = 64 * 1024 } = {}) => {
  if (!file) return null;
  let text = '';
  try {
    const fh = await open(file, 'r');
    try {
      const { size } = await fh.stat();
      const buf = Buffer.alloc(Math.min(head, size));
      await fh.read(buf, 0, buf.length, 0);
      text = buf.toString('utf8');
      if (size > head) {
        const t = Buffer.alloc(Math.min(tail, size - head));
        await fh.read(t, 0, t.length, size - t.length);
        text += `\n${t.toString('utf8')}`;
      }
    } finally { await fh.close(); }
  } catch { return null; }
  return codexConversationId(text);
};

// A MiniMax session folder ends in `session_<base64url of the session id>`: the id of the conversation it holds.
export const minimaxIdFromFile = (file) => {
  const parts = String(file || '').split('/').filter(Boolean);
  const dir = parts[parts.length - 2] || '';   // the session folder that holds messages.jsonl
  const i = dir.indexOf('session_');
  if (i < 0) return null;
  try { const id = Buffer.from(dir.slice(i + 8), 'base64url').toString('utf8'); return /^[\w.-]+$/.test(id) ? id : null; } catch { return null; }
};

// The live conversation of a pane, cached per tmux session (the pane's pid). A conversation id changes only when the
// agent starts another one (codex /new), so it is looked up again after the ttl: the lookup reads the agent's own
// files, so it is not free. A pane that is gone leaves its entry behind (the key holds its pid): the old ones are
// dropped once the map grows.
export function createLiveConversation({ codex, opencode, minimax, now = () => Date.now(), ttlMs = 60000, nullTtlMs = 300000, maxEntries = 200 } = {}) {
  const cache = new Map();
  const keyOf = (name, { agent, pane } = {}) => `${name}|${agent}|${pane?.pid || 0}`;
  function prune() {
    while (cache.size > maxEntries) {
      let dropped = false;
      for (const [k, v] of cache) { if (!v.busy) { cache.delete(k); dropped = true; break; } }   // a running lookup keeps its entry
      if (!dropped) break;
    }
  }
  // The conversation a pane runs, as it is known: no file is read (the tick asks this every second).
  function cached(name, { agent, pane } = {}) {
    return cache.get(keyOf(name, { agent, pane }))?.id || null;
  }
  async function liveConversationId(name, { agent, pane, table } = {}) {
    if (!name || !pane?.pid) return null;
    if (agent !== 'codex' && agent !== 'opencode' && agent !== 'minimax') return null;
    const key = keyOf(name, { agent, pane });
    let e = cache.get(key);
    if (e) {
      if (e.busy) return e.id || null;   // a lookup is already running: its answer lands on the next poll
      const age = now() - e.at;
      if (e.id ? age < ttlMs : age < nullTtlMs) return e.id;   // known (or looked up recently): no file is read
    } else { e = { id: null, at: 0, busy: false }; cache.set(key, e); }
    e.busy = true;
    let id = null;
    try {
      if (agent === 'codex') id = (await codex?.(name, pane, table)) || null;
      else if (agent === 'opencode') id = (await opencode?.(name, pane, table)) || null;
      else id = (await minimax?.(name, pane, table)) || null;
    } catch { id = null; }
    e.id = id; e.at = now(); e.busy = false;
    prune();
    return id;
  }
  return { cached, liveConversationId };
}
