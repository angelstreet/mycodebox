// bots-shared.js: the shared + own merge of the Hermes bots (TASK-280 Phase S). Pure: no host, no state.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../bots-shared.js';
import { settingsPatch } from '../bots-model.js';

const shared = () => S.defaultShared();
const repoBot = (extra = {}) => ({ id: 'codebox', label: 'Codebox bot', type: 'hermes', repo: { github: 'acme/mycodebox', clone: '~/hermes/work/repos/mycodebox' }, ...extra });

test('the seed is valid, read-only, and holds the model chain with the Sonnet slot disabled', () => {
  const s = shared();
  assert.deepEqual(S.validateShared(s), []);
  assert.equal(s.readOnly, true);
  assert.equal(s.skillsDir, '~/hermes/shared/skills');
  assert.deepEqual(s.models.main, { provider: 'minimax', model: 'MiniMax-M3' });
  assert.deepEqual(s.models.fallbacks.map((f) => [f.model, f.enabled]), [['MiniMax-M3.1-Flash', true], ['deepseek-v4.1-flash', true], ['claude-sonnet-5-5', false]]);
  // a rate limit is account-wide: the chain needs a provider other than the main one
  assert.ok(S.modelChain(s).fallbacks.some((f) => f.enabled && f.provider !== s.models.main.provider));
  // no address, key or host name in the seed
  assert.doesNotMatch(JSON.stringify(s), /\d+\.\d+\.\d+\.\d+|ts\.net|key=|sk-[a-z0-9]/i);
});

test('codebox connector: inert until the bot is listed in bots-gate.json; a listed bot is not, and the server is written anyway', () => {
  const s = shared();
  s.connectors = [...s.connectors, { id: 'codebox', label: 'codebox (run, lease, ship)', kind: 'codebox', target: 'user@host' }];
  const row = (b, gate) => S.connectorView(s, b, gate).find((c) => c.id === 'codebox');
  assert.equal(row({ id: 'ops' }, null).inert, undefined);   // not checked (a pure caller without the gate file)
  assert.equal(row({ id: 'ops' }, new Set(['codebox', 'vpt'])).inert, 'gate');
  assert.deepEqual([row({ id: 'ops' }, new Set(['ops'])).on, row({ id: 'ops' }, new Set(['ops'])).inert], [true, undefined]);
  assert.equal(row({ id: 'vpt' }, ['vpt']).inert, undefined);   // an array works too
  // an own codebox connector is marked the same way, and an off one keeps its own reason
  const own = { id: 'codebox', label: 'own', kind: 'codebox', target: 'user@host' };
  assert.equal(S.connectorView(s, { id: 'ops', connectors: [own] }, new Set()).find((c) => c.id === 'codebox').inert, 'gate');
  assert.deepEqual(['on', 'off', 'inert'].map((k) => S.connectorView(s, { id: 'ops', connectorsOff: ['codebox'] }, new Set()).find((c) => c.id === 'codebox')[k]), [false, 'bot', 'gate']);
  // the profile still gets the server: the gate, not the setup, is what refuses a call
  assert.ok(S.profileApply(s, { id: 'ops' }).set.mcp_servers.codebox);
});

