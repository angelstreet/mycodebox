#!/usr/bin/env node
// Harness v2 step 1: print one task's record (tasks.js) — its goal, its requests, merges, deploys, live check and done line.
//   node scripts/task.js <T-yymmdd-xxxxxx> [--json]      node scripts/task.js --session <name>
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import { createTasks, isTaskId } from '../tasks.js';

const stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local/state/ghosty');
const a = process.argv.slice(2);
let id = a.find((x) => isTaskId(x));
const si = a.indexOf('--session');
if (!id && si >= 0) { try { id = JSON.parse(readFileSync(join(stateDir, 'goals.json'), 'utf8'))[a[si + 1]]?.task; } catch { /* no goals file */ } }
if (!isTaskId(id)) { console.error('usage: task.js <T-yymmdd-xxxxxx> [--json] | --session <name>'); process.exit(2); }
const t = createTasks({ stateDir });
const s = t.summary(id);
// exitCode, not exit(): exit() drops what a pipe has not taken yet (bug-923421c6)
if (a.includes('--json')) { console.log(JSON.stringify({ ...s, history: t.history(id) }, null, 2)); process.exitCode = s.events ? 0 : 1; }
else {
  if (!s.events) { console.log(`${id}: no record`); process.exit(1); }
  console.log(`${id} · session ${s.session || '-'}\ngoal: ${s.goal || '-'}`);
  for (const e of t.history(id)) {
    const what = e.kind === 'lane' ? `${e.request} ${e.state}${e.mergeSha ? ` ${e.mergeSha.slice(0, 12)}` : ''}${e.version ? ` version ${e.version}` : ''}${e.reason ? ` (${e.reason})` : ''}`
      : e.kind === 'done' ? e.line : e.kind === 'goal' ? `goal (${e.source || '-'})` : JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => !['at', 'task', 'kind'].includes(k))));
    console.log(`${e.at}  ${e.kind.padEnd(8)} ${what}`);
  }
}
