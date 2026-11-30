#!/usr/bin/env node
// How many extra lane runs did removing the 60 s hold cost? (owner yes 2026-11-30, integration-speed #9; VirtualPyTest has settleMs 0)
//   node scripts/hold-extra-runs.js [--repo virtualpytest] [--since 2026-11-29T09:52:00Z] [--list]
// Read-only: <state>/integration/requests.jsonl.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRequests } from '../integration-log.js';

export const HOLD_MS = 60_000;
export const SINCE = '2026-11-29T09:52:00Z';   // settleMs 0 went into the live integration.json (10:52 Zurich)

// A request is extra when the hold would have folded it into an earlier one: same branch and target, sent under 60 s after that
// one, which had already started (a still queued one takes the re-send anyway). `pushed`: both reached the target, so the target
// got one push more and CI one trigger more. Lower bound: a re-send folded into the earlier request restarts the hold, and only
// its first send time is kept.
export function extraRuns(requests, { repo = 'virtualpytest', since = SINCE, holdMs = HOLD_MS } = {}) {
  const from = Date.parse(since);
  const rs = [...requests].filter((r) => r.repo === repo && Date.parse(r.createdAt) >= from).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const extra = [];
  const last = new Map();
  for (const r of rs) {
    const key = `${r.branch} ${r.target}`, prev = last.get(key);
    const at = Date.parse(r.createdAt);
    if (prev?.startedAt && Date.parse(prev.startedAt) <= at && at - Date.parse(prev.createdAt) < holdMs) {
      extra.push({ id: r.id, after: prev.id, branch: r.branch, gapSec: Math.round((at - Date.parse(prev.createdAt)) / 1000), pushed: !!(r.pushed && prev.pushed) });
    }
    last.set(key, r);
  }
  return { repo, since, requests: rs.length, extra: extra.length, extraPushes: extra.filter((x) => x.pushed).length, list: extra };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, d) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : d; };
  const state = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  const reqs = readRequests(readFileSync(join(state, 'integration', 'requests.jsonl'), 'utf8').split('\n'));
  const r = extraRuns(reqs.values(), { repo: arg('--repo', 'virtualpytest'), since: arg('--since', SINCE) });
  console.log(`${r.repo} since ${r.since}: ${r.requests} requests, ${r.extra} extra lane runs the 60 s hold would have folded in, ${r.extraPushes} of them with an extra push to the target`);
  if (process.argv.includes('--list')) for (const x of r.list) console.log(`  ${x.id} after ${x.after} (+${x.gapSec} s${x.pushed ? ', both pushed' : ''}) ${x.branch}`);
}
