#!/usr/bin/env node
// Lane time per request (five stages, owner 2026-11-29): request start (startedAt, queue wait excluded) to the end of its last ok
// push step, already-merged requests left out. Usage: node scripts/lane-time.mjs [repo] [fromISO] [toISO] [rows]
// Prints n, median, p90, max, and the same median for requests with a ui-review step; `rows` lists each request.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRequests } from '../integration-log.js';
const file = path.join(process.env.GHOSTY_STATE_DIR || path.join(os.homedir(), '.local/state/ghosty'), 'integration/requests.jsonl');
const reqs = readRequests(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean));
const list = (Array.isArray(reqs) ? reqs : [...(reqs.values ? reqs.values() : Object.values(reqs))]);
const repo = process.argv[2] || 'virtualpytest', from = process.argv[3] || '2026-11-28T23:00', to = process.argv[4] || '2099';
const rows = list.filter((r) => r.repo === repo && r.startedAt && (r.pushAt = (r.steps||[]).filter((s) => s.name === 'push' && s.ok).at(-1)?.endedAt) && r.pushAt >= from && r.pushAt < to && !r.alreadyMerged)
  .map((r) => ({ id: r.id, min: (Date.parse(r.pushAt) - Date.parse(r.startedAt)) / 60000, ui: (r.steps||[]).some((s) => s.name === 'ui-review'), resumed: r.resumed || 0, at: r.pushAt }));
rows.sort((a, b) => a.min - b.min);
const med = (a) => a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null;
const m = rows.map((r) => r.min), mu = rows.filter((r) => r.ui).map((r) => r.min);
console.log(JSON.stringify({ repo, from, to, n: rows.length, medianMin: med(m)?.toFixed(2), p90: m[Math.floor(m.length * 0.9)]?.toFixed(1), max: m.at(-1)?.toFixed(1), withUi: mu.length, medianUi: med(mu)?.toFixed(1) }));
if (process.argv[5]) for (const r of rows) console.log(r.at, r.id, r.min.toFixed(1), r.ui ? 'ui' : '', r.resumed);
