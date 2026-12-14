// Fresh start after an accepted done (token audit 2026-12-13, recommendation 2). A finished Claude session keeps its whole task
// in context, and every follow-up (a lane conflict, a later ask) re-reads it. Once the done is accepted, type `/compact` into the
// pane once: the next turn reads a short summary instead. `/compact`, not `/clear`: a follow-up still knows what was done.
// Agents cannot run either command themselves, so the harness does it. One compact per done turn (name + doneAt), kept on disk
// so a server restart does not compact the same finished sessions again. Only a big context is compacted (owner 2026-12-14): a
// summary of a small one saves little and loses detail, so a session at or under FRESH_START_MIN_TOKENS is left as it is.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const FRESH_START_CMD = '/compact';
const KEEP = 500;
export const FRESH_START_MIN_TOKENS = 100000;

export function createFreshStart({ stateDir = null, send, agentOf = async () => null, mode = () => 'live', contextOf = async () => null, minTokens = FRESH_START_MIN_TOKENS, log = console } = {}) {
  const file = stateDir ? join(stateDir, 'fresh-start.json') : null;
  let seen = {};
  if (file) { try { seen = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { seen = {}; } }
  const save = () => {
    if (!file) return;
    const keys = Object.keys(seen);
    if (keys.length > KEEP) for (const k of keys.slice(0, keys.length - KEEP)) delete seen[k];
    try { mkdirSync(stateDir, { recursive: true }); writeFileSync(file, JSON.stringify(seen)); } catch (e) { log.error?.('[fresh-start] save', e.message); }
  };
  // name: the session; doneAt: the accepted done turn's time. Resolves true when /compact was typed.
  return async function accepted(name, doneAt) {
    const m = mode();
    if (m === 'off' || !name) return false;
    const key = String(doneAt || 'none');
    if (seen[name] === key) return false;
    let agent = null; try { agent = await agentOf(name); } catch { agent = null; }
    if (agent !== 'claude') return false;   // /compact is a Claude Code command
    let used = null; try { used = await contextOf(name); } catch { used = null; }
    if (!Number.isFinite(used)) return false;   // size unknown: try again on the next tick
    delete seen[name]; seen[name] = key; save();
    if (used <= minTokens) return false;        // small context: nothing worth compacting
    if (m === 'dry') { log.info?.(`[fresh-start] dry: would compact ${name}`); return false; }
    try { await send(name, FRESH_START_CMD); return true; }
    catch (e) { delete seen[name]; save(); log.error?.('[fresh-start] send', name, e.message); return false; }
  };
}
