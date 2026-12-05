import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { credentialFile, credentialPresent, gatewayCommand, gatewayResumeArgs, liveRegistry, seatRefusal } from '../unified-launch.js';
import { buildRegistry } from '../unified-seats.js';

// A fake home with an API key file (0600) and a signed-in mcode; nothing under the real home is touched.
function fakeHome() {
  const home = tmp('unified-launch-home-');
  mkdirSync(join(home, '.config', 'anthropic'), { recursive: true });
  writeFileSync(join(home, '.config', 'anthropic', 'individual.key'), 'synthetic-key\n', { mode: 0o600 });
  writeFileSync(join(home, '.config', 'anthropic', 'open.key'), 'synthetic-key\n', { mode: 0o644 });
  writeFileSync(join(home, '.config', 'anthropic', 'openrouter.key'), 'synthetic-or-key\n', { mode: 0o600 });
  mkdirSync(join(home, '.minimax', 'auth', 'prod', 'en', 'mcode-public'), { recursive: true });
  writeFileSync(join(home, '.minimax', 'auth', 'prod', 'en', 'mcode-public', 'auth-state.json'), JSON.stringify({ status: 'authenticated' }));
  return home;
}

const config = {
  enabled: true,
  seats: {
    'minimax:main': { enabled: true },
    'openrouter:main': { enabled: true },
    'codex:main': { enabled: true, mode: 'gateway', executor: 'claude-code-proxy', provider: 'codex', billing: 'subscription', baseUrl: 'http://127.0.0.1:18765', models: ['gpt-6-sol'], credentialRef: 'env:PROXY' },
    'anthropic-api:seat-a': { enabled: true, mode: 'gateway', executor: 'anthropic-api-key', provider: 'anthropic-api', billing: 'metered', baseUrl: 'https://api.anthropic.com', credentialRef: 'anthropic-key:individual', models: ['claude-sonnet-4-6'] },
  },
};

test('credentials: a key file must be private and non-empty; the MiniMax login is read from its state only', () => {
  const home = fakeHome();
  assert.equal(credentialFile('anthropic-key:individual', { home }), join(home, '.config', 'anthropic', 'individual.key'));
  assert.equal(credentialFile('anthropic-key:open', { home }), null, 'a group/world-readable key is refused');
  assert.equal(credentialFile('anthropic-key:missing', { home }), null);
  assert.equal(credentialPresent('mcode-login:en', { home }), true);
  assert.equal(credentialPresent('mcode-login:cn', { home }), false);
});

test('gatewayCommand tags the seat, writes the helper settings (0600) and never puts a secret in the command', () => {
  const home = fakeHome();
  const stateDir = tmp('unified-launch-state-');
  const reg = buildRegistry({ config, credentialPresent: (ref) => credentialPresent(ref, { home }), proxyHealthy: true });
  const seat = (id) => reg.seats.find((s) => s.id === id);

  const mm = gatewayCommand({ seat: seat('minimax:main'), name: 's1', model: 'minimax/MiniMax-M3', stateDir, claudeCommand: 'claude', extraArgs: ' "$(cat /p)"', home, nodePath: '/usr/bin/node' });
  assert.equal(mm.model, 'MiniMax-M3[1m]');   // the 1M tag: Claude Code then uses the real window
  assert.match(mm.cmd, /GHOSTY_UNIFIED_SEAT='minimax:main'/);
  assert.match(mm.cmd, /--model 'MiniMax-M3\[1m\]' "\$\(cat \/p\)"$/);
  assert.match(mm.cmd, /CLAUDE_CODE_AUTO_COMPACT_WINDOW=1000000 /);
  const helper = JSON.parse(readFileSync(join(stateDir, 'unified-s1.settings.json'), 'utf8')).apiKeyHelper;
  assert.match(helper, /^MCODE_TOKEN_REGION=en "\/usr\/bin\/node" ".*scripts\/mcode-token\.js"$/);

  const api = gatewayCommand({ seat: seat('anthropic-api:seat-a'), name: 's2', stateDir, claudeCommand: 'claude', home });
  assert.equal(api.model, 'claude-sonnet-4-6');
  assert.match(api.cmd, /GHOSTY_UNIFIED_SEAT='anthropic-api:seat-a'/);
  assert.doesNotMatch(api.cmd, /synthetic-key/);
  assert.match(readFileSync(join(stateDir, 'unified-s2.settings.json'), 'utf8'), /individual\.key/);

  // OpenRouter (owner 2026-12-03): its own endpoint, the key read from the protected file by the child shell, a 128k context.
  const or = gatewayCommand({ seat: seat('openrouter:main'), name: 's4', model: 'deepseek/deepseek-v4.1-flash', stateDir, claudeCommand: 'claude', home });
  assert.equal(or.model, 'deepseek/deepseek-v4.1-flash');
  assert.match(or.cmd, /GHOSTY_UNIFIED_SEAT='openrouter:main'/);
  assert.match(or.cmd, /ANTHROPIC_BASE_URL='https:\/\/openrouter\.ai\/api'/);
  assert.match(or.cmd, /CLAUDE_CODE_AUTO_COMPACT_WINDOW=131072/);
  assert.match(or.cmd, /openrouter\.key/);
  assert.doesNotMatch(or.cmd, /synthetic-or-key/);
  assert.equal(gatewayCommand({ seat: seat('openrouter:main'), name: 's5', model: 'not/listed', stateDir, claudeCommand: 'claude', home }).model, 'google/gemma-4-26b-a4b-it:free', 'an unlisted model falls back to the seat\'s first');

  const cx = gatewayCommand({ seat: seat('codex:main'), name: 's3', stateDir, claudeCommand: 'claude', home });
  assert.match(cx.cmd, /ANTHROPIC_BASE_URL='http:\/\/127\.0\.0\.1:18765'/);
  assert.match(cx.cmd, /GHOSTY_UNIFIED_SEAT='codex:main'/);
});

