// bots-shared.js: the shared + own merge of the Hermes bots (TASK-280 Phase S). Pure: no host, no state.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../bots-shared.js';

const shared = () => S.defaultShared();
const repoBot = (extra = {}) => ({ id: 'codebox', label: 'Codebox bot', type: 'hermes', repo: { github: 'acme/mycodebox', clone: '~/hermes/work/repos/mycodebox' }, ...extra });

test('the seed is valid, read-only, and holds the model chain with the Sonnet slot disabled', () => {
  const s = shared();
  assert.deepEqual(S.validateShared(s), []);
  assert.equal(s.readOnly, true);
  assert.equal(s.skillsDir, '~/hermes/shared/skills');
  assert.deepEqual(s.models.main, { provider: 'minimax', model: 'MiniMax-M3' });
  assert.deepEqual(s.models.fallbacks.map((f) => [f.model, f.enabled]), [['MiniMax-M3.1-Flash', true], ['claude-sonnet-5-5', false]]);
  // no address, key or host name in the seed
  assert.doesNotMatch(JSON.stringify(s), /\d+\.\d+\.\d+\.\d+|ts\.net|key=|sk-[a-z0-9]/i);
});

test('model chain: main, then enabled fallbacks only; the bot model replaces main and is marked own', () => {
  const s = shared();
  const a = S.profileApply(s, repoBot());
  assert.deepEqual(a.set.model, { default: 'MiniMax-M3', provider: 'minimax' });
  assert.deepEqual(a.set.fallback_providers, [{ provider: 'minimax', model: 'MiniMax-M3.1-Flash' }]);
  assert.equal(a.set['agent.api_max_retries'], 1);
  assert.equal(S.modelChain(s, repoBot()).source, 'shared');
  assert.equal(S.modelChain(s, repoBot({ model: 'MiniMax-M3' })).source, 'shared');
  const own = S.modelChain(s, repoBot({ model: 'MiniMax-M2.7-highspeed' }));
  assert.deepEqual([own.main.model, own.source], ['MiniMax-M2.7-highspeed', 'own']);
  // the owner says yes to Sonnet later: one flag, the slot joins the chain
  s.models.fallbacks[1].enabled = true;
  assert.deepEqual(S.profileApply(s, repoBot()).set.fallback_providers.map((f) => f.model), ['MiniMax-M3.1-Flash', 'claude-sonnet-5-5']);
});

test('tools: shared list + own switches; write toolsets blocked while read-only; legacy full lists become switches', () => {
  const s = shared();
  const v = (b) => Object.fromEntries(S.toolsetView(s, b).map((t) => [t.id, `${t.on ? 'on' : 'off'}/${t.source}`]));
  const base = v(repoBot());
  assert.equal(base.todo, 'on/shared'); assert.equal(base.vision, 'on/shared'); assert.equal(base.web, 'off/shared'); assert.equal(base.terminal, 'off/blocked'); assert.equal(base.file, 'off/blocked');
  const own = v(repoBot({ toolsetsOn: ['web', 'terminal'], toolsetsOff: ['memory'] }));
  assert.deepEqual([own.web, own.memory, own.terminal], ['on/own', 'off/own', 'off/blocked']);
  // the owner lifts read-only on the Shared row: the bot's own switch then decides
  assert.equal(S.toolsetView({ ...s, readOnly: false }, repoBot({ toolsetsOn: ['terminal'] })).find((t) => t.id === 'terminal').source, 'own');
  // a record from before Phase S (a full toolsets list) reads as the same switches
  assert.deepEqual(S.overridesFrom(s, ['todo', 'web']), { on: ['web'], off: ['memory', 'session_search', 'skills', 'vision'] });
  assert.equal(v(repoBot({ toolsets: ['todo', 'web'] })).memory, 'off/own');
  assert.equal(v(repoBot({ toolsets: ['todo', 'memory', 'session_search', 'skills'] })).memory, 'on/shared');
});

test('connectors: shared + own, own id wins, off per bot, {repo}/{clone} need the bot repo, disabled slots stay off', () => {
  const s = shared();
  const rows = (b) => S.connectorView(s, b).map((c) => `${c.id}:${c.source}:${c.on ? 'on' : c.off}`);
  assert.deepEqual(rows({ id: 'plain' }), ['housedocs:shared:on', 'github:shared:repo', 'langfuse:shared:disabled']);
  assert.deepEqual(rows(repoBot()), ['housedocs:shared:on', 'github:shared:on', 'langfuse:shared:disabled']);
  const repo = { id: 'repo', label: 'Repo', kind: 'fs', roots: [{ name: 'repo', path: '{clone}' }], git: true };
  const ownDocs = { id: 'housedocs', label: 'Own house docs', kind: 'fs', roots: [{ name: 'house', path: '~/hermes/work/docs' }] };
  assert.deepEqual(rows(repoBot({ connectors: [repo, ownDocs], connectorsOff: ['github'] })), ['github:shared:bot', 'langfuse:shared:disabled', 'repo:own:on', 'housedocs:own:on']);
  assert.deepEqual(S.effectiveToolsets(s, repoBot({ connectors: [repo] })), ['todo', 'memory', 'session_search', 'skills', 'vision', 'mcp-housedocs', 'mcp-github', 'mcp-repo']);
});

