// The conversation a pane runs, per agent: the id the usage tailer names its trace with
// (traceIdOf(agent, sessionId), usage/lf-common.js).
//
// A resumed session runs the conversation it had before, and that conversation's last turn can still be older than the
// new tmux session (the agent has not answered yet): without the live conversation, the token chip of the session
// list stays empty (owner 2026-12-06: "when i resume a session i should still see left panel the token").
//
// claude:   the transcript's session id (the dashboard reads ~/.claude/sessions/<pid>.json).
// codex:    the rollout's conversation id (the rollout proven to be this pane's; `codex resume <id>` names it too).
// opencode: the id of the session in OpenCode's own database (`opencode -s ses_xxx` names it).
// minimax:  the session folder's id (`mcode -c` names none: the pane's conversation is the one whose text it shows).
// A pane runs a top-level conversation, and that is the id the tailer names the trace with (a child session's trace is
// its root's). A session that runs a child conversation keeps the empty chip it had before: no wrong number.

// Codex names the conversation on the command line when the session resumes it: `codex resume <id>`.
export const codexIdFromArgs = (args) => {
  const m = /(?:^|\s)resume(?:\s+|=)([A-Za-z0-9][A-Za-z0-9_-]{3,80})(?:\s|$)/.exec(String(args || ''));
  return m ? m[1] : null;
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
// files, so it is not free.
export function createLiveConversation({ codex, opencode, minimax, now = () => Date.now(), ttlMs = 60000, nullTtlMs = 60000, maxEntries = 200 } = {}) {
  const cache = new Map();
  // A pane that is gone leaves its entry behind (the key holds its pid): the old ones are dropped once the map grows.
  function prune() {
    if (cache.size <= maxEntries) return;
    for (const [k, v] of cache) { if (now() - v.at >= nullTtlMs) cache.delete(k); }
  }
  async function liveConversationId(name, { agent, pane, table } = {}) {
    if (!name || !pane?.pid) return null;
    if (agent !== 'codex' && agent !== 'opencode' && agent !== 'minimax') return null;
    const key = `${name}|${agent}|${pane.pid}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < (hit.id ? ttlMs : nullTtlMs)) return hit.id;
    let id = null;
    try {
      if (agent === 'codex') id = (await codex?.(name, pane, table)) || null;
      else if (agent === 'opencode') id = (await opencode?.(name, pane, table)) || null;
      else id = (await minimax?.(name, pane, table)) || null;
    } catch { id = null; }
    cache.set(key, { id, at: now() });
    prune();
    return id;
  }
  return { liveConversationId };
}
