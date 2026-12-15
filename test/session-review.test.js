import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionsOf, pick, digest, parseVerdicts, patterns, run, dayOf } from '../scripts/session-review.js';

const now = Date.parse('2026-12-15T06:00:00Z'), at = now - 3600e3, iso = new Date(at).toISOString();
let n = 0;
const row = (session, cost, o = {}) => ({ id: `r${n++}`, agent: 'claude', session, label: `L-${session}`, model: 'm', ts: at, usage: { input: 1000 }, cost: { total: cost }, ...o });

test('sessionsOf: sums a conversation, drops other days, errors, manager rows and repeated ids', () => {
  const dup = row('a', 5);
  const s = sessionsOf([dup, dup, row('a', 1, { subagent: true }), row('b', 9, { ts: now - 48 * 3600e3 }), row('c', 9, { agent: 'manager' }), row('d', 9, { error: 1 })], now - 24 * 3600e3, now, new Map([['L-a', 'done']]));
  assert.equal(s.length, 1);
  assert.deepEqual([s[0].cost, s[0].calls, s[0].subagentCostShare, s[0].ended], [6, 2, 0.17, 'done']);
});

test('pick: top 3 plus the dearest other one that is not done; cheap sessions never', () => {
  const s = [50, 40, 30, 20, 10, 1].map((cost, i) => ({ label: `s${i}`, cost, ended: i === 4 || i === 5 ? 'failed' : 'done' }));
  assert.deepEqual(pick(s).map((x) => x.label), ['s0', 's1', 's2', 's4']);
  assert.deepEqual(pick([s[5]]), []);
});

const say = (role, content, o = {}) => JSON.stringify({ type: role, timestamp: iso, message: { role, content }, ...o });
const bash = (id, command) => say('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command } }]);
const lines = () => [
  say('user', 'Fix the player page please', { timestamp: new Date(now - 72 * 3600e3).toISOString() }),
  ...[1, 2, 3, 4].map((i) => bash(`b${i}`, `python3 check.py --run ${i}`)), bash('c', 'git add a.js && git commit -m x'),
  say('user', [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: 'x'.repeat(9000) }]),
  JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: iso }),
  say('user', 'This session is being continued', { isCompactSummary: true }),
  say('assistant', [{ type: 'text', text: 'side' }], { isSidechain: true }), say('assistant', [{ type: 'text', text: 'All fixed.' }]), 'not json',
];

test('digest: goal, repeats, errors, compactions, commits and large outputs; not the compact summary or subagents', async () => {
  const d = await digest(lines(), now - 24 * 3600e3, now);
  assert.equal(d.goal, 'Fix the player page please');
  assert.deepEqual([d.lastText, d.compactions, d.toolErrors, d.commits, d.promptCount, d.largeOutputs.count], ['All fixed.', 1, 1, 1, 0, 1]);
  assert.equal(d.repeated[0].count, 4);
  assert.match(d.largeOutputs.top[0].call, /check\.py/);
});

test('parseVerdicts: matched by label; unknown words are contained; garbage is null', () => {
  const p = [{ label: 'a' }, { label: 'b' }];
  const v = parseVerdicts('Here:\n[{"session":"b","used":"maybe","cause":"constructor","evidence":"e","change":"c"}]', p);
  assert.equal(v[0], null);
  assert.deepEqual([v[1].used, v[1].cause], ['unknown', 'other']);
  assert.equal(parseVerdicts('no json', p), null);
});

test('patterns: 3 different sessions in 7 days; a session counts once; none and other never', () => {
  const h = (id, cause, days = 1) => ({ at: now - days * 24 * 3600e3, id, label: id, cost: 1, cause, change: 'x' });
  assert.deepEqual(patterns([h('a', 'rework'), h('a', 'rework', 2), h('b', 'rework'), h('c', 'rework', 8)], now), []);
  assert.deepEqual(patterns([h('a', 'none'), h('b', 'none'), h('c', 'none')], now), []);
  assert.deepEqual(patterns([h('a', 'rework'), h('b', 'rework'), h('c', 'rework')], now).map((p) => p.sessions), [['a', 'b', 'c']]);
});

