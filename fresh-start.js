// Fresh start of a finished session (token audit 2026-12-13, recommendation 2). A finished Claude session keeps its whole task in
// context, and every follow-up re-reads it. An accepted done only marks the session; `/compact` is typed when the owner's next request
// arrives, just before it (owner 2026-12-16: a finished session that gets no new request is left alone). Claude Code queues the request
// while it compacts and answers it after. `/compact`, not `/clear`: a follow-up still knows what was done. Harness, lane and agent
// messages never trigger it. One compact per done turn, kept on disk across restarts, and only for a context over
// FRESH_START_MIN_TOKENS (owner 2026-12-14): a summary of a small one saves little and loses detail.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const FRESH_START_CMD = '/compact';
const KEEP = 500;
export const FRESH_START_MIN_TOKENS = 100000;
// Pure. The owner's own new message: not another sender's, and not a slash command.
export const isNewRequest = (by, text) => (by === 'owner' || /^owner-/.test(String(by || ''))) && !!String(text || '').trim() && !/^\s*\//.test(String(text));

// stateDir/fresh-start.json: { name: { doneAt, armed } }; a plain string is the older format: that done turn was already handled.
export function createFreshStart({ stateDir = null, send, agentOf = async () => null, mode = () => 'live', contextOf = async () => null, idleDone = () => true, minTokens = FRESH_START_MIN_TOKENS, log = console } = {}) {
  const file = stateDir ? join(stateDir, 'fresh-start.json') : null;
  let seen = {};
  if (file) { try { seen = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { seen = {}; } }
  const save = () => {
    if (!file) return;
    const keys = Object.keys(seen);
    if (keys.length > KEEP) for (const k of keys.slice(0, keys.length - KEEP)) delete seen[k];
    try { mkdirSync(stateDir, { recursive: true }); writeFileSync(file, JSON.stringify(seen)); } catch (e) { log.error?.('[fresh-start] save', e.message); }
  };
  return {
    // An accepted done (name, the done turn's time): marks the session, types nothing. True when newly marked.
    accepted(name, doneAt) {
      if (!name || mode() === 'off') return false;
      const key = String(doneAt || 'none'), e = seen[name];
      if ((typeof e === 'string' ? e : e?.doneAt) === key) return false;
      delete seen[name]; seen[name] = { doneAt: key, armed: true }; save();
      return true;
    },
    // Before a message is typed into the pane. True when /compact was typed first. Never throws: the request goes out whatever happens here.
    async beforeRequest(name, { by = null, text = '' } = {}) {
      const e = seen[name], m = mode();
      if (!e?.armed || m === 'off' || !isNewRequest(by, text)) return false;
      e.armed = false; save();   // this request uses the mark up, compacted or not
      try {
        if (!idleDone(name) || await agentOf(name) !== 'claude') return false;   // /compact is a Claude Code command
        const used = await contextOf(name);
        if (!Number.isFinite(used) || used <= minTokens) return false;
        if (m === 'dry') { log.info?.(`[fresh-start] dry: would compact ${name}`); return false; }
        await send(name, FRESH_START_CMD);
        return true;
      } catch (err) { log.error?.('[fresh-start] send', name, err.message); return false; }
    },
  };
}
