// The last messages of a parked session (GET /api/parked/<name>/messages): the owner reads them before pressing Resume. A parked session has
// no pane and no process, so its conversation file is found from the parking record alone.
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const SLACK_MS = 60_000;   // the agent may still write its last line while the park is recorded

// Codex: the rollout file's name ends with the conversation id.
export async function codexFileOf(sessionsDir, id) {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(String(id || ''))) return null;
  const names = await readdir(sessionsDir, { recursive: true }).catch(() => []);
  const hit = names.find((n) => n.endsWith(`-${id}.jsonl`));
  return hit ? join(sessionsDir, hit) : null;
}

// MiniMax: its record has no conversation id. The matches proven while it ran (`session|pid|start` -> file, codex-log.js) name its file; the
// newest one not written after the park is its own. No match: null, never a guess.
export async function minimaxFileOf(store, rec) {
  let known; try { known = JSON.parse(await readFile(store, 'utf8')); } catch { return null; }
  let best = null;
  for (const [key, file] of Object.entries(known || {})) {
    if (key.split('|')[0] !== rec.session) continue;
    const st = await stat(file).catch(() => null);
    if (st && st.mtimeMs <= rec.parkedAt + SLACK_MS && (!best || st.mtimeMs > best.at)) best = { file, at: st.mtimeMs };
  }
  return best?.file || null;
}

// -> the conversation's newest text ('' when the record has no conversation that can be found).
// findClaude(id) -> file | null; read = { claude, codex, minimax: (file, maxChars), opencode: (id, maxChars) }
export async function parkedText(rec, { findClaude, codexDir, minimaxStore, read, maxChars }) {
  if (rec.agent === 'opencode') return rec.sessionId ? (await read.opencode(rec.sessionId, maxChars)) || '' : '';
  const kind = rec.agent === 'codex' || rec.agent === 'minimax' ? rec.agent : 'claude';
  const file = kind === 'codex' ? await codexFileOf(codexDir, rec.sessionId)
    : kind === 'minimax' ? await minimaxFileOf(minimaxStore, rec)
    : rec.sessionId ? await findClaude(rec.sessionId) : null;
  return file ? (await read[kind](file, maxChars)) || '' : '';
}
