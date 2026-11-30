#!/usr/bin/env node
// Daily check (scripts/daily-checks.js protocol, built in): every open tester-* tmux session and why it is still open (2026-11-30, suggestion 3).
// The harness closes a tester once it is finished (tester-worker.js onClose); this lists the ones still open with the reason and since when,
// and raises a finding for a tester overdue for its close or one nothing would close. A tester with a started run and no verdict yet is
// still testing (suggestion 4: the first prototype read goals and verdicts only and called such a tester unclosable).
// Read only: <state>/tester/runs.jsonl, goals.json, suggestions.json and `tmux ls`. Prints ONE JSON object: { summary, report, findings, results }.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TESTER_PREFIX, CLOSE_AFTER_MS, SETTLE_MAX_MS } from '../tester-worker.js';

const RUNS_MS = 6 * 3600e3;   // tester-worker.js TESTER_RUNS_MS: a silent tester is closed this long after its run
const GRACE_MS = 5 * 60e3;    // onClose ticks every 60 s; a close a few minutes late is not overdue
const SELF = new Set(['tester-close']);   // the harness work session of that name is not a tester
const t = (x) => (typeof x === 'number' ? x : Date.parse(x || '') || 0);
const hm = (ms) => (ms ? `${new Date(ms).toISOString().slice(11, 16)}Z` : '?');

// open: tester session names; rows: runs.jsonl rows; goals: goals.json; sugg: suggestions.json `s` -> { results, findings }
export function explain({ open = [], rows = [], goals = {}, sugg = {}, now = Date.now() } = {}) {
  const results = [], findings = [];
  for (const s of [...open].filter((n) => n.startsWith(TESTER_PREFIX) && !SELF.has(n)).sort()) {
    const mine = rows.filter((x) => x.tester === s || x.by === s);
    const v = mine.filter((x) => x.kind === 'verdict' && x.by === s).at(-1);
    // a start that was only begun (`starting`: cut by a restart or a killed cbsession, then started by hand) counts as a run too
    const run = mine.filter((x) => x.kind === 'run' && (x.started || x.starting)).at(-1);
    const g = goals[s] || null, gAt = t(g?.at);
    let why, due = null, stuck = false;
    if (!v || (run && t(run.at) > t(v.at))) {
      if (run) { due = t(run.at) + RUNS_MS; why = `still testing ${run.request || ''} since ${hm(t(run.at))} (no verdict yet; closed if silent by ${hm(due)})`; }
      else if (g) why = `no verdict yet, goal since ${hm(t(g.since || g.at))}, no run recorded`;
      else { why = 'no verdict, no run, no goal: nothing would close it'; stuck = true; }
    } else {
      const vAt = t(v.at);
      const items = sugg[s]?.items || [];
      const unanswered = items.filter((i) => !i.answer).map((i) => i.n);
      const rd = mine.filter((x) => x.kind === 'round-done').at(-1), rdAt = t(rd?.at);
      if (unanswered.length) why = `verdict ${v.verdict || ''} ${hm(vAt)}; suggestions ${unanswered.join(', ')} unanswered`;
      else if (rdAt > vAt && rdAt >= gAt) { due = rdAt + CLOSE_AFTER_MS; why = `done settled ${hm(rdAt)}, close due ${hm(due)}`; }
      else if (gAt > vAt) why = `verdict ${hm(vAt)}; a later round since ${hm(gAt)}, closes after its own done`;
      else { due = vAt + SETTLE_MAX_MS; why = `verdict ${hm(vAt)}, no later round; closes by ${hm(due)}`; }
      const ref = mine.filter((x) => x.kind === 'close-refused').at(-1);
      if (ref) why += `; close refused ${hm(t(ref.at))}: ${String(ref.reason || '').slice(0, 80)}`;
    }
    const overdue = due != null && now > due + GRACE_MS;
    if (overdue) why += ' OVERDUE';
    results.push({ name: s, why, ...(due ? { due: new Date(due).toISOString() } : {}), status: stuck ? 'stuck' : overdue ? 'overdue' : 'ok' });
    if (stuck || overdue) findings.push({ key: `open-tester:${s}`, title: stuck ? `${s} is open and nothing would close it` : `${s} is overdue for its close`, body: `${s}: ${why}`, priority: 'medium' });
  }
  return { results, findings };
}

export function render({ results, findings }) {
  const report = results.length ? results.map((r) => `- ${r.name}: ${r.why}`).join('\n') : '- no open tester';
  return { summary: findings.length ? `${findings.length} of ${results.length} open tester(s) overdue or unclosable` : `${results.length} open tester(s), each with a reason`, report, findings, results };
}

const readJson = (p, d) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return d; } };
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const st = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local/state/ghosty');
  // no tester state here (a test's temp HOME, a box without testers): nothing to explain, and the host's tmux is not read
  if (!existsSync(join(st, 'tester'))) console.log(JSON.stringify({ summary: 'no tester state on this box', report: '- skipped', findings: [], results: [] }));
  else main(st);
}

function main(st) {
  let rows = [];
  try { rows = readFileSync(join(st, 'tester', 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
  let open = [];
  try { open = execFileSync('tmux', ['ls', '-F', '#S'], { encoding: 'utf8', timeout: 10_000 }).split('\n').filter(Boolean); } catch {}
  console.log(JSON.stringify(render(explain({ open, rows, goals: readJson(join(st, 'goals.json'), {}), sugg: readJson(join(st, 'suggestions.json'), {})?.s || {} }))));
}
