// Send guard: typing into a pane must be refused for any non-owner actor when the
// pane runs no claude / codex / minimax process. The decision lives in api-extras.js
// (shouldRefuse) so the policy is testable without booting the server; server.js wraps
// it with liveAgentOf() to read the live process tree.

import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRefuse, agentFromArgs, DEFAULT_ACTOR, footerInfo, opencodeModelOfArgs, modelOfArgs, sessionModelOf, isPathLikeModel } from '../api-extras.js';

// --- shouldRefuse: the pure policy assertAgentPane applies in server.js. ---

test('owner is always allowed, even when the pane runs no agent', () => {
  assert.equal(shouldRefuse({ by: 'owner', live: null }), null);
  assert.equal(shouldRefuse({ by: 'owner', live: { agent: 'claude', cmd: 'claude' } }), null);
  assert.equal(shouldRefuse({ by: 'owner', live: { agent: 'minimax', cmd: 'mcode' } }), null);
});

test('manager-agent is refused when the pane runs no agent process', () => {
  const r = shouldRefuse({ by: 'manager-agent', live: null });
  assert.ok(r, 'expected a refusal reason');
  assert.match(r, /no claude\/codex\/minimax/i);
});

test('manager-agent is allowed when an agent process is alive in the pane', () => {
  assert.equal(shouldRefuse({ by: 'manager-agent', live: { agent: 'claude', cmd: 'claude' } }), null);
  assert.equal(shouldRefuse({ by: 'manager-agent', live: { agent: 'codex', cmd: 'codex' } }), null);
  assert.equal(shouldRefuse({ by: 'manager-agent', live: { agent: 'minimax', cmd: 'minimax-code' } }), null);
});

test("'manager' (auto answers / resumes) is refused on a non-agent pane", () => {
  const r = shouldRefuse({ by: 'manager', live: null });
  assert.ok(r);
  assert.match(r, /no claude\/codex\/minimax/i);
});

test("DEFAULT_ACTOR is 'owner'", () => {
  assert.equal(DEFAULT_ACTOR, 'owner');
});

// --- scriptBusy: typing into a script-driven pane (claude -p / mcode exec / sleep under bash)
// lands in the terminal input and gets read by bash as commands. Non-owner senders must be
// refused even when the pane also has an interactive agent process somewhere in the tree.
test('owner is allowed into a script-busy pane (Ghosty is also a terminal)', () => {
  assert.equal(shouldRefuse({ by: 'owner', live: { agent: 'claude', cmd: 'claude' }, scriptBusy: true }), null);
  assert.equal(shouldRefuse({ by: 'owner', live: null, scriptBusy: true }), null);
});

test('non-owner is refused on a script-busy pane, even when an agent is alive', () => {
  const r = shouldRefuse({ by: 'manager-agent', live: { agent: 'claude', cmd: 'claude' }, scriptBusy: true });
  assert.ok(r, 'expected a refusal reason');
  assert.match(r, /script/i);
  const r2 = shouldRefuse({ by: 'manager', live: { agent: 'claude', cmd: 'claude' }, scriptBusy: true });
  assert.ok(r2);
  assert.match(r2, /script/i);
});

test('non-owner is allowed on a live, non-script-busy pane', () => {
  assert.equal(shouldRefuse({ by: 'manager-agent', live: { agent: 'claude', cmd: 'claude' }, scriptBusy: false }), null);
  assert.equal(shouldRefuse({ by: 'manager', live: { agent: 'claude', cmd: 'claude' }, scriptBusy: false }), null);
});

test('scriptBusy defaults to false (backwards compatible)', () => {
  // existing call sites that pass only { by, live } must keep working unchanged
  assert.equal(shouldRefuse({ by: 'manager-agent', live: { agent: 'claude', cmd: 'claude' } }), null);
  const r = shouldRefuse({ by: 'manager-agent', live: null });
  assert.ok(r);
  assert.match(r, /no claude\/codex\/minimax/i);
});

