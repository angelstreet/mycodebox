// session-limits.js + scripts/session-limit-hook.sh: 80M tokens and 10 subagents per session, more only with the owner's approval (owner 2026-12-15).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSessionLimits, isApproveMore, limitAsk, limitsConfig } from '../session-limits.js';
import { checkAsk, fileAsk, readOpenAsks, recordOwnerAnswer } from '../owner-asks.js';
import { ownerKeeps } from '../owner-stop-triage.js';
import { guardCommand } from '../scripts/session-guard-hook.js';
import { withGuards, LIMIT_MARK } from '../scripts/install-guard-hooks.js';
import { tmp } from './helpers-tmp.js';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'session-limit-hook.sh');
const T = 1_800_000_000_000;

function world(t, { state = 'working' } = {}) {
  const dir = tmp(t, 'session-limits-'), ledger = join(dir, 'usage-ledger.jsonl'), asks = join(dir, 'manager-owner-asks.jsonl');
  const w = { dir, ledger, asks, state, escapes: [], cfg: limitsConfig() };
  w.make = () => createSessionLimits({
    stateDir: dir, ledgerFile: ledger, cfg: () => w.cfg, now: () => T, file: (a) => fileAsk(asks, a),
    openIds: async () => new Set((await readOpenAsks(asks)).map((a) => a.id)),
    statusOf: () => ({ state: w.state }), interrupt: async (n) => { w.escapes.push(n); },
  });
  w.limits = w.make();
  w.spend = (session, millions, { agent = 'claude', label = session, ...r } = {}) => appendFileSync(ledger,
    JSON.stringify({ agent, session, label, ts: T - 1000, usage: { input: 1e6, cache_read: (millions - 1) * 1e6 }, ...r }) + '\n');
  const env = { ...process.env, GHOSTY_STATE_DIR: dir, GHOSTY_GUARD_OVERRIDE: '' };
  w.input = (session, tool = 'Bash', extra = {}) => JSON.stringify({ session_id: session, transcript_path: join(dir, `${session}.jsonl`), hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command: 'ls' }, ...extra });
  w.env = env;
  w.hook = (...a) => {
    const r = spawnSync('sh', [HOOK], { input: w.input(...a), env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  w.open = () => readOpenAsks(asks);
  return w;
}

test('config: 80M and 10 by default, adjustable, off', () => {
  assert.deepEqual(limitsConfig(), { tokens: 80e6, subagents: 10 });
  assert.deepEqual(limitsConfig({ tokens: 5, subagents: 2 }), { tokens: 5, subagents: 2 });
  assert.equal(limitsConfig('off'), null);
});

test('a Claude session over 80M is refused every tool, the owner is asked once, and "Allow" gives 80M more', async (t) => {
  const w = world(t);
  w.spend('s1', 50); w.spend('s2', 10);
  await w.limits.tick();
  assert.equal(w.hook('s1'), null, 'under the limit');
  w.spend('s1', 31, { subagent: true });
  await w.limits.tick(); await w.limits.tick();
  const r = w.hook('s1', 'Read');
  assert.equal(r.permissionDecision, 'deny');
  assert.match(r.permissionDecisionReason, /81M tokens and its limit is 80M/);
  assert.equal(w.hook('s2'), null, 'another session goes on');
  const open = await w.open();
  assert.equal(open.length, 1);
  assert.equal(open[0].session, 's1');
  assert.deepEqual(w.escapes, [], 'the hook stops Claude, not Escape');

  const text = `Owner answer to ${open[0].id} — option 1: Allow`;
  assert.equal(await recordOwnerAnswer(w.asks, { session: 's1', ownerScreen: false, text }), null, 'an agent posting as the owner closes nothing');
  const id = await recordOwnerAnswer(w.asks, { session: 's1', ownerScreen: true, text });
  assert.equal(w.limits.answered(id, '1'), true);
  assert.equal(w.hook('s1'), null, 'at once, before the next tick');
  w.limits = w.make();   // a restart keeps the approval and the totals
  w.spend('s1', 79); await w.limits.tick();
  assert.equal(w.hook('s1'), null, '160M of 161M');
  w.spend('s1', 2); await w.limits.tick();
  assert.match(w.hook('s1').permissionDecisionReason, /limit is 161M/);
  assert.equal((await w.open()).length, 1, 'asked again at the next limit');
});

test('"Stop" keeps the limit and is not asked again; `approve more` from the owner lifts it', async (t) => {
  const w = world(t);
  w.spend('s1', 90); await w.limits.tick();
  const [a] = await w.open();
  const id = await recordOwnerAnswer(w.asks, { session: 's1', ownerScreen: true, text: `Owner answer to ${a.id} — option 2: Stop` });
  w.limits.answered(id, '2');
  assert.ok(w.hook('s1'));
  await w.limits.tick();
  assert.equal((await w.open()).length, 0);
  assert.ok(isApproveMore('Approve more') && isApproveMore('Owner answer to Q12: approve more') && !isApproveMore('do not approve more'));
  assert.deepEqual(w.limits.approveMore('s1').kinds, ['tokens']);
  assert.equal(w.hook('s1'), null);
  assert.deepEqual(w.limits.approveMore('s1').kinds, [], 'nothing to raise: no stock of approvals');
});

test('a finished session over the limit is not asked about until it tries to go on; a question closed unanswered approves nothing', async (t) => {
  const w = world(t, { state: 'done' });
  w.spend('s1', 90); await w.limits.tick();
  assert.equal((await w.open()).length, 0);
  assert.ok(w.hook('s1')); await w.limits.tick();
  const [a] = await w.open();
  assert.ok(a);
  appendFileSync(w.asks, JSON.stringify({ id: a.id, state: 'resolved' }) + '\n');
  await w.limits.tick();
  assert.ok(w.hook('s1'), 'still refused'); await w.limits.tick();
  assert.equal((await w.open()).length, 1, 'asked again');
});

test('another agent is interrupted while it keeps spending; an older conversation of the same name is not', async (t) => {
  const w = world(t);
  w.spend('old', 90, { agent: 'minimax', label: 'mm', ts: T - 5000 }); w.spend('new', 5, { agent: 'minimax', label: 'mm' });
  await w.limits.tick();
  assert.deepEqual(w.escapes, []);
  w.spend('new', 80, { agent: 'minimax', label: 'mm' }); await w.limits.tick();
  assert.deepEqual(w.escapes, ['mm']);
  assert.equal((await w.open()).length, 1);
});

test('the 11th subagent is refused, also when all start in one message; other tools run; the owner adds 10', async (t) => {
  const w = world(t);
  w.spend('s1', 1); await w.limits.tick();
  const start = (i) => new Promise((res) => {
    const p = spawn('sh', [HOOK], { env: w.env }); let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.on('close', () => res(out)); p.stdin.end(w.input('s1', 'Agent', { tool_use_id: `c${i}` }));
  });
  const out = await Promise.all(Array.from({ length: 13 }, (_, i) => start(i)));
  assert.equal(out.filter((o) => !o).length, 10);
  assert.match(out.find(Boolean), /limit is 10/);
  assert.equal(w.hook('s1', 'Bash'), null);
  assert.equal(w.hook('s2', 'Agent', { tool_use_id: 'x' }), null, 'another session has its own count');
  await w.limits.tick();
  const [a] = await w.open();
  assert.match(a.question, /10 more helper agents/);
  w.limits.answered(a.id, '1');
  for (let i = 0; i < 10; i++) assert.equal(w.hook('s1', 'Agent', { tool_use_id: `d${i}` }), null, `refused ones do not count (${i})`);
  assert.match(w.hook('s1', 'Agent', { tool_use_id: 'last' }).permissionDecisionReason, /limit is 20/);
});

test('subagents started before the limit existed count', (t) => {
  const w = world(t), sub = join(w.dir, 's1', 'subagents');
  mkdirSync(sub, { recursive: true });
  for (let i = 0; i < 9; i++) writeFileSync(join(sub, `agent-a${i}.jsonl`), '');
  writeFileSync(join(sub, 'agent-acompact-1.jsonl'), '');
  assert.equal(w.hook('s1', 'Agent', { tool_use_id: 'a' }), null);
  assert.ok(w.hook('s1', 'Agent', { tool_use_id: 'b' }));
});

test('off lifts everything; no state folder lets the call run', async (t) => {
  const w = world(t);
  w.spend('s1', 90); await w.limits.tick();
  assert.ok(w.hook('s1'));
  w.cfg = null; await w.limits.tick();
  assert.equal(w.hook('s1'), null);
  assert.equal(JSON.parse(readFileSync(join(w.dir, 'session-limits', 'caps.json'), 'utf8')).off, true);
  w.env.GHOSTY_STATE_DIR = join(w.dir, 'none');
  assert.equal(w.hook('s1', 'Agent'), null);
  assert.equal(existsSync(join(w.dir, 'none')), false);
});

test('the question passes the owner gate, and the stop stays the owner\'s', () => {
  for (const kind of ['tokens', 'subagents']) for (const named of [true, false]) {
    const r = checkAsk(limitAsk(kind, { name: 'my-session', used: 81e6, cap: 10, add: kind === 'tokens' ? 80e6 : 10 }, named));
    assert.equal(r.ok, true, r.why);
  }
  assert.ok(ownerKeeps('owner approval to spend more, this session reached its limit of 80M tokens'));
});

test('an agent cannot edit the limit files; the hook is installed once, on every tool', (t) => {
  for (const c of ['rm ~/.local/state/ghosty/session-limits/over/s1', 'echo {} > ~/.local/state/ghosty/session-limits/caps.json']) assert.equal(guardCommand(c)?.rule, 'session-limits', c);
  assert.equal(guardCommand('cat ~/.local/state/ghosty/session-limits/state.json 2>/dev/null'), null);
  const w = world(t);
  assert.ok(w.hook('s1', 'Write', { tool_input: { file_path: '/home/u/.local/state/ghosty/session-limits/caps.json', content: '' } }));
  const a = withGuards({}, '/srv/c');
  const mine = a.settings.hooks.PreToolUse.filter((e) => e.hooks.some((h) => h.command.includes(LIMIT_MARK)));
  assert.deepEqual(mine.map((e) => e.matcher), ['*']);
  assert.equal(withGuards(a.settings, '/srv/c').changed, false);
});
