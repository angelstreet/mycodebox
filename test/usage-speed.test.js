// Token speed (owner 2026-12-03): min / avg / max tokens per second of active time, per provider and per model.
// Synthetic fixture: invented names and numbers, no live state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { buildSpeed, buildPerDaySpeed, appendSpeedLog, speedLogRecord, SPEED_UNIT } from '../usage/speed.js';
import { buildSummary } from '../usage/ingest.js';
import { speedRows, speedByDay } from '../public/usage.js';
import { speedHtml } from '../public/usage-view.js';
import { tmp } from './helpers-tmp.js';

const NOW = Date.parse('2026-10-03T12:00:00Z');
const MIN = 60000;
const row = (trace, model, agent, ts, tokens) => ({ id: `${trace}:${ts}`, trace, label: trace, agent, model, project: 'p', ts,
  usage: { input: tokens, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 }, cost: { total: 0 } });

// session A: two rows in two slots (4000 tokens over 600 s = 6.67 tok/s)
// session B: one row (600 tokens over 300 s = 2 tok/s), the same slot as the minimax row
// session C: one row (1200 tokens over 300 s = 4 tok/s), minimax
// session D: two days ago (5000 tokens over 300 s = 16.67 tok/s): in the window, not in today
const RECS = [
  row('a', 'm1', 'claude', NOW - 3600 * 1000, 1000),
  row('a', 'm1', 'claude', NOW - 1800 * 1000, 3000),
  row('b', 'm1', 'claude', NOW - 1200 * 1000, 600),
  row('c', 'm2', 'minimax', NOW - 1200 * 1000, 1200),
  row('d', 'm1', 'claude', NOW - 2 * 86400000, 5000),
];

test('buildSpeed: min / avg / max per provider and per model, in tok/s of active time', () => {
  const s = buildSpeed(RECS, NOW, 14);
  assert.equal(s.unit, SPEED_UNIT);
  assert.equal(s.windowDays, 14);
  // claude: three pairs (6.67, 2 and 16.67 tok/s) -> avg 8.44, and the pooled speed 9600 tokens over 4 slots
  const c = s.byAgent.claude;
  assert.equal(c.tokens, 9600);
  assert.equal(c.activeMs, 4 * 300000);
  assert.equal(c.sessions, 3);
  assert.equal(c.avg, 8);            // the mean of the pairs
  assert.equal(c.min, 2);            // the quiet session
  assert.equal(c.max, 17);           // the burst
  assert.equal(c.median, 7);         // 6.67 (session A) is the middle of [2, 6.67, 16.67]
  assert.equal(c.throughput, 8);     // 9600 tokens over 1200 s
  assert.ok(c.min <= c.avg && c.avg <= c.max, 'avg always sits between min and max');
  // minimax: one session, one slot
  assert.equal(s.byAgent.minimax.avg, 4);
  assert.equal(s.byAgent.minimax.min, 4);
  assert.equal(s.byAgent.minimax.max, 4);
  // the model groups carry the provider
  assert.equal(s.byModel.m1.agent, 'claude');
  assert.equal(s.byModel.m1.avg, 8);
  assert.equal(s.byModel.m1.min, 2);
  assert.equal(s.byModel.m1.max, 17);
  assert.equal(s.byModel.m2.agent, 'minimax');
  assert.equal(s.byModel.m2.avg, 4);
});

test('buildSpeed: two sessions of one model in the same slot pool their tokens (throughput > max)', () => {
  // the same model, two sessions, one shared slot: 1000 + 9000 tokens over 300 s
  const shared = [row('x', 'm9', 'claude', NOW - 600 * 1000, 1000), row('y', 'm9', 'claude', NOW - 600 * 1000, 9000)];
  const s = buildSpeed(shared, NOW, 14);
  const g = s.byModel.m9;
  assert.equal(g.pairs, 2);
  assert.equal(g.activeMs, 300000, 'the slot is counted once');
  assert.equal(g.min, 3);            // 1000 tokens over 300 s
  assert.equal(g.max, 30);           // 9000 tokens over 300 s
  assert.equal(g.avg, 17);           // the mean of the two pairs
  assert.equal(g.throughput, 33);    // 10000 tokens over 300 s: pooled, so above max
  assert.ok(g.min <= g.avg && g.avg <= g.max, 'avg always sits between min and max');
});

