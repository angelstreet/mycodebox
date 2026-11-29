#!/usr/bin/env node
// Harness v2 step 0 (docs/HARNESS-V2-PLAN.md): the starting numbers of one repo, saved once before v2 changes behavior, so
// every later trial is compared with the same measure. Read-only on the state dir except the one file it writes:
//   <stateDir>/harness-v2/baseline-<repo>-<YYYY-MM-DD>.json
// A number the records cannot give is never a zero: it is listed under `unknown` with the event that is missing.
//
//   node scripts/harness-baseline.js --repo mycodebox|virtualpytest [--days 14] [--print]
//
// Sources (GHOSTY_STATE_DIR, default ~/.local/state/ghosty): integration/requests.jsonl (lane requests), found-bugs.jsonl,
// manager-owner-asks.jsonl.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readRequests } from '../integration-log.js';
import { repoOf } from '../found-bugs.js';

const DAY = 86400e3;
const FINAL = new Set(['merged', 'deployed', 'returned', 'returned_after_deploy', 'deploy_failed', 'cancelled', 'merged_ci_red', 'merged_ci_superseded']);

// Pure: sorted copy -> { n, median, p90 } in minutes (one decimal); n = 0 gives nulls.
export function dist(minutes) {
  const v = minutes.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return { n: 0, median: null, p90: null };
  const q = (p) => v[Math.min(v.length - 1, Math.ceil(p * v.length) - 1)];
  const r1 = (x) => Math.round(x * 10) / 10;
  return { n: v.length, median: r1(q(0.5)), p90: r1(q(0.9)) };
}

const mins = (a, b) => { const x = Date.parse(a), y = Date.parse(b); return Number.isFinite(x) && Number.isFinite(y) && y >= x ? (y - x) / 60e3 : NaN; };

// Pure: requests = [lane request], bugs = [found-bugs lines], asks = [owner-ask lines] -> the baseline object.
export function baseline({ repo, requests, bugs = [], asks = [], now = Date.now(), days = 14 }) {
  const since = now - days * DAY, inWin = (t) => { const x = Date.parse(t); return Number.isFinite(x) && x >= since && x <= now; };
  const reqs = requests.filter((r) => r.repo === repo && inWin(r.createdAt));
  const final = reqs.filter((r) => FINAL.has(r.state));
  const states = {};
  for (const r of reqs) states[r.state] = (states[r.state] || 0) + 1;
  const scopeOf = (r) => r.deployScope || 'none';
  const byScope = {};
  for (const r of reqs) (byScope[scopeOf(r)] ||= []).push(r);
  // a request still queued has waited until now so far: left out, it would hide the longest waits (13 queued on 2026-11-29)
  const waitOf = (r) => mins(r.createdAt, r.startedAt || (r.state === 'queued' ? new Date(now).toISOString() : null));
  const queueWait = Object.fromEntries(Object.entries(byScope).map(([s, l]) => [s, dist(l.map(waitOf))]));
  const waiting = reqs.filter((r) => r.state === 'queued');
  const deployed = final.filter((r) => r.times?.deployedAt);
  // bugs: the latest resolution line per id wins (found-bugs.js list())
  const res = new Map();
  for (const b of bugs) if (b.resolved || b.fixed) res.set(b.id, b);
  const gone = new Set(bugs.filter((b) => b.removed).map((b) => b.id));
  const reports = bugs.filter((b) => b.title && !b.test && !gone.has(b.id) && repoOf(b) === repo);
  const open = reports.filter((b) => !res.has(b.id));
  const filed = reports.filter((b) => inWin(b.at));
  const fixedInWin = filed.filter((b) => res.get(b.id)?.state === 'fixed' || res.get(b.id)?.fixed);
  const ownerAsks = asks.filter((a) => a.question && inWin(a.at));
  return {
    repo, days, from: new Date(since).toISOString(), to: new Date(now).toISOString(), at: new Date(now).toISOString(),
    lane: {
      requests: reqs.length, states,
      requestToMerged: dist(final.map((r) => mins(r.createdAt, r.times?.mergedAt))),
      requestToDeployed: dist(deployed.map((r) => mins(r.createdAt, r.times?.deployedAt))),
      queueWaitByScope: queueWait,
      queuedNow: { n: waiting.length, oldestMin: waiting.length ? Math.round(Math.max(...waiting.map(waitOf))) : null },
      deployRun: dist(deployed.map((r) => mins(r.times?.deployRequestedAt, r.times?.deployDoneAt))),
      returned: states.returned || 0, deployFailed: states.deploy_failed || 0, returnedAfterDeploy: states.returned_after_deploy || 0,
    },
    bugs: {
      openNow: open.length,
      openMedianAgeDays: dist(open.map((b) => (now - Date.parse(b.at)) / DAY)).median,
      filed: filed.length, fixed: fixedInWin.length,
      filedToFixed: dist(fixedInWin.map((b) => mins(b.at, res.get(b.id).at))),
    },
    ownerAsks: { all: ownerAsks.length, note: 'owner asks are not tagged by repo: this is the total of every repo' },
    unknown: [
      { metric: 'request to verified (goal proven live)', missing: 'a verified event per task: no task id joins a request, its deploy and its proof (step 1)' },
      { metric: 'deploy counted only when the running version matches', missing: 'a running-version event after each deploy (step 2)' },
      { metric: 'bugs reopened and time to verified repair', missing: 'a reopened event on a failed post-deploy check (step 3)' },
      { metric: 'minutes a ready deploy waited on repeatable background work (target 0)', missing: 'a yield / interruption event in the lane and the lease registry' },
      { metric: 'interrupted jobs rerun after the deploy or at their next turn', missing: 'the same interruption event, with its rerun' },
      { metric: 'tokens per verified task', missing: 'usage joined to a task id (step 1) and a verified event' },
      { metric: 'interruptions requiring the owner, per repo', missing: 'a repo field on owner asks' },
    ],
  };
}

const readLines = (f) => { try { return readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const parse = (l) => l.map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);

export function run({ repo, days = 14, stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local/state/ghosty'), now = Date.now() } = {}) {
  const requests = [...readRequests(readLines(join(stateDir, 'integration', 'requests.jsonl'))).values()];
  const b = baseline({ repo, requests, bugs: parse(readLines(join(stateDir, 'found-bugs.jsonl'))), asks: parse(readLines(join(stateDir, 'manager-owner-asks.jsonl'))), now, days });
  const dir = join(stateDir, 'harness-v2');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `baseline-${repo}-${new Date(now).toISOString().slice(0, 10)}.json`);
  writeFileSync(file, JSON.stringify(b, null, 2) + '\n');
  return { file, baseline: b };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), arg = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const repo = arg('--repo');
  if (!['mycodebox', 'virtualpytest'].includes(repo)) { console.error('usage: harness-baseline.js --repo mycodebox|virtualpytest [--days 14] [--print]'); process.exit(2); }
  const { file, baseline: b } = run({ repo, days: Number(arg('--days')) || 14 });
  console.log(file);
  if (a.includes('--print')) console.log(JSON.stringify(b, null, 2));
}
