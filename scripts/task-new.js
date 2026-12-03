#!/usr/bin/env node
// `task new <slug>`: reserve the next free TASK number (task-number.js) and write docs/tasks/TASK-<n>-<slug>.md in this checkout.
// Run it in your own worktree; commit the stub with your work. The lane refuses a second file with the same number.
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { reserveNumber } from '../task-number.js';

const a = process.argv.slice(2).filter((x) => x !== '--no-fetch');
if (a.length !== 1 || a[0].startsWith('-')) { console.error('usage: task new <slug>   (lowercase words joined by "-")'); process.exit(2); }
const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
try {
  const r = reserveNumber({ repo, slug: a[0], stateDir: process.env.GHOSTY_STATE_DIR || join(homedir(), '.local/state/ghosty'), fetch: !process.argv.includes('--no-fetch') });
  console.log(`TASK-${r.number} reserved: ${r.file}`);
} catch (e) { console.error(`task new: ${e.message}`); process.exit(1); }
