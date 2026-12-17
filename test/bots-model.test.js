// bots-model.js: status, thread store, toolset allowlist, the Hermes command builder and the output parsers (T21, T30c, T30d).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmp } from './helpers-tmp.js';
import * as M from '../bots-model.js';
import { makeTmp } from '../scripts/tmp-mark.js';

test('status: working while a turn runs, done with unread, failed until seen, idle otherwise', () => {
  assert.equal(M.statusOf({}), 'idle');
  let s = M.nextState({}, { type: 'send', thread: 't1', msgId: 'm', at: '2026-12-05T10:00:00Z' });
  assert.equal(M.statusOf(s), 'working');
  s = M.nextState(s, { type: 'reply', at: '2026-12-05T10:00:05Z' });
  assert.equal(M.statusOf(s), 'done'); assert.equal(s.unread, 1);
  s = M.nextState(s, { type: 'seen', at: '2026-12-05T10:01:00Z' });
  assert.equal(M.statusOf(s), 'idle'); assert.equal(s.unread, 0);
  s = M.nextState(M.nextState(s, { type: 'send', thread: 't1', at: 'x' }), { type: 'fail', reason: 'ssh: host unreachable', at: '2026-12-05T10:02:00Z' });
  assert.equal(M.statusOf(s), 'failed'); assert.equal(s.lastError, 'ssh: host unreachable');
  s = M.nextState(s, { type: 'seen', at: '2026-12-05T10:03:00Z' });
  assert.equal(M.statusOf(s), 'idle');
  // a reply after a failure clears it
  s = M.nextState(M.nextState({}, { type: 'fail', reason: 'x', at: 'a' }), { type: 'reply', at: 'b' });
  assert.equal(M.statusOf(s), 'done'); assert.equal(s.lastError, null);
  // seen while running keeps it working
  s = M.nextState(M.nextState({}, { type: 'send', thread: 't', at: 'a' }), { type: 'seen', at: 'b' });
  assert.equal(M.statusOf(s), 'working');
  // a turn cut off by a server restart is sent again once (attempt 0 -> 1), never in a loop
  assert.equal(M.nextState({}, { type: 'send', thread: 't', msgId: 'm', at: 'a' }).running[0].attempt, 0);
  assert.equal(M.nextState({}, { type: 'send', thread: 't', msgId: 'm', at: 'a', attempt: 1 }).running[0].attempt, 1);
  assert.equal(M.canResend({ thread: 't', attempt: 0 }), true);
  assert.equal(M.canResend({ thread: 't' }), true);
  assert.equal(M.canResend({ thread: 't', attempt: 1 }), false);
  assert.equal(M.canResend(null), false);
  assert.equal(M.MAX_TURN_RESENDS, 1);
  // a turn with an acting connector on is never resent automatically: it may have shipped before the cut
  assert.equal(M.isWriteConnector({ kind: 'codebox' }), true);
  assert.equal(M.isWriteConnector({ kind: 'fs' }), false);
  assert.equal(M.canAutoResend({ thread: 't', attempt: 0 }, [{ kind: 'fs' }, { kind: 'gh' }]), true);
  assert.equal(M.canAutoResend({ thread: 't', attempt: 0 }, [{ kind: 'fs' }, { kind: 'codebox' }]), false);
  assert.equal(M.canAutoResend({ thread: 't', attempt: 1 }, [{ kind: 'fs' }]), false);
  assert.equal(M.canAutoResend({ thread: 't', attempt: 0 }), true);
});

test('threads: new thread first, touch stores a valid session id only, sorted by last activity', () => {
  let st = M.addThread({ threads: [] }, { id: 'a', text: 'How much disk is left on the build box right now, please?', at: '2026-12-05T10:00:00Z' });
  assert.equal(st.threads[0].title, 'How much disk is left on the build box…');
  assert.equal(st.threads[0].sessionId, null);
  st = M.addThread(st, { id: 'b', text: 'Weekly report', at: '2026-12-05T11:00:00Z' });
  assert.deepEqual(st.threads.map((t) => t.id), ['b', 'a']);
  st = M.touchThread(st, 'a', { at: '2026-12-05T12:00:00Z', sessionId: 'local-abc123' });
  assert.equal(M.findThread(st, 'a').sessionId, 'local-abc123');
  st = M.touchThread(st, 'a', { sessionId: 'bad id; rm -rf /' });
  assert.equal(M.findThread(st, 'a').sessionId, 'local-abc123');
  assert.deepEqual(M.sortedThreads(st).map((t) => t.id), ['a', 'b']);
  assert.equal(M.findThread(st, 'zz'), null);
  assert.equal(M.titleOf('   '), 'New thread');
  // a rename changes the title only: same id, session and place in the list
  const rn = M.renameThread(st, 'a', '  Disk\ncheck  ');
  assert.equal(M.findThread(rn, 'a').title, 'Disk check');
  assert.equal(M.findThread(rn, 'a').lastAt, M.findThread(st, 'a').lastAt);
  assert.deepEqual(M.sortedThreads(rn).map((t) => t.id), ['a', 'b']);
  assert.equal(M.cleanTitle(''), ''); assert.equal(M.cleanTitle('x'.repeat(100)).length, M.MAX_TITLE);
  assert.equal(M.findThread(M.renameThread(st, 'zz', 'x'), 'zz'), null);
});