test('model chain: main, then enabled fallbacks only; the bot model replaces main and is marked own', () => {
  const s = shared();
  const a = S.profileApply(s, repoBot());
  assert.deepEqual(a.set.model, { default: 'MiniMax-M3', provider: 'minimax' });
  assert.deepEqual(a.set.fallback_providers, [{ provider: 'minimax', model: 'MiniMax-M3.1-Flash' },
    { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }]);
  assert.equal(a.set['agent.api_max_retries'], 2);   // also the fallback-restart budget: 2 enabled rungs
  assert.deepEqual(a.seedEnv, ['MINIMAX_API_KEY', 'OPENCODE_GO_API_KEY']);   // names only: the host seeds a missing key
  assert.ok(!a.seedEnv.includes('ANTHROPIC_API_KEY'));   // a disabled rung's key is not seeded
  assert.equal(a.set['approvals.mcp_reload_confirm'], false);   // mycodebox issues /reload mcp itself, without a prompt
  assert.equal(S.modelChain(s, repoBot()).source, 'shared');
  assert.equal(S.modelChain(s, repoBot({ model: 'MiniMax-M3' })).source, 'shared');
  const own = S.modelChain(s, repoBot({ model: 'MiniMax-M2.7-highspeed' }));
  assert.deepEqual([own.main.model, own.source], ['MiniMax-M2.7-highspeed', 'own']);
  // the owner says yes to Sonnet later: one flag, the slot joins the chain
  s.models.fallbacks.find((f) => f.provider === 'anthropic').enabled = true;
  assert.deepEqual(S.profileApply(s, repoBot()).set.fallback_providers.map((f) => f.model), ['MiniMax-M3.1-Flash', 'deepseek-v4.1-flash', 'claude-sonnet-5-5']);
  assert.ok(S.profileApply(s, repoBot()).seedEnv.includes('ANTHROPIC_API_KEY'));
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
  // the host says the repo copy is not there: the fs connector on {clone} is off, the gh one only needs owner/name
  const away = Object.fromEntries(S.connectorView(s, repoBot({ connectors: [repo] }), null, { repoReady: false }).map((c) => [c.id, c.on ? 'on' : c.off]));
  assert.deepEqual([away.repo, away.github, away.housedocs], ['clone', 'on', 'on']);
  assert.deepEqual(S.effectiveToolsets(s, repoBot({ connectors: [repo] })), ['todo', 'memory', 'session_search', 'skills', 'vision', 'mcp-housedocs', 'mcp-github', 'mcp-repo']);
});