test('run: one call, masked digests, history and page written; dry-run writes nothing; a failed call still reports', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-review-test-')), stateDir = join(dir, 'state'), claudeDir = join(dir, 'projects');
  try {
    mkdirSync(stateDir); mkdirSync(join(claudeDir, 'p'), { recursive: true });
    const key = `sk-ant-${'a1'.repeat(20)}`;
    writeFileSync(join(stateDir, 'usage-ledger.jsonl'), JSON.stringify(row('a', 5)) + '\n');
    writeFileSync(join(claudeDir, 'p', 'a.jsonl'), [...lines(), say('assistant', [{ type: 'text', text: `key ${key}` }])].join('\n'));
    writeFileSync(join(stateDir, 'stalls.jsonl'), JSON.stringify({ type: 'send', at: iso, ownerScreen: true, text: 'Now build the settings page from scratch' }));
    writeFileSync(join(claudeDir, 'p', 'b.jsonl'), [say('user', 'Old goal'), JSON.stringify({ type: 'assistant', timestamp: iso, message: { id: 'm1', usage: { input_tokens: 150000 }, content: [{ type: 'text', text: 'ok\nSTATUS: done' }] } }), say('user', 'Now build the settings page from scratch')].join('\n'));
    const gateAsk = async () => ({ text: '{"cases":[{"n":1,"action":"fresh","confidence":0.9,"reason":"new task"}]}' });
    const asked = [], ask = async (p) => { asked.push(p); return { ok: true, text: '[{"session":"L-a","used":"yes","cause":"none","evidence":"fine","change":""}]' }; };
    const history = join(stateDir, 'session-review.jsonl');
    await run({ stateDir, claudeDir, now, ask, gateAsk, dryRun: true });
    assert.equal(existsSync(history), false); assert.equal(existsSync(join(stateDir, 'pages')), false);
    const r = await run({ stateDir, claudeDir, now, ask, gateAsk });
    assert.equal(asked.length, 2); assert.ok(!asked[1].includes(key));
    assert.deepEqual(r.findings, []);
    assert.equal(JSON.parse(readFileSync(history, 'utf8')).cause, 'none');
    assert.equal(JSON.parse(readFileSync(join(stateDir, 'prompt-gate.jsonl'), 'utf8')).fresh, 1); assert.match(r.report, /\| fresh \| 150k \| Now build/);
    assert.match(readFileSync(join(stateDir, 'pages', 'session-review', 'site', 'index.html'), 'utf8'), /L-a/);
    const site = join(stateDir, 'pages', 'session-review', 'site'), next = now + 24 * 3600e3;
    const kept = JSON.parse(readFileSync(join(stateDir, 'session-review', `${dayOf(now)}.json`), 'utf8'));
    assert.deepEqual([kept.judged, kept.decisions[0].action, kept.report === r.report], [true, 'fresh', true]);
    await run({ stateDir, claudeDir, now, ask: async () => ({ ok: false, error: 'limit' }), gateAsk });
    assert.equal(JSON.parse(readFileSync(join(stateDir, 'session-review', `${dayOf(now)}.json`), 'utf8')).judged, true, 'a failed rerun keeps the judged day');
    await run({ stateDir, claudeDir, now: next, ask, gateAsk });
    const index = readFileSync(join(site, 'index.html'), 'utf8');
    for (const d of [now, next]) assert.ok(index.includes(`href="${dayOf(d)}.html"`), index.slice(-900));
    assert.match(readFileSync(join(site, `${dayOf(now)}.html`), 'utf8'), /L-a/);
    const bad = await run({ stateDir, claudeDir, now, ask: async () => ({ ok: false, error: 'limit' }), gateAsk, dryRun: true });
    assert.match(bad.report, /No judgement today.*limit/); assert.match(bad.report, /\$5/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
