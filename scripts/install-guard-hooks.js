#!/usr/bin/env node
// Install the codebox PreToolUse(Bash) guard (scripts/session-guard-hook.js) into a Claude settings file, next to kill-guard.py. Idempotent:
// an entry that already runs session-guard-hook.js is left alone. It removes nothing: kill-guard.py stays wired as a backup for the
// killall / pkill rules the guard also holds (manager decision 2026-11-30: it still works if the new hook is missing or throws). A backup <file>.bak-<stamp> is written before any change.
// Also installs the Stop hook scripts/closing-guard-hook.js (the whole closing block checked in the same turn: STATUS, Summary,
// closing review, open items, Verification rows; owner 2026-12-05, widened 2026-12-06), the session limits on every tool
// (scripts/session-limit-hook.sh, owner 2026-12-15), and the Bash output cap (scripts/bash-output-cap-hook.sh, PostToolUse: a large
// output is capped at about 8,000 characters and saved to a file; owner suggestion grok-bot-limit-leaks, 2026-12-15).
//   node scripts/install-guard-hooks.js [--settings ~/.claude/settings.json] [--checkout ~/ghosty-sessions] [--all-accounts] [--dry-run] [--quiet]
// The hook command runs the LIVE checkout's copy (updated by every deploy) and is a no-op while that copy does not exist yet, so the
// install is safe before the change is merged. The Mac is not touched (docs/MAC-HOOK.md "Guard hook").
import { readFileSync, writeFileSync, copyFileSync, existsSync, renameSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isEntry } from './is-entry.js';

export const MARK = 'session-guard-hook.js';
export const hookCommand = (checkout) => `sh -c 'f="${checkout}/scripts/${MARK}"; [ -f "$f" ] || exit 0; exec node "$f"'`;

// Pure. settings object -> { changed, settings }
export function withGuard(settings, checkout) {
  const s = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  s.hooks ||= {};
  s.hooks.PreToolUse ||= [];
  const all = s.hooks.PreToolUse.flatMap((e) => e.hooks || []);
  if (all.some((h) => String(h.command || '').includes(MARK))) return { changed: false, settings: s };
  let bash = s.hooks.PreToolUse.find((e) => e.matcher === 'Bash');
  if (!bash) { bash = { matcher: 'Bash', hooks: [] }; s.hooks.PreToolUse.push(bash); }
  bash.hooks ||= [];
  bash.hooks.push({ type: 'command', command: hookCommand(checkout) });
  return { changed: true, settings: s };
}