// --- agentFromArgs: the underlying matcher the guard relies on. assertAgentPane
// calls liveAgentOf() -> processTable() -> agentFromTree() -> agentFromArgs(); the
// last is the function that decides whether a single `ps` line names an agent.
// Tests pin down the cases that matter for the guard.

test('agentFromArgs: a bare agent binary matches', () => {
  assert.deepEqual(agentFromArgs('claude'), { agent: 'claude', cmd: 'claude' });
  assert.deepEqual(agentFromArgs('codex'), { agent: 'codex', cmd: 'codex' });
  assert.deepEqual(agentFromArgs('minimax-code'), { agent: 'minimax', cmd: 'minimax-code' });
  assert.deepEqual(agentFromArgs('mcode'), { agent: 'minimax', cmd: 'mcode' });
});

test('agentFromArgs: an agent under a wrapper (node, python) still matches', () => {
  // basename() of the wrapped argline is what AGENT_BINS sees — keep these paths realistic.
  assert.deepEqual(agentFromArgs('node /usr/local/bin/claude --foo'), { agent: 'claude', cmd: 'claude' });
  assert.deepEqual(agentFromArgs('python3 /usr/local/bin/codex'), { agent: 'codex', cmd: 'codex' });
  assert.deepEqual(agentFromArgs('/usr/bin/env node ./minimax-code'), { agent: 'minimax', cmd: 'minimax-code' });
});

test('agentFromArgs: shells and sleep do not match any agent', () => {
  // The bug we are guarding against: `ps` line "bash" or "sleep 100" must come back
  // null so liveAgentOf() reports "no agent" and the guard refuses non-owner sends.
  assert.equal(agentFromArgs('bash'), null);
  assert.equal(agentFromArgs('sleep 100'), null);
  assert.equal(agentFromArgs('bash -c "ls"'), null);
  assert.equal(agentFromArgs('zsh'), null);
  assert.equal(agentFromArgs(''), null);
});

// --- Loop-wait helpers (paneBackgroundOf, scriptBusyOf) ---
// Display-only signals for the green "working" badge: MiniMax/Codex footers that don't
// go through the Claude Stop hook, and script-wrapped `claude -p` / `sleep` children.

import { paneShellOf, footerModelOf, paneBackgroundOf, scriptBusyOf, interactiveAgentOf } from '../api-extras.js';

test('paneBackgroundOf: a MiniMax "Tasks · 1 background active" footer counts', () => {
  const lines = [
    '─ Worked for 2m 13s ───',
    '   › hi',
    '   ◐ Tasks · 1 background active',
    '',
  ];
  assert.equal(paneBackgroundOf(lines), true);
});

test('paneBackgroundOf: a Codex "Running 14min50s" spinner line counts', () => {
  const lines = [
    'some earlier output',
    '   ⠇ Running 14min50s',
    '   › ',
  ];
  assert.equal(paneBackgroundOf(lines), true);
});

test('paneBackgroundOf: a plain idle prompt does not count', () => {
  const lines = [
    '─ Worked for 1m 23s ───',
    '   › hi',
  ];
  assert.equal(paneBackgroundOf(lines), false);
});

test('paneBackgroundOf: empty / non-array input is safe (returns false)', () => {
  assert.equal(paneBackgroundOf([]), false);
  assert.equal(paneBackgroundOf(null), false);
  assert.equal(paneBackgroundOf(undefined), false);
  assert.equal(paneBackgroundOf('not an array'), false);
});

test('paneBackgroundOf: the signal is only read off the last ~6 non-blank lines', () => {
  // an old "background active" line in scrollback must not count when more than 6 non-blank lines sit below it
  const lines = [
    '   ◐ Tasks · 1 background active',
    'a',
    'b',
    'c',
    'd',
    'e',
    'f',
    'g',
    '   › hi',
  ];
  assert.equal(paneBackgroundOf(lines), false);
});

const mkTable = (rows) => { // rows: [pid, ppid, args]
  const children = new Map(), args = new Map();
  for (const [pid, ppid, a] of rows) { args.set(pid, a); if (!children.has(ppid)) children.set(ppid, []); children.get(ppid).push(pid); }
  return { children, args, rss: new Map() };
};

