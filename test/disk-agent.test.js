// Disk agent trigger (scripts/disk-agent.js): decision gates, and the start path with a fake cbsession. Temp state dir only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decideAgent, maybeStartDiskAgent, agentBrief, AGENT_DEFAULTS, quotaPctOf } from '../scripts/disk-agent.js';
import { loadPolicy } from '../scripts/disk-cleanup.js';
import { tmp as tmpDir } from './helpers-tmp.js';

const H = 3600e3, NOW = Date.parse('2026-12-06T09:00:00Z');
const tmp = () => tmpDir('disk-agent-');

test('decide: below the limit, unknown, running, cooldown, dry, disabled, start', () => {
  assert.equal(decideAgent({ pct: 84, live: true }).start, false);
  assert.match(decideAgent({ pct: null, live: true }).why, /unknown/);
  assert.match(decideAgent({ pct: 85, live: true, sessions: ['x', 'diskclean-1206'] }).why, /still running/);
  assert.match(decideAgent({ pct: 90, live: true, lastAt: NOW - 3 * H, now: NOW }).why, /cooldown 12 h/);
  assert.equal(decideAgent({ pct: 90, live: true, sessions: ['diskclean-old'], lastAt: NOW - 25 * H, now: NOW }).start, true, 'an idle agent left open > 24 h does not block');
  assert.match(decideAgent({ pct: 85, live: false }).why, /^dry run/);
  assert.match(decideAgent({ pct: 95, live: true, cfg: { enabled: false } }).why, /disabled/);
  assert.equal(decideAgent({ pct: 85, live: true, lastAt: NOW - 13 * H, now: NOW }).start, true, '85 % is "at" the limit: starts');
});

test('start: one cbsession call on minimax, brief written, cooldown recorded, second tick refused', () => {
  const state = tmp(), calls = [];
  const run = (cmd, args, env) => { calls.push({ cmd, args, env }); return { status: 0, stdout: '' }; };
  const r = maybeStartDiskAgent({ pct: 86, live: true, state, now: NOW, sessions: [], cbsession: '/fake/cbsession', repo: '/repo', run });
  assert.equal(r.start, true); assert.equal(r.session, 'diskclean-12060900');
  assert.equal(calls.length, 1);
  const a = calls[0].args;
  assert.deepEqual(a.slice(0, 7), ['-n', 'diskclean-12060900', '-d', os.homedir(), '-N', '-p', 'minimax']);
  assert.ok(a.includes('-A')); assert.equal(calls[0].env.CBSESSION_BY, 'disk-sweep');
  const brief = fs.readFileSync(a[a.indexOf('-f') + 1], 'utf8');
  assert.match(brief, /^Goal: .*below 85%/); assert.match(brief, /Done when:\n1\. .*\n2\. .*\n3\. /, 'numbered Done-when lines: cbsession accepts them without -A'); assert.match(brief, /Time box: 1 h/); assert.match(brief, /NEVER delete/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'disk-agent', 'last.json'), 'utf8')).session, 'diskclean-12060900');
  const again = maybeStartDiskAgent({ pct: 86, live: true, state, now: NOW + H, sessions: [], cbsession: '/fake', run });
  assert.equal(again.start, false); assert.match(again.why, /cooldown/); assert.equal(calls.length, 1);
  assert.equal(fs.readFileSync(path.join(state, 'disk-agent', 'journal.jsonl'), 'utf8').trim().split('\n').length, 2);
});

test('start failure: no cooldown written, error journaled; dry run never calls cbsession', () => {
  const state = tmp(); let n = 0;
  const fail = () => { n++; return { status: 2, stderr: 'refused' }; };
  const r = maybeStartDiskAgent({ pct: 90, live: true, state, now: NOW, sessions: [], cbsession: '/fake', run: fail });
  assert.equal(r.start, false); assert.match(r.error, /cbsession exit 2: refused/);
  assert.ok(!fs.existsSync(path.join(state, 'disk-agent', 'last.json')), 'a failed start can retry next hour');
  maybeStartDiskAgent({ pct: 90, live: false, state, now: NOW, sessions: [], cbsession: '/fake', run: fail });
  assert.equal(n, 1);
});

test('the shipped policy turns the agent on at 85 % on minimax; brief names the limit', () => {
  const p = loadPolicy();
  assert.equal(p.agent.atPct, 85); assert.equal(p.agent.provider, 'minimax'); assert.equal(p.agent.prefix, AGENT_DEFAULTS.prefix);
  assert.match(agentBrief({ pct: 88, atPct: 85, repo: '/r' }), /reached 88% \(limit 85%\)/);
});

test('quota: an exhausted MiniMax window holds the start and keeps no cooldown; unknown quota does not block', async () => {
  assert.match(decideAgent({ pct: 88, live: true, quotaPct: 100 }).why, /minimax 5 h window at 100% .*waiting for its reset/);
  assert.equal(decideAgent({ pct: 88, live: true, quotaPct: 40 }).start, true);
  const state = tmp(); let n = 0;
  const r = maybeStartDiskAgent({ pct: 88, live: true, quotaPct: 100, state, now: NOW, sessions: [], cbsession: '/fake', run: () => { n++; return { status: 0 }; } });
  assert.equal(r.start, false); assert.equal(n, 0); assert.ok(!fs.existsSync(path.join(state, 'disk-agent', 'last.json')));
  const quota = { plans: [{ plan: 'minimax', windows: [{ name: '5h', usedPercent: 100 }] }] };
  assert.equal(await quotaPctOf('minimax', { url: 'http://x', fetchFn: async () => ({ ok: true, json: async () => quota }) }), 100);
  assert.equal(await quotaPctOf('minimax', { url: 'http://x', fetchFn: async () => { throw new Error('down'); } }), null);
  assert.equal(await quotaPctOf('codex', { url: 'http://x', fetchFn: async () => ({ ok: true, json: async () => quota }) }), null);
});

test('fallback: at 90 % with MiniMax exhausted the agent starts on Claude Sonnet; 85-89 % still waits', () => {
  const fb = decideAgent({ pct: 90, live: true, quotaPct: 100 });
  assert.equal(fb.start, true); assert.equal(fb.provider, 'claude'); assert.equal(fb.model, 'sonnet');
  assert.equal(decideAgent({ pct: 89, live: true, quotaPct: 100 }).start, false);
  assert.match(decideAgent({ pct: 92, live: false, quotaPct: 100 }).why, /^dry run: would start a claude sonnet/);
  assert.equal(decideAgent({ pct: 92, live: true, quotaPct: 20 }).provider, 'minimax', 'MiniMax first while it has quota');
  const state = tmp(), calls = [];
  maybeStartDiskAgent({ pct: 91, live: true, quotaPct: 100, state, now: NOW, sessions: [], cbsession: '/fake', run: (c, a) => { calls.push(a); return { status: 0 }; } });
  const a = calls[0]; assert.equal(a[a.indexOf('-p') + 1], 'claude'); assert.equal(a[a.indexOf('-m') + 1], 'sonnet');
  assert.ok(fs.existsSync(path.join(state, 'disk-agent', 'last.json')), 'a fallback start keeps the cooldown');
});