test('buildSpeed: today holds the UTC day, the window holds the last N days', () => {
  const s = buildSpeed(RECS, NOW, 14);
  assert.equal(s.today.byAgent.claude.tokens, 4600);
  assert.equal(s.today.byAgent.claude.activeMs, 3 * 300000);
  assert.equal(s.today.byAgent.claude.avg, 4);      // the mean of [2, 6.67]
  assert.equal(s.today.byAgent.claude.max, 7);      // session A
  assert.equal(s.today.byAgent.claude.median, 4);   // (2 + 6.67) / 2
  assert.equal(s.today.byAgent.claude.throughput, 5);   // 4600 tokens over 900 s
  assert.equal(s.today.byAgent.claude.sessions, 2);
  assert.equal(s.today.byAgent.minimax.avg, 4);
});

test('buildSpeed: a row without tokens has no speed, and an old window is not counted', () => {
  const zero = row('z', 'm3', 'opencode', NOW - 600 * 1000, 0);
  const s = buildSpeed([...RECS, zero], NOW, 14);
  assert.equal(s.byAgent.opencode, undefined, 'no token, no speed: never a zero');
  const old = buildSpeed(RECS, NOW, 1);   // only the last day
  assert.equal(old.byAgent.claude.tokens, 4600);
  assert.equal(old.byAgent.claude.sessions, 2);
});

test('buildSpeed: no record, no group (an empty tailer writes an empty speed block)', () => {
  const s = buildSpeed([], NOW, 14);
  assert.deepEqual(s.byAgent, {});
  assert.deepEqual(s.byModel, {});
  assert.deepEqual(s.today.byAgent, {});
});

test('buildSpeed: the overall figure is every token over every active slot', () => {
  const s = buildSpeed(RECS, NOW, 14);
  assert.equal(s.overall.tokens, 10800);
  assert.equal(s.overall.activeMs, 4 * 300000);   // B and C share one slot: the time is not counted twice
  assert.equal(s.overall.sessions, 4);
  assert.equal(s.overall.avg, 7);                // the mean of [2, 4, 6.67, 16.67]
  assert.equal(s.overall.min, 2);
  assert.equal(s.overall.max, 17);
  assert.equal(s.overall.throughput, 9);         // 10800 tokens over 1200 s
  assert.equal(s.today.overall.tokens, 5800);     // today: A + B + C
  assert.equal(s.today.overall.sessions, 3);
  assert.equal(s.today.overall.avg, 4);           // the mean of [2, 4, 6.67]
});

test('buildSummary carries the speed block', () => {
  const s = buildSummary(RECS, NOW, 14);
  assert.equal(s.speed.unit, SPEED_UNIT);
  assert.equal(s.speed.byAgent.claude.avg, 8);
  assert.equal(s.speed.byModel.m1.avg, 8);
});

test('speedRows: the sheet rows for the window and for today', () => {
  const s = buildSummary(RECS, NOW, 14);
  const w = speedRows(s, '14d');
  assert.equal(w.unit, SPEED_UNIT);
  assert.deepEqual(w.providers.map((r) => r.name), ['claude', 'minimax']);   // fastest avg first
  assert.equal(w.providers[0].avg, 8);
  assert.equal(w.providers[0].sessions, 3);
  assert.equal(w.providers[0].min, 2);
  assert.equal(w.providers[0].max, 17);
  assert.equal(w.models.find((r) => r.name === 'm1').agent, 'claude');
  const t = speedRows(s, 'today');
  assert.equal(t.providers.find((r) => r.name === 'claude').avg, 4);   // the mean of today's pairs
  assert.equal(t.providers.find((r) => r.name === 'claude').throughput, 5);   // today's pooled speed
  assert.equal(speedRows({}, '14d'), null, 'an older summary has no speed block');
});

test('the speed log: one line per write, kept above its size cap', async () => {
  const dir = tmp('usage-speed-log-');
  const file = join(dir, 'usage-speed.jsonl');
  const speed = buildSpeed(RECS, NOW, 14);
  for (let i = 0; i < 5; i++) await appendSpeedLog(file, { ...speedLogRecord(speed, NOW + i), pad: 'x'.repeat(200) }, { maxBytes: 500, keepLines: 2 });
  const text = await readFile(file, 'utf8');
  const lines = text.split('\n').filter(Boolean);
  assert.ok(lines.length <= 2, `the log stays bounded, got ${lines.length} lines`);
  for (const l of lines) { const o = JSON.parse(l); assert.equal(o.unit, SPEED_UNIT); assert.equal(o.byAgent.claude.avg, 8); }
});

