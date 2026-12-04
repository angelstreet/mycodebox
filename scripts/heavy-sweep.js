#!/usr/bin/env node
// Re-check the heavy-session lines (usage/waste.js heavyVol / heavyCtx) against real usage: read-only, from usage-ledger.jsonl, no model call.
// Slides a 24 h window over the last N days and counts the distinct sessions that would have fired each (volume, context) line pair.
//   node scripts/heavy-sweep.js [--days 7] [--step-h 6] [--vol 200M,300M,...] [--ctx 300k,500k,...] [--ledger FILE]
// The output names sessions only as counts; keep any session list out of this public repo.
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ledgerLines } from '../usage/ingest.js';
import { ctxOf, parseTokens, WASTE_DEFAULTS } from '../usage/waste.js';

const H = 3600e3;
const nameOf = (r) => r.label || String(r.session || '').slice(0, 8);

// rows: ledger rows (manager and error rows are skipped). Returns { sessions, windows, table: { [vol]: { [ctx]: distinctFired }, ... }, volOnly, ctxOnly }.
export function sweep(rows, now, { days = 7, stepH = 6, vols = [200e6, 300e6, 400e6], ctxs = [300e3, 400e3, 500e3, 600e3] } = {}) {
  const use = rows.filter((r) => !r.error && r.agent !== 'manager');
  const fired = new Map();   // "vol|ctx" -> Set of session keys
  const add = (v, c, k) => { const id = `${v}|${c}`; (fired.get(id) || fired.set(id, new Set()).get(id)).add(k); };
  let windows = 0;
  for (let end = now - days * 24 * H; end <= now; end += stepH * H, windows++) {
    const per = new Map();
    for (const r of use) {
      if (r.ts < end - 24 * H || r.ts >= end) continue;
      const k = `${r.agent}|${nameOf(r)}`, h = per.get(k) || { ctx: 0, lt: -1, lc: 0 }, c = ctxOf(r);
      h.ctx += c;
      if (!r.subagent && r.ts >= h.lt) { h.lt = r.ts; h.lc = c; }
      per.set(k, h);
    }
    for (const [k, h] of per) for (const v of [...vols, Infinity]) for (const c of [...ctxs, Infinity]) if (h.ctx >= v || h.lc >= c) add(v, c, k);
  }
  const n = (v, c) => fired.get(`${v}|${c}`)?.size || 0;
  const table = Object.fromEntries(vols.map((v) => [v, Object.fromEntries(ctxs.map((c) => [c, n(v, c)]))]));
  return { sessions: new Set(use.map((r) => `${r.agent}|${nameOf(r)}`)).size, windows, table,
    volOnly: Object.fromEntries(vols.map((v) => [v, n(v, Infinity)])), ctxOnly: Object.fromEntries(ctxs.map((c) => [c, n(Infinity, c)])) };
}

export function format(res, { days = 7 } = {}) {
  const M = (v) => `${v / 1e6}M`, k = (c) => `${c / 1e3}k`;
  const ctxs = Object.keys(Object.values(res.table)[0] || {}).map(Number);
  const out = [`${res.sessions} sessions in the ledger, ${res.windows} rolling 24 h windows over ${days} days; distinct sessions that fire (volume OR context):`,
    `current lines: ${M(WASTE_DEFAULTS.heavyVol)} / ${k(WASTE_DEFAULTS.heavyCtx)}`, `vol \\ ctx | ${ctxs.map(k).join(' | ')}`];
  for (const [v, row] of Object.entries(res.table)) out.push(`${M(Number(v))} | ${Object.values(row).join(' | ')}`);
  out.push(`volume only: ${Object.entries(res.volOnly).map(([v, n]) => `${M(Number(v))}=${n}`).join(' ')}`, `context only: ${Object.entries(res.ctxOnly).map(([c, n]) => `${k(Number(c))}=${n}`).join(' ')}`);
  return out.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const argv = process.argv.slice(2), o = {};
  let ledger = path.join(process.env.GHOSTY_STATE_DIR || path.join(os.homedir(), '.local/state/ghosty'), 'usage-ledger.jsonl');
  const list = (s) => String(s).split(',').map(parseTokens).filter(Boolean);
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--days') o.days = Number(argv[i + 1]);
    else if (argv[i] === '--step-h') o.stepH = Number(argv[i + 1]);
    else if (argv[i] === '--vol') o.vols = list(argv[i + 1]);
    else if (argv[i] === '--ctx') o.ctxs = list(argv[i + 1]);
    else if (argv[i] === '--ledger') ledger = argv[i + 1];
    else { console.error('usage: heavy-sweep.js [--days N] [--step-h N] [--vol 200M,300M] [--ctx 300k,500k] [--ledger FILE]'); process.exit(2); }
  }
  if (o.vols && !o.vols.length || o.ctxs && !o.ctxs.length || o.days <= 0 || o.stepH <= 0) { console.error('bad --vol / --ctx / --days / --step-h'); process.exit(2); }
  const now = Date.now(), from = now - ((o.days || 7) + 1) * 24 * H, rows = [];
  for await (const line of ledgerLines(ledger)) { try { const r = JSON.parse(line); if (r.ts >= from && r.ts <= now) rows.push(r); } catch { /* torn line */ } }
  if (!rows.length) { console.error(`no ledger rows in the window (${ledger})`); process.exit(1); }
  console.log(format(sweep(rows, now, o), o));
}