test('scriptBusyOf: a script-wrapped `claude -p` child counts', () => {
  const t = mkTable([
    [1, 0, 'tmux pane shell'],
    [2, 1, 'bash /home/user/run.sh'],
    [3, 2, '/home/user/.local/bin/claude -p "do the thing"'],
  ]);
  assert.equal(scriptBusyOf(1, t), true);
});

test('scriptBusyOf: a `claude --print` child counts', () => {
  const t = mkTable([[1, 0, 'bash'], [2, 1, 'claude --print "summary"']]);
  assert.equal(scriptBusyOf(1, t), true);
});

test('scriptBusyOf: a `sleep` under a bash script counts', () => {
  const t = mkTable([[1, 0, 'bash /home/user/wait.sh'], [2, 1, 'sleep 60']]);
  assert.equal(scriptBusyOf(1, t), true);
});

test('scriptBusyOf: a bare bash prompt does not count', () => {
  const t = mkTable([[1, 0, 'bash']]);
  assert.equal(scriptBusyOf(1, t), false);
});

test('scriptBusyOf: an interactive claude REPL does not count (the guard already labels it as the agent)', () => {
  const t = mkTable([[1, 0, 'bash'], [2, 1, '/home/user/.local/bin/claude --dangerously-skip-permissions']]);
  assert.equal(scriptBusyOf(1, t), false);
});

test('scriptBusyOf: bad / missing input is safe (returns false)', () => {
  assert.equal(scriptBusyOf(0, mkTable([[1, 0, 'bash']])), false);
  assert.equal(scriptBusyOf(null, mkTable([[1, 0, 'bash']])), false);
  assert.equal(scriptBusyOf(1, null), false);
  assert.equal(scriptBusyOf(1, { children: new Map(), args: new Map() }), false);
});

test('scriptBusyOf: walks the tree breadth-first to depth 8', () => {
  // a claude -p that is 5 levels deep must still be found
  const t = mkTable([
    [1, 0, 'bash'],
    [2, 1, 'bash'],
    [3, 2, 'bash'],
    [4, 3, 'bash'],
    [5, 4, 'bash'],
    [6, 5, 'claude -p "deep"'],
  ]);
  assert.equal(scriptBusyOf(1, t), true);
});

// --- interactiveAgentOf: the companion to scriptBusyOf. server.js sets
// scriptBusy = scriptBusyOf(...) && !interactiveAgentOf(...) so an interactive REPL
// that launched its own background mcode exec workers or sleep children stays
// messageable. An interactive agent is a claude / codex / mcode process whose args
// are NOT -p/--print/exec (the same patterns scriptBusyOf uses for "non-interactive").
test('interactiveAgentOf: a bare interactive claude REPL counts', () => {
  const t = mkTable([[1, 0, 'bash'], [2, 1, '/home/user/.local/bin/claude --dangerously-skip-permissions']]);
  assert.equal(interactiveAgentOf(1, t), true);
});

test('interactiveAgentOf: a bare interactive mcode REPL counts', () => {
  const t = mkTable([[1, 0, 'bash'], [2, 1, '/home/user/.local/bin/mcode']]);
  assert.equal(interactiveAgentOf(1, t), true);
});

test('interactiveAgentOf: a bare interactive codex counts', () => {
  const t = mkTable([[1, 0, 'bash'], [2, 1, '/home/user/.local/bin/codex']]);
  assert.equal(interactiveAgentOf(1, t), true);
});

test('interactiveAgentOf: a script-wrapped `claude -p` does NOT count (it is non-interactive)', () => {
  const t = mkTable([
    [1, 0, 'tmux pane shell'],
    [2, 1, 'bash /home/user/run.sh'],
    [3, 2, '/home/user/.local/bin/claude -p "do the thing"'],
  ]);
  assert.equal(interactiveAgentOf(1, t), false);
});