test('toolset allowlist: canonical order, unknown names dropped, never empty', () => {
  assert.deepEqual(M.DEFAULT_TOOLSETS, ['todo', 'memory', 'session_search', 'skills', 'vision']);   // vision: an attached image is readable (owner 2026-12-06)
  assert.deepEqual(M.allowedToolsets(['skills', 'whatsapp', 'terminal', 'todo', 'hermes-telegram']), ['todo', 'skills', 'terminal']);
  assert.deepEqual(M.allowedToolsets([]), M.DEFAULT_TOOLSETS);
  assert.deepEqual(M.allowedToolsets(['discord']), M.DEFAULT_TOOLSETS);
  assert.deepEqual(M.badToolsets(['todo', 'discord']), ['discord']);
  assert.deepEqual(M.settingsPatch({ toolsets: ['todo', 'slack'] }), { ok: false, errors: ['tools: not allowed: slack'] });
  assert.deepEqual(M.settingsPatch({ toolsets: ['terminal', 'todo'] }), { ok: true, patch: { toolsets: ['todo', 'terminal'] } });
  assert.equal(M.settingsPatch({ toolsets: [] }).ok, false);
});

test('settings patch and bot record validation', () => {
  assert.deepEqual(M.settingsPatch({ label: ' Ops ', project: '', model: 'MiniMax-M3', extra: 1 }), { ok: true, patch: { label: 'Ops', project: null, model: 'MiniMax-M3' } });
  assert.equal(M.settingsPatch({ label: '' }).ok, false);
  assert.equal(M.settingsPatch({ model: "x'; rm -rf ~" }).ok, false);
  assert.deepEqual(M.validateHermesBot({ id: 'ops', label: 'Ops', type: 'hermes', profile: 'mcb-ops', toolsets: ['todo'] }), []);
  assert.match(M.validateHermesBot({ id: 'ops', label: 'Ops', profile: 'default' }).join(), /profile: must be mcb-ops/);
  assert.match(M.validateHermesBot({ id: 'Ops!', label: '' }).join(), /id:.*label:/);
  assert.match(M.validateHermesBot({ id: 'ops', label: 'x', toolsets: ['telegram'] }).join(), /not allowed: telegram/);
  assert.equal(M.slugOf('Ops assistant', []), 'ops-assistant');
  assert.equal(M.slugOf('Ops assistant', ['ops-assistant']), 'ops-assistant-2');
  assert.equal(M.slugOf('Été — café', []), 'ete-cafe');
  assert.equal(M.slugOf('!!!', []), 'bot');
});

test('turn command: -p mcb-<id>, only allowlisted -t, --resume only with a session, text on stdin', () => {
  const c = M.turnCommand({ id: 'ops', toolsets: ['todo', 'memory', 'session_search', 'skills', 'whatsapp'] });
  assert.match(c, / -p 'mcb-ops' /);
  assert.match(c, / -t 'todo,memory,session_search,skills' /);
  assert.doesNotMatch(c, /whatsapp|--resume/);
  assert.match(c, /-z "\$M"/);
  assert.match(c, /HERMES_HOME="\$HOME"\/'hermes\/home'/);
  assert.match(c, / sh 300 \S+ timeout -k 30 28800 /);
  assert.match(c, / --provider 'minimax' -m '[^']+' -t /);
  const r = M.turnCommand({ id: 'ops', sessionId: 'local-d813', model: 'MiniMax-M2.7-highspeed', timeoutS: 60 });
  assert.match(r, / --resume 'local-d813' /);
  // Hermes refuses a resume that passes a creation flag differing from the launch (exit 2): a resume passes none
  assert.doesNotMatch(r, / -m | -t |--provider/);
  assert.match(r, / sh 60 \S+ timeout -k 30 28800 /);
  assert.throws(() => M.turnCommand({ id: 'ops', sessionId: "x'; rm -rf ~" }), /invalid session id/);
  assert.throws(() => M.turnCommand({ id: 'Ops;ls' }), /invalid bot id/);
  assert.throws(() => M.turnCommand({ id: 'ops', model: "a'b" }), /invalid model/);
  // the command is valid shell
  execFileSync('bash', ['-n', '-c', r]);
  for (const f of [M.profileCreateCommand, M.profileDeleteCommand, M.mcpReloadCommand, M.memoryReadCommand, M.memoryClearCommand, M.skillsListCommand, M.soulReadCommand, M.soulWriteCommand]) {
    execFileSync('bash', ['-n', '-c', f('ops')]);
    assert.match(f('ops'), /'mcb-ops'/);
  }
  assert.equal(M.profileCreateCommand('ops'), `HERMES_HOME="$HOME"/'hermes/home' "$HOME"/'hermes/venv314/bin/hermes' profile create 'mcb-ops' --clone --no-alias && find "$HOME"/'hermes/home'/profiles/'mcb-ops'/skills -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +`);
  assert.equal(M.sq("it's"), `'it'\\''s'`);
});

test('reload connectors: one-shot `/reload mcp` on the profile, and a result read from its answer', () => {
  const c = M.mcpReloadCommand('ops');
  assert.match(c, / -p 'mcb-ops' -z '\/reload mcp'/);
  assert.match(c, /timeout 120 /);
  assert.throws(() => M.mcpReloadCommand('Ops;ls'), /invalid bot id/);
  assert.deepEqual(M.reloadResult({ stdout: '\n🔄 MCP Servers Reloaded\n\n🔧 4 tool(s) available from 1 server(s)\n', sshCode: 0 }), { ok: true, detail: '🔧 4 tool(s) available from 1 server(s)' });
  assert.equal(M.reloadResult({ stdout: '⚠ failed: did not connect: codebox', sshCode: 0 }).ok, false);
  assert.equal(M.reloadResult({ stdout: '', stderr: 'ssh: connect to host x: No route to host', sshCode: 255 }).detail, 'ssh: connect to host x: No route to host');
  assert.equal(M.reloadResult({ sshCode: 0, timedOut: true }).detail, 'timeout');
});

