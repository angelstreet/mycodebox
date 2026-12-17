// OpenCode as a dashboard agent (owner 2026-12-01): free OpenRouter models only. The screens are made up, in the shape OpenCode 1.18.32 draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { launchArgs, startModel, OPENCODE_MODELS, DEFAULT_MODELS } from '../new-session.js';
import { launchConfig, hasBypass } from '../launch-config.js';
import { opencodeConfig, opencodeModel, OPENCODE_INSTRUCTIONS } from '../opencode-config.js';
import { mentionAsPath } from '../send-verify.js';
import { agentFromArgs, interactiveAgentOf, scriptBusyOf, shouldRefuse } from '../api-extras.js';
import { typedDraft, promptDraft } from '../send-journal.js';
import { findWaitReason, dialogRows, liveState } from '../pane-state.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const FOOT = '▀'.repeat(60);
const box = (typed, under) => [...['', ...typed, '', 'Build · Demo (free) OpenRouter'].map((l) => `  ┃  ${l}`), `  ╹${FOOT}`, ...under].join('\n');
const keys = ['            tab agents  ctrl+p commands', '  /tmp/demo   1.0'];
const reply = ['  ┃  Say what the old screen said: Press Enter to', '  ┃  continue.', '', '     Press Enter to continue is what the old screen said.', '     ▣  Build · Demo (free) · 3s', ''];
const SCREENS = {
  idle: box(['Ask anything… "A question"'], keys),
  draft: box(['Run the demo, then', 'say hello.'], keys),
  working: [...reply, box([''], ['   ⬝⬝⬝  esc interrupt        ctrl+p commands'])].join('\n'),
  done: [...reply, box([''], ['   /tmp/demo      8K (1%)  ctrl+p commands'])].join('\n'),
};
const screen = (n) => SCREENS[n];
const tail = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-15);