test('interactiveAgentOf: a script-wrapped `mcode exec` does NOT count', () => {
  const t = mkTable([
    [1, 0, 'bash'],
    [2, 1, 'bash /home/user/run.sh'],
    [3, 2, 'mcode exec --task "x"'],
  ]);
  assert.equal(interactiveAgentOf(1, t), false);
});

test('interactiveAgentOf: an interactive claude with a background mcode exec child STILL counts', () => {
  // the false positive we are fixing: an interactive REPL that launched its own
  // mcode exec workers in a background shell. The interactive agent is in the tree,
  // so interactiveAgentOf returns true even though scriptBusyOf also returns true
  // (because of the mcode exec child). server.js combines them with &&!.
  const t = mkTable([
    [1, 0, 'bash'],
    [2, 1, '/home/user/.local/bin/claude --dangerously-skip-permissions'],
    [3, 2, 'bash'],
    [4, 3, 'mcode exec --task "worker"'],
  ]);
  assert.equal(interactiveAgentOf(1, t), true);
  assert.equal(scriptBusyOf(1, t), true);
  // the combined check is what server.js uses
  assert.equal(scriptBusyOf(1, t) && !interactiveAgentOf(1, t), false,
    'interactive REPL with background mcode exec is NOT scriptBusy');
});

test('interactiveAgentOf: bash script -> claude -p (no interactive agent) is scriptBusy', () => {
  const t = mkTable([
    [1, 0, 'bash'],
    [2, 1, 'bash /home/user/run.sh'],
    [3, 2, 'claude -p "task"'],
  ]);
  assert.equal(interactiveAgentOf(1, t), false);
  assert.equal(scriptBusyOf(1, t), true);
  assert.equal(scriptBusyOf(1, t) && !interactiveAgentOf(1, t), true,
    'script-driven pane with no interactive agent IS scriptBusy');
});

test('interactiveAgentOf: an interactive claude with a background sleep child is NOT scriptBusy', () => {
  // another false positive shape: a REPL runs `sleep 60` in a background shell.
  // scriptBusyOf finds the sleep under bash and returns true; interactiveAgentOf
  // finds the claude REPL and returns true; the combined check is false.
  const t = mkTable([
    [1, 0, 'bash'],
    [2, 1, '/home/user/.local/bin/claude --dangerously-skip-permissions'],
    [3, 2, 'bash'],
    [4, 3, 'sleep 60'],
  ]);
  assert.equal(interactiveAgentOf(1, t), true);
  assert.equal(scriptBusyOf(1, t), true);
  assert.equal(scriptBusyOf(1, t) && !interactiveAgentOf(1, t), false,
    'interactive REPL with background sleep is NOT scriptBusy');
});

test('interactiveAgentOf: bad / missing input is safe (returns false)', () => {
  assert.equal(interactiveAgentOf(0, mkTable([[1, 0, 'bash']])), false);
  assert.equal(interactiveAgentOf(null, mkTable([[1, 0, 'bash']])), false);
  assert.equal(interactiveAgentOf(1, null), false);
  assert.equal(interactiveAgentOf(1, { children: new Map(), args: new Map() }), false);
});

test('shouldRefuse: owner is allowed on a script pane even with an interactive agent in the tree', () => {
  // the owner must always be allowed to type or Ctrl-C into a script pane, regardless
  // of whether scriptBusyOf / interactiveAgentOf say it is busy or not. This pins the
  // owner bypass so a future reorder cannot break it.
  assert.equal(shouldRefuse({ by: 'owner', live: { agent: 'claude', cmd: 'claude' }, scriptBusy: true }), null);
  assert.equal(shouldRefuse({ by: 'owner', live: { agent: 'claude', cmd: 'claude' }, scriptBusy: false }), null);
  assert.equal(shouldRefuse({ by: 'owner', live: null, scriptBusy: true }), null);
  assert.equal(shouldRefuse({ by: 'owner', live: null, scriptBusy: false }), null);
});

