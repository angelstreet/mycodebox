#!/usr/bin/env node
// The reporter plugin's copy of the server's STATUS parser (public/status-line.js).
//
// Claude Code loads a plugin only from its own folder ("cannot import ...: it is outside the plugin's folder"), so the plugin
// cannot import the server's file. It could keep its own STATUS word list instead: it did, and the two drifted (the plugin knew
// fewer words than the done-check, so it sent a valid `STATUS: running` back to the session, 2026-12-06, session
// conflictharness). This copy is the same code instead, and test/stop-hook-status.test.js fails when it drifts from the source.
//
//   node scripts/sync-plugin-status.js          refresh the copy after a change of public/status-line.js
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntry } from './is-entry.js';

export const SERVER_STATUS_FILE = 'public/status-line.js';
export const PLUGIN_STATUS_FILE = 'claude-plugin/ghosty-reporter/hooks/status-line.js';
// The repo root, from the script's own place (the script may be run from anywhere).
export const ROOT = fileURLToPath(new URL('..', import.meta.url));

const BANNER = [
  '// GENERATED FILE: a copy of ' + SERVER_STATUS_FILE + " (the server's STATUS parser and vocabulary).",
  "// Claude Code loads a plugin only from its own folder, so the plugin cannot import the server's file; this copy is that",
  '// same file, and test/stop-hook-status.test.js fails when it drifts from the source.',
  '// Refresh: node scripts/sync-plugin-status.js',
].join('\n');

// The text the copy must hold: the banner, then the server's file, byte for byte.
export const pluginStatusSource = (serverSource) => BANNER + '\n' + String(serverSource);

// Pure: the root of the repo -> the copy's text (nothing written).
export const pluginStatusOf = (root) => pluginStatusSource(readFileSync(join(root, SERVER_STATUS_FILE), 'utf8'));

if (isEntry(import.meta.url, process.argv[1])) {
  writeFileSync(join(ROOT, PLUGIN_STATUS_FILE), pluginStatusOf(ROOT));
  process.stdout.write(PLUGIN_STATUS_FILE + ' refreshed from ' + SERVER_STATUS_FILE + '\n');
}
