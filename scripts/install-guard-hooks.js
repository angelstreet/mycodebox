#!/usr/bin/env node
// Install the codebox PreToolUse(Bash) guard (scripts/session-guard-hook.js) into a Claude settings file. Idempotent:
// an entry that already runs session-guard-hook.js is left alone. The old kill-guard.py entry, whose rules the guard now holds, is
// removed only once the checkout's own copy refuses what it refused; the .py file is left on disk (sessions already running may call it). A backup <file>.bak-<stamp> is written before any change.
//   node scripts/install-guard-hooks.js [--settings ~/.claude/settings.json] [--checkout ~/ghosty-sessions] [--dry-run]
// The hook command runs the LIVE checkout's copy (updated by every deploy) and is a no-op while that copy does not exist yet, so the
// install is safe before the change is merged. The Mac is not touched (docs/MAC-HOOK.md "Guard hook").
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, copyFileSync, existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const MARK = 'session-guard-hook.js';
export const OLD_KILL = 'kill-guard.py';
export const hookCommand = (checkout) => `sh -c 'f="${checkout}/scripts/${MARK}"; [ -f "$f" ] || exit 0; exec node "$f"'`;

// does this checkout's hook, run as installed, refuse what kill-guard.py refused (and let an own kill pass)?
export function holdsKillRules(checkout) {
  const verdict = (command) => execFileSync('sh', ['-c', hookCommand(checkout)], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8', env: { ...process.env, GHOSTY_GUARD_OVERRIDE: '' } }).includes('session-guard (kill-search)');
  try { return ['killall node', 'pkill node', 'pkill -f "node --test"', 'pkill -HUP nginx'].every(verdict) && !verdict('pkill -P $$'); } catch { return false; }
}

// Pure. settings object -> { changed, settings }
export function withGuard(settings, checkout, { retireKillGuard = false } = {}) {
  const s = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  s.hooks ||= {};
  s.hooks.PreToolUse ||= [];
  let retired = false;
  if (retireKillGuard) for (const e of s.hooks.PreToolUse) {
    const kept = (e.hooks || []).filter((h) => !String(h.command || '').includes(OLD_KILL));
    if (kept.length !== (e.hooks || []).length) { e.hooks = kept; retired = true; }
  }
  const all = s.hooks.PreToolUse.flatMap((e) => e.hooks || []);
  if (all.some((h) => String(h.command || '').includes(MARK))) return { changed: retired, settings: s };
  let bash = s.hooks.PreToolUse.find((e) => e.matcher === 'Bash');
  if (!bash) { bash = { matcher: 'Bash', hooks: [] }; s.hooks.PreToolUse.push(bash); }
  bash.hooks ||= [];
  bash.hooks.push({ type: 'command', command: hookCommand(checkout) });
  return { changed: true, settings: s };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const file = arg('--settings', join(homedir(), '.claude', 'settings.json'));
  const checkout = arg('--checkout', join(homedir(), 'ghosty-sessions'));
  const dry = process.argv.includes('--dry-run');
  const cur = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const had = JSON.stringify(cur).includes(OLD_KILL), retireKillGuard = had && holdsKillRules(checkout);
  if (had && !retireKillGuard) console.log(`install-guard-hooks: kept ${OLD_KILL}: the guard in ${checkout} does not refuse what it refuses (yet)`);
  const { changed, settings } = withGuard(cur, checkout, { retireKillGuard });
  if (!changed) { console.log(`install-guard-hooks: ${file} already runs ${MARK}`); process.exit(0); }
  if (dry) { console.log(JSON.stringify(settings.hooks.PreToolUse, null, 2)); process.exit(0); }
  if (existsSync(file)) copyFileSync(file, `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}`);
  writeFileSync(`${file}.tmp`, JSON.stringify(settings, null, 2) + '\n');
  renameSync(`${file}.tmp`, file);
  console.log(`install-guard-hooks: ${file} runs ${MARK} (checkout ${checkout})${retireKillGuard ? `; removed the ${OLD_KILL} entry` : ''}`);
}