test('shouldRefuse: non-owner on a pane with an interactive agent + background mcode exec is allowed', () => {
  // an interactive REPL that launched its own mcode exec workers is not script-driven
  // (scriptBusy = scriptBusyOf && !interactiveAgentOf = true && !true = false), so a
  // non-owner actor with a live agent in the pane is allowed to send.
  assert.equal(
    shouldRefuse({ by: 'manager-agent', live: { agent: 'claude', cmd: 'claude' }, scriptBusy: false }),
    null,
    'interactive REPL with background mcode exec is not scriptBusy → non-owner allowed',
  );
});
test('paneBackgroundOf: Claude footer "1 shell still running" / "1 shell · ↓ to manage" counts', () => {
  assert.equal(paneBackgroundOf(['✻ Cooked for 6m 57s · done 10:50 PM · 1 shell still running', '❯ ', '  ⏵⏵ bypass permissions on · 1 shell · ↓ to manage']), true);
  assert.equal(paneBackgroundOf(['❯ ', '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ⧉ 3']), false);
});

test('footerModelOf: finds the Claude footer model line under many subagent lines, ignores prose', () => {
  const sub = Array.from({ length: 15 }, (_, i) => `  ◯ general-purpose  task ${i}`);
  assert.equal(footerModelOf(['  Fable 5.2 wk 80%', ...sub, '  ⏵⏵ bypass permissions on']), 'Fable 5.2');
  assert.equal(footerModelOf(['  Opus 5.5 5h 2% wk 0%']), 'Opus 5.5');
  assert.equal(footerModelOf(['Opus 5.5 is the model I use here', 'plain']), null);
});

test('footerInfo: OpenRouter model paths with multiple segments are captured fully', () => {
  assert.equal(footerInfo(['  openrouter/nvidia/nemotron-3.5-super-vl:free']).model, 'openrouter/nvidia/nemotron-3.5-super-vl:free');
  assert.equal(footerInfo(['  openrouter/auto']).model, 'openrouter/auto');
  assert.equal(footerInfo(['  opencode/deepseek-v4.1-flash-free']).model, 'opencode/deepseek-v4.1-flash-free');
  assert.equal(footerInfo(['  openrouter/x:free']).model, 'openrouter/x:free');
  assert.equal(footerInfo(['  nemotron-3.5-super-vl:free']).model, null);
  assert.equal(footerInfo(['  Opus 5.5 5h 2% wk 0%']).model, 'Opus 5.5');
});

test('footerInfo: the strict model is never a path', () => {
  assert.equal(footerInfo(['  Opus 5.5 5h 2% wk 0%']).strict, 'Opus 5.5');
  assert.equal(footerInfo(['  ✦ M3']).strict, 'M3');
  assert.equal(footerInfo(['  gpt-6.1-sol']).strict, 'gpt-6.1-sol');
  assert.equal(footerInfo(['  opencode/glm-5.3']).strict, 'opencode/glm-5.3');
  assert.equal(footerInfo(['  /home/someone/virtualpytest']).strict, null, 'a path is not a model');
  assert.equal(footerInfo(['  home/someone']).strict, null, 'a user name is not a model');
  assert.equal(footerInfo(['  home/someone/2024']).strict, null, 'a project path is not a model');
});

test('footerInfo: a vendor id needs a known provider, not any word/word (owner 2026-12-04)', () => {
  // A pane prints its own environment: the old vendor rule read "api/v1/llm" out of this URL and the list badge
  // showed "LLM"; a VirtualPyTest device line "vpt-nipogi/DEVICE7" showed "DEVICE7".
  assert.equal(footerInfo(['export ANTHROPIC_BASE_URL=https://agent.minimax.io/mavis/api/v1/llm ANTHROPIC_MODEL=MiniMax-M3[1m]']).strict, null);
  assert.equal(footerInfo(['vpt-nipogi/DEVICE7 plays']).strict, null, 'a device path is not a model');
  assert.equal(footerInfo(['  openrouter/auto']).strict, null, 'a vendor id without a version stays a loose guess');
  assert.equal(footerInfo(['  openrouter/nvidia/nemotron-3.5-super-vl:free']).strict, 'openrouter/nvidia/nemotron-3.5-super-vl:free');
  assert.equal(footerInfo(['  opencode/deepseek-v4.1-flash-free']).strict, 'opencode/deepseek-v4.1-flash-free');
});

