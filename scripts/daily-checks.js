#!/usr/bin/env node
// Token-free daily checks (run once a day, 07:00 Europe/Zurich, by systemd/ghosty-daily-checks.timer).
//
// This file is the GENERIC runner. It knows nothing about any repository, term list or customer: the check
// definitions live in a private config that is not in git, ~/.local/state/ghosty/daily-checks.json:
//
//   { "debounceHours": 20, "keepDays": 14,
//     "checks": [ { "id": "ci", "title": "CI/CD", "command": ["/usr/local/bin/node", "/path/to/check.js"], "timeoutSec": 600 } ] }
//
// Each check command prints ONE JSON object on stdout (the last non-empty line wins) and exits 0:
//   { "summary": "one line", "report": "markdown body", "findings": [ { "key": "ci:main-failed", "title": "...", "body": "...", "priority": "high" } ] }
// No findings = healthy. A check that crashes, times out or prints nothing parseable is itself a finding
// (`daily:check-broken:<id>`): a silent check is worse than a noisy one.
//
// 1. RUN every check, 2. WRITE a full report to ~/.local/state/ghosty/daily-reports/<date>.md (kept keepDays),
// 3. WAKE THE MANAGER (one line in manager-events.jsonl, kind 'daily') only for findings, debounced per key
//    (the same key with the same text is not appended again inside debounceHours; a key that clears is forgotten,
//    so a recurrence wakes again).
//
// Flags: --dry-run  run the checks, write the report, but append no event and keep no state
//        --only <id>  run a single check (state is not updated)
//        --help, -h   print the usage and stop. Any other argument stops with exit 2: nothing runs on a mistyped call.
// No dependencies, no AI calls.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, rmSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadShare, summarizeShare } from './decision-share.js';
import { loadLeaseStats } from '../lease-stats.js';
import { computeWakes } from '../manager-wakes.js';
import { costWindows, costLines, costFinding } from '../manager-cost.js';
import { isEntry } from './is-entry.js';

// Pure: the G8 section of the daily report (autonomy >= 80 %, regret <= 5 %) from summarizeShare() results.
export function g8Lines(today, week) {
  const f = (n) => (n == null ? 'n/a' : `${n} %`);
  const row = (label, g) => `- ${label}: autonomy ${f(g.autonomyPct)} (${g.autonomous} of ${g.decisions} stops), regret ${f(g.regretPct)} (${g.regretLabelled} owner "wrong" taps), regret guess ${f(g.guessPct)} (pause / "no, stop" heuristic, ${g.regretGuess})`;
  return ['## Decision share (G8: autonomy >= 80 %, regret <= 5 %)', '', row('today (24 h)', today), row('last 7 days', week), '',
    week.regretLabelled === 0 ? 'No regret labels yet: regret reads 0 until the owner taps "wrong" on a manager action in the manager panel.' : '', ''];
}

// budgetSec: the whole run must end inside the unit's TimeoutStartSec (45 min), or systemd kills it and no report is written
// (27 and 29 Nov 2026: the leak and full-suite checks may take 40 min each). Default 38 min leaves room for the in-process steps.
export const DEFAULT_CONFIG = { debounceHours: 20, keepDays: 14, budgetSec: 38 * 60, checks: [] };

// Pure: the timeout a check may use now: its own, cut to what is left of the run budget; 0 = no time left, do not start it.
export function checkTimeoutSec(check, elapsedSec, budgetSec) {
  const left = Math.floor(budgetSec - elapsedSec);
  if (left < 30) return 0;
  return Math.min(check.timeoutSec || 600, left);
}

