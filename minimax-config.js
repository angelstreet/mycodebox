// The MiniMax Code runtime's own config file (~/.minimax/config.yaml) and the working context window it runs with.
//
// Why this file (TASK-287, owner + manager 2026-12-03): the runtime compacts a conversation when its context reaches
// floor((window - min(maxOutput, window/4)) * 0.95) — its own GS() in chunks/chunk-EL5XOH23.js. With the model's own
// 512k limit that trigger is 364,800 tokens, so a session spends hundreds of calls at 180-360k of context before it
// compacts: intwait read 124.6M tokens over 648 calls (192k per call) on 2026-12-03, lightupodebox 141.5M over 641.
// At a 200k window the trigger is 142,500 and the same work costs about half.
//
// Two things make this worth owning in the repo rather than a one-off edit:
//   - the runtime drops `defaultModelContextWindow` whenever the default model changes (its config writer deletes the key
//     with the model), so an edit to the YAML silently reverts on the next model switch;
//   - `defaultModelContextWindow` is only read for the runtime-default model selection (zJn()), so a session that picks a
//     model itself runs on the model's own limit again.
//
// The file is YAML and this module edits exactly one line: it never reserializes the file and never touches anything else.
// The write goes through config-write.js (temp file + rename, mode preserved): a half-written config would drop the owner's
// provider keys and limits.

import { readFile as fsReadFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

import { writeFileAtomic } from './config-write.js';

export const DEFAULT_CONTEXT_WINDOW = 200000;      // the window the owner asked for on 2026-12-03
export const MIN_WINDOW = 64_000;                  // below this the runtime's own reserve (16k) leaves no room
export const MAX_WINDOW = 1_000_000;               // the catalog's largest option
export const KEY = 'defaultModelContextWindow';

export const defaultConfigFile = () => join(homedir(), '.minimax', 'config.yaml');

// manager.json `minimaxContextWindow`: a positive integer (the working window in tokens), or off.
//   missing / unreadable -> the default (the feature is on unless the owner turns it off)
//   0 | false | 'off'     -> off: the runtime keeps its own window
export function contextWindowConfig(raw) {
  if (raw === 'off' || raw === false || raw === 0 || raw === '0') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CONTEXT_WINDOW;
  return Math.max(MIN_WINDOW, Math.min(MAX_WINDOW, Math.round(n)));
}

// The top-level key only: a line that starts at column 0 with the key name (a nested one would be indented).
const RE = new RegExp(`^${KEY}:\\s*(\\S*)\\s*$`);

// The window the file asks for, or null when the key is absent or unreadable.
export function readContextWindow(text) {
  for (const line of String(text || '').split('\n')) {
    const m = RE.exec(line);
    if (!m) continue;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

// The same file with the top-level key set to `value` (replaced in place, appended when absent).
// -> { text, changed }
export function setContextWindow(text, value) {
  const src = String(text || '');
  const lines = src.split('\n');
  const out = [];
  let replaced = false;
  for (const line of lines) {
    if (!replaced && RE.test(line)) { out.push(`${KEY}: ${value}`); replaced = true; continue; }
    out.push(line);
  }
  if (!replaced) {
    while (out.length && out[out.length - 1].trim() === '') out.pop();   // keep one trailing newline
    out.push(`${KEY}: ${value}`, '');
  }
  const next = out.join('\n');
  return { text: next, changed: next !== src };
}

// Ensure the runtime config asks for `value` (the manager.json setting) as the working window.
// IO is injected so the test never touches the real config.
// -> { ok, changed?, window?, skipped?, error? }
export function createMinimaxConfig({ file = defaultConfigFile(), value = () => DEFAULT_CONTEXT_WINDOW, readFile = fsReadFile, writeFile = writeFileAtomic } = {}) {
  return {
    file,
    async ensure() {
      const want = value();
      if (!want) return { ok: true, skipped: 'off' };
      let text = '';
      try { text = await readFile(file, 'utf8'); } catch (e) { return { ok: false, error: `cannot read ${file}: ${e.message}` }; }
      const current = readContextWindow(text);
      if (current === want) return { ok: true, window: current, changed: false };
      const { text: next, changed } = setContextWindow(text, want);
      if (!changed) return { ok: true, window: current, changed: false };
      try { await writeFile(file, next); } catch (e) { return { ok: false, error: `cannot write ${file}: ${e.message}` }; }
      return { ok: true, window: want, changed: true };
    },
  };
}
