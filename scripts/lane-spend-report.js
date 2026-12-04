#!/usr/bin/env node
// Per-lane MiniMax spend report (owner 2026-12-03, suggestion 1): the MiniMax meter answers "which session", the owner
// asked "which job", so the session table had to be pasted by hand. This prints the same table per lane (a family of
// sessions: the dated runs of one job, e.g. rtsp-nightly-20261202-0545) straight from the ledger tail.
//   node scripts/lane-spend-report.js [--hours N] [--24h] [--ledger FILE] [--overrides FILE] [--help]
// Without a switch it prints three views: the plan's 5 h window, the last 24 h and the ledger tail (the dated daily runs
// of a job land there). --hours N prints one window (N <= 168), --24h the last 24 h. The window start is printed; with no
// plan reading the 5 h start is now - 5 h (windowStart in minimax-meter.js). Read-only: the ledger is tailed, never
// written; the plan's reset comes from the quota mirror quota.js writes, no credential is read and no secret is printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { aggregate, windowStart } from '../minimax-meter.js';
import { createLedgerTailReader } from '../usage-window.js';
import { laneAggregate, laneSpend, mergeSessions } from '../usage/lane-spend.js';
import { isEntry } from './is-entry.js';

const H = 3600000;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const stateDir = () => process.env.GHOSTY_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'ghosty');
const USAGE = `usage: lane-spend-report.js [--hours N] [--24h] [--ledger FILE] [--overrides FILE] [--help]
  no switch   the plan's 5 h window, the last 24 h and the ledger tail
  --hours N   one window of the last N hours (N <= 168)
  --24h       the last 24 h only`;

// The override map: exact session label -> lane. A key that starts with _ is a comment.
export function readOverrides(file) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return {};
  const out = {};
  for (const [k, v] of Object.entries(j)) {
    if (!k || k.startsWith('_')) continue;
    if (typeof v !== 'string' || !v.trim()) continue;
    out[k] = v.trim();
  }
  return out;
}

// The plan's 5 h reset, from the mirror quota.js writes (read-only, no credential). null when it is missing.
export function planResetsAt(file) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  const r = j?.rate_limits?.five_hour?.resets_at;
  return Number.isFinite(r) ? r : null;
}

// The oldest MiniMax row in the tail: how far back the report can see.
export function oldestRow(rows) {
  let min = Infinity;
  for (const r of rows || []) if (r?.agent === 'minimax' && Number.isFinite(r.ts) && r.ts < min) min = r.ts;
  return Number.isFinite(min) ? min : null;
}

const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + 'Z';
const tok = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n || 0));

// The owner's table, grouped by lane: lane | sessions | calls | new tokens | cache read | total | share.
export function renderTable(view, { title, shareLabel }) {
  const head = ['lane', 'sessions', 'calls', 'new tokens', 'cache read', 'total', shareLabel];
  const row = (l) => [l.lane, l.sessions.join(', '), String(l.calls), tok(l.newTokens), tok(l.cacheRead), tok(l.totalTokens), `${l.share.toFixed(1)}%`];
  const foot = ['total', `${view.lanes.length} lanes`, String(view.calls), tok(view.newTokens), tok(view.cacheRead), tok(view.totalTokens), '100%'];
  return [title, `| ${head.join(' | ')} |`, `|${'---|'.repeat(head.length)}`,
    ...view.lanes.map((l) => `| ${row(l).join(' | ')} |`), `| ${foot.join(' | ')} |`].join('\n');
}

// The meter's per-session rows for a window of `hours`: the meter counts 24 h at a time, so a longer window is
// several of its windows merged (the meter's own semantics are untouched).
export function sessionsFor(rows, now, hours) {
  const slices = Math.max(1, Math.ceil(hours / 24));
  const lists = [];
  for (let i = 0; i < slices; i++) {
    const t = now - i * 24 * H;
    lists.push(aggregate(rows, { now: t, wStart: t - 24 * H }).sessions);
  }
  return mergeSessions(lists);
}

function parseArgs(argv) {
  const o = { hours: null, ledger: path.join(stateDir(), 'usage-ledger.jsonl'), overrides: path.join(HERE, '..', 'usage', 'lane-overrides.json') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { help: true };
    if (a === '--24h') { o.hours = 24; continue; }
    if (a === '--hours') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 168) return { error: `--hours wants a whole number of hours (1-168), got "${argv[i]}"` };
      o.hours = n; continue;
    }
    if (a === '--ledger') { o.ledger = argv[++i] || ''; continue; }
    if (a === '--overrides') { o.overrides = argv[++i] || ''; continue; }
    return { error: `unknown option "${a}"` };
  }
  return o;
}

export function main(argv) {
  const opt = parseArgs(argv);
  if (opt.help) { console.log(USAGE); return 0; }
  if (opt.error) { console.error(`${opt.error}\n${USAGE}`); return 2; }
  const now = Date.now();
  const overrides = readOverrides(opt.overrides);
  const rows = createLedgerTailReader()(opt.ledger);   // the tail, never the whole ledger
  const resetsAt = planResetsAt(process.env.MINIMAX_RATE_LIMITS_FILE || path.join(stateDir(), 'minimax-rate-limits.json'));
  const wStart = windowStart(resetsAt, now);
  const out = [];
  if (opt.hours === null) {
    const spend = laneSpend(aggregate(rows, { now, wStart }).sessions, { overrides });
    const plan = resetsAt && resetsAt * 1000 > now ? ` (plan resets ${iso(resetsAt * 1000)})` : ' (plan reset unknown: now - 5 h)';
    out.push(renderTable(spend.window, { title: `MiniMax spend by lane — plan window ${iso(wStart)} → ${iso(now)}${plan}`, shareLabel: 'share of the 5 h window' }));
    out.push(renderTable(spend.h24, { title: `MiniMax spend by lane — last 24 h, ${iso(now - 24 * H)} → ${iso(now)}`, shareLabel: 'share of the 24 h window' }));
    const oldest = oldestRow(rows);
    const reachH = Math.min(720, Math.max(24, Math.ceil((now - (oldest ?? now - 24 * H)) / H)));
    const tail = laneAggregate(sessionsFor(rows, now, reachH), 'window', overrides);
    const start = now - reachH * H;
    const note = oldest && oldest > start ? ` (the ledger tail reaches back to ${iso(oldest)})` : '';
    out.push(renderTable(tail, { title: `MiniMax spend by lane — the ledger tail, ${iso(start)} → ${iso(now)}${note}`, shareLabel: 'share of the tail' }));
  } else {
    const start = now - opt.hours * H;
    const view = laneAggregate(sessionsFor(rows, now, opt.hours), 'window', overrides);
    out.push(renderTable(view, { title: `MiniMax spend by lane — last ${opt.hours} h, ${iso(start)} → ${iso(now)}`, shareLabel: `share of the ${opt.hours} h window` }));
  }
  console.log(out.join('\n\n'));
  return 0;
}

if (isEntry(import.meta.url, process.argv[1])) process.exitCode = main(process.argv.slice(2));