const cut = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// One row per check at the top of the report, so a phone-overflow (or any other) failure shows in the table, not only in a section.
export function resultsTable(results) {
  const cell = (x) => String(x ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim().slice(0, 120);
  const rows = results.map((r) => `| ${cell(r.check.id)} | ${r.ok ? 'pass' : r.broken ? 'BROKEN' : 'FAIL'} | ${r.findings.length} | ${cell(r.summary)} |`);
  return ['## Check results', '', '| check | result | findings | summary |', '|---|---|---|---|', ...(rows.length ? rows : ['| (none ran) | - | 0 | - |']), ''];
}

export function loadConfig(path) {
  let raw;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { return { ...DEFAULT_CONFIG, error: e.code === 'ENOENT' ? `no config at ${path}` : `config unreadable: ${e.message}` }; }
  const cfg = { ...DEFAULT_CONFIG, ...raw };
  cfg.checks = (Array.isArray(raw.checks) ? raw.checks : []).filter((c) => c && typeof c.id === 'string' && Array.isArray(c.command) && c.command.length);
  return cfg;
}

// Pure: turn a check's raw process result into { ok, summary, report, findings } or a synthetic "broken" finding.
export function parseCheckResult(check, res) {
  const name = check.title || check.id;
  const broken = (why) => ({
    ok: false, broken: true, summary: `check broken: ${why}`, report: `The check command did not produce a usable result: ${why}`,
    findings: [{ key: `check-broken:${check.id}`, title: `${name} check is broken`, body: `The daily ${name} check could not run: ${why}. Nothing was verified today.`, priority: 'high' }],
  });
  if (res.error) return broken(res.error.code === 'ETIMEDOUT' ? `timed out after ${check.timeoutSec || 600}s` : res.error.code === 'NOTIME' ? res.error.message : `spawn failed (${res.error.code || res.error.message})`);
  if (res.status !== 0) return broken(`exit ${res.status}${res.signal ? ` signal ${res.signal}` : ''}`);
  const lines = String(res.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
  let obj;
  try { obj = JSON.parse(lines[lines.length - 1] || ''); } catch { return broken('stdout had no JSON result on its last line'); }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.findings)) return broken('JSON result has no findings array');
  const findings = obj.findings.filter((f) => f && typeof f.key === 'string' && f.key).map((f) => ({
    key: f.key, title: String(f.title || f.key), body: String(f.body || ''), priority: f.priority === 'default' ? 'default' : 'high',
  }));
  return { ok: findings.length === 0, summary: String(obj.summary || ''), report: String(obj.report || ''), findings };
}

export function buildEvent(finding, reportPath, now) {
  const key = finding.key.startsWith('daily:') ? finding.key : `daily:${finding.key}`;
  const tail = ` Report: ${reportPath}`;
  const body = cut(finding.body, Math.max(40, 300 - tail.length)) + tail;
  return { at: new Date(now).toISOString(), key, kind: 'daily', title: cut(finding.title, 80), body: cut(body, 300), url: '/', priority: finding.priority || 'high' };
}

const fp = (ev) => createHash('sha1').update(ev.title + '\n' + ev.body.replace(/ Report: \S+$/, '')).digest('hex').slice(0, 12);

// Debounce: wake when never written, when the text changed, or when the window elapsed.
export function shouldWake(ev, prev, now, debounceHours) {
  if (!prev) return { wake: true, why: 'new' };
  if (prev.fp !== fp(ev)) return { wake: true, why: 'changed' };
  if (now - prev.at >= debounceHours * 3600000) return { wake: true, why: 'window elapsed' };
  return { wake: false, why: 'debounced' };
}

function loadState(p) { try { const s = JSON.parse(readFileSync(p, 'utf8')); return { events: s.events || {} }; } catch { return { events: {} }; } }

export const USAGE = `usage: node scripts/daily-checks.js [--dry-run] [--only <check id>] [--help]
  (no option)   run every check, write the report, wake the manager for findings, keep the state
  --dry-run     run the checks and write the report; no event, no state
  --only <id>   run one check; the state is not updated (it can still wake the manager: add --dry-run to avoid that)
  --help, -h    print this and run nothing`;

