// When the dashboard last sent each session anything, kept across restarts: the done-check's message hold (done-check.js MESSAGE_HOLD_MS)
// read it from memory only, so a deploy restart let a reminder out 81 s after a message (2026-11-30). Only that hold reads it.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const KEEP_MS = 3600000;   // far longer than any hold; older rows are dropped on the next write

export function createLastSend({ file, now = Date.now, log = console } = {}) {
  let at = new Map();
  try { at = new Map(Object.entries(JSON.parse(readFileSync(file, 'utf8'))).filter(([, v]) => Number.isFinite(v))); } catch {}
  // a record that cannot be saved must not fail the send it records
  const save = () => {
    for (const [k, v] of at) if (now() - v > KEEP_MS) at.delete(k);
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(at))); renameSync(`${file}.tmp`, file); }
    catch (e) { log.error?.('[last-send] save', e.message); }
  };
  return {
    note(name) { at.set(name, now()); save(); },
    at: (name) => at.get(name) ?? null,
    drop(name) { if (at.delete(name)) save(); },
  };
}