test('modelOfArgs: reads the model flag an agent was started with', () => {
  assert.equal(modelOfArgs('/home/u/.local/bin/claude --dangerously-skip-permissions --model sonnet some prompt'), 'sonnet');
  assert.equal(modelOfArgs('claude --model MiniMax-M3 --effort high'), 'MiniMax-M3');
  assert.equal(modelOfArgs('claude --model=claude-sonnet-4-6'), 'claude-sonnet-4-6');
  // A seat model carries its context tag on the launch flag: the brackets used to drop it and the badge fell back to a
  // pane guess ("LLM", "DEVICE7"; owner 2026-12-04).
  assert.equal(modelOfArgs('claude --dangerously-skip-permissions -n vpt-mf1-stream --settings /state/x.json --model MiniMax-M3[1m] prompt'), 'MiniMax-M3[1m]');
  assert.equal(modelOfArgs("opencode -m 'openrouter/deepseek/deepseek-v4.1-flash' --prompt x"), 'openrouter/deepseek/deepseek-v4.1-flash');
  assert.equal(modelOfArgs('codex -m gpt-6.1-sol'), 'gpt-6.1-sol');
  assert.equal(modelOfArgs('claude --dangerously-skip-permissions'), null);
  assert.equal(modelOfArgs(''), null);
  assert.equal(modelOfArgs(null), null);
});

test('modelOfArgs: a prompt that mentions a model flag is not a launch flag', () => {
  assert.equal(modelOfArgs('claude --dangerously-skip-permissions please run --model opus on the repo'), null, 'a word of the prompt is not the model');
  assert.equal(modelOfArgs('claude --model sonnet'), 'sonnet', 'a family name on a launch flag is the model');
});

test('sessionModelOf: the model in use, from the launch flag first', () => {
  assert.equal(sessionModelOf({ args: 'claude --model MiniMax-M3', footerModel: 'Sonnet 5.5' }), 'MiniMax-M3', 'the launched model wins over the footer');
  assert.equal(sessionModelOf({ args: 'claude --model MiniMax-M3[1m]', footerModel: null }), 'MiniMax-M3[1m]', 'the [1m] seat tag is part of the launch id');
  assert.equal(sessionModelOf({ args: 'claude --model sonnet', footerModel: 'Sonnet 5.5' }), 'Sonnet 5.5', 'the footer names a family model in full');
  assert.equal(sessionModelOf({ args: 'claude --model sonnet' }), 'Sonnet');
  assert.equal(sessionModelOf({ args: 'opencode -m openrouter/deepseek/deepseek-v4.1-flash' }), 'openrouter/deepseek/deepseek-v4.1-flash');
  assert.equal(sessionModelOf({ footerModel: 'M3' }), 'M3');
  assert.equal(sessionModelOf({ footerModel: '/home/someone' }), null, 'a path is never a model');
  assert.equal(sessionModelOf({}), null);
});

test('isPathLikeModel: a path is not a model', () => {
  assert.equal(isPathLikeModel('/home/someone/virtualpytest'), true);
  assert.equal(isPathLikeModel('home/someone'), true);
  assert.equal(isPathLikeModel('./src/server.js'), true);
  assert.equal(isPathLikeModel('~/virtualpytest'), true);
  assert.equal(isPathLikeModel('openrouter/nvidia/nemotron-3.5-super-vl:free'), false);
  assert.equal(isPathLikeModel('MiniMax-M3'), false);
  assert.equal(isPathLikeModel('Sonnet 5.5'), false);
  assert.equal(isPathLikeModel(''), true);
});

