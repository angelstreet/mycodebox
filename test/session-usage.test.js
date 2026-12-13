// The usage line under the dock input: context window, whole-conversation tokens with subagents, cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, appendFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createSessionUsage, codexUsageOf } from '../session-usage.js';
import { dockUsageHtml } from '../public/usage.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const SID = '00000000-1111-2222-3333-444444444444';
const line = (id, input, output, read, write, extra = {}) => JSON.stringify({ sessionId: SID, timestamp: '2026-11-28T10:00:00Z', ...extra,
  message: { id, model: 'claude-x', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write } } }) + '\n';

test('claude: totals include subagent files, a repeated message counts once, the context is the last main call', async () => {
  const dir = makeTmp('ghosty-sessusage-');
  try {
    const proj = join(dir, 'projects', 'p');
    mkdirSync(join(proj, SID, 'subagents'), { recursive: true });
    const main = join(proj, `${SID}.jsonl`);
    // m1 is written twice while its output grows
    writeFileSync(main, line('m1', 10, 1, 0, 90) + line('m1', 10, 5, 0, 90) + 'not json "usage"\n');
    writeFileSync(join(proj, SID, 'subagents', 'a.jsonl'), line('s1', 2, 3, 200, 0) + line('m1', 10, 5, 0, 90));
    const su = createSessionUsage({ stateDir: dir, roots: [join(dir, 'projects')] });
    let u = await su.claude(SID);
    assert.equal(u.total.tokens, 105 + 205);
    assert.equal(u.subagents.tokens, 205);
    assert.deepEqual(u.context, { used: 100, window: null, pct: null });
    assert.equal(u.cachePct, Math.floor((200 / 302) * 100));
    // appended lines are read from where the last read stopped; a half-written line waits
    mkdirSync(join(dir, 'context-window'));
    writeFileSync(join(dir, 'context-window', `${SID}.json`), '{"window":1000}\n');
    const next = line('m2', 5, 5, 400, 95);
    appendFileSync(main, next + next.replace('m2', 'm3').slice(0, 40));
    u = await su.claude(SID);
    assert.equal(u.total.tokens, 105 + 205 + 505);
    assert.deepEqual(u.context, { used: 500, window: 1000, pct: 50 });
    writeFileSync(join(dir, 'context-window', `${SID}.json`), '{"window":300}\n');
    assert.equal((await su.claude(SID)).context.window, null, 'a window smaller than its content is stale');
    assert.equal(await su.claude('ffffffff-0000-0000-0000-000000000000'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('codex: the newest token_count record gives totals and window', () => {
  const rec = (total, last) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: total, cached_input_tokens: total - 100, output_tokens: 50 }, last_token_usage: { total_tokens: last }, model_context_window: 1000 } } });
  const u = codexUsageOf(`cut off line "token_count"\n${rec(500, 100)}\n${rec(1100, 250)}\n`);
  assert.deepEqual(u.context, { used: 250, window: 1000, pct: 25 });
  assert.equal(u.total.tokens, 1150);
  assert.equal(u.total.cacheRead, 1000);
  assert.equal(u.subagents, null);
  assert.equal(codexUsageOf('nothing'), null);
});

test('the status line keeps the context window size per conversation', () => {
  const dir = makeTmp('ghosty-sessusage-sl-');
  try {
    const run = (input) => spawnSync('bash', ['scripts/claude-statusline-ratelimits.sh'], { input: JSON.stringify(input), env: { ...process.env, GHOSTY_STATE_DIR: dir }, encoding: 'utf8' });
    assert.match(run({ session_id: SID, context_window: { context_window_size: 1000000 }, model: { display_name: 'X' } }).stdout, /X/);
    assert.equal(spawnSync('cat', [join(dir, 'context-window', `${SID}.json`)], { encoding: 'utf8' }).stdout.trim(), '{"window":1000000}');
    assert.equal(run({ session_id: '../../x', context_window: { context_window_size: 5 } }).status, 0);
    assert.equal(spawnSync('ls', [join(dir, 'context-window')], { encoding: 'utf8' }).stdout.trim(), `${SID}.json`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the status line starts jq once, and one field of an unexpected shape or an empty name does not disturb the others', () => {
  const dir = makeTmp('ghosty-sessusage-jq-');
  try {
    const bin = join(dir, 'bin'); mkdirSync(bin);
    const jq = spawnSync('sh', ['-c', 'command -v jq'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(bin, 'jq'), `#!/bin/sh\necho x >> '${dir}/jq-calls'\nexec '${jq}' "$@"\n`, { mode: 0o755 });
    const run = (input) => spawnSync('bash', ['scripts/claude-statusline-ratelimits.sh'], { input, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GHOSTY_STATE_DIR: dir, GHOSTY_CLAUDE_ACCOUNT: 'default' }, encoding: 'utf8' });
    const limits = { five_hour: { used_percentage: 'a' } };
    const odd = run(JSON.stringify({ session_id: SID, context_window: { context_window_size: 7 }, rate_limits: limits }));
    assert.equal(odd.stdout, 'claude\n');
    assert.equal(readFileSync(join(dir, 'jq-calls'), 'utf8'), 'x\n');
    const saved = JSON.parse(readFileSync(join(dir, 'claude-rate-limits.json'), 'utf8'));
    assert.deepEqual(saved.rate_limits, limits);
    assert.ok(Math.abs(saved.at - Date.now()) < 60_000);
    assert.equal(readFileSync(join(dir, 'context-window', `${SID}.json`), 'utf8'), '{"window":7}\n');
    assert.equal(run(JSON.stringify({ model: { display_name: '' }, rate_limits: {} })).stdout, '\n');   // never the saved record
    assert.equal(run('not json').stdout, 'claude\n');
    assert.equal(run('').stdout, '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the dock line shows context, session with subagents, in/out and cache', () => {
  const html = dockUsageHtml({ context: { used: 174000, window: 200000, pct: 87 }, total: { tokens: 47600000, input: 1e5, output: 2e5, cacheRead: 46100000, cacheWrite: 1200000 }, subagents: { tokens: 12100000 }, cachePct: 97 });
  const text = html.replace(/ title="[^"]*"/, '').replace(/<[^>]+>/g, '');
  assert.match(text, /ctx 174\/200k · 87%/);
  assert.match(text, /session 47\.6M · subagents 12\.1M/);
  assert.match(text, /in\/out 100k\/200k/);
  assert.match(text, /97% cached/);
  assert.ok(!/<b>cache<\/b>/.test(html));   // never a bare "cache" label whose value can be clipped away
  assert.match(html, /dug-ctx critical/);
  assert.match(html, /dug high/);
  assert.equal(dockUsageHtml(null), '');
});

test('dock session colors share the sidebar thresholds and context uses capacity', () => {
  for (const [tokens, level] of [[9999999, 'normal'], [10000000, 'high'], [50000000, 'critical']]) {
    const html = dockUsageHtml({total:{tokens,input:tokens-1,output:1,cacheRead:0,cacheWrite:0},context:{used:60000,window:475000,pct:13}});
    const text = html.replace(/<[^>]+>/g, '');
    assert.ok(html.includes(`dug ${level}"><b>session`));
    assert.ok(text.includes('ctx 60/475k · 13%'));
    assert.match(text, /in\/out [0-9.]+[kMB]?\/1/);
    assert.ok(!html.includes('title="'));
    assert.ok(!html.includes('read</span>'));
  }
});
