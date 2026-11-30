#!/usr/bin/env node
// How many questions meant for the owner were sent back for plainer wording, and how many were still shown as written (plain-ask.js).
//   node scripts/plain-words-count.js [--since <ISO time>]
// Read-only: <state>/plain-words.jsonl (a session's stop: owner-stop-triage.js; a manager question: owner-asks.js fileAsk).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { PLAIN_FILE } from '../owner-stop-triage.js';

export const DEFAULT_SINCE = '2026-11-30T19:00:00Z';   // rows exist only from this change on

// Pure. A question is one (session, text key): the same stop checked again counts once. A send-back with no outcome row of its own is
// closed by the session's next 'fixed' / 'as-written' row; with none, the session never asked again.
export function count(rows, { sinceMs }) {
  const out = { passed: [], sentBack: 0, fixed: 0, asWrittenAfter: [], asWrittenNever: [], again: 0, toManager: [], noAnswer: [], managerRefused: [] };
  const seen = new Set(), open = new Map();   // session -> its send-back still waiting for an outcome
  for (const r of rows) {
    if (!(Date.parse(r.at) >= sinceMs)) continue;
    if (r.outcome === 'sent-back') {
      if (open.has(r.session)) out.again++;
      out.sentBack++; open.set(r.session, r);
    } else if (r.outcome === 'to-manager') {
      if (open.delete(r.session)) out.toManager.push(r.session);
    } else if (r.outcome === 'refused') out.managerRefused.push(`${r.session}: ${r.why}`);
    else {
      const id = `${r.session} ${r.key}`, back = open.delete(r.session);
      if (!back && seen.has(id)) continue;
      seen.add(id);
      if (r.outcome === 'passed') out.passed.push(r.session);
      else if (r.outcome === 'fixed') out.fixed++;
      else out[back ? 'asWrittenAfter' : 'asWrittenNever'].push(`${r.session}: ${r.why}`);
    }
  }
  out.noAnswer = [...open.keys()];
  return out;
}

export function report(c) {
  const list = (title, a) => (a.length ? [`${title}:`, ...a.slice(0, 15).map((x) => `- ${x}`)] : []);
  return [
    `sessions' questions: sent back for plainer wording: ${c.sentBack}; then written plainly: ${c.fixed}; sent back a second time: ${c.again}; shown as written after a send-back: ${c.asWrittenAfter.length}; went to the manager after a send-back: ${c.toManager.length}; no later question: ${c.noAnswer.length}`,
    `shown as written with no send-back: ${c.asWrittenNever.length}; plain at the first try: ${c.passed.length}`,
    `manager questions refused for their wording: ${c.managerRefused.length}`,
    ...list('shown as written after a send-back', c.asWrittenAfter), ...list('shown as written with no send-back', c.asWrittenNever),
    ...list('went to the manager after a send-back', c.toManager),
    ...list('no later question', c.noAnswer), ...list('manager questions refused', c.managerRefused),
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--since');
  const since = i > 0 ? process.argv[i + 1] : DEFAULT_SINCE, sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs)) { console.error(`plain-words-count: not a time: ${since}`); process.exit(2); }
  const stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  let raw = '';
  try { raw = readFileSync(join(stateDir, PLAIN_FILE), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }   // nothing logged yet
  const rows = raw.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  console.log(`since ${since}\n${report(count(rows, { sinceMs }))}`);
}
