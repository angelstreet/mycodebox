#!/usr/bin/env node
// Manager rules replay: runs the rules engine (manager-rules.js) over a past day's manager-events feed and prints coverage
// (share that needs no model, per route, per rule, per judgement kind). Replaces the hand-written script that produced the
// "63 % need no model" figure in docs/MANAGER-RULES.md. Read-only; facts are absent (only the feed line decides), like that figure.
//   node scripts/manager-rules-replay.js [--day YYYY-MM-DD|today|all] [--state DIR] [--file FILE]... [--json]
// Default day: yesterday (UTC, the feed's `at` is UTC). Default feed: <state>/manager-events.jsonl.1 + manager-events.jsonl.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { decideEvent, coverage } from '../manager-rules.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Pure. Parse jsonl text -> records (bad lines skipped).
export function parseFeed(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    if (!l.startsWith('{')) continue;
    try { out.push(JSON.parse(l)); } catch { /* bad line */ }
  }
  return out;
}

// Pure. Records of one UTC day ('all' keeps everything), de-duplicated by (at, key) since the rotated file can overlap.
export function pickDay(recs, day) {
  const seen = new Set();
  return recs.filter((r) => {
    if (!r || typeof r.at !== 'string') return false;
    if (day !== 'all' && !r.at.startsWith(day)) return false;
    const id = `${r.at}|${r.key ?? ''}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// Pure. -> coverage() summary plus the day and a ratio view.
export function replayDay(recs, day) {
  const picked = pickDay(recs, day);
  const cov = coverage(picked);
  const pct = (n) => (cov.total ? +((100 * n) / cov.total).toFixed(1) : 0);
  return { day, ...cov, pct: { noModel: pct(cov.drop + cov.rule), drop: pct(cov.drop), rule: pct(cov.rule), ai: pct(cov.ai), manager: pct(cov.manager) },
    unmatched: topUnmatched(picked) };
}

// Kinds that fell to the manager (no rule), most frequent first: where the next rule would pay.
function topUnmatched(picked, n = 8) {
  const m = new Map();
  for (const r of picked) if (decideEvent(r).route === 'manager') m.set(String(r.kind ?? ''), (m.get(String(r.kind ?? '')) || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([kind, count]) => ({ kind, count }));
}

export function format(r) {
  if (!r.total) return `${r.day}: no events in the feed`;
  const L = [`${r.day}: ${r.total} events, ${r.pct.noModel} % need no model`,
    `  drop ${r.drop} (${r.pct.drop} %) · rule ${r.rule} (${r.pct.rule} %) · ai ${r.ai} (${r.pct.ai} %) · manager ${r.manager} (${r.pct.manager} %)`];
  const list = (title, o) => { const e = Object.entries(o).sort((a, b) => b[1] - a[1]); if (e.length) L.push(`${title}: ${e.map(([k, v]) => `${k} ${v}`).join(', ')}`); };
  list('by rule', r.byRule); list('by judgement kind', r.byKind);
  if (r.unmatched.length) L.push(`no rule (manager): ${r.unmatched.map((u) => `${u.kind || '(none)'} ${u.count}`).join(', ')}`);
  return L.join('\n');
}

function main(argv) {
  const opts = { files: [], json: false, day: null, state: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--day') opts.day = argv[++i];
    else if (a === '--state') opts.state = argv[++i];
    else if (a === '--file') opts.files.push(argv[++i]);
    else { console.error(`unknown argument ${a}\nusage: manager-rules-replay.js [--day YYYY-MM-DD|today|all] [--state DIR] [--file FILE]... [--json]`); return 2; }
  }
  const now = Date.now();
  let day = opts.day || new Date(now - 86400e3).toISOString().slice(0, 10);
  if (day === 'today') day = new Date(now).toISOString().slice(0, 10);
  if (day !== 'all' && !DAY_RE.test(day)) { console.error(`bad --day ${day} (YYYY-MM-DD, today or all)`); return 2; }
  const state = opts.state || process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  const files = opts.files.length ? opts.files : [join(state, 'manager-events.jsonl.1'), join(state, 'manager-events.jsonl')];
  const present = files.filter((f) => existsSync(f));
  if (!present.length) { console.error(`no feed file found: ${files.join(', ')}`); return 1; }
  const recs = present.flatMap((f) => parseFeed(readFileSync(f, 'utf8')));
  const r = replayDay(recs, day);
  console.log(opts.json ? JSON.stringify(r) : format(r));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