test('seatRefusal says why a seat cannot take a new session', () => {
  const home = fakeHome();
  const off = buildRegistry({ config: { ...config, enabled: false }, credentialPresent: () => true, proxyHealthy: true });
  assert.match(seatRefusal(off, 'minimax:main'), /turned off/);
  const noBridge = buildRegistry({ config, credentialPresent: (ref) => credentialPresent(ref, { home }), proxyHealthy: false });
  assert.match(seatRefusal(noBridge, 'codex:main'), /not ready: The claude-code-proxy bridge is not reachable/);
  assert.equal(seatRefusal(noBridge, 'minimax:main'), null);
  assert.match(seatRefusal(noBridge, 'claude:seat-a'), /not a gateway seat/);
  assert.match(seatRefusal(noBridge, 'nope:x'), /no seat/);
});

test('liveRegistry reads the registry file from the given state dir and probes the bridge', async () => {
  const home = fakeHome();
  const stateDir = tmp('unified-launch-live-');
  writeFileSync(join(stateDir, 'unified-sessions.json'), JSON.stringify(config));
  const up = await liveRegistry({ stateDir, home, fetchImpl: async () => ({ ok: true }) });
  assert.equal(seatRefusal(up, 'codex:main'), null);
  const down = await liveRegistry({ stateDir, home, fetchImpl: async () => { throw new Error('refused'); } });
  assert.notEqual(seatRefusal(down, 'codex:main'), null);
  const none = await liveRegistry({ stateDir: tmp('unified-launch-empty-'), home, fetchImpl: async () => ({}) });
  assert.match(seatRefusal(none, 'minimax:main'), /turned off/);
});

test('gatewayResumeArgs resumes a parked conversation only when its transcript is in ~/.claude (owner 2026-12-06)', () => {
  const home = tmp('gw-resume-');
  const id = '4a94012d-1f73-43db-a10d-134e312d6723';
  assert.equal(gatewayResumeArgs(id, { home }), '');   // no ~/.claude/projects at all
  mkdirSync(join(home, '.claude', 'projects', '-repo'), { recursive: true });
  assert.equal(gatewayResumeArgs(id, { home }), '');   // transcript elsewhere (another account's config dir)
  writeFileSync(join(home, '.claude', 'projects', '-repo', `${id}.jsonl`), '{}\n');
  assert.equal(gatewayResumeArgs(id, { home }), ` --resume ${id}`);
  assert.equal(gatewayResumeArgs('not-a-uuid; rm -rf /', { home }), '');
  assert.equal(gatewayResumeArgs(null, { home }), '');
});
