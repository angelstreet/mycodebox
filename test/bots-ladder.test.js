import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as L from '../bots-ladder.js';
import * as M from '../bots-model.js';
import * as S from '../bots-shared.js';
import { createBotsService } from '../bots-service.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const NOW = Date.parse('2026-01-01T00:00:00Z');
const chain = {
  main: { provider: 'minimax', model: 'MiniMax-M3' },
  fallbacks: [
    { provider: 'minimax', model: 'MiniMax-M3.1-Flash', enabled: true },
    { provider: 'claude-code', model: 'claude-sonnet-5-5', enabled: true },
    { provider: 'openai-codex', model: 'gpt-5.5', enabled: true },
  ],
};
const full = (plan, inS = 3600) => ({ plan, windows: [{ name: '5h', usedPercent: 100, resetsAt: NOW / 1000 + inS }] });

test('the chain is a ladder: Hermes switches up to Claude, then each model is its own stage', () => {
  assert.deepEqual(L.stagesOf(chain).map((s) => [s.kind, s.models.map((m) => m.model)]),
    [['hermes', ['MiniMax-M3', 'MiniMax-M3.1-Flash']], ['claude', ['claude-sonnet-5-5']], ['hermes', ['gpt-5.5']]]);
  assert.equal(L.stagesOf({ ...chain, fallbacks: chain.fallbacks.filter((f) => f.provider !== 'claude-code') }).length, 1, 'no claude entry: all inside Hermes, as before');
  const a = S.profileApply({ ...S.defaultShared(), models: { main: chain.main, fallbacks: chain.fallbacks } }, { id: 'ops' });
  assert.deepEqual(a.set.fallback_providers, [{ provider: 'minimax', model: 'MiniMax-M3.1-Flash' }], 'Hermes never jumps to Codex ahead of Claude');
});

test('a full model is skipped before sending; old or past data never counts as full', () => {
  const plan = L.planLadder(chain, { plans: [full('minimax')] }, NOW);
  assert.deepEqual(plan.stages.map((s) => [s.models[0].provider, s.primary]), [['claude-code', false], ['openai-codex', false]]);
  assert.equal(L.fullNote(plan.full), 'MiniMax is full until 2026-01-01 01:00 UTC');
  assert.equal(L.planLadder(chain, { plans: [full('minimax', -5)] }, NOW).stages[0].primary, true);
  assert.equal(L.planLadder(chain, { plans: [{ ...full('minimax'), stale: true }] }, NOW).stages.length, 3);
  assert.equal(L.planLadder(chain, null, NOW).stages.length, 3);
  const none = L.planLadder(chain, { plans: [full('minimax'), full('claude', 7200), full('codex', 90000)] }, NOW);
  assert.equal(none.stages.length, 0);
  assert.match(L.allFullReason(none.full), /every model is full.*Send again after 2026-01-01 01:00 UTC$/);
});

test('the handed-over message carries the history and the calls already made', () => {
  assert.equal(L.handoverMessage('hi'), 'hi');
  const m = L.handoverMessage('go on', { history: [{ from: 'owner', text: 'build it' }, { from: 'system', text: 'Failed' }, { from: 'bot', text: 'started' }], done: [{ tool: 'mcp_codebox_run', args: '{"cmd":"ls"}' }] });
  assert.match(m, /Owner: build it\n\nYou: started/);
  assert.doesNotMatch(m, /Failed/);
  assert.match(m, /do not repeat them\]\n\n- mcp_codebox_run \{"cmd":"ls"\}\n\n\[The message to answer\]\n\ngo on$/);
});

