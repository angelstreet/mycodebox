#!/usr/bin/env node
// Closing replies that lack the owner's Summary block (done-check.js summaryGapOf), counted from Claude transcripts.
//   node scripts/summary-gap-count.js [--since <ISO time>] [--root <projects dir>]
// Left out: throwaway drill sessions in /tmp (drillCwd). Their replies answer canned test prompts, no agent works there. Anything
// else under /tmp is counted and named, so a new kind of folder is looked at, never dropped silently. "saw the rule" is a text match.
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { summaryGapOf } from '../done-check.js';

export const DEFAULT_SINCE = '2026-11-29T22:25:31Z';
// the temp folders testers start drill sessions in: /tmp/tester-*, /tmp/zz-*, /tmp/uif-probe
export const drillCwd = (cwd) => /^\/tmp\/(tester-|zz-|uif-probe(\/|$))/.test(String(cwd || ''));

// Pure: one row per closing reply (a turn with a STATUS that needs a Summary) in one transcript.
export function rowsOf(text, sinceMs) {
  const rows = [];
  let cwd = null, ruleSeen = false, turn = [], model = '', lastAt = '';
  const flush = () => {
    const reply = turn.join('\n\n'); turn = [];
    if (!reply || !(Date.parse(lastAt) >= sinceMs) || !/^\W{0,4}STATUS:/m.test(reply)) return;
    const kind = /STATUS:\s*\**\s*(done|failed|blocked|needs-manager|needs-starter|needs-owner)/.exec(reply.slice(reply.lastIndexOf('STATUS:')))?.[1];
    if (kind) rows.push({ at: lastAt, kind, gap: summaryGapOf(reply), ruleSeen, model, cwd });
  };
  for (const l of text.split('\n')) {
    let d; try { d = JSON.parse(l); } catch { continue; }
    cwd ||= d.cwd || null;
    if (!ruleSeen && d.type !== 'assistant' && /Summary before the STATUS|Summary:` (with|and) 1 to 10|`Summary:`/.test(l)) ruleSeen = true;
    if (d.isSidechain) continue;
    if (d.type === 'user') {
      const c = d.message?.content, t = typeof c === 'string' ? c : (c || []).filter((x) => x.type === 'text').map((x) => x.text).join(' ');
      if (t && !d.isMeta) flush();
    } else if (d.type === 'assistant') {
      model = d.message?.model || model;
      for (const x of d.message?.content || []) if (x.type === 'text') { turn.push(x.text); lastAt = d.timestamp; }
    }
  }
  flush();
  return rows.map((r) => ({ ...r, cwd: r.cwd || cwd || '?' }));
}

const share = (rows) => `${rows.filter((r) => r.gap).length}/${rows.length} lack`;
export function tally(rows, key) {
  const m = new Map();
  for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return [...m].sort((a, b) => b[1].length - a[1].length).map(([k, v]) => `${k}: ${share(v)}`).join(' | ') || 'none';
}
const dirOf = (cwd, home) => (/virtualpytest|vpt/i.test(cwd) ? 'virtualpytest dirs' : /ghosty|mycodebox/i.test(cwd) ? 'mycodebox dirs' : cwd.replace(home, '~').split('/').slice(0, 3).join('/'));

export function report(all, home = homedir()) {
  const rows = all.filter((r) => !drillCwd(r.cwd)), drills = all.filter((r) => drillCwd(r.cwd)), bad = rows.filter((r) => r.gap);
  return [
    `before (every closing reply): ${share(all)}`,
    `left out, /tmp drill sessions: ${share(drills)} (${tally(drills, (r) => r.cwd)})`,
    `after (counted): ${share(rows)}`,
    `other /tmp folders, counted (check them): ${tally(rows.filter((r) => /^\/tmp(\/|$)/.test(r.cwd)), (r) => r.cwd)}`,
    `gap: missing ${bad.filter((r) => r.gap.missing).length} · too long ${bad.filter((r) => r.gap.tooLong).length}`,
    `by rule text in the session: ${tally(rows, (r) => (r.ruleSeen ? 'saw rule' : 'never saw rule'))}`,
    `by dir: ${tally(rows, (r) => dirOf(r.cwd, home))}`,
    `by day: ${tally(rows, (r) => r.at.slice(0, 10))}`,
    `by model: ${tally(rows, (r) => r.model)}`,
    `by kind: ${tally(rows, (r) => r.kind)}`,
  ].join('\n');
}

export function collect(root, sinceMs) {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'subagents' ? [] : walk(join(d, e.name))) : e.name.endsWith('.jsonl') ? [join(d, e.name)] : []));
  return walk(root).flatMap((f) => { try { return statSync(f).mtimeMs < sinceMs ? [] : rowsOf(readFileSync(f, 'utf8'), sinceMs); } catch { return []; } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const since = arg('--since', DEFAULT_SINCE), sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs)) { console.error(`summary-gap-count: not a time: ${since}`); process.exit(2); }
  console.log(`closing replies since ${since}\n${report(collect(arg('--root', join(homedir(), '.claude', 'projects')), sinceMs))}`);
}