test('turn command runs in a real shell: text stays data, the rc and usage come back', () => {
  // a fake hermes: echoes the prompt it got as -z, writes a usage file, exits 0
  const dir = tmp('bots-shell-');
  const bin = path.join(dir, 'fake-hermes');
  fs.writeFileSync(bin, `#!/usr/bin/env node
const a = process.argv.slice(2), u = a[a.indexOf('--usage-file') + 1];
require('fs').writeFileSync(u, JSON.stringify({ session_id: 'local-1', completed: true, failed: false }));
console.log('ECHO:' + a[a.indexOf('-z') + 1] + '|' + a[a.indexOf('-p') + 1] + '|' + a[a.indexOf('-t') + 1]);
`, { mode: 0o755 });
  const cmd = M.turnCommand({ id: 'mcbtestshell', toolsets: ['todo', 'discord'] }, { home: dir, bin, work: dir });
  const out = execFileSync('bash', ['-c', cmd], { input: 'hello $(id) `x` \'q\'', encoding: 'utf8' });
  const p = M.parseTurn({ stdout: out, sshCode: 0 });
  assert.equal(p.ok, true);
  assert.equal(p.reply, "ECHO:hello $(id) `x` 'q'|mcb-mcbtestshell|todo");
  assert.equal(p.sessionId, 'local-1');
});

test('turn command starts inside the bot\'s repo copy, so the repo rules load (TASK-280 Phase A, step 1)', () => {
  const c = M.turnCommand({ id: 'vpt', toolsets: ['todo'], repo: '~/hermes/work/repos/virtualpytest' });
  assert.match(c, /cd "\$HOME"\/'hermes\/work\/repos\/virtualpytest'/);
  // a copy that is not on the host falls back to the work folder: the turn still answers
  assert.match(c, /2>\/dev\/null \|\| cd "\$HOME"\/'hermes\/work'\/'vpt'/);
  // no repo: the work folder, as before
  const w = M.turnCommand({ id: 'vpt', toolsets: ['todo'] });
  assert.match(w, /&& cd "\$HOME"\/'hermes\/work'\/'vpt' &&/);
  assert.doesNotMatch(w, /\|\| cd/);
  // a clone path outside the clones folder is refused before it reaches the shell
  assert.throws(() => M.turnCommand({ id: 'vpt', repo: '~/hermes/work/../etc' }), /invalid repo clone/);
  assert.throws(() => M.turnCommand({ id: 'vpt', repo: "/tmp'; rm -rf ~" }), /invalid repo clone/);
  // whether the copy is on the host: only an explicit answer counts, anything else stays unknown
  assert.equal(M.repoPresentCommand('~/hermes/work/repos/mycodebox'), `[ -d "$HOME"/'hermes/work/repos/mycodebox' ] && echo yes || echo no`);
  assert.deepEqual(['yes\n', ' no \n', '', 'oops', null].map(M.repoPresent), [true, false, null, null, null]);
  assert.throws(() => M.repoPresentCommand('/etc'), /invalid repo clone/);
  execFileSync('bash', ['-n', '-c', c]);
});

test('a turn really runs in the repo copy: the repo rules file is there', () => {
  // a fake hermes in a home of its own: the clone lives under it, as on the Hermes host
  const dir = tmp('bots-repo-');
  const bin = path.join(dir, 'fake-hermes');
  fs.writeFileSync(bin, `#!/usr/bin/env node
console.log('CWD:' + process.cwd());
console.log('RULES:' + (require('fs').existsSync('AGENTS.md') ? require('fs').readFileSync('AGENTS.md', 'utf8').trim() : 'none'));
`, { mode: 0o755 });
  const clone = path.join(dir, 'hermes/work/repos/mycodebox');
  fs.mkdirSync(clone, { recursive: true });
  fs.writeFileSync(path.join(clone, 'AGENTS.md'), 'House rules of the repo.\n');
  const cmd = M.turnCommand({ id: 'ops', toolsets: ['todo'], repo: '~/hermes/work/repos/mycodebox' }, { home: path.join(dir, 'hermes/home'), bin, work: '~/hermes/work' });
  const out = execFileSync('bash', ['-c', cmd], { input: 'who are you?', encoding: 'utf8', env: { ...process.env, HOME: dir } });
  assert.match(out, new RegExp(`CWD:${clone}`));
  assert.match(out, /RULES:House rules of the repo\./);
  // no clone on the host: the turn still answers, from the work folder
  const cmd2 = M.turnCommand({ id: 'ops', toolsets: ['todo'], repo: '~/hermes/work/repos/gone' }, { home: path.join(dir, 'hermes/home'), bin, work: '~/hermes/work' });
  const out2 = execFileSync('bash', ['-c', cmd2], { input: 'hello', encoding: 'utf8', env: { ...process.env, HOME: dir } });
  assert.match(out2, /CWD:/);
  assert.match(out2, /RULES:none/);
});

