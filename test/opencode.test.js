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
import { opencodeConfig, opencodeModel } from '../opencode-config.js';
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

test('DeepSeek V4.1 Flash and Flash Free plus glm free and paid, the first preselected', () => {
  assert.equal(OPENCODE_MODELS.length, 5);
  assert.equal(OPENCODE_MODELS[0], 'deepseek/deepseek-v4.1-flash:free');
  assert.equal(OPENCODE_MODELS[1], 'deepseek/deepseek-v4.1-flash');
  assert.equal(OPENCODE_MODELS[2], 'z-ai/glm-5.3-flash:free');
  assert.equal(OPENCODE_MODELS[3], 'z-ai/glm-5.3-flash');
  assert.equal(OPENCODE_MODELS[4], 'nvidia/nemotron-3.5-super-vl:free');
  assert.ok(!OPENCODE_MODELS.some((m) => m.includes('ernie')));
  assert.equal(new Set(OPENCODE_MODELS.map((m) => m.split('/')[0])).size, 3);
  assert.equal(startModel('opencode', null), DEFAULT_MODELS.opencode);
  assert.equal(startModel('opencode', null, 'my-opencode'), null);
  const cfg = opencodeConfig();
  assert.deepEqual(cfg.enabled_providers, ['opencode', 'openrouter']);
  assert.deepEqual(cfg.provider.opencode.whitelist, ['deepseek-v4.1-flash-free']);
  assert.deepEqual(cfg.provider.openrouter.whitelist, OPENCODE_MODELS.slice(1));
  assert.equal(cfg.small_model, 'opencode/deepseek-v4.1-flash-free');
});

test('the launch line carries a listed model and the prompt file, never a key; a paid model is refused', () => {
  const cmd = launchConfig({}).commands.opencode;
  assert.ok(cmd.endsWith('/scripts/opencode-agent'));
  assert.equal(hasBypass(cmd), false);
  assert.equal(launchArgs('opencode', { model: OPENCODE_MODELS[1], promptFile: '/s/p.txt' }), ` -m 'openrouter/${OPENCODE_MODELS[1]}' --prompt "$(cat '/s/p.txt')"`);
  for (const model of ['z-ai/glm-5.2', 'anthropic/claude-opus', 'openrouter/auto', "x'; rm -rf /"]) assert.throws(() => launchArgs('opencode', { model }), /invalid model/);
});

test('the launcher keeps provider credentials separate and holds OpenCode to the listed models', () => {
  const dir = tmp('oc-');
  writeFileSync(join(dir, 'env'), 'OTHER_SECRET=nope\nOPENROUTER_API_KEY="fake-key-123"\n');
  writeFileSync(join(dir, 'bin'), '#!/bin/sh\nprintf "%s|%s|%s|%s\\n" "$OPENROUTER_API_KEY" "${OTHER_SECRET:-unset}" "$OPENCODE_DISABLE_CLAUDE_CODE" "$*"\nprintf "%s\\n" "$OPENCODE_CONFIG_CONTENT"\n');
  chmodSync(join(dir, 'bin'), 0o755);
  const env = { PATH: process.env.PATH, HOME: dir, GHOSTY_ENV_FILE: join(dir, 'env'), OPENCODE_BIN: join(dir, 'bin') };
  const [first, cfg] = execFileSync(join(root, 'scripts/opencode-agent'), ['-m', 'x'], { env, encoding: 'utf8' }).split('\n');
  assert.equal(first, 'fake-key-123|unset|1|-m x');
  assert.deepEqual(JSON.parse(cfg), opencodeConfig());
  assert.equal(JSON.parse(cfg).permission, 'allow', 'the launched process allows every permission, including external directories');
  writeFileSync(join(dir, 'env'), 'OPENCODE_API_KEY="fake-subscription"\n');
  writeFileSync(join(dir, 'bin'), '#!/bin/sh\nprintf "%s|%s" "$OPENCODE_API_KEY" "$OPENROUTER_API_KEY"\n');
  assert.equal(execFileSync(join(root, 'scripts/opencode-agent'), [], { env, encoding: 'utf8' }), 'fake-subscription|');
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

test('DeepSeek launches through the real free OpenCode provider, including saved dashboard selections', () => {
  assert.equal(opencodeModel(OPENCODE_MODELS[0]), 'opencode/deepseek-v4.1-flash-free');
  for (const model of [OPENCODE_MODELS[0], `openrouter/${OPENCODE_MODELS[0]}`]) {
    assert.equal(launchArgs('opencode', { model }), " -m 'opencode/deepseek-v4.1-flash-free'");
  }
  assert.equal(opencodeModel(OPENCODE_MODELS[2]), `openrouter/${OPENCODE_MODELS[2]}`);
});

test('an upload reaches an OpenCode session as a plain path: its @-picker searches the project folder only', () => {
  // OpenCode resolves an @-mention inside the project folder only. An upload outside it matches nothing
  // ("No matching items"), so the message is never sent and the session sits empty (owner, 2026-12-03).
  assert.equal(mentionAsPath('see @/home/u/.ghosty/uploads/1-a.png'), 'see /home/u/.ghosty/uploads/1-a.png');
  const s = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(s, /if \(await agentOfPane\(session\) === 'opencode'\) text = mentionAsPath\(text\);/);   // a later message
  assert.match(s, /agent === 'opencode' \? mentionAsPath\(prompt\) : prompt/);   // the first message
});