// The Stop hook that checks the closing block in the same turn (scripts/closing-guard-hook.js, owner 2026-12-05). Pure, idempotent.
export const STOP_MARK = 'closing-guard-hook.js';
export const stopCommand = (checkout) => `sh -c 'f="${checkout}/scripts/${STOP_MARK}"; [ -f "$f" ] || exit 0; exec node "$f"'`;
export function withStopGuard(settings, checkout) {
  const s = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  s.hooks ||= {};
  s.hooks.Stop ||= [];
  if (s.hooks.Stop.flatMap((e) => e.hooks || []).some((h) => String(h.command || '').includes(STOP_MARK))) return { changed: false, settings: s };
  s.hooks.Stop.push({ hooks: [{ type: 'command', command: stopCommand(checkout) }] });
  return { changed: true, settings: s };
}
// The session limits (scripts/session-limit-hook.sh, owner 2026-12-15): every tool, so its own entry with no matcher. Pure, idempotent.
export const LIMIT_MARK = 'session-limit-hook.sh';
export const limitCommand = (checkout) => `sh -c 'f="${checkout}/scripts/${LIMIT_MARK}"; [ -f "$f" ] || exit 0; exec sh "$f"'`;
export function withLimitGuard(settings, checkout) {
  const s = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  s.hooks ||= {};
  s.hooks.PreToolUse ||= [];
  if (s.hooks.PreToolUse.flatMap((e) => e.hooks || []).some((h) => String(h.command || '').includes(LIMIT_MARK))) return { changed: false, settings: s };
  s.hooks.PreToolUse.push({ matcher: '*', hooks: [{ type: 'command', command: limitCommand(checkout) }] });
  return { changed: true, settings: s };
}
// The Bash output cap (scripts/bash-output-cap-hook.sh, owner suggestion grok-bot-limit-leaks, 2026-12-15): PostToolUse on Bash.
// Pure, idempotent.
export const OUTPUT_CAP_MARK = 'bash-output-cap-hook.sh';
export const outputCapCommand = (checkout) => `sh -c 'f="${checkout}/scripts/${OUTPUT_CAP_MARK}"; [ -f "$f" ] || exit 0; exec sh "$f"'`;
export function withOutputCap(settings, checkout) {
  const s = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  s.hooks ||= {};
  s.hooks.PostToolUse ||= [];
  if (s.hooks.PostToolUse.flatMap((e) => e.hooks || []).some((h) => String(h.command || '').includes(OUTPUT_CAP_MARK))) return { changed: false, settings: s };
  let bash = s.hooks.PostToolUse.find((e) => e.matcher === 'Bash');
  if (!bash) { bash = { matcher: 'Bash', hooks: [] }; s.hooks.PostToolUse.push(bash); }
  bash.hooks ||= [];
  bash.hooks.push({ type: 'command', command: outputCapCommand(checkout) });
  return { changed: true, settings: s };
}
// All guards. -> { changed, settings }
export function withGuards(settings, checkout) {
  const a = withGuard(settings, checkout), b = withStopGuard(a.settings, checkout), c = withLimitGuard(b.settings, checkout), d = withOutputCap(c.settings, checkout);
  return { changed: a.changed || b.changed || c.changed || d.changed, settings: d.settings };
}

// Every Claude config dir on this machine: ~/.claude and each ~/.claude-accounts/<id> that has a settings.json.
export function allSettingsFiles(home = homedir()) {
  const dirs = [join(home, '.claude')];
  const acc = join(home, '.claude-accounts');
  try { for (const d of readdirSync(acc)) dirs.push(join(acc, d)); } catch { /* no extra accounts */ }
  // an account's settings.json is often a symlink to ~/.claude/settings.json: write the real file, once (a rename onto the link would replace it)
  const real = (f) => { try { return realpathSync(f); } catch { return f; } };
  return [...new Set(dirs.map((d) => join(d, 'settings.json')).filter((f, i) => i === 0 || existsSync(f)).map(real))];
}

if (isEntry(import.meta.url, process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const files = process.argv.includes('--all-accounts') ? allSettingsFiles() : [arg('--settings', join(homedir(), '.claude', 'settings.json'))];
  const checkout = arg('--checkout', join(homedir(), 'ghosty-sessions'));
  const dry = process.argv.includes('--dry-run'), quiet = process.argv.includes('--quiet');
  for (const given of files) {
    let file = given; try { file = realpathSync(given); } catch { /* new file */ }
    const cur = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    const { changed, settings } = withGuards(cur, checkout);
    if (!changed) { if (!quiet) console.log(`install-guard-hooks: ${file} already runs ${MARK}, ${STOP_MARK}, ${LIMIT_MARK} and ${OUTPUT_CAP_MARK}`); continue; }
    if (dry) { console.log(file, JSON.stringify({ PreToolUse: settings.hooks.PreToolUse, Stop: settings.hooks.Stop, PostToolUse: settings.hooks.PostToolUse }, null, 2)); continue; }
    if (existsSync(file)) copyFileSync(file, `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}`);
    writeFileSync(`${file}.tmp`, JSON.stringify(settings, null, 2) + '\n');
    renameSync(`${file}.tmp`, file);
    console.log(`install-guard-hooks: added ${MARK} + ${STOP_MARK} + ${LIMIT_MARK} + ${OUTPUT_CAP_MARK} (checkout ${checkout}) to ${file}`);
  }
}