test('attachments: the first fs connector on also reads the bot\'s uploaded files, as a read-only root', () => {
  const s = shared();
  const host = S.connectorView(s, repoBot()).find((c) => c.id === 'housedocs');
  assert.equal(host.uploads, true);
  assert.deepEqual(S.mcpEntry(host, repoBot()).args,
    ['${HOME}/hermes/shared/bin/mcb_ro_mcp.py', 'fs', '--root', 'house=~/hermes/shared/docs', '--root', 'uploads=~/hermes/work/codebox/uploads']);
  assert.ok(S.profileApply(s, repoBot()).set.mcp_servers.housedocs.args.includes('uploads=~/hermes/work/codebox/uploads'));
  // no fs connector on: no root; another fs connector on carries it instead of nothing
  assert.ok(!S.connectorView(s, repoBot({ connectorsOff: ['housedocs'] })).some((c) => c.uploads));
  const docs = { id: 'docs', label: 'Docs', kind: 'fs', roots: [{ name: 'docs', path: '~/hermes/work/docs' }] };
  assert.equal(S.connectorView(s, repoBot({ connectorsOff: ['housedocs'], connectors: [docs] })).find((c) => c.id === 'docs').uploads, true);
  // a root the owner already named uploads is left alone (one folder per root name)
  const clash = { ...docs, roots: [{ name: 'uploads', path: '~/hermes/work/mine' }] };
  assert.ok(!S.connectorView(s, repoBot({ connectorsOff: ['housedocs'], connectors: [clash] })).some((c) => c.uploads));
  // a bot without an id (the Shared row) gets no per-bot root
  assert.ok(!S.connectorView(s, {}).some((c) => c.uploads));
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
  assert.equal(S.soulOf({ soul: 'Base.' }, {}), `Base.\n\n${S.CHOICES_BLOCK}\n\n${S.COST_BLOCK}\n`);
  assert.equal(S.soulOf({ soul: 'Base.' }, { soulOwn: '  Codebox only.  ' }), `Base.\n\n${S.CHOICES_BLOCK}\n\n${S.COST_BLOCK}\n\n## This bot\n\nCodebox only.\n`);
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

import { mergeField, reconcileBot, appliedOf, soulOf } from '../bots-shared.js';
test('mergeField: Hermes wins when only it changed; both changed = the newer; no baseline = mycodebox', () => {
  assert.deepEqual(mergeField({ base: 'a', own: 'a', theirs: 'b' }), { value: 'b', source: 'hermes' });
  assert.deepEqual(mergeField({ base: 'a', own: 'c', theirs: 'a' }), { value: 'c', source: 'own' });
  assert.deepEqual(mergeField({ base: 'a', own: 'c', theirs: 'b', ownAt: 5, theirsAt: 9 }), { value: 'b', source: 'hermes' });
  assert.deepEqual(mergeField({ base: 'a', own: 'c', theirs: 'b', ownAt: 9, theirsAt: 5 }), { value: 'c', source: 'own' });
  assert.deepEqual(mergeField({ base: undefined, own: 'c', theirs: 'b' }), { value: 'c', source: 'own' });
  assert.deepEqual(mergeField({ base: 'a', own: 'a', theirs: undefined }), { value: 'a', source: 'own' });
});
test('reconcileBot: a Hermes edit of the model and the personality is taken in; the startup push never overwrites it', async () => {
  const shared = { soul: 'Base rules.', models: { main: { provider: 'minimax', model: 'MiniMax-M3' }, fallbacks: [] }, toolsets: [], connectors: [] };
  const bot = { id: 'ops', soulOwn: 'Short.' };
  const applied = appliedOf(shared, bot);
  assert.equal(applied.soul.length, 40);
  const sh1 = (await import('node:crypto')).createHash('sha1').update(`Base rules.\n\n${S.CHOICES_BLOCK}\n\n${S.COST_BLOCK}\n\n## This bot\n\nShort.\n`).digest('hex'); assert.equal(applied.soul, sh1);
  const TEXT = `Base rules.\n\n${S.CHOICES_BLOCK}\n\n${S.COST_BLOCK}\n\n## This bot\n\nShort.\n`;
  const b = { ...bot, applied };
  assert.deepEqual(reconcileBot(shared, b, { model: 'MiniMax-M3', soul: TEXT }).pulled, []);
  const r = reconcileBot(shared, b, { model: 'MiniMax-M2', soul: `Base rules.\n\n${S.CHOICES_BLOCK}\n\n${S.COST_BLOCK}\n\n## This bot\n\nVery short.\n`, modelAt: 1, soulAt: 1 });
  assert.deepEqual(r.pulled, ['model', 'personality']);
  assert.equal(r.bot.model, 'MiniMax-M2'); assert.equal(r.bot.soulOwn, 'Very short.'); assert.ok(!r.bot.soulFull);
  assert.equal(reconcileBot(shared, b, { model: 'MiniMax-M3', soul: 'Whole new text', soulAt: 1 }).bot.soulFull, true);
  assert.equal(soulOf(shared, { soulOwn: 'Whole', soulFull: true }), `${S.CHOICES_BLOCK}\n\n${S.COST_BLOCK}\n\nWhole\n`);
  // back to the shared main model drops the own model
  assert.ok(!('model' in reconcileBot(shared, { ...b, model: 'MiniMax-M2', applied: { ...applied, model: 'MiniMax-M2' } }, { model: 'MiniMax-M3', soul: TEXT }).bot));
});

test('goals: cleaned, capped at 10, written into SOUL.md and dropped from a pull of a Hermes edit', () => {
  assert.deepEqual(settingsPatch({ goals: ['- One', '2) Two', ' ', '- '] }), { ok: true, patch: { goals: ['One', 'Two'] } });
  assert.equal(settingsPatch({ goals: Array(11).fill('g') }).ok, false);
  const shared = S.defaultShared();
  const bot = { id: 'vpt', goals: ['Keep the lab green'], soulOwn: 'Mine', repo: { github: 'o/n', clone: '~/hermes/work/repos/n' } };
  const soul = S.soulOf(shared, bot);
  assert.match(soul, /## Your goals\n\n- Keep the lab green\n\n.*docs\/goals\/README\.md.*## This bot\n\nMine\n$/s);
  assert.equal(S.soulOf(shared, { id: 'x' }), `${shared.soul.trim()}\n\n${S.CHOICES_BLOCK}\n\n${S.COST_BLOCK}\n`);
  const r = S.reconcileBot(shared, { ...bot, applied: S.appliedOf(shared, bot) }, { soul: `${soul}More from Hermes\n` });
  assert.equal(r.bot.soulOwn, 'Mine\nMore from Hermes');
});

test('choices: every SOUL.md tells the bot how to ask with buttons; a pull from Hermes drops the block', () => {
  const shared = { soul: 'Base rules.', models: { main: { provider: 'minimax', model: 'MiniMax-M3' }, fallbacks: [] }, toolsets: [], connectors: [] };
  const bot = { id: 'ops', soulOwn: 'Mine' };
  const soul = S.soulOf(shared, bot);
  assert.match(soul, /```choices\n\{"questions":/);
  assert.ok(JSON.parse(/```choices\n(.*)\n```/.exec(S.CHOICES_BLOCK)[1]).questions[0].options.length >= 2);
  const r = S.reconcileBot(shared, { ...bot, applied: S.appliedOf(shared, bot) }, { soul: `${soul}Edited\n`, soulAt: 1 });
  assert.equal(r.bot.soulOwn, 'Mine\nEdited');
  assert.doesNotMatch(r.bot.soulOwn, /mcb-choices/);
});

test('turn cost: every profile gets a cap on model calls, a wrap-up notice and a compaction point in tokens', () => {
  const s = S.defaultShared();
  const set = S.profileApply(s, { id: 'ops' }).set;
  assert.equal(set['agent.max_turns'], 60);
  assert.equal(set['agent.budget_warning_ratio'], 0.75);
  assert.equal(set['compression.threshold_tokens'], 80000);   // not half of a 1M window
  // the shared file may override each one; a value out of range falls back to the default and is refused on save
  assert.deepEqual(S.limitsOf({ limits: { maxCalls: 120, compressAtTokens: 5 } }), { maxCalls: 120, warnAt: 0.75, compressAtTokens: 80000 });
  assert.equal(S.profileApply({ ...s, limits: { maxCalls: 120 } }, { id: 'ops' }).set['agent.max_turns'], 120);
  assert.deepEqual(S.validateShared({ ...s, limits: { maxCalls: 120, warnAt: 0.5 } }), []);
  assert.deepEqual(S.validateShared({ ...s, limits: { maxCalls: 0, calls: 3 } }), ['limits.maxCalls: 5 to 500', 'limits.calls: unknown']);
  assert.equal(S.sharedPatch(s, { limits: { compressAtTokens: 1.5e6 } }).ok, false);
  assert.deepEqual(S.sharedPatch(s, { limits: { maxCalls: 40 } }).patch.limits, { maxCalls: 40 });
});

test('turn cost: every SOUL.md carries the no-polling rule; a pull from Hermes drops the block', () => {
  const shared = { soul: 'Base rules.', models: { main: { provider: 'minimax', model: 'MiniMax-M3' }, fallbacks: [] }, toolsets: [], connectors: [] };
  const bot = { id: 'ops', soulOwn: 'Mine' };
  const soul = S.soulOf(shared, bot);
  assert.match(soul, /## Keeping a turn cheap[\s\S]*Never poll/);
  assert.match(soul, /Batch\. [\s\S]*calls list of tool_call[\s\S]*one run_command joined with &&/);   // the bots sent 969 batches of exactly one call
  const r = S.reconcileBot(shared, { ...bot, applied: S.appliedOf(shared, bot) }, { soul: `${soul}Edited\n`, soulAt: 1 });
  assert.equal(r.bot.soulOwn, 'Mine\nEdited');
});
