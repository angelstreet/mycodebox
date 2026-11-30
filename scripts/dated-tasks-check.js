#!/usr/bin/env node
// Daily check (scripts/daily-checks.js protocol; built in): a task due on a date wakes the manager by itself from that day on.
// The list is private, <state>/dated-tasks.json: { "tasks": [ { "id", "due": "YYYY-MM-DD", "title", "body", "command": [..]? } ] }.
// A due task is a finding every day (the runner debounces it) until its row is removed, so a missed wake is not a lost task.
// "command" is run only once the task is due and its output goes in the daily report. --today YYYY-MM-DD previews another day.
// A task line deferred to a date (tasks.js, scripts/tester-defer) is due the same way, until a tester has looked at it or it is cleared.
// A task line a tester held for unlanded requests that is still not judged a day later is a finding too (a part may never come).
// Prints ONE JSON object on the last line: { summary, report, findings }.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dueDeferrals, pendingHolds, FILE_NAME as TASKS_FILE } from '../tasks.js';

export const zurichDay = (now = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(now);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const valid = (t) => t && typeof t.id === 'string' && t.id && DAY.test(t.due) && Number.isFinite(Date.parse(t.due)) && typeof t.title === 'string';

const runCommand = (command) => {
  const r = spawnSync(command[0], command.slice(1), { encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.trim() : `command failed (${r.error?.code || `exit ${r.status}`}): ${String(r.stderr || '').trim().slice(-500)}`;
};

// -> { summary, report, findings }. A row that cannot be read is a finding too: a task must not vanish on a typo.
export function checkDated({ tasks = [], events = [], today = zurichDay(), run = runCommand, now = Date.now() } = {}) {
  const findings = [], lines = [];
  for (const h of pendingHolds(events).filter((x) => now - Date.parse(x.at) >= 86400000)) {
    const which = h.lines.map((l) => l.line).join(', ');
    lines.push(`- ${h.task} line(s) ${which}: held since ${String(h.at).slice(0, 10)} for unlanded requests`);
    findings.push({ key: `dated:held:${h.task}:${h.request}`, title: `${h.task} line(s) ${which} still wait on unlanded requests`,
      body: `Held since ${h.at} on ${(h.parts || []).map((p) => `${p.id} (${p.state} then)`).join(', ')}. See integrate status. A request that will not come: scripts/tester-defer --request ${h.request} --release <its id> --why "..." --by manager-agent.` });
  }
  const lineDue = dueDeferrals(events, today);
  for (const d of lineDue) {
    lines.push(`- ${d.task} line ${d.line}: deferred until ${d.until} (DUE) ${d.lineText}`);
    findings.push({ key: `dated:deferred:${d.task}:${d.line}`, title: `${d.task} line ${d.line} is due for its test`,
      body: `Deferred until ${d.until}, no verdict on it since. The server starts a tester within an hour of the date (<state>/tester/runs.jsonl). To drop the date: scripts/tester-defer --request ${d.request} --line ${d.line} --clear --by manager-agent. ${String(d.lineText).slice(0, 80)}` });
  }
  tasks.forEach((t, i) => {
    if (!valid(t)) {
      findings.push({ key: `dated:invalid:${i}`, title: 'A dated task cannot be read', body: `Row ${i + 1} of dated-tasks.json needs id, due (YYYY-MM-DD) and title.` });
      return;
    }
    const due = today >= t.due;
    lines.push(`- ${t.id}: due ${t.due} (${due ? 'DUE' : 'waiting'}) ${t.title}`);
    if (!due) return;
    findings.push({ key: `dated:${t.id}`, title: t.title, body: `Due ${t.due}. ${t.body || ''} Remove the row from dated-tasks.json when done.` });
    if (Array.isArray(t.command) && t.command.length) lines.push('', '```', run(t.command), '```', '');
  });
  return { summary: `${tasks.length} dated task(s), ${lineDue.length} deferred line(s) due, ${findings.length} due or unreadable`, report: lines.join('\n'), findings };
}

export function loadEvents(path) {
  let raw; try { raw = readFileSync(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return raw.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

export function loadTasks(path) {
  let raw; try { raw = readFileSync(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const tasks = JSON.parse(raw).tasks;
  if (!Array.isArray(tasks)) throw new Error('dated-tasks.json has no "tasks" list');
  return tasks;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--today');
  const stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  console.log(JSON.stringify(checkDated({ tasks: loadTasks(join(stateDir, 'dated-tasks.json')), events: loadEvents(join(stateDir, TASKS_FILE)), ...(i > 0 ? { today: process.argv[i + 1] } : {}) })));
}