// A host where Hermes runs fail on a rate limit and Claude answers.
function host({ hermesFails = true } = {}) {
  const calls = [], turns = new Map();
  const id = (cmd) => (/'hermes\/turns'\/'([^']+)'/.exec(cmd) || [])[1];
  const out = (reply, rc, usage) => `${reply}\n__MCB_RC=${rc}\n${JSON.stringify(usage)}\n\n__MCB_TOOLS\n`;
  const ok = { stdout: '', stderr: '', sshCode: 0, timedOut: false };
  const run = async (h, cmd, opts = {}) => {
    if (/__MCB_STARTED/.test(cmd)) {
      const claude = /mcb_claude_turn\.py/.test(cmd);
      calls.push({ claude, cmd, input: opts.input });
      turns.set(id(cmd), claude ? out('from Sonnet', 0, { model: 'claude-sonnet-5-5', failed: false })
        : hermesFails ? out('MiniMax is rate-limiting requests', 2, { failed: true }) : out('from MiniMax', 0, { session_id: 'sess-1', model: 'MiniMax-M3' }));
      return { ...ok, stdout: '__MCB_STARTED=1\n' };
    }
    if (/__MCB_TURN=/.test(cmd)) return { ...ok, stdout: turns.has(id(cmd)) ? `__MCB_TURN=done\n${turns.get(id(cmd))}` : '__MCB_TURN=unknown\n' };
    if (/^rm -rf .*hermes\/turns/.test(cmd)) turns.delete(id(cmd));
    if (/mcb_profile_apply\.py/.test(cmd)) return { ...ok, stdout: '{"ok":true,"changed":[],"env":{}}' };
    return ok;
  };
  return { run, calls };
}
async function bot(extra) {
  const state = tmp('bots-ladder-');
  fs.writeFileSync(path.join(state, 'bots-shared.json'), JSON.stringify({ ...S.defaultShared(), models: { main: chain.main, fallbacks: chain.fallbacks } }));
  const f = host(extra);
  const svc = createBotsService({ stateDir: state, run: f.run, host: 'h', quota: extra.quota });
  const b = await svc.create({ label: 'ops', project: 'p' });
  let thread = null;
  const say = async (text) => {
    thread = svc.send(b.id, { text, thread }).thread;
    await svc.inflight.get(b.id);
    return fs.readFileSync(path.join(state, 'bots', b.id, 'messages.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  };
  return { state, f, say, svc };
}

test('service: a MiniMax failure is answered by Claude in the same turn, and the next turn is handed the history', async () => {
  const { f, say } = await bot({});
  const msgs = await say('first');
  assert.deepEqual(f.calls.map((c) => c.claude), [false, true]);
  assert.equal(msgs.at(-1).text, 'from Sonnet');
  assert.deepEqual(msgs.map((m) => m.from), ['owner', 'bot'], 'the switch says nothing in the thread');
  await say('second');
  assert.doesNotMatch(f.calls.at(-2).cmd, /--resume/);
  assert.match(f.calls.at(-2).input, /Owner: first[\s\S]*You: from Sonnet[\s\S]*second$/);
});

test('service: MiniMax full goes straight to Claude; everything full is said at once', async () => {
  const at = Date.now() / 1000 + 3600;
  const q = (plans) => () => ({ plans: plans.map((plan) => ({ plan, windows: [{ usedPercent: 100, resetsAt: at }] })) });
  const a = await bot({ quota: q(['minimax']) });
  assert.equal(a.svc.list().bots[0].activeModel, 'claude-sonnet-5-5', 'the badge moves before anything is sent');
  assert.equal(a.svc.list().bots[0].model, 'MiniMax-M3', 'the setting is untouched');
  assert.deepEqual((await a.say('x')).map((m) => m.text), ['x', 'from Sonnet']);
  assert.deepEqual(a.f.calls.map((c) => c.claude), [true]);
  const b = await bot({ quota: q(['minimax', 'claude', 'codex']) });
  assert.match((await b.say('x')).at(-1).text, /^Failed: every model is full/);
  assert.equal(b.f.calls.length, 0);
});

test('the Claude turn script: only the bot connectors, no API key, Hermes-shaped output', () => {
  const root = tmp('mcb-claude-');
  const profile = path.join(root, 'profile');
  fs.mkdirSync(path.join(root, 'ruamel'), { recursive: true });
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(root, 'ruamel', 'yaml.py'), 'import json\nclass YAML:\n    def __init__(self, **kw): pass\n    def load(self, s): return json.loads(s)\n');
  fs.writeFileSync(path.join(profile, 'config.yaml'), JSON.stringify({ mcp_servers: { repo: { command: 'python3', args: ['x'] }, other: { command: 'python3' } } }));
  const claude = path.join(root, 'claude');
  fs.writeFileSync(claude, `#!/bin/sh
printf '%s\\n' "$@" > ${root}/argv; echo "key=$ANTHROPIC_API_KEY" > ${root}/env; cat > ${root}/stdin
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__repo__read","input":{"p":"a"}}]}}'
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"abc"}]}}'
echo '{"type":"result","is_error":false,"result":"done","num_turns":2,"usage":{"input_tokens":2,"cache_read_input_tokens":5,"output_tokens":3}}'
`, { mode: 0o755 });
  const script = path.join(here, '..', 'scripts', 'hermes', 'mcb_claude_turn.py');
  const run = (extra = []) => M.parseTurn({ stdout: execFileSync('python3', [script, '--profile', profile, '--model', 'claude-sonnet-5-5', '--claude', claude, '--connectors', 'repo', '--idle', '20', '--max', '30', ...extra], { input: 'hello', env: { ...process.env, PYTHONPATH: root, ANTHROPIC_API_KEY: 'x' } }).toString() });
  const res = run(['--log', path.join(root, 'log', 'c.jsonl')]);
  assert.equal(res.ok, true);
  assert.equal(res.reply, 'done');
  assert.deepEqual(res.tools.map((t) => t.tool), ['mcp_repo_read']);
  assert.equal(M.usageOfTurn(res.usage).cacheRead, 5);
  const argv = fs.readFileSync(path.join(root, 'argv'), 'utf8').split('\n');
  assert.equal(argv[argv.indexOf('--allowedTools') + 1], 'mcp__repo');
  assert.equal(argv[argv.indexOf('--tools') + 1], '', 'no built-in tools');
  assert.ok(!argv.some((a) => /dangerously|bypass/.test(a)));
  assert.equal(fs.readFileSync(path.join(root, 'env'), 'utf8'), 'key=\n');
  // a silent run is ended and says so
  fs.writeFileSync(claude, '#!/bin/sh\ncat >/dev/null; exec sleep 20\n');
  const idle = M.parseTurn({ stdout: execFileSync('python3', [script, '--profile', profile, '--model', 'm', '--claude', claude, '--idle', '1', '--max', '30'], { input: 'hello', env: { ...process.env, PYTHONPATH: root } }).toString() });
  assert.match(idle.reason, /no activity/);
});
