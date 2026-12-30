#!/usr/bin/env node
// The cloud path of scripts/cbsession: builds the task (cloud-brief.js) and hands it to cloud-start / codex-cloud-start.
// Input by env (NAME DIR AGENT MODEL HANDOVER PFILE TEXT GOAL TIMEBOX DONEWHEN AUTOMATION REVIEW STARTED_BY DRY).
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCloudBrief } from '../cloud-brief.js';
import { launchingBot } from '../launching-bot.js';
import { createSessionHistory } from '../session-history.js';
import { makeTmp } from './tmp-mark.js';

const e = process.env;
const here = dirname(fileURLToPath(import.meta.url));
const stop = (code, why) => { console.error(`cbsession: ${why}`); process.exit(code); };
const read = (f) => { if (!f) return null; try { return readFileSync(f, 'utf8'); } catch { return stop(2, `cannot read ${f}`); } };

const built = buildCloudBrief({ handover: read(e.HANDOVER), prompt: read(e.PFILE), text: e.TEXT || '', goal: e.GOAL || '',
  doneWhen: (e.DONEWHEN || '').split('\n'), timeBox: e.TIMEBOX || '', automation: e.AUTOMATION === '1', reviewOnly: e.REVIEW === '1' });
if (!built.ok) stop(2, `refused: ${built.error}`);

const stateDir = e.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
const parentBot = createSessionHistory({ file: join(stateDir, 'session-history.jsonl'), readOnly: true }).openOf(e.STARTED_BY)?.bot;
const bot = launchingBot({ explicit: e.CBSESSION_BOT, startedBy: e.STARTED_BY, parentBot, name: e.NAME, cwd: e.DIR });

const codex = e.AGENT === 'codex';
const script = (codex ? e.CBSESSION_CODEX_CLOUD_START : e.CBSESSION_CLOUD_START) || join(here, codex ? 'codex-cloud-start' : 'cloud-start');
const args = (file) => ['-C', e.DIR, '-l', e.NAME, ...(codex ? [] : ['-m', e.MODEL || 'sonnet']), '-f', file];

if (e.DRY === '1') {
  console.log(`route: cloud (${codex ? 'codex' : `claude ${e.MODEL}`})${bot ? ` for bot ${bot}` : ''}\ncommand: ${script} ${args('<task>').join(' ')}\n\n${built.brief}`);
  process.exit(0);
}
const tmp = makeTmp('cbsession-cloud-');
let r;
try {
  const file = join(tmp, 'task');
  writeFileSync(file, built.brief, { mode: 0o600 });
  r = spawnSync(script, args(file), { stdio: 'inherit', timeout: 200_000, env: { ...e, MYCODEBOX_SESSION: e.STARTED_BY, MYCODEBOX_BOT: bot || '' } });
} finally { rmSync(tmp, { recursive: true, force: true }); }
if (r.status !== 0) stop(1, 'the cloud start failed (reason above); if this work truly needs codebox: --local --local-reason "<why>"');
console.log(`started: ${e.NAME} in the cloud`);