test('mcp entries: the read-only script, placeholders filled, no shell anywhere', () => {
  const b = repoBot();
  const fsE = S.mcpEntry({ id: 'repo', kind: 'fs', roots: [{ name: 'repo', path: '{clone}' }], git: true }, b);
  assert.deepEqual(fsE.args, ['${HOME}/hermes/shared/bin/mcb_ro_mcp.py', 'fs', '--root', 'repo=~/hermes/work/repos/mycodebox', '--git']);
  assert.equal(fsE.command, 'python3');
  assert.deepEqual(S.mcpEntry({ id: 'github', kind: 'gh', repo: '{repo}' }, b).args.slice(1), ['gh', '--repo', 'acme/mycodebox']);
  assert.deepEqual(S.mcpEntry({ id: 'api', kind: 'http', base: 'http://dash.example:7777', allow: ['/api/health', '/api/leases*'] }, b).args.slice(1),
    ['http', '--base', 'http://dash.example:7777', '--allow', '/api/health', '--allow', '/api/leases*']);
  const a = S.profileApply(S.defaultShared(), b);
  assert.deepEqual(Object.keys(a.set.mcp_servers), ['housedocs', 'github']);   // langfuse is a disabled slot: not written
  assert.deepEqual(a.set['skills.external_dirs'], ['~/hermes/shared/skills']);
  assert.equal(a.profile, 'mcb-codebox');
});

test('personality: shared base + own additions', () => {
  const s = shared();
  assert.equal(S.soulOf({ soul: 'Base.' }, {}), 'Base.\n');
  assert.equal(S.soulOf({ soul: 'Base.' }, { soulOwn: '  Codebox only.  ' }), 'Base.\n\n## This bot\n\nCodebox only.\n');
  assert.match(S.profileApply(s, repoBot({ soulOwn: 'X' })).soul, /^You are one of the owner's mycodebox bots[\s\S]*## This bot\n\nX\n$/);
});

test('validation refuses what would reach outside: bad paths, URLs, kinds, ids, duplicates', () => {
  const bad = (c) => S.validateConnector(c).length > 0;
  assert.ok(bad({ id: 'a', label: 'A', kind: 'fs', roots: [{ name: 'r', path: '/etc' }] }));
  assert.ok(bad({ id: 'a', label: 'A', kind: 'fs', roots: [{ name: 'r', path: '~/hermes/../.ssh' }] }));
  assert.ok(bad({ id: 'a', label: 'A', kind: 'gh', repo: 'acme/x; rm -rf ~' }));
  assert.ok(bad({ id: 'a', label: 'A', kind: 'http', base: 'file:///etc', allow: ['/x'] }));
  assert.ok(bad({ id: 'a', label: 'A', kind: 'http', base: 'http://h', allow: ['/a/../b'] }));
  assert.ok(bad({ id: 'a', label: 'A', kind: 'shell' }));
  assert.ok(bad({ id: 'A-1', label: 'A', kind: 'gh', repo: '{repo}' }));
  assert.ok(!bad({ id: 'a', label: 'A', kind: 'http', base: 'http://h:7777', allow: ['/api/leases*'] }));
  const s = shared();
  assert.match(S.validateShared({ ...s, connectors: [s.connectors[0], s.connectors[0]] }).join(), /duplicate/);
  assert.match(S.validateShared({ ...s, skillsDir: '/tmp' }).join(), /skillsDir/);
  assert.match(S.validateShared({ ...s, toolsets: ['bogus'] }).join(), /toolsets/);
  assert.deepEqual(S.validateOwn(repoBot({ toolsetsOn: ['web'], connectorsOff: ['github'], soulOwn: 'x' })), []);
  assert.match(S.validateOwn({ repo: { github: 'acme/x', clone: '~/hermes/home' } }).join(), /repo.clone/);
  assert.throws(() => S.profileApply(s, { id: '../x' }), /invalid bot id/);
});

test('shared patch: only known keys, toolsets in canonical order, invalid refused', () => {
  const s = shared();
  const p = S.sharedPatch(s, { toolsets: ['skills', 'todo'], soul: 'New base.', other: 1 });
  assert.equal(p.ok, true);
  assert.deepEqual(p.patch.toolsets, ['todo', 'skills']);
  assert.equal(p.patch.other, undefined);
  assert.equal(S.sharedPatch(s, { toolsets: ['todo', 'nope'] }).ok, false);
  assert.equal(S.sharedPatch(s, { models: { main: { provider: 'minimax', model: 'bad model!' }, fallbacks: [] } }).ok, false);
});

test('a read token: only an MCB_RO_* env NAME is stored; the entry asks Hermes to fill it; the host is asked if it is set', () => {
  const ok = { id: 'vptapi', label: 'VPT', kind: 'http', base: 'https://vpt.example', allow: ['/server/health'], auth: { env: 'MCB_RO_VPT', scheme: 'Bearer', allow: ['/server/devices*'] } };
  assert.deepEqual(S.validateConnector(ok), []);
  const bad = (auth) => S.validateConnector({ ...ok, auth }).join();
  assert.match(bad({ ...ok.auth, env: 'MINIMAX_API_KEY' }), /MCB_RO_/);           // no other secret on the VM can be sent
  assert.match(bad({ ...ok.auth, token: 'abc' }), /never put a token here/);
  assert.match(bad({ ...ok.auth, header: 'Cookie' }), /header/);
  assert.match(bad({ ...ok.auth, allow: [] }), /auth.allow/);
  assert.deepEqual(S.validateConnector({ ...ok, allow: [] }), []);                 // token-only paths are fine
  const e = S.mcpEntry(ok, {});
  assert.deepEqual(e.args.slice(1), ['http', '--base', 'https://vpt.example', '--allow', '/server/health', '--auth-env', 'MCB_RO_VPT', '--auth-allow', '/server/devices*', '--auth-scheme', 'Bearer']);
  assert.deepEqual(e.env, { MCB_RO_VPT: '${MCB_RO_VPT}' });
  const s = S.defaultShared();
  const a = S.profileApply(s, { ...repoBot(), connectors: [ok] });
  assert.deepEqual(a.checkEnv, ['MCB_RO_VPT']);
  assert.deepEqual(S.profileApply(s, repoBot()).checkEnv, []);
});