test('the Go plan list, the flash under its 1214 name (owner 2026-12-17): the agent never calls OpenRouter', () => {
  assert.equal(OPENCODE_MODELS.length, 6);
  assert.equal(OPENCODE_MODELS[0], 'deepseek/deepseek-v4.1-flash-1214:free');
  assert.equal(OPENCODE_MODELS[1], 'deepseek/deepseek-v4.1-flash-1214');
  assert.equal(OPENCODE_MODELS[2], 'z-ai/glm-5.3-flash:free');
  assert.equal(OPENCODE_MODELS[3], 'z-ai/glm-5.3-flash');
  assert.equal(OPENCODE_MODELS[4], 'z-ai/glm-5.4');
  assert.equal(OPENCODE_MODELS[5], 'nvidia/nemotron-3.5-super-vl:free');
  assert.ok(!OPENCODE_MODELS.some((m) => m.includes('ernie')));
  assert.equal(new Set(OPENCODE_MODELS.map((m) => m.split('/')[0])).size, 3);
  assert.equal(startModel('opencode', null), DEFAULT_MODELS.opencode);
  assert.equal(startModel('opencode', null, 'my-opencode'), null);
  const cfg = opencodeConfig();
  assert.deepEqual(cfg.enabled_providers, ['opencode-go', 'opencode'], 'Go plan + the free tier for nemotron, never OpenRouter');
  assert.equal(cfg.provider.openrouter, undefined, 'no OpenRouter provider at all');
  assert.deepEqual(cfg.provider.opencode.whitelist, ['nemotron-3.5-super-vl-free']);
  assert.deepEqual(cfg.provider['opencode-go'].whitelist, ['deepseek-v4.1-flash', 'glm-5.3-flash', 'glm-5.4']);
  assert.equal(cfg.model, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(cfg.small_model, 'opencode-go/deepseek-v4.1-flash');
});

test('a shell session of the owner picks its own model: the same config without the whitelist', () => {
  const cfg = opencodeConfig(OPENCODE_MODELS, { whitelist: false });
  assert.equal(cfg.provider, undefined, 'no whitelist: cbsession may call any model of the plan');
  assert.deepEqual(cfg.enabled_providers, ['opencode-go', 'opencode']);
  assert.equal(cfg.model, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(cfg.permission, 'allow');
});

test('every OpenCode session, dashboard or shell, loads the answer-size rule on every turn from an absolute path', () => {
  for (const cfg of [opencodeConfig(), opencodeConfig(OPENCODE_MODELS, { whitelist: false })]) {
    assert.deepEqual(cfg.instructions, [OPENCODE_INSTRUCTIONS]);
  }
  assert.ok(OPENCODE_INSTRUCTIONS.startsWith('/'), 'the session runs in another repo: a relative path would miss');
  assert.match(readFileSync(OPENCODE_INSTRUCTIONS, 'utf8'), /Answer at the size of the question/);
});

test('every OpenCode session carries the token-discipline rules (owner 2026-12-08)', () => {
  const s = readFileSync(OPENCODE_INSTRUCTIONS, 'utf8');
  assert.match(s, /\*\*Token discipline\*\* \(owner 2026-12-08, stb-orchtnet-ui-link audit\)/);
  for (const m of ['Batch several reads or greps', 'Start lean: grep or rg first', 'Cap output at the source',
    'Hand a long verification to a subagent', 'Do not use tools the task does not need',
    'Compact or hand over before a long', 'first done message', 'Do not blind-retry']) {
    assert.ok(s.includes(m), `missing token rule: ${m}`);
  }
});

test('the launch line carries a listed model and the prompt file, never a key; another model is refused', () => {
  const cmd = launchConfig({}).commands.opencode;
  assert.ok(cmd.endsWith('/scripts/opencode-agent'));
  assert.equal(hasBypass(cmd), false);
  assert.equal(launchArgs('opencode', { model: OPENCODE_MODELS[3], promptFile: '/s/p.txt' }), ` -m 'opencode-go/glm-5.3-flash' --prompt "$(cat '/s/p.txt')"`);
  for (const model of ['z-ai/glm-5.2', 'anthropic/claude-opus', 'openrouter/auto', "x'; rm -rf /"]) assert.throws(() => launchArgs('opencode', { model }), /invalid model/);
});

test('a saved selection of the OpenRouter era, and of the first Go list, still runs on the Go plan', () => {
  assert.equal(launchArgs('opencode', { model: 'deepseek/deepseek-v4.1-flash:free' }), " -m 'opencode-go/deepseek-v4.1-flash'");
  assert.equal(launchArgs('opencode', { model: 'z-ai/glm-5.3-flash' }), " -m 'opencode-go/glm-5.3-flash'");
  assert.equal(launchArgs('opencode', { model: 'nvidia/nemotron-3.5-super-vl:free' }), " -m 'opencode/nemotron-3.5-super-vl-free'");
  assert.equal(launchArgs('opencode', { model: 'openrouter/deepseek/deepseek-v4.1-flash' }), " -m 'opencode-go/deepseek-v4.1-flash'");
  assert.equal(launchArgs('opencode', { model: 'opencode-go/glm-5.4' }), " -m 'opencode-go/glm-5.4'");
  assert.equal(launchArgs('opencode', { model: 'opencode-go/glm-5.3-flash:free' }), " -m 'opencode-go/glm-5.3-flash'");
});

test('the launcher hands OpenCode the Go key and never the router key, and holds it to the listed models', () => {
  const dir = tmp('oc-');
  writeFileSync(join(dir, 'env'), 'OTHER_SECRET=nope\nOPENROUTER_API_KEY="fake-router-key"\n');
  writeFileSync(join(dir, 'bin'), '#!/bin/sh\nprintf "%s|%s|%s|%s|%s\\n" "${OPENCODE_API_KEY:-unset}" "${OPENROUTER_API_KEY:-unset}" "${OTHER_SECRET:-unset}" "$OPENCODE_DISABLE_CLAUDE_CODE" "$*"\nprintf "%s\\n" "$OPENCODE_CONFIG_CONTENT"\n');
  chmodSync(join(dir, 'bin'), 0o755);
  const env = { PATH: process.env.PATH, HOME: dir, GHOSTY_ENV_FILE: join(dir, 'env'), OPENCODE_BIN: join(dir, 'bin') };
  const [first, cfg] = execFileSync(join(root, 'scripts/opencode-agent'), ['-m', 'x'], { env, encoding: 'utf8' }).split('\n');
  assert.equal(first, 'unset|unset|unset|1|-m x', 'the router key never reaches an OpenCode session');
  assert.deepEqual(JSON.parse(cfg), opencodeConfig());
  assert.equal(JSON.parse(cfg).permission, 'allow', 'the launched process allows every permission, including external directories');
  writeFileSync(join(dir, 'env'), 'OPENCODE_API_KEY="fake-go-key"\n');
  writeFileSync(join(dir, 'bin'), '#!/bin/sh\nprintf "%s|%s" "$OPENCODE_API_KEY" "${OPENROUTER_API_KEY:-unset}"\n');
  assert.equal(execFileSync(join(root, 'scripts/opencode-agent'), [], { env, encoding: 'utf8' }), 'fake-go-key|unset');
});

test('an OpenCode pane is an agent pane; `opencode run` is a script', () => {
  assert.equal(agentFromArgs('/home/u/.local/bin/opencode -m openrouter/a/b:free')?.agent, 'opencode');
  const table = (args) => ({ children: new Map([[1, [2]]]), args: new Map([[1, '-bash'], [2, args]]) });
  assert.equal(interactiveAgentOf(1, table('opencode --prompt hi')), true);
  assert.equal(shouldRefuse({ by: 'manager-agent', live: agentFromArgs('opencode') }), null);
  assert.equal(scriptBusyOf(1, table('opencode run hello')), true);
  assert.equal(interactiveAgentOf(1, table('opencode run hello')), false);
});

test('working while "esc interrupt" shows; a reply quoting a prompt is not a question', () => {
  const state = (n) => liveState({ offline: false, agent: 'opencode', tail: tail(screen(n)), now: 1e12 }).state;
  assert.equal(state('working'), 'working');
  assert.equal(state('idle'), 'idle');
  assert.match(screen('done'), /Press Enter to continue/);
  assert.equal(state('done'), 'idle');
  assert.equal(findWaitReason(dialogRows(tail(screen('done')), 'opencode')), null);
});

test('the input box: unsent words are a draft, the placeholder and the earlier turns are not', () => {
  for (const n of ['idle', 'working', 'done']) assert.equal(typedDraft(screen(n)), null, n);
  assert.match(typedDraft(screen('draft')), /^Run the demo, then\nsay hello\.$/);
  assert.equal(promptDraft(screen('done')), '');
});

test('DeepSeek launches through the Go plan, including saved dashboard selections', () => {
  assert.equal(opencodeModel(OPENCODE_MODELS[0]), 'opencode-go/deepseek-v4.1-flash');
  for (const model of [OPENCODE_MODELS[0], 'opencode-go/deepseek-v4.1-flash']) {
    assert.equal(launchArgs('opencode', { model }), " -m 'opencode-go/deepseek-v4.1-flash'");
  }
  assert.equal(opencodeModel(OPENCODE_MODELS[4]), 'opencode-go/glm-5.4');
});

test('an upload reaches an OpenCode session as a plain path: its @-picker searches the project folder only', () => {
  // OpenCode resolves an @-mention inside the project folder only. An upload outside it matches nothing
  // ("No matching items"), so the message is never sent and the session sits empty (owner, 2026-12-03).
  assert.equal(mentionAsPath('see @/home/u/.ghosty/uploads/1-a.png'), 'see /home/u/.ghosty/uploads/1-a.png');
  const s = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(s, /if \(await agentOfPane\(session\) === 'opencode'\) text = mentionAsPath\(text\);/);   // a later message
  assert.match(s, /agent === 'opencode'[^?]*\? mentionAsPath\(prompt\) : prompt/);   // the first message
});