test('detached turn in a real shell: starts on its own, the wait reads the output, the ack removes it; lost, unknown, kill', () => {
  // the same fake hermes as above, slow enough that the start returns before it ends
  const dir = tmp('bots-detach-');
  const bin = path.join(dir, 'fake-hermes');
  fs.writeFileSync(bin, `#!/usr/bin/env node
const a = process.argv.slice(2), u = a[a.indexOf('--usage-file') + 1];
setTimeout(() => {
  require('fs').writeFileSync(u, JSON.stringify({ session_id: 'local-1', completed: true, failed: false }));
  console.log('ECHO:' + a[a.indexOf('-z') + 1]);
}, Number(process.env.FAKE_MS || 300));
`, { mode: 0o755 });
  const h = { home: dir, bin, work: dir, turns: path.join(dir, 'turns') };
  const sh = (cmd, input = '', env = {}) => execFileSync('bash', ['-c', cmd], { input, encoding: 'utf8', env: { ...process.env, ...env } });
  const body = M.turnCommand({ id: 'mcbtestshell', toolsets: ['todo'] }, h);
  const id = 'a1b2c3d4-0000-4000-8000-000000000001';
  const t0 = Date.now();
  assert.ok(M.turnStarted(sh(M.turnStartCommand(id, body, h), 'hi $(id) \'q\'')));
  assert.ok(Date.now() - t0 < 3000, 'the start does not wait for the turn');
  assert.equal(M.parseWait({ stdout: sh(M.turnWaitCommand(id, 0, h)) }).state, 'running');
  const w = M.parseWait({ stdout: sh(M.turnWaitCommand(id, 10, h)) });
  assert.equal(w.state, 'done');
  const p = M.parseTurn({ stdout: w.stdout, sshCode: 0 });
  assert.deepEqual([p.ok, p.reply, p.sessionId], [true, "ECHO:hi $(id) 'q'", 'local-1']);
  sh(M.turnAckCommand(id, h));
  assert.equal(M.parseWait({ stdout: sh(M.turnWaitCommand(id, 0, h)) }).state, 'unknown');
  // killed mid-turn (or the host rebooted): no output and no process -> lost
  const id2 = 'a1b2c3d4-0000-4000-8000-000000000002';
  assert.ok(M.turnStarted(sh(M.turnStartCommand(id2, body, h), 'x', { FAKE_MS: '20000' })));
  sh(M.turnKillCommand(id2, 'ops', h));
  assert.equal(M.parseWait({ stdout: sh(M.turnWaitCommand(id2, 5, h)) }).state, 'lost');
  // a folder from before a host reboot (another boot id) is lost, and a kill leaves the pid's process alone
  fs.writeFileSync(path.join(h.turns, id2, 'boot'), 'another-boot\n');
  assert.equal(M.parseWait({ stdout: sh(M.turnWaitCommand(id2, 0, h)) }).state, 'lost');
  assert.equal(M.parseWait({ stdout: '', sshCode: 255, stderr: 'No route to host' }).state, 'error');
  assert.throws(() => M.turnStartCommand("x'; rm -rf ~", body, h), /invalid turn id/);
  assert.throws(() => M.turnWaitCommand('../../etc', 1, h), /invalid turn id/);
});

test('parseTurn: done, Hermes failure, timeout, ssh down, empty', () => {
  const usage = JSON.stringify({ session_id: 'local-abc', completed: true, failed: false, model: 'MiniMax-M3', input_tokens: 10 });
  let p = M.parseTurn({ stdout: `KITE-9\n\n__MCB_RC=0\n${usage}`, sshCode: 0 });
  assert.deepEqual([p.ok, p.reply, p.sessionId, p.usage.input_tokens], [true, 'KITE-9', 'local-abc', 10]);
  p = M.parseTurn({ stdout: `\n__MCB_RC=124\n`, sshCode: 0 });
  assert.equal(p.ok, false); assert.match(p.reason, /^timeout/);
  p = M.parseTurn({ stdout: `bad model\n__MCB_RC=2\n${JSON.stringify({ failed: true, turn_exit_reason: 'error' })}`, sshCode: 0 });
  assert.equal(p.ok, false); assert.match(p.reason, /Hermes failed \(exit 2\): error: bad model/);
  p = M.parseTurn({ stdout: '', stderr: 'ssh: connect to host openclaw port 22: No route to host', sshCode: 255 });
  assert.equal(p.ok, false); assert.match(p.reason, /^ssh: host unreachable \(ssh: connect/);
  p = M.parseTurn({ timedOut: true });
  assert.match(p.reason, /^timeout/);
  p = M.parseTurn({ stdout: `\n__MCB_RC=0\n${usage}`, sshCode: 0 });
  assert.equal(p.ok, false); assert.match(p.reason, /empty reply/);
});

test('parsers: memory files and skills', () => {
  assert.deepEqual(M.parseMemory('__MCB_FILE=MEMORY.md\nOwner is in France.\n\n__MCB_FILE=USER.md\n\n'), { memory: 'Owner is in France.', user: '' });
  assert.deepEqual(M.parseSkills('./creative/p5js\n./apple/apple-notes\n.\n'), [{ name: 'p5js', category: 'creative', source: 'own' }, { name: 'apple-notes', category: 'apple', source: 'own' }]);
  // own then shared; a shared skill the bot also has is shadowed (the own one wins in Hermes)
  assert.deepEqual(M.parseSkills('__MCB_SRC=own\n./mcb/probe\n__MCB_SRC=shared\n./mcb/probe\n./github\n'),
    [{ name: 'probe', category: 'mcb', source: 'own' }, { name: 'probe', category: 'mcb', source: 'shared', shadowed: true }, { name: 'github', category: '', source: 'shared' }]);
});

test('token usage: a turn maps to its split; the summary counts the primary model over the window, today apart', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  assert.deepEqual(M.usageOfTurn({ model: 'MiniMax-M3', input_tokens: 100, output_tokens: 5, cache_read_tokens: 50, cache_write_tokens: 7 }),
    { model: 'MiniMax-M3', input: 43, output: 5, cacheRead: 50, cacheWrite: 7, total: 105 });
  assert.deepEqual(M.usageOfTurn({ model: 'MiniMax-M3', input_tokens: 100, api_calls: 3 }),
    { model: 'MiniMax-M3', input: 100, output: 0, cacheRead: 0, cacheWrite: 0, total: 100, apiCalls: 3 });
  assert.equal(M.usageOfTurn(null), null);
  const u = (at, model, input) => ({ at, usage: { model, input, output: 0, cacheRead: 0, cacheWrite: 0, total: input } });
  const turns = [u('2026-12-06T10:00:00Z', 'MiniMax-M3', 10), u('2026-12-06T11:00:00Z', 'MiniMax-M3', 10),
    u('2026-12-05T10:00:00Z', 'MiniMax-M3', 30), u('2026-12-06T10:30:00Z', 'fallback-model', 999), u('2026-11-01T10:00:00Z', 'MiniMax-M3', 500)];
  assert.deepEqual(M.usageSummary(turns, { model: 'MiniMax-M3', days: 14, now }),
    { totalTokens: 50, todayTokens: 20, todayInput: 20, todayOutput: 0, todayCacheRead: 0, todayCacheWrite: 0, todayFresh: true, windowDays: 14 });
  assert.equal(M.usageSummary(turns, { model: 'nothing-ran-on-it', days: 14, now }), null);
  assert.equal(M.usageSummary([], { model: 'MiniMax-M3' }), null);
});

