#!/usr/bin/env node
// How many suggestion lines in the briefs testers really got name a merge (tester-worker.js landedText), since the matching went live.
//   node scripts/landed-match-count.js [--since <ISO time>]
// Read-only: <state>/tester/runs.jsonl and the brief each started run points to. A match is a pointer, not checked for being right.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

export const DEFAULT_SINCE = '2026-11-30T18:17:51Z';   // the restart that loaded the matching

// Pure: line number -> matched, from the brief's section; null = the brief has no section (no merge was listed)
export function matchesOf(brief) {
  const section = /^WHERE THE WORK OF EACH LINE IS[^\n]*\n([\s\S]*?)^Merged for this task/m.exec(String(brief))?.[1];
  if (section === undefined) return null;
  return new Map([...section.matchAll(/^> line (\d+): (.*)$/gm)].map((m) => [Number(m[1]), !m[2].startsWith('no merge matched')]));
}

export function count(rows, { sinceMs, read = (f) => readFileSync(f, 'utf8') }) {
  const runs = new Map(rows.filter((x) => x.kind === 'run' && x.started === true && x.promptFile && Date.parse(x.at) >= sinceMs).map((x) => [x.request, x]));
  const out = { matched: [], unmatched: [], noMerges: [], unreadable: [] };
  for (const r of runs.values()) {
    const nums = (r.lineTexts || []).flatMap((t, i) => (/^suggestion \d+ - /.test(t) ? [i + 1] : []));
    if (!nums.length) continue;
    let found;
    try { found = matchesOf(read(r.promptFile)); } catch { out.unreadable.push(...nums.map((n) => `${r.request} line ${n}`)); continue; }
    for (const n of nums) out[!found ? 'noMerges' : found.get(n) ? 'matched' : 'unmatched'].push(`${r.request} line ${n} (developer ${r.developer || '?'})`);
  }
  return out;
}

export function report(c) {
  const total = c.matched.length + c.unmatched.length + c.noMerges.length;
  const list = (title, a) => (a.length ? [`${title}:`, ...a.map((x) => `- ${x}`)] : []);
  return [
    `suggestion lines in tester briefs: ${total}; name a merge: ${c.matched.length}; merges listed, none matched: ${c.unmatched.length}; no merge listed: ${c.noMerges.length}; brief unreadable (not counted): ${c.unreadable.length}`,
    ...list('merges listed, none matched', c.unmatched), ...list('no merge listed', c.noMerges), ...list('brief unreadable', c.unreadable),
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--since');
  const since = i > 0 ? process.argv[i + 1] : DEFAULT_SINCE, sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs)) { console.error(`landed-match-count: not a time: ${since}`); process.exit(2); }
  const stateDir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  const rows = readFileSync(join(stateDir, 'tester', 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  console.log(`since ${since}\n${report(count(rows, { sinceMs }))}`);
}
