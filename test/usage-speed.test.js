// Output speed (owner 2026-12-03: "drop it i want speed"): output tokens per second of ONE API call, per provider and
// per model, from each record's gen_ms. Synthetic fixture: invented names and numbers, no live state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { buildSpeed, callOf, appendSpeedLog, speedLogRecord, SPEED_UNIT, MIN_OUTPUT } from '../usage/speed.js';
import { buildSummary, codexReader, minimaxEnds, minimaxSessionId, openCodeGenMs, managerTiming, marksToSave } from '../usage/ingest.js';
import { speedRows, speedByDay } from '../public/usage.js';
import { speedHtml, speedTimeHtml, speedProvider } from '../public/usage-view.js';
import { tmp } from './helpers-tmp.js';

const NOW = Date.parse('2026-10-03T12:00:00Z');
let seq = 0;
// one call: `out` output tokens written in `ms`; the huge cache read must never count
const call = (trace, model, agent, ts, out, ms) => ({ id: `${trace}:${seq++}`, trace, label: trace, agent, model, project: 'p', ts,
  usage: { input: 10, output: out, cache_read: 200000, cache_write_5m: 0, cache_write_1h: 0 }, cost: { total: 0 },
  ...(ms == null ? {} : { gen_start: ts - ms, gen_ms: ms }) });

// claude m1: 100, 50 and 200 tok/s today; 400 tok/s two days ago. minimax m2: 40 tok/s today.
const RECS = [
  call('a', 'm1', 'claude', NOW - 3600e3, 1000, 10000),
  call('a', 'm1', 'claude', NOW - 1800e3, 500, 10000),
  call('b', 'm1', 'claude', NOW - 1200e3, 2000, 10000),
  call('c', 'm2', 'minimax', NOW - 1200e3, 400, 10000),
  call('d', 'm1', 'claude', NOW - 2 * 86400e3, 4000, 10000),
];

test('buildSpeed: output tokens over the call time, never the context (cache / input)', () => {
  const s = buildSpeed(RECS, NOW, 14);
  assert.equal(s.unit, SPEED_UNIT);
  assert.equal(s.minOutput, MIN_OUTPUT);
  const c = s.byAgent.claude;
  assert.equal(c.calls, 4);
  assert.equal(c.sessions, 3);
  assert.equal(c.tokens, 7500, 'output tokens only');
  assert.equal(c.genMs, 40000);
  assert.equal(c.avg, 188);          // 7500 tokens over 40 s
  assert.equal(c.median, 150);       // the middle of [50, 100, 200, 400]
  assert.equal(c.slow, 65);          // 10th percentile
  assert.equal(c.fast, 340);         // 90th percentile
  assert.equal(s.byAgent.minimax.avg, 40);
  assert.equal(s.byModel.m1.agent, 'claude');
  assert.equal(s.byModel.m2.agent, 'minimax');
  const mixed = buildSpeed([...RECS, call('e', 'm1', 'minimax', NOW - 600e3, 900, 10000)], NOW, 14);
  assert.deepEqual(mixed.byModel.m1.agents, ['claude', 'minimax'], 'a model run under two agents names both, busiest first');
});

test('buildSpeed: today, the window, and the per-day history', () => {
  const s = buildSpeed(RECS, NOW, 14);
  assert.equal(s.today.byAgent.claude.calls, 3);
  assert.equal(s.today.byAgent.claude.median, 100);
  assert.equal(s.today.overall.calls, 4);
  assert.deepEqual(Object.keys(s.perDay), ['2026-10-01', '2026-10-03']);
  assert.equal(s.perDay['2026-10-01'].byAgent.claude.avg, 400);
  assert.equal(s.perDay['2026-10-03'].byModel.m2.avg, 40);
  assert.equal(buildSpeed(RECS, NOW, 1).byAgent.claude.calls, 3, 'an old call is outside a 1-day window');
});

test('callOf: a call with no time, a tiny output or an implausible time is not measured', () => {
  assert.equal(callOf(call('x', 'm', 'codex', NOW, 1000, null)), null, 'no gen_ms');
  assert.equal(callOf(call('x', 'm', 'codex', NOW, MIN_OUTPUT - 1, 1000)), null, 'all time-to-first-token');
  assert.equal(callOf(call('x', 'm', 'codex', NOW, 1000, 0)), null);
  assert.equal(callOf(call('x', 'm', 'codex', NOW, 1000, 16 * 60000)), null, 'a lost start mark');
  assert.equal(callOf(call('x', 'm', 'codex', NOW, 1000, 4000)).speed, 250);
  const s = buildSpeed([], NOW, 14);
  assert.equal(s.overall, null);
  assert.deepEqual(s.byAgent, {});
});