test('the usage page shows the speed table, and says so when the tailer is older', () => {
  const s = buildSummary(RECS, NOW, 14);
  const html = speedHtml(s, '14d', {});
  assert.match(html, /Token speed/);
  assert.match(html, /<b>m1<\/b>/, 'the models are listed');
  assert.match(html, /Anthropic/, 'the provider is named');
  assert.match(html, /tok\/s of active time/);
  const old = speedHtml({}, '14d', {});
  assert.match(old, /needs the updated ghosty-usage tailer/);
  assert.doesNotMatch(old, /<table/, 'no table without numbers');
});

// The per-day speed (owner 2026-12-03): the speed chart shows the average of each day, so the tailer
// stores the groups day by day.
test('buildPerDaySpeed: every day of the window gets its own groups', () => {
  const perDay = buildPerDaySpeed(RECS, NOW - 14 * 86400000);
  const today = '2026-10-03', older = '2026-10-01';
  assert.deepEqual(Object.keys(perDay).sort(), [older, today].sort());
  // 2026-10-03: session A (4000 tokens over 2 slots = 6.67 tok/s), session B (600 over 1 slot = 2),
  // session C (1200 over 1 slot = 4). The claude group holds two pairs: avg 4.33 -> 4, min 2, max 7.
  const d = perDay[today];
  assert.equal(d.byAgent.claude.avg, 4);
  assert.equal(d.byAgent.claude.min, 2);
  assert.equal(d.byAgent.claude.max, 7);
  assert.equal(d.byAgent.claude.tokens, 4600);
  assert.equal(d.byAgent.claude.sessions, 2);
  assert.equal(d.byAgent.minimax.avg, 4);
  // the model groups keep their provider
  assert.equal(d.byModel.m1.avg, 4);
  assert.equal(d.byModel.m2.avg, 4);
  assert.equal(d.byModel.m2.agent, 'minimax');
  // 2026-10-01: session D alone, 5000 tokens over one slot
  assert.equal(perDay[older].byAgent.claude.avg, 17);
  // a day outside the window is not counted
  assert.equal(buildPerDaySpeed(RECS, NOW - 86400000)[older], undefined);
});

test('buildSummary carries the per-day speed, and the page reads it', () => {
  const s = buildSummary(RECS, NOW, 14);
  assert.ok(s.speed.perDay['2026-10-03'], 'the day is in the summary');
  assert.equal(s.speed.perDay['2026-10-03'].byAgent.claude.avg, 4);
  const byDay = speedByDay(s);
  assert.equal(byDay['2026-10-03'].byAgent.claude.avg, 4);
  assert.equal(byDay['2026-10-03'].byModel.m1.avg, 4);
  // the day carries its own overall speed (the headline of the day panel): the mean of the day's
  // three pairs (6.67, 2 and 4 tok/s) -> 4
  assert.equal(byDay['2026-10-03'].overall.avg, 4);
  assert.equal(byDay['2026-10-03'].overall.tokens, 5800);
  assert.equal(byDay['2026-10-01'].overall.avg, 17);
  // an older summary has no per-day speed: the reader says so instead of throwing
  assert.equal(speedByDay({}), null);
  assert.equal(speedByDay({ speed: {} }), null);
});

test('the speed log record does not grow with the per-day block', () => {
  const speed = buildSpeed(RECS, NOW, 14);
  const rec = speedLogRecord(speed, NOW);
  assert.equal(rec.perDay, undefined, 'the per-day speed is not logged line by line');
  assert.ok(speed.perDay, 'the summary still holds it');
});

test('the speed log record carries the numbers and the time', () => {
  const speed = buildSpeed(RECS, NOW, 14);
  const rec = speedLogRecord(speed, NOW);
  assert.equal(rec.ts, NOW);
  assert.equal(rec.at, new Date(NOW).toISOString());
  assert.equal(rec.byAgent.claude.avg, 8);
  assert.equal(rec.today.byAgent.claude.avg, 4);
});
