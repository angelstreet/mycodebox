#!/usr/bin/env node
// Replays the last N hours of stops from stalls.jsonl through the OpenCode fallback decider (read-only: no manager, no live file written).
// usage: node scripts/replay-opencode-fallback.mjs [hours=24] [stalls.jsonl] [model]
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createFallbackDecider } from '../minimax-fallback.js';
import { jevRequestBody, FALLBACK_USAGE } from '../decisions.js';

const hours = Number(process.argv[2] || 24);
const file = process.argv[3] || join(process.env.GHOSTY_STATE_DIR || join(homedir(), '.local/state/ghosty'), 'stalls.jsonl');
const model = process.argv[4] || undefined;
const MIN = 0.85;   // manager.json aiMinConfidence default
const since = Date.now() - hours * 3600e3;
const stops = readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { const o = l ? JSON.parse(l) : null; return o?.type === 'stall' && Date.parse(o.at) >= since && o.excerpt ? [o] : []; } catch { return []; } })
  .filter((o) => o.source === 'ambiguous' || (o.source === 'rule' && (o.case === 'needs_manager' || o.case === 'owner_decision')));
const mk = () => createFallbackDecider({ provider: 'opencode', ...(model ? { model } : {}) });   // a fresh decider per stop: the 3-failures pause must not skew the replay
const rows = [];
for (const s of stops) {
  const r = await mk().choice(jevRequestBody({ excerpt: s.excerpt, suggestion: s.suggestion }, { usage: FALLBACK_USAGE }));
  const a = r.answers?.choice;
  rows.push({ source: s.source, ruleCase: s.case, parsed: !!a, error: r.error || null, validation: r.validation || null, case: a?.decision?.case || null, confidence: a?.confidence ?? null, ms: r.ms, tries: r.tries });
}
const n = rows.length, parsed = rows.filter((x) => x.parsed);
const decides = (x) => x.parsed && x.confidence >= MIN && (x.case === 'continue' || x.case === 'menu_recommended');   // answers the stop itself, no escalation
const by = (src) => { const g = rows.filter((x) => x.source === src); return { stops: g.length, parsed: g.filter((x) => x.parsed).length, wouldDecide: g.filter(decides).length, escalateAnyway: g.filter((x) => x.parsed && !decides(x)).length, noAnswer: g.filter((x) => !x.parsed).length }; };
console.log(JSON.stringify({ hours, model: model || 'default', stops: n, parsed: parsed.length, parsedPct: n ? Math.round(100 * parsed.length / n) : null, wouldDecide: rows.filter(decides).length, ambiguous: by('ambiguous'), ruleEscalated: { ...by('rule') }, errors: Object.entries(rows.filter((x) => !x.parsed).reduce((m, x) => { const k = String(x.validation || x.error).slice(0, 70); m[k] = (m[k] || 0) + 1; return m; }, {})), medianMs: parsed.length ? parsed.map((x) => x.ms).sort((a, b) => a - b)[Math.floor(parsed.length / 2)] : null }, null, 1));