test('codexReader: the call starts at the last tool output and ends at its usage record', () => {
  const feed = codexReader();
  const T = (s) => `2026-10-03T12:00:${s}Z`;
  feed({ type: 'session_meta', payload: { id: 's1', cwd: '/w' } });
  feed({ type: 'turn_context', payload: { model: 'gpt-x' } });
  feed({ type: 'response_item', timestamp: T('00.000'), payload: { type: 'message', role: 'user' } });
  const r1 = feed({ type: 'token_usage_record', timestamp: T('05.000'), payload: { response_id: 'r1', usage: { input_tokens: 9, output_tokens: 500 } } });
  assert.equal(r1.gen_start, Date.parse(T('00.000')));
  feed({ type: 'response_item', timestamp: T('07.000'), payload: { type: 'custom_tool_call_output' } });
  const r2 = feed({ type: 'token_usage_record', timestamp: T('09.000'), payload: { response_id: 'r2', usage: { input_tokens: 9, output_tokens: 100 } } });
  assert.equal(r2.gen_start, Date.parse(T('07.000')));
  const r3 = feed({ type: 'token_usage_record', timestamp: T('10.000'), payload: { response_id: 'r3', usage: { input_tokens: 9, output_tokens: 100 } } });
  assert.equal(r3.gen_start, undefined, 'no new input: no measured start');
});

test('minimaxEnds: a call ends where its first tool starts, else at the next event; a turn end or a waiting tool has none', () => {
  const m = (o) => JSON.stringify({ message: o });
  const text = [
    m({ role: 'user', timestamp: '1000' }),
    m({ role: 'assistant', timestamp: '1100', usage: { output: 300 } }),
    m({ role: 'toolResult', toolName: 'bash', timestamp: '9000', details: { timing: { commandTimerStartedAt: 4100 } } }),
    m({ role: 'assistant', timestamp: '9100', usage: { output: 200 } }),
    m({ role: 'toolResult', toolName: 'edit', timestamp: '11100' }),
    m({ role: 'assistant', timestamp: '11200', usage: { output: 200 } }),
    m({ role: 'toolResult', toolName: 'task', timestamp: '15000' }),
    m({ role: 'assistant', timestamp: '15100', usage: { output: 90 } }),
    m({ role: 'toolResult', toolName: 'task_output', timestamp: '60000' }),
    m({ role: 'assistant', timestamp: '60100', usage: { output: 90 } }),
    m({ role: 'toolResult', toolName: 'bash', timestamp: '61000', details: { status: 'started', timing: {} } }),
    m({ role: 'assistant', timestamp: '61100', usage: { output: 90 } }),
    m({ role: 'user', timestamp: '70000' }),
    m({ role: 'assistant', timestamp: '70100', usage: { output: 90 } }),
  ].join('\n');
  assert.deepEqual(minimaxEnds(text), [[1100, 4100], [9100, 11100], [11200, 15000], [60100, 61000]],
    'a tool with no timer ends the call at its result; task_output (waits), the turn end and a call with no next event have none');
  assert.equal(minimaxSessionId(Buffer.from('mvs_abc123').toString('base64url')), 'mvs_abc123');
});

test('openCodeGenMs: the step ends at its last tool start, else at its completion', () => {
  assert.equal(openCodeGenMs({ time_created: 1000, completed: 9000, tool_start: 4000 }), 3000);
  assert.equal(openCodeGenMs({ time_created: 1000, completed: 9000, tool_start: null }), 8000);
  assert.equal(openCodeGenMs({ time_created: 1000, completed: null, tool_start: null }), null, 'still streaming');
});

test('buildSummary carries the speed block; speedRows reads it, an old shape reads as none', () => {
  const s = buildSummary(RECS, NOW, 14);
  const w = speedRows(s, '14d');
  assert.equal(w.unit, SPEED_UNIT);
  assert.deepEqual(w.providers.map((r) => r.name), ['claude', 'minimax']);   // fastest median first
  assert.equal(w.providers[0].median, 150);
  assert.equal(w.providers[0].calls, 4);
  assert.equal(w.overall.calls, 5);
  assert.equal(speedRows(s, 'today').providers[0].median, 100);
  assert.equal(speedRows({}, '14d'), null, 'no speed block');
  assert.equal(speedRows({ speed: { unit: 'tok/s', byAgent: { claude: { avg: 2800, min: 8, max: 24000 } } } }, '14d'), null, 'the dropped all-token figure is not shown');
});

test('the usage page shows the output speed table, and says so when the tailer is older', () => {
  const html = speedHtml(buildSummary(RECS, NOW, 14), '14d', {});
  assert.match(html, /Output speed/);
  assert.match(html, /<b>m1<\/b>/, 'the models are listed');
  assert.match(html, /Agents/, 'grouped by agent, not by model maker');
  assert.match(html, /via claude/, 'a model row names the agent that ran it');
  assert.match(html, /per API call/);
  assert.match(speedHtml({}, '14d', {}), /needs the updated ghosty-usage tailer/);
});