test('usage detail: the bot thread\'s dock line (context, session, in/out, cache)', () => {
  assert.equal(M.usageDetail([]), null);
  assert.equal(M.usageDetail([{ at: 'x', from: 'owner', text: 'hi' }]), null);
  const t = (at, u) => ({ at, usage: u });
  const turns = [
    t('2026-12-06T10:00:00Z', { model: 'MiniMax-M3', input: 1000, output: 10, cacheRead: 3000, cacheWrite: 0, total: 4010 }),
    t('2026-12-06T11:00:00Z', { model: 'MiniMax-M3', input: 2000, output: 20, cacheRead: 118000, cacheWrite: 0, total: 120020, apiCalls: 2 }),
  ];
  const d = M.usageDetail(turns, { model: 'MiniMax-M3' });
  assert.equal(d.agent, 'hermes'); assert.equal(d.model, 'MiniMax-M3');
  assert.deepEqual(d.total, { tokens: 124030, input: 3000, output: 30, cacheRead: 121000, cacheWrite: 0 });
  // the last turn read 120k over two calls: 60k of context, in a 1M window
  assert.deepEqual(d.context, { used: 60000, window: 1000000, pct: 6 });
  assert.equal(d.cachePct, 97);
  // a model with no known window: the used tokens alone, never a guessed window
  assert.deepEqual(M.usageDetail([t('2026-12-06T10:00:00Z', { model: 'mystery', input: 5, output: 1, cacheRead: 5, cacheWrite: 0, total: 11 })]).context,
    { used: 10, window: null, pct: null });
  // a window smaller than what the thread read is stale: tokens alone
  assert.deepEqual(M.usageDetail([t('2026-12-06T10:00:00Z', { model: 'MiniMax-M2.7-highspeed', input: 300000, output: 1, cacheRead: 0, cacheWrite: 0, total: 300001 })]).context,
    { used: 300000, window: null, pct: null });
  // a message with no usable date (an old record) never crashes and still counts
  assert.deepEqual(M.usageDetail([t(undefined, { model: 'MiniMax-M3', input: 10, output: 1, cacheRead: 0, cacheWrite: 0, total: 11 })]).context,
    { used: 10, window: 1000000, pct: 0 });
});

test('trace events: agent hermes, bot, project, thread; usage mapped', () => {
  let n = 0;
  const ev = M.turnTraceEvents({ bot: { id: 'ops', project: 'mycodebox' }, thread: 't1', turnId: 'm1', input: 'hi', output: 'yo',
    usage: { model: 'MiniMax-M3', input_tokens: 100, output_tokens: 5, cache_read_tokens: 50, session_id: 'local-x' }, startMs: 0, endMs: 2000, model: 'MiniMax-M3' },
  { uuid: () => `u${n++}`, hash: (s) => s.padEnd(40, '0') });
  assert.deepEqual(ev.map((e) => e.type), ['trace-create', 'generation-create']);
  assert.deepEqual(ev[0].body.tags, ['agent:hermes', 'bot:ops', 'project:mycodebox', 'thread:t1', 'model:MiniMax-M3']);
  assert.equal(ev[0].body.metadata.agent, 'hermes');
  assert.deepEqual(ev[1].body.usageDetails, { input: 50, output: 5, cache_read: 50, cache_creation: 0 });
  assert.equal(ev[1].body.traceId, ev[0].body.id);
  assert.equal(ev[1].body.level, undefined);
  const bad = M.turnTraceEvents({ bot: { id: 'ops' }, thread: 't', turnId: 'm', error: 'timeout', startMs: 0, endMs: 1, model: 'M' }, { uuid: () => 'u', hash: (s) => s });
  assert.equal(bad[1].body.level, 'ERROR');
  assert.ok(!bad[0].body.tags.some((t) => t.startsWith('project:')));
});

test('Phase S commands: connectors join -t as mcp-<id>, ids validated; reserved id; apply + install', () => {
  assert.match(M.turnCommand({ id: 'vpt', connectors: ['github', 'repo'] }), / -t 'todo,memory,session_search,skills,vision,mcp-github,mcp-repo' /);
  assert.throws(() => M.turnCommand({ id: 'vpt', connectors: ["x';rm -rf ~"] }), /connector ids/);
  assert.equal(M.slugOf('Shared', []), 'shared-2');
  assert.match(M.validateHermesBot({ id: 'shared', label: 'S' }).join(), /reserved/);
  assert.equal(M.applyCommand(), `HERMES_HOME="$HOME"/'hermes/home' "$HOME"/'hermes/venv314/bin/python' "$HOME"/'hermes/shared'/bin/mcb_profile_apply.py`);
  assert.match(M.installCommand('mcb_ro_mcp.py'), /^mkdir -p .*\/skills .*\/docs && cat > /);
  assert.throws(() => M.installCommand('../evil.py'), /script/);
  assert.deepEqual(M.MODELS.map((m) => m.id), ['MiniMax-M3', 'MiniMax-M2.7-highspeed']);   // M3.1-Flash removed (owner 2026-12-17)
});