// Pure -> { dryRun, only, help } | { error }. Every argument must be known: "--help" once started a real run (2026-11-30).
export function parseArgs(argv) {
  const o = { dryRun: false, only: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') o.dryRun = true;
    else if (argv[i] === '--help' || argv[i] === '-h') o.help = true;
    else if (argv[i] === '--only') { const id = argv[++i]; if (!id || id.startsWith('-')) return { error: '--only needs a check id' }; o.only = id; }
    else return { error: `unknown option ${argv[i]}` };
  }
  return o;
}

export async function run({ home = homedir(), now = Date.now(), argv = process.argv.slice(2), out = console.log } = {}) {
  const { dryRun, only, help, error } = parseArgs(argv);
  if (error || help) throw new Error(error || 'help asked: nothing to run');
  const stateDir = join(home, '.local/state/ghosty');
  const reportsDir = join(stateDir, 'daily-reports');
  const statePath = join(stateDir, 'daily-checks-state.json');
  const cfg = loadConfig(join(stateDir, 'daily-checks.json'));
  const day = new Date(now).toISOString().slice(0, 10);
  const reportPath = join(reportsDir, `${day}${dryRun ? '-dry' : ''}.md`);
  const R = [`# Daily checks ${new Date(now).toISOString()}${dryRun ? ' (dry run)' : ''}`, ''];

  const results = [];
  if (cfg.error) { R.push(`Config: ${cfg.error}. Nothing ran.`, ''); out(`daily-checks: ${cfg.error}`); }
  // Built in (no config entry needed): installed copies of repo scripts (~/.local/bin/integrate ...) against the repo version.
  const here = dirname(fileURLToPath(import.meta.url));
  const builtInChecks = [
    { id: 'installed-copies', title: 'Installed script copies', command: [process.execPath, join(here, 'installed-copies-check.js')], timeoutSec: 30 },
    // Every deep-linked view at 390 px headless (scripts/ui-pages.json); skips cleanly (healthy) on a host without playwright-core.
    { id: 'ui-overflow', title: 'Phone overflow (390 px)', command: [process.execPath, join(here, 'ui-overflow-check.js')], timeoutSec: 180 },
    // Tasks due on a date (<state>/dated-tasks.json): the finding wakes the manager from that day on.
    { id: 'dated-tasks', title: 'Dated tasks', command: [process.execPath, join(here, 'dated-tasks-check.js')], timeoutSec: 180 },
    // Every open tester-* session and why it is still open; overdue or unclosable ones are findings (2026-11-30).
    { id: 'open-testers', title: 'Open testers', command: [process.execPath, join(here, 'open-testers-check.js')], timeoutSec: 30 },
  ];
  const checks = [...cfg.checks, ...builtInChecks.filter((b) => !cfg.checks.some((c) => c.id === b.id))];
  const runStart = Date.now();
  for (const check of checks.filter((c) => !only || c.id === only)) {
    const t0 = Date.now();
    const limit = checkTimeoutSec(check, (t0 - runStart) / 1000, cfg.budgetSec || DEFAULT_CONFIG.budgetSec);
    // SIGKILL: leak-check catches SIGTERM, but its handler cannot run while it waits on a 10-min inner spawnSync, so a
    // TERM-on-timeout check overran the budget and systemd killed the whole run at 45 min (29 and 30 Nov 2026).
    const res = limit
      ? spawnSync(check.command[0], check.command.slice(1), { encoding: 'utf8', timeout: limit * 1000, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024, env: { ...process.env, HOME: home } })
      : { error: { code: 'NOTIME', message: `not started: the run budget of ${Math.round((cfg.budgetSec || DEFAULT_CONFIG.budgetSec) / 60)} min was used by the checks before it` } };
    const r = { check, ...parseCheckResult({ ...check, timeoutSec: limit }, res), secs: Math.round((Date.now() - t0) / 1000) };
    results.push(r);
    R.push(`## ${check.title || check.id} — ${r.ok ? 'OK' : r.broken ? 'BROKEN' : 'FINDINGS'} (${r.secs}s)`, '', r.summary, '');
    if (r.findings.length) R.push('Findings:', ...r.findings.map((f) => `- \`${f.key}\` [${f.priority}] ${f.title}: ${f.body}`), '');
    if (r.report) R.push(r.report.trim(), '');
  }

  R.splice(2, 0, ...resultsTable(results));
  try { R.push(...g8Lines(summarizeShare(loadShare({ stateDir, days: 1, now })), summarizeShare(loadShare({ stateDir, days: 7, now })))); }
  catch (e) { R.push('## Decision share (G8)', '', `could not be computed: ${e.message}`, ''); }

  try { R.push(...loadLeaseStats({ stateDir, now })); }
  catch (e) { R.push('## Leases (TASK-58 C1)', '', `could not be computed: ${e.message}`, ''); }

  // Manager cost: built in (it reads the manager's own transcripts, not a repository). One finding at most, debounced like the
  // others. Switch: daily-checks.json "managerCost": false; an object there overrides the thresholds (manager-cost.js).
  const builtIn = [];
  if (!only && cfg.managerCost !== false) {
    try {
      const { wakes } = await computeWakes({ stateDir, claudeDir: process.env.CLAUDE_PROJECTS_DIR || join(home, '.claude', 'projects') });
      const th = cfg.managerCost && typeof cfg.managerCost === 'object' ? cfg.managerCost : {};
      const win = costWindows(wakes, now);
      R.push(...costLines(win, th));
      const f = costFinding(win, th);
      if (f) builtIn.push(f);
    } catch (e) { R.push('## Manager cost', '', `could not be computed: ${e.message}`, ''); }
  }

  const state = loadState(statePath);
  const seen = new Set();
  const events = [];
  R.push('## Manager wake', '');
  const all = results.flatMap((r) => r.findings).concat(builtIn);
  if (!all.length) R.push('No finding: manager NOT woken.');
  for (const f of all) {
    const ev = buildEvent(f, reportPath, now);
    seen.add(ev.key);
    const d = shouldWake(ev, state.events[ev.key], now, cfg.debounceHours);
    if (!d.wake) { R.push(`- ${ev.key}: ${d.why}, not written`); continue; }
    events.push(ev);
    R.push(`- ${ev.key}: ${dryRun ? 'WOULD write' : 'wrote'} (${d.why}): \`${JSON.stringify(ev)}\``);
    if (!dryRun) {
      await appendFile(join(stateDir, 'manager-events.jsonl'), JSON.stringify(ev) + '\n');
      state.events[ev.key] = { at: now, fp: fp(ev) };
    }
  }
  if (!only) for (const k of Object.keys(state.events)) if (!seen.has(k)) delete state.events[k]; // cleared: a recurrence wakes again
  R.push('', '## Manager filter', '', 'monitor-filter.sh drops only kind "deploy" start/done and `jev.pick=="ignore"` deploy lines: kind "daily" lines pass.');

  mkdirSync(reportsDir, { recursive: true });
  writeFileSync(reportPath, R.join('\n') + '\n');
  try { for (const f of readdirSync(reportsDir)) { const p = join(reportsDir, f); if (f.endsWith('.md') && now - statSync(p).mtimeMs > (cfg.keepDays || 14) * 86400000) rmSync(p); } } catch {}
  if (!dryRun && !only) writeFileSync(statePath, JSON.stringify(state, null, 1));
  out(`daily-checks: ${results.length} check(s), ${all.length} finding(s), ${events.length} event(s) ${dryRun ? 'would be written' : 'written'}, report ${reportPath}`);
  return { results, events, reportPath };
}

if (process.argv[1] && isEntry(import.meta.url, process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) { console.error(`daily-checks: ${args.error}\n${USAGE}`); process.exitCode = 2; }
  else if (args.help) console.log(USAGE);
  else run().catch((e) => { console.error('daily-checks failed:', e); process.exit(1); });
}