test('opencodeModelOfArgs: reads the -m model flag from an opencode process command line', () => {
  assert.equal(opencodeModelOfArgs("opencode -m 'openrouter/nvidia/nemotron-3.5-super-vl:free' --prompt 'x'"), 'openrouter/nvidia/nemotron-3.5-super-vl:free');
  assert.equal(opencodeModelOfArgs('opencode -m opencode/deepseek-v4.1-flash-free --prompt x'), 'opencode/deepseek-v4.1-flash-free');
  assert.equal(opencodeModelOfArgs("bash -c opencode -m 'openrouter/auto'"), 'openrouter/auto');
  assert.equal(opencodeModelOfArgs('opencode --no-model'), null);
  assert.equal(opencodeModelOfArgs('opencode -m'), null);
  assert.equal(opencodeModelOfArgs(''), null);
  assert.equal(opencodeModelOfArgs(null), null);
});

import { effortOf, taskDocsWritten, timelineOf } from '../conversation.js';
import { writeFileSync } from 'node:fs';
import { join as pjoin } from 'node:path';
import { makeTmp } from '../scripts/tmp-mark.js';
test('effortOf: the last "effort" in the session file tail, null without one', async () => {
  const d = makeTmp('eff-'), f = pjoin(d, 's.jsonl');
  writeFileSync(f, '{"type":"x","effort":"low"}\n{"shape":{"effort":"high"}}\n{"type":"y"}\n');
  assert.equal(await effortOf(f), 'high');
  writeFileSync(f, '{"type":"y"}\n');
  assert.equal(await effortOf(f), null);
  assert.equal(await effortOf(pjoin(d, 'missing.jsonl')), null);
});

test('taskDocsWritten: docs/tasks/*.md the session wrote, unique, other paths ignored', async () => {
  const d = makeTmp('td-'), f = pjoin(d, 's.jsonl');
  writeFileSync(f, ['{"input":{"file_path":"/x/wt/docs/tasks/TASK-9-a.md"}}', '{"input":{"file_path":"/x/wt/src/a.js"}}', '{"input":{"file_path":"/x/wt/docs/tasks/TASK-9-a.md"}}', '{"input":{"file_path":"/x/wt/docs/tasks/b.md"}}'].join('\n'));
  assert.deepEqual(await taskDocsWritten(f), ['/x/wt/docs/tasks/TASK-9-a.md', '/x/wt/docs/tasks/b.md']);
  assert.deepEqual(await taskDocsWritten(pjoin(d, 'none.jsonl')), []);
});

test('paneShellOf: the Claude shell footer is its own signal, not paneBackground', () => {
  const l = ['✻ Cooked for 6m · done 10:50 PM · 1 shell still running', '  ⏵⏵ bypass permissions on · 1 shell · ↓ to manage'];
  assert.equal(paneShellOf(l), true);
  assert.equal(paneBackgroundOf(l, { shell: false }), false);
  assert.equal(paneBackgroundOf(l), true);
});

test('timelineOf: the owner\'s prompts and STATUS lines with their times, tool results and meta turns left out', async () => {
  const d = makeTmp('tl-'), f = pjoin(d, 's.jsonl');
  const L = (o) => JSON.stringify(o);
  writeFileSync(f, [
    L({ type: 'user', timestamp: '2026-11-26T09:00:00.000Z', message: { content: 'do the 4' } }),
    L({ type: 'user', timestamp: '2026-11-26T09:00:01.000Z', message: { content: [{ type: 'tool_result', content: 'x' }] } }),
    L({ type: 'assistant', timestamp: '2026-11-26T09:05:00.000Z', message: { content: [{ type: 'text', text: 'done.\nSTATUS: done — merged' }] } }),
    L({ type: 'user', isMeta: true, timestamp: '2026-11-26T09:06:00.000Z', message: { content: 'meta' } }),
  ].join('\n'));
  const r = await timelineOf(f);
  assert.deepEqual(r.map((x) => [x.kind, x.text]), [['prompt', 'do the 4'], ['status', 'done — merged']]);
  assert.deepEqual(await timelineOf(pjoin(d, 'none.jsonl')), []);
});