test('speedByDay: the per-day speed of the page, per provider and per model', () => {
  const s = buildSummary(RECS, NOW, 14);
  const byDay = speedByDay(s);
  // 2026-10-03: claude wrote 3500 tokens in 30 s (117 tok/s), minimax 400 in 10 s (40 tok/s)
  assert.equal(byDay['2026-10-03'].byAgent.claude.avg, 117, 'the pooled speed of the day');
  assert.equal(byDay['2026-10-03'].byModel.m1.avg, 117);
  assert.equal(byDay['2026-10-03'].byAgent.minimax.avg, 40);
  assert.equal(byDay['2026-10-03'].overall.avg, 98, 'every call of the day together');
  assert.equal(byDay['2026-10-01'].byAgent.claude.avg, 400, 'the other day has its own average');
  assert.equal(byDay['2026-10-03'].byAgent.claude.calls, 3);
  // an older summary (the speed of every token over active time) has no per-day block
  assert.equal(speedByDay({}), null);
  assert.equal(speedByDay({ speed: { unit: 'tok/s', byAgent: {} } }), null);
});

test('the speed log: one line per write, kept above its size cap', async () => {
  const dir = tmp('usage-speed-log-');
  const file = join(dir, 'usage-speed.jsonl');
  const speed = buildSpeed(RECS, NOW, 14);
  for (let i = 0; i < 5; i++) await appendSpeedLog(file, { ...speedLogRecord(speed, NOW + i), pad: 'x'.repeat(200) }, { maxBytes: 500, keepLines: 2 });
  const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
  assert.ok(lines.length <= 2, `the log stays bounded, got ${lines.length} lines`);
  for (const l of lines) { const o = JSON.parse(l); assert.equal(o.unit, SPEED_UNIT); assert.equal(o.byAgent.claude.median, 150); }
  const rec = speedLogRecord(speed, NOW);
  assert.equal(rec.at, new Date(NOW).toISOString());
  assert.equal(rec.overall.calls, 5);
});

test('speedProvider: the five providers of the speed chart, read from the model name', () => {
  const cases = { 'claude-opus-5-5': 'claude', 'anthropic/claude-sonnet-5-5': 'claude', 'MiniMax-M3': 'minimax', 'minimax/MiniMax-M3': 'minimax',
    'minimax-m3': 'minimax', 'gpt-6.1-sol': 'codex', 'opencode/nemotron-3.5-lightning-free': 'opencode', 'opencode-go/minimax-m3': 'opencode',
    'openrouter/nvidia/nemotron-3.5-super-vl:free': 'openrouter', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': 'openrouter',
    'qwen/qwen3-vl-8b-instruct': 'openrouter', unknown: null };
  for (const [m, p] of Object.entries(cases)) assert.equal(speedProvider(m), p, m);
});

test('speed chart, provider view: the five providers always show, each with its models, never "Other"', () => {
  const day = new Date().toISOString().slice(0, 10);
  const e = (calls, tokens, genMs) => ({ calls, tokens, genMs, avg: Math.round(tokens / (genMs / 1000)) });
  const u = { speed: { unit: 'tok/s', minOutput: 50, byAgent: {}, byModel: {}, perDay: { [day]: { overall: e(4, 4000, 40000),
    byAgent: { claude: e(3, 3000, 30000), opencode: e(1, 1000, 10000) },
    byModel: { 'claude-opus-5-5': e(1, 1000, 10000), 'MiniMax-M3': e(1, 1000, 5000), 'opencode/nemotron-3.5-lightning-free': e(1, 1000, 20000), unknown: e(1, 1000, 5000) } } } } };
  const html = speedTimeHtml(u, 'today', { range: 14, dimSpeed: 'provider' });
  for (const l of ['Claude', 'Codex', 'MiniMax', 'OpenCode', 'OpenRouter']) assert.match(html, new RegExp(`<span>${l}</span>`), l);
  assert.doesNotMatch(html, /Other/);
  assert.match(html, />opus-5-5 <b>100<\/b>/, 'Claude lists its model (short name) with its speed');
  assert.match(html, />nemotron-3\.5-lightning-free <b>50<\/b>/, 'OpenCode lists nemotron without its path');
  assert.match(html, /title="claude-opus-5-5 · 1 call"/, 'the full model name stays in the tooltip');
  assert.doesNotMatch(html, /output tokens<\/span>/, 'the row holds no long words (owner 2026-12-04)');
  assert.equal((html.match(/no call/g) || []).length, 2, 'Codex and OpenRouter show with no call');
});

test('managerTiming / marksToSave: the call time of a manager row; only recent Claude marks are kept', () => {
  assert.deepEqual(managerTiming({ ts: 10000, ms: 4000 }), { ts: 10000, ms: 4000, gen_start: 6000, gen_ms: 4000 });
  assert.deepEqual(managerTiming({ ts: 10000, ms: null }), { ts: 10000, ms: null });
  const now = 20 * 60 * 1000;
  assert.deepEqual(marksToSave(new Map([['a', { ts: now - 1000, api: true }], ['b', { ts: 0, api: false }]]), now), { a: { ts: now - 1000, api: true } });
});
