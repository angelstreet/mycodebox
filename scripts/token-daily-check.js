#!/usr/bin/env node
// Daily check (scripts/daily-checks.js protocol): where did the last 24 h of tokens go, per agent (claude, minimax, codex...),
// per session, per hour. Reads the usage ledger (ghosty-usage.service writes it). Prints one JSON {summary, report, findings}.
// Findings: a MiniMax session above SESSION_SHARE of the MiniMax day, the standby mm-manager using any MiniMax tokens at all
// (owner 2026-12-02: it must stay paused), or the MiniMax 5 h window at or above 90 %. Prices are NOT shown (budget = tokens).
import { createReadStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';

const STATE = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local/state/ghosty');
export const SESSION_SHARE = 0.4;
export const MIN_DAY_TOKENS = 20e6; // below this a share finding is noise
const total = (u) => (u.input || 0) + (u.output || 0) + (u.cache_read || 0) + (u.cache_write_5m || 0) + (u.cache_write_1h || 0);
const M = (n) => `${(n / 1e6).toFixed(1)}M`;

export function summarize(rows, rl = null, now = Date.now(), hours = 24) {
  const from = now - hours * 3600e3;
  const ag = {}; const mm = {}; const byHour = {};
  for (const r of rows) {
    if (!(r.ts >= from && r.ts <= now)) continue;
    const a = r.agent || 'unknown'; const t = total(r.usage || {});
    (ag[a] ||= { calls: 0, tokens: 0, output: 0 });
    ag[a].calls++; ag[a].tokens += t; ag[a].output += r.usage?.output || 0;
    if (a === 'minimax') {
      const k = r.cwd ? basename(r.cwd) : (r.session || '?').slice(0, 8);
      (mm[k] ||= { calls: 0, tokens: 0, output: 0 });
      mm[k].calls++; mm[k].tokens += t; mm[k].output += r.usage?.output || 0;
      const h = new Date(r.ts).toISOString().slice(0, 13); byHour[h] = (byHour[h] || 0) + t;
    }
  }
  const mmTotal = ag.minimax?.tokens || 0;
  const top = Object.entries(mm).sort((a, b) => b[1].tokens - a[1].tokens);
  const lines = [`Tokens in the last ${hours} h (input + output + cache), per agent:`,
    ...Object.entries(ag).sort((a, b) => b[1].tokens - a[1].tokens).map(([a, v]) => `- ${a}: ${M(v.tokens)} in ${v.calls} calls (${M(v.output)} output)`)];
  if (top.length) {
    lines.push('', 'MiniMax by session (top 10):', ...top.slice(0, 10).map(([k, v]) => `- ${k}: ${M(v.tokens)} (${Math.round(100 * v.tokens / mmTotal)}%), ${v.calls} calls`));
    const hot = Object.entries(byHour).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h, t]) => `${h}Z ${M(t)}`);
    lines.push('', `MiniMax busiest hours: ${hot.join(', ')}`);
  }
  const findings = [];
  if (mmTotal >= MIN_DAY_TOKENS && top[0] && top[0][1].tokens / mmTotal >= SESSION_SHARE)
    findings.push({ key: 'minimax-hog', title: `MiniMax: ${top[0][0]} used ${Math.round(100 * top[0][1].tokens / mmTotal)}% of the day`, body: `${top[0][0]} used ${M(top[0][1].tokens)} of ${M(mmTotal)} MiniMax tokens in ${hours} h. Check whether it loops or re-reads big context.`.slice(0, 300), priority: 'normal' });
  const sb = (mm['mm-manager']?.tokens || 0);
  if (sb > 0) findings.push({ key: 'mm-manager-active', title: 'mm-manager used MiniMax tokens', body: `mm-manager (paused by owner 2026-12-02) used ${M(sb)} in ${hours} h. Something woke it: check mm-manager-wake, the watchdog timer, orchestrator-failover.`.slice(0, 300), priority: 'high' });
  const used = rl?.rate_limits?.five_hour?.used_percentage;
  if (used >= 90) lines.push('', `MiniMax 5 h window: ${used}% used`), findings.push({ key: 'minimax-5h', title: `MiniMax 5 h window at ${used}%`, body: 'MiniMax sessions will stall until the window resets.', priority: 'normal' });
  return { summary: `${Object.entries(ag).map(([a, v]) => `${a} ${M(v.tokens)}`).join(', ') || 'no usage'} (${hours} h)`, report: lines.join('\n'), findings };
}

async function readRows(file, since) {
  const rows = [];
  const rl = createInterface({ input: createReadStream(file) });
  for await (const l of rl) { try { const r = JSON.parse(l); if (r.ts >= since) rows.push(r); } catch { /* partial line */ } }
  return rows;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = await readRows(join(STATE, 'usage-ledger.jsonl'), Date.now() - 24 * 3600e3);
  let rl = null; try { rl = JSON.parse(readFileSync(join(STATE, 'minimax-rate-limits.json'), 'utf8')); } catch { /* no reading */ }
  console.log(JSON.stringify(summarize(rows, rl)));
}