test('long text: the session bar rule (1000 chars or 50 lines) and an upload name the copier accepts', () => {
  assert.equal(M.needsTextFile('x'.repeat(1000)), false);
  assert.equal(M.needsTextFile('x'.repeat(1001)), true);
  assert.equal(M.needsTextFile(Array.from({ length: 50 }, () => 'x').join('\n')), false);
  assert.equal(M.needsTextFile(Array.from({ length: 51 }, () => 'x').join('\n')), true);
  const name = M.textFileName(1765000000000, 'a1b2c3');
  assert.equal(name, '1765000000000-a1b2c3-long-text.txt');
  assert.ok(M.UPLOAD_NAME_RE.test(name));
});

test('attachments: only `@<uploads dir>/<upload name>` tokens are copied; the upload command is quoted and validated', () => {
  const dir = '/home/u/.ghosty/uploads';
  const a = `${dir}/1765000000000-a1b2c3-shot.png`, b = `${dir}/1765000000001-0f0f0f.md`;
  const got = M.attachedUploads(`look @${a} and @${b} @${a} @/etc/passwd @${dir}/../x.png @${dir}/sub/1765000000000-a1b2c3.png mail@${a}`, dir);
  assert.deepEqual(got.map((u) => [u.token, u.name]), [[`@${a}`, '1765000000000-a1b2c3-shot.png'], [`@${b}`, '1765000000001-0f0f0f.md']]);
  assert.deepEqual(M.attachedUploads(`@${a}`, ''), []);
  const cmd = M.uploadCommand('ops', '1765000000000-a1b2c3-shot.png');
  assert.equal(cmd, `D="$HOME"/'hermes/work'/'ops'/uploads && mkdir -p "$D" && cat > "$D"/'1765000000000-a1b2c3-shot.png' && cd "$D" && echo "__MCB_UP=$PWD/"'1765000000000-a1b2c3-shot.png'`);
  assert.throws(() => M.uploadCommand('ops', "x';rm -rf ~'.png"), /upload name/);
  assert.throws(() => M.uploadCommand('../x', '1765000000000-a1b2c3.png'), /bot id/);
  assert.equal(M.uploadedPath('noise\n__MCB_UP=/home/h/hermes/work/ops/uploads/x.png\n'), '/home/h/hermes/work/ops/uploads/x.png');
  assert.equal(M.uploadedPath(''), null);
});

test('bot colour: an offered colour is kept, anything else is refused; a bot without one gets a stable colour from its id', () => {
  assert.deepEqual(M.settingsPatch({ color: M.BOT_COLORS[3] }), { ok: true, patch: { color: M.BOT_COLORS[3] } });
  assert.equal(M.settingsPatch({ color: 'red;}' }).ok, false);
  assert.equal(M.colorOf({ id: 'ops', color: M.BOT_COLORS[2] }), M.BOT_COLORS[2]);
  assert.equal(M.colorOf({ id: 'ops', color: '#000' }), M.colorOf({ id: 'ops' }));
  assert.ok(M.BOT_COLORS.includes(M.colorOf({ id: 'ops' })));
});

test('resume: a thread keeps its session unless a toolset of its launch is now off', () => {
  const th = { id: 't1', sessionId: 'local-1', toolsets: ['todo', 'memory'] };
  assert.equal(M.resumeSessionId(th, ['todo', 'memory', 'vision']), 'local-1');   // a toolset added: resume (the session keeps its launch set)
  assert.equal(M.resumeSessionId(th, ['todo']), null);                            // a toolset switched off: new session
  assert.equal(M.resumeSessionId({ id: 't2', sessionId: 'local-2' }, ['todo']), 'local-2');   // launched before the record: resume
  assert.equal(M.resumeSessionId({ id: 't3', sessionId: null }, ['todo']), null);
  assert.deepEqual(M.turnToolsets(['todo', 'discord'], ['repo']), ['todo', 'mcp-repo']);
  let store = M.touchThread({ threads: [{ id: 't1', sessionId: null }] }, 't1', { at: 'x', sessionId: 'local-9', toolsets: ['todo'] });
  assert.deepEqual(M.findThread(store, 't1'), { id: 't1', sessionId: 'local-9', toolsets: ['todo'], lastAt: 'x' });
  store = M.touchThread(store, 't1', { at: 'y', sessionId: 'local-9' });   // a resumed turn keeps the launch record
  assert.deepEqual(M.findThread(store, 't1').toolsets, ['todo']);
});

test('tool log: the turn hands it back, one redacted span per call under the turn (TASK-280 Phase A, step 2)', () => {
  const cmd = M.turnCommand({ id: 'vpt', toolsets: ['todo'] });
  assert.match(cmd, /HERMES_ACCEPT_HOOKS=1 sh -c /);
  assert.match(cmd, /rm -rf \S*toollog\/'mcb-vpt' && /);          // emptied before the turn
  assert.match(cmd, /echo "__MCB_TOOLS"; cat \S+\*\.jsonl 2>\/dev\/null \| tail -c 200000;/);
  const log = [
    'cut off line"}',
    JSON.stringify({ tool: 'todo_list', args: '{"token":"s3cret"}', argsBytes: 18, resultBytes: 171, ms: 40, status: 'ok', error: null, end: 5000 }),
    JSON.stringify({ tool: 'run_command', args: '{}', resultBytes: 9, ms: 1, status: 'error', error: 'refused s3cret', end: 6000 }),
  ].join('\n');
  const p = M.parseTurn({ stdout: `hi\n\n__MCB_RC=0\n{"session_id":"abc123","failed":false}\n__MCB_TOOLS\n${log}\n` });
  assert.equal(p.ok, true);
  assert.equal(p.reply, 'hi');
  assert.equal(p.usage.session_id, 'abc123');
  assert.deepEqual(p.tools.map((c) => c.tool), ['todo_list', 'run_command']);
  assert.deepEqual(M.parseTurn({ stdout: `hi\n__MCB_RC=0\n` }).tools, []);
  let n = 0;
  const ev = M.turnTraceEvents({ bot: { id: 'vpt' }, thread: 't', turnId: 'm', startMs: 1000, endMs: 7000, model: 'x', tools: p.tools },
    { uuid: () => `u${n += 1}`, hash: (s) => Buffer.from(s).toString('hex').padEnd(64, '0'), redact: (s) => s.replaceAll('s3cret', '[redacted]') });
  const [trace, gen, a, b] = ev;
  assert.deepEqual([a.type, b.type], ['span-create', 'span-create']);
  assert.deepEqual(trace.body.tags.slice(0, 2), ['agent:hermes', 'bot:vpt']);
  assert.equal(a.body.traceId, trace.body.id);
  assert.equal(a.body.parentObservationId, gen.body.id);
  assert.equal(a.body.name, 'tool:todo_list');
  assert.equal(a.body.input, '{"token":"[redacted]"}');
  assert.deepEqual([a.body.metadata.resultBytes, a.body.metadata.durationMs, a.body.level], [171, 40, undefined]);
  assert.equal(a.body.startTime, new Date(4960).toISOString());
  assert.deepEqual([b.body.level, b.body.statusMessage], ['ERROR', 'refused [redacted]']);
  assert.notEqual(a.body.id, b.body.id);
});

test('tool log hook: one line per call in <shared>/toollog/<profile>/<session>.jsonl; a foreign profile writes nothing', async () => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const root = makeTmp('mcb-hook-');
  fs.mkdirSync(path.join(root, 'bin'));
  const hook = path.join(root, 'bin', 'mcb_tool_log.py');
  fs.copyFileSync(new URL('../scripts/hermes/mcb_tool_log.py', import.meta.url), hook);
  const fire = (profile) => execFileSync('python3', [hook], { input: JSON.stringify({ tool_name: 'todo_list', tool_input: { a: 1 }, profile, session_id: 's-1', extra: { result: 'abcd', duration_ms: 7, status: 'ok' } }) });
  fire('mcb-vpt'); fire('mcb-vpt'); fire('default'); fire('../x');
  assert.deepEqual(fs.readdirSync(path.join(root, 'toollog')), ['mcb-vpt']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'toollog', 'mcb-vpt')), ['s-1.jsonl']);
  const calls = M.parseToolLog(fs.readFileSync(path.join(root, 'toollog', 'mcb-vpt', 's-1.jsonl'), 'utf8'));
  assert.equal(calls.length, 2);
  assert.deepEqual([calls[0].tool, calls[0].args, calls[0].resultBytes, calls[0].ms, calls[0].error], ['todo_list', '{"a": 1}', 4, 7, null]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('live progress: the turn clock and the last tool calls, with the run_command line and the error; other args stay on the host', () => {
  const cmd = M.progressCommand('vpt');
  assert.match(cmd, /cat "\$HOME"\/'hermes\/shared'\/toollog\/'mcb-vpt'\/\*\.jsonl 2>\/dev\/null \| tail -c 40000/);
  assert.match(M.progressCommand('vpt', { parallel: true, sessionId: 's-1' }), /tail -c 40000 \S+\/'s-1\.jsonl'/);
  assert.match(M.progressCommand('vpt', { parallel: true, turnId: 'm1', others: ['s-2'] }), /-newer \S+\/'m1'\/in ! -name 's-2\.jsonl'/);
  assert.throws(() => M.progressCommand("x'; rm -rf ~"), /invalid bot id/);
  const lines = [
    JSON.stringify({ tool: 'skills_list', args: '{}', ms: 4, status: 'ok', end: 1000 }),
    JSON.stringify({ tool: 'mcp__codebox__run_command', args: '{"command":"git status\\n  --short","token":"s3cret"}', ms: 452, status: 'error', error: 'fatal: not a git repository', end: 4000 }),
  ].join('\n') + '\n{"tool": "cut';
  const p = M.progressOf(lines, { now: 43000, startedAt: 1000, deadline: 160000 });
  assert.deepEqual([p.toolCount, p.lastTool, p.idleS, p.elapsedS, p.leftS], [2, 'mcp__codebox__run_command', 39, 42, 117]);
  assert.equal(p.lastAt, new Date(4000).toISOString());
  assert.deepEqual(p.steps.map((s) => s.tool), ['skills_list', 'mcp__codebox__run_command']);
  assert.deepEqual([p.steps[0].cmd, p.steps[0].err], [null, null]);
  assert.deepEqual([p.steps[1].cmd, p.steps[1].err], ['git status --short', 'fatal: not a git repository']);
  assert.equal(JSON.stringify(p).includes('s3cret'), false);   // only the command field leaves, not the other arguments
  // the previews are bounded, so a script or a stack trace cannot grow the working bubble forever
  const long = M.progressOf(JSON.stringify({ tool: 'mcp__codebox__run_command', args: JSON.stringify({ command: 'x'.repeat(999) }), status: 'error', error: 'y'.repeat(999), end: 1 }));
  assert.deepEqual([long.steps[0].cmd.length, long.steps[0].err.length], [M.CMD_PREVIEW_MAX, M.ERR_PREVIEW_MAX]);
  // no call yet / no clock: null, never a guess
  const empty = M.progressOf('');
  assert.deepEqual([empty.toolCount, empty.lastTool, empty.elapsedS, empty.leftS, empty.idleS], [0, null, null, null, null]);
});

test('same closing: a turn that changed something ends with a STATUS line (TASK-280 Phase A, step 4)', () => {
  const call = (tool, args, extra = {}) => ({ tool, args: JSON.stringify(args), status: 'ok', ...extra });
  const claim = call('mcp_codebox_lease', { action: 'claim', env: 'e' });
  assert.deepEqual(M.changedBy([claim, call('mcp_codebox_run_command', { command: 'git add a && git commit -m x' }), call('mcp_codebox_ship_branch', {})]), ['took a lease', 'committed code', 'shipped a branch']);
  assert.deepEqual(M.changedBy([call('mcp_codebox_lease', { action: 'list' }), call('mcp_codebox_run_command', { command: 'git log' }), call('todo_list', {}),
    call('mcp_codebox_start_session', {}, { status: 'error' })]), []);
  assert.equal(M.closeReply('answer', []), 'answer');
  assert.equal(M.closeReply('ok\n\nSTATUS: done — probe ran', [claim]), 'ok\n\nSTATUS: done — probe ran');
  assert.match(M.closeReply('ok', [claim]), /^ok\n\nSTATUS: blocked: the bot gave no status line; it took a lease\./);
});

test('a bot with the codebox tools gets a longer turn', () => {
  assert.equal(M.turnTimeout([{ kind: 'fs' }], 300), 300);
  assert.equal(M.turnTimeout([{ kind: 'codebox' }], 300), M.ACT_TIMEOUT_S);
  assert.equal(M.turnTimeout([{ kind: 'codebox' }], 1200), 1200);
});

test('parallel turns: one entry per thread, an event touches its own; the old one-turn state still reads', () => {
  let s = M.nextState(M.nextState({}, { type: 'send', thread: 'a', msgId: 'm1', at: 'x' }), { type: 'send', thread: 'b', msgId: 'm2', at: 'y' });
  s = M.nextState(s, { type: 'started', thread: 'b', deadline: 'd', sessionId: 's-1', parallel: true });
  assert.deepEqual(M.runsOf(s).map((r) => [r.thread, !!r.started]), [['a', false], ['b', true]]);
  s = M.nextState(s, { type: 'reply', thread: 'a', at: 'z' });
  assert.deepEqual([M.statusOf(s), M.runsOf(s).map((r) => r.thread), s.unread], ['working', ['b'], 1]);
  assert.equal(M.nextState(s, { type: 'fail', thread: 'b', reason: 'x', at: 'z' }).running, null);
  assert.deepEqual(M.runsOf({ running: { thread: 'old' } }), [{ thread: 'old' }]);
  assert.deepEqual([M.maxTurnsOf([{ kind: 'fs' }]), M.maxTurnsOf([{ kind: 'codebox' }])], [3, 1]);
});

test('parallel tool log in a real shell: a turn hands back only its own session\'s calls', async () => {
  const { execFileSync } = await import('node:child_process');
  const dir = tmp('bots-partool-');
  const bin = path.join(dir, 'fake-hermes'), logs = path.join(dir, 'toollog', 'mcb-mcbtestshell');
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs'), a = process.argv.slice(2), u = a[a.indexOf('--usage-file') + 1];
fs.mkdirSync('${logs}', { recursive: true });
fs.writeFileSync('${logs}/s-new.jsonl', JSON.stringify({ tool: 'mine' }) + '\\n');
fs.writeFileSync('${logs}/s-other.jsonl', JSON.stringify({ tool: 'theirs' }) + '\\n');
fs.writeFileSync(u, JSON.stringify({ session_id: 's-new', failed: false }));
console.log('ok');
`, { mode: 0o755 });
  const cmd = M.turnCommand({ id: 'mcbtestshell', toolsets: ['todo'], parallel: true }, { home: dir, bin, work: dir, shared: dir });
  const p = M.parseTurn({ stdout: execFileSync('bash', ['-c', cmd], { input: 'hi', encoding: 'utf8' }), sshCode: 0 });
  assert.deepEqual(p.tools.map((c) => c.tool), ['mine']);
  assert.deepEqual(fs.readdirSync(logs), ['s-other.jsonl']);
});

test('turn limits: a working turn outlives the inactivity limit; a silent one and one past the hard cap are stopped', () => {
  const root = tmp('bot-idle-');
  const log = path.join(root, 'shared', 'toollog', 'mcb-ops');
  const bin = path.join(root, 'hermes');
  const turn = (script, limits) => {
    fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const h = { ...M.HERMES_DEFAULTS, home: path.join(root, 'home'), work: path.join(root, 'work'), shared: path.join(root, 'shared'), python: '/bin/sh', bin };
    return M.parseTurn({ stdout: execFileSync('sh', ['-c', M.turnCommand({ id: 'ops', ...limits }, h)], { input: 'hi', encoding: 'utf8' }), sshCode: 0 });
  };
  const call = `mkdir -p ${log}; echo '{"tool":"t"}' >> ${log}/s.jsonl`;
  try {
    const busy = turn(`for i in 1 2 3 4 5 6; do ${call}; sleep 1; done; echo finished`, { timeoutS: 3 });
    assert.deepEqual([busy.ok, busy.reply], [true, 'finished']);
    // no stop script installed here: the failure says the agent may still be working
    assert.match(turn('sleep 20', { timeoutS: 2 }).reason, /no activity.*may still be working/);
    // with one (a stand-in), it gets the turn's message and the profile's home, and the reason stays plain
    const stopLog = path.join(root, 'stopped');
    fs.mkdirSync(path.join(root, 'shared', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'shared', 'bin', 'mcb_stop_turn.py'), `echo "$HERMES_HOME $(cat)" > ${stopLog}\n`);
    assert.equal(turn('sleep 20', { timeoutS: 2 }).reason, 'timeout: Hermes showed no activity for too long');
    assert.equal(fs.readFileSync(stopLog, 'utf8'), `${path.join(root, 'home', 'profiles', 'mcb-ops')} hi\n`);
    assert.match(turn(`while true; do ${call}; sleep 1; done`, { timeoutS: 3, maxS: 4 }).reason, /did not finish in time/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
