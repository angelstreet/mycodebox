// bots-service.js with a fake ssh runner on a temp state dir: create/delete profile, send -> working -> done/failed, threads
// resume their Hermes session, notify + trace, settings, memory/soul views, restart recovery. No host, no live state.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createBotsService } from '../bots-service.js';

// The Hermes host as the fake sees it: a started turn (detached) keeps its output in `turns` until the dashboard's wait
// reads it and its ack removes it, like <turns>/<turnId>/out on the real host.
const turnIdOf = (cmd) => (/^D="\$HOME"\/'hermes\/turns'\/'([^']+)'/.exec(cmd) || [])[1];
function fakeRun() {
  const calls = [];
  const turns = new Map();
  let next = null;
  const run = async (host, cmd, opts = {}) => {
    calls.push({ host, cmd, input: opts.input });
    if (next) { const r = next(cmd, opts); if (r) return r; }
    if (/__MCB_STARTED/.test(cmd)) {
      const sid = (/--resume '([^']+)'/.exec(cmd) || [])[1] || `local-${calls.length}`;
      turns.set(turnIdOf(cmd), `echo: ${opts.input}\n\n__MCB_RC=0\n${JSON.stringify({ session_id: sid, completed: true, failed: false, model: 'MiniMax-M3', input_tokens: 9 })}`);
      return { stdout: '__MCB_STARTED=4242\n', stderr: '', sshCode: 0, timedOut: false };
    }
    if (/__MCB_TURN=/.test(cmd)) {
      const out = turns.get(turnIdOf(cmd));
      return { stdout: out === undefined ? '__MCB_TURN=unknown\n' : `__MCB_TURN=done\n${out}`, stderr: '', sshCode: 0, timedOut: false };
    }
    if (/^rm -rf "\$HOME"\/'hermes\/turns'/.test(cmd)) { turns.delete((/'hermes\/turns'\/'([^']+)'/.exec(cmd) || [])[1]); return { stdout: '', stderr: '', sshCode: 0 }; }
    if (/__MCB_FILE/.test(cmd)) return { stdout: '__MCB_FILE=MEMORY.md\nOwner is in France.\n__MCB_FILE=USER.md\n', stderr: '', sshCode: 0 };
    if (/-name SKILL.md/.test(cmd)) return { stdout: './creative/p5js\n./research/arxiv\n', stderr: '', sshCode: 0 };
    if (/mcb_profile_apply\.py/.test(cmd)) {   // the host says which token names are set: here only MCB_RO_SET
      let req = {}; try { req = JSON.parse(opts.input); } catch {}   // the installer pushes the script itself here
      const env = Object.fromEntries((req.checkEnv || []).map((n) => [n, n === 'MCB_RO_SET']));
      return { stdout: JSON.stringify({ ok: true, changed: ['mcp_servers'], env }), stderr: '', sshCode: 0 };
    }
    if (/head -c 20000 .*SOUL.md/.test(cmd)) return { stdout: 'Short answers.', stderr: '', sshCode: 0 };
    return { stdout: '', stderr: '', sshCode: 0, timedOut: false };
  };
  return { run, calls, turns, set: (f) => { next = f; }, // the last turn started, its Hermes command unquoted once (the start command passes it to `sh -c` in single quotes)
    turn: () => { const c = calls.filter((x) => /__MCB_STARTED/.test(x.cmd)).at(-1); return c && { ...c, cmd: c.cmd.split(`'\\''`).join(`'`) }; } };
}

function setup(extra = {}) {
  const state = tmp('bots-svc-');
  const f = fakeRun();
  const notes = [], traces = [];
  const svc = createBotsService({ stateDir: state, run: f.run, notify: (i) => notes.push(i), trace: (e) => traces.push(e), host: 'hermes-host', ...extra });
  return { state, f, notes, traces, svc };
}

test('create runs profile create with mcb-<id>, stores the record (no secret), delete removes both', async () => {
  const { state, f, svc } = setup();
  const b = await svc.create({ label: 'Ops assistant', project: 'mycodebox' });
  assert.equal(b.id, 'ops-assistant'); assert.equal(b.profile, 'mcb-ops-assistant'); assert.equal(b.status, 'idle');
  assert.match(f.calls[0].cmd, /profile create 'mcb-ops-assistant' --clone --no-alias/);
  assert.equal(f.calls[0].host, 'hermes-host');
  const cfg = JSON.parse(fs.readFileSync(path.join(state, 'bots.json'), 'utf8'));
  assert.equal(cfg.bots[0].applied.model, 'MiniMax-M3');
  delete cfg.bots[0].applied;
  assert.deepEqual(cfg.bots[0], { id: 'ops-assistant', label: 'Ops assistant', type: 'hermes', project: 'mycodebox', model: 'MiniMax-M3', toolsets: ['todo', 'memory', 'session_search', 'skills', 'vision'], profile: 'mcb-ops-assistant' });
  // a second bot with the same name gets its own id and profile
  assert.equal((await svc.create({ label: 'Ops assistant' })).id, 'ops-assistant-2');
  await svc.remove('ops-assistant');
  assert.match(f.calls.at(-1).cmd, /profile delete -y 'mcb-ops-assistant'/);
  assert.deepEqual(svc.list().bots.map((x) => x.id), ['ops-assistant-2']);
});

test('create reloads the gateway\'s connectors at once, and says the codebox connector is inert until the bot is gated', async () => {
  const { state, f, svc } = setup();
  const shared = {
    version: 1, skillsDir: '~/hermes/shared/skills', readOnly: true, toolsets: ['todo'], soul: 'House rules.',
    connectors: [{ id: 'codebox', label: 'codebox (run, lease, ship)', kind: 'codebox', target: 'user@host' }],
    models: { main: { provider: 'minimax', model: 'MiniMax-M3' }, fallbacks: [] }, retriesBeforeFallback: 1,
  };
  fs.writeFileSync(path.join(state, 'bots-shared.json'), JSON.stringify(shared));
  fs.writeFileSync(path.join(state, 'bots-gate.json'), JSON.stringify({ sshHosts: [], bots: { vpt: { checkout: '~/vpt', lane: 'vpt' } } }));
  const b = await svc.create({ label: 'Ops' });
  // the profile was written, then the gateway told to reconcile its MCP servers now, not on its next tick
  const applyAt = f.calls.findIndex((c) => /mcb_profile_apply\.py$/.test(c.cmd) && !/"read":true/.test(c.input || ''));
  const reloadAt = f.calls.findIndex((c) => / -p 'mcb-ops' -z '\/reload mcp'/.test(c.cmd));
  assert.ok(applyAt >= 0 && reloadAt > applyAt, 'the reload follows the profile write');
  assert.deepEqual([b.reload.ok, typeof b.reload.detail], [true, 'string']);
  assert.match(b.warn, /codebox connector does nothing until the bot "ops" is listed in bots-gate\.json/);
  assert.equal(JSON.parse(f.calls[applyAt].input).set['approvals.mcp_reload_confirm'], false);
  // the effective view tells the same story, and follows the gate file without another save
  const eff = async () => (await svc.effective('ops')).connectors.find((c) => c.id === 'codebox');
  assert.deepEqual([(await eff()).on, (await eff()).inert], [true, 'gate']);
  fs.writeFileSync(path.join(state, 'bots-gate.json'), JSON.stringify({ sshHosts: [], bots: { vpt: { checkout: '~/vpt', lane: 'vpt' }, ops: { checkout: '~/ops', lane: 'codebox' } } }));
  assert.equal((await eff()).inert, undefined);
  // each new bot is warned for itself: adding one bot to the gate does not gate the next
  assert.match((await svc.create({ label: 'Docs' })).warn, /the codebox connector does nothing until the bot "docs" is listed/);
});

test('create fails cleanly when the host refuses: nothing stored', async () => {
  const { state, f, svc } = setup();
  f.set(() => ({ stdout: '', stderr: 'ssh: connect to host: No route to host', sshCode: 255 }));
  await assert.rejects(svc.create({ label: 'Ops' }), (e) => e.status === 502 && /No route to host/.test(e.message));
  assert.equal(fs.existsSync(path.join(state, 'bots.json')), false);
});

test('send: working, then done + unread + notify + trace; the thread resumes its Hermes session; seen -> idle', async () => {
  const { f, notes, traces, svc } = setup();
  await svc.create({ label: 'Ops', project: 'mycodebox' });
  const r = svc.send('ops', { text: 'disk left?' });
  assert.equal(svc.list().bots[0].status, 'working');
  await svc.inflight.get('ops');
  let b = svc.list().bots[0];
  assert.equal(b.status, 'done'); assert.equal(b.unread, 1);
  const first = f.turn();
  assert.match(first.cmd, / -p 'mcb-ops' /); assert.match(first.cmd, / -t 'todo,memory,session_search,skills,vision,mcp-housedocs' /);
  assert.doesNotMatch(first.cmd, /--resume/);
  assert.equal(first.input, 'disk left?');
  assert.deepEqual(svc.thread('ops', r.thread).map((m) => [m.from, m.text]), [['owner', 'disk left?'], ['bot', 'echo: disk left?']]);
  // the turn's usage rides on the reply message and feeds the bot's token chip (and its thread's); the stats row reads it
  assert.deepEqual(svc.thread('ops', r.thread)[1].usage, { model: 'MiniMax-M3', input: 9, output: 0, cacheRead: 0, cacheWrite: 0, total: 9 });
  assert.ok(svc.thread('ops', r.thread)[1].ms >= 0);
  assert.equal(svc.list().bots[0].usage.totalTokens, 9);
  assert.equal(svc.threads('ops').find((t) => t.id === r.thread).usage.totalTokens, 9);
  // the thread's usage line (the dock shows it for a bot target), like a session's
  const du = svc.threadUsage('ops', r.thread);
  assert.equal(du.total.tokens, 9);
  assert.deepEqual(du.context, { used: 9, window: 1000000, pct: 0 });
  assert.equal(notes.length, 1); assert.equal(notes[0].title, 'Ops replied'); assert.equal(notes[0].url, '/?bots=1&bot=ops');
  await new Promise((res) => setImmediate(res));
  assert.equal(traces.length, 1); assert.ok(traces[0][0].body.tags.includes('project:mycodebox'));
  // next turn in the same thread resumes the session Hermes returned
  svc.send('ops', { text: 'and now?', thread: r.thread });
  await svc.inflight.get('ops');
  assert.match(f.turn().cmd, /--resume 'local-\d+'/);
  assert.doesNotMatch(f.turn().cmd, / -m | -t |--provider/);   // Hermes refuses creation flags on resume (exit 2)
  // a toolset of the thread's launch switched off: the next turn starts a new session with the narrowed list
  await svc.updateSettings('ops', { toolsets: ['todo', 'session_search', 'skills', 'vision'] });
  svc.send('ops', { text: 'without memory', thread: r.thread });
  await svc.inflight.get('ops');
  assert.doesNotMatch(f.turn().cmd, /--resume/);
  assert.match(f.turn().cmd, / -t 'todo,session_search,skills,vision,mcp-housedocs' /);
  // a new thread starts a new session
  const r2 = svc.send('ops', { text: 'weekly report' });
  await svc.inflight.get('ops');
  assert.doesNotMatch(f.turn().cmd, /--resume/);
  assert.notEqual(r2.thread, r.thread);
  assert.deepEqual(svc.threads('ops').map((t) => t.id), [r2.thread, r.thread]);
  assert.equal(svc.list().bots[0].unread, 4);
  b = svc.seen('ops');
  assert.equal(b.status, 'idle'); assert.equal(b.unread, 0);
});

test('progress: a running turn reports its clock and its last tool call; the fast poll is served from the cache', async () => {
  let clock = Date.parse('2026-12-07T21:30:00Z');
  const { state, f, svc } = setup({ now: () => clock });
  await svc.create({ label: 'Ops' });
  const dir = path.join(state, 'bots', 'ops');
  fs.mkdirSync(dir, { recursive: true });
  const running = { thread: 't1', msgId: 'm1', at: '2026-12-07T21:29:21.000Z', started: true, deadline: '2026-12-07T21:49:21.000Z' };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ unread: 0, running }));
  const lines = [
    JSON.stringify({ tool: 'skills_list', args: '{}', status: 'ok', ms: 4, end: clock - 120000 }),
    JSON.stringify({ tool: 'mcp__codebox__run_command', args: '{"command":"git log --oneline","token":"secret"}', status: 'error', error: 'exit 128', ms: 452, end: clock - 3000 }),
  ].join('\n');
  f.set((cmd) => (/toollog/.test(cmd) ? { stdout: lines, stderr: '', sshCode: 0, timedOut: false } : null));
  const p = await svc.progress('ops');
  assert.equal(p.running, true);
  assert.deepEqual([p.started, p.thread, p.toolCount, p.lastTool, p.idleS, p.elapsedS, p.leftS, p.hostOk],
    [true, 't1', 2, 'mcp__codebox__run_command', 3, 39, 1161, true]);
  assert.deepEqual([p.steps[1].cmd, p.steps[1].err], ['git log --oneline', 'exit 128']);
  assert.equal(JSON.stringify(p).includes('secret'), false);   // only the command field leaves, not the other arguments
  const calls = f.calls.length;
  assert.deepEqual(await svc.progress('ops'), p);              // inside the 4 s cache: no second ssh
  assert.equal(f.calls.length, calls);
  // a host that does not answer is reported, not thrown; the turn's clock is still known
  clock += 5000;
  f.set((cmd) => (/toollog/.test(cmd) ? { stdout: '', stderr: 'No route to host', sshCode: 255, timedOut: false } : null));
  const down = await svc.progress('ops');
  assert.deepEqual([down.running, down.hostOk, down.lastTool, down.elapsedS], [true, false, null, 44]);
  // no running turn: {running:false}, and no host read at all
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ unread: 0 }));
  const before = f.calls.length;
  assert.deepEqual(await svc.progress('ops'), { running: false });
  assert.equal(f.calls.length, before);
});

test('an attached upload is copied to the Hermes host and the bot gets its path there; the thread keeps the codebox path', async () => {
  const up = tmp('bots-up-');
  const name = '1765000000000-a1b2c3-shot.png', file = path.join(up, name);
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const { state, f, svc } = setup({ uploadsDir: up });
  await svc.create({ label: 'Ops' });
  // the sync that comes with create writes the bot's uploaded files as a read-only root of its fs connector
  const created = JSON.parse(f.calls.filter((c) => /mcb_profile_apply/.test(c.cmd) && !/"read":true/.test(c.input || '')).at(-1).input);
  assert.ok(created.set.mcp_servers.housedocs.args.includes('uploads=~/hermes/work/ops/uploads'));
  f.set((cmd) => (/__MCB_UP=/.test(cmd) ? { stdout: `__MCB_UP=/home/h/hermes/work/ops/uploads/${name}\n`, stderr: '', sshCode: 0 } : null));
  const r = svc.send('ops', { text: `what is this? @${file}` });
  await svc.inflight.get('ops');
  const copy = f.calls.find((c) => /__MCB_UP=/.test(c.cmd));
  assert.ok(Buffer.isBuffer(copy.input)); assert.equal(copy.input.length, 4);
  assert.equal(f.turn().input, `what is this? /home/h/hermes/work/ops/uploads/${name}`);
  assert.equal(svc.thread('ops', r.thread)[0].text, `what is this? @${file}`);
  // a server start (a deploy) has not written the profile yet: the first attached turn syncs it before copying
  const n2 = f.calls.length;
  const svc2 = createBotsService({ stateDir: state, run: f.run, host: 'hermes-host', uploadsDir: up });
  svc2.send('ops', { text: `after a restart @${file}` });
  await svc2.inflight.get('ops');
  const after = f.calls.slice(n2);
  const applyAt = after.findIndex((c) => /mcb_profile_apply\.py$/.test(c.cmd) && !/"read":true/.test(c.input || ''));
  assert.ok(applyAt >= 0 && applyAt < after.findIndex((c) => / -z /.test(c.cmd)), 'the profile is written before the turn');
  assert.ok(JSON.parse(after[applyAt].input).set.mcp_servers.housedocs.args.includes('uploads=~/hermes/work/ops/uploads'));
  // a copy that fails fails the turn with the reason, and the bot never runs
  f.set((cmd) => (/__MCB_UP=/.test(cmd) ? { stdout: '', stderr: 'denied', sshCode: 1 } : null));
  const n = f.calls.length;
  svc2.send('ops', { text: `again @${file}`, thread: r.thread });
  await svc2.inflight.get('ops');
  assert.equal(svc2.list().bots[0].status, 'failed');
  assert.match(svc2.thread('ops', r.thread).at(-1).text, /could not copy 1765000000000-a1b2c3-shot\.png to the Hermes host/);
  assert.ok(!f.calls.slice(n).some((c) => / -z /.test(c.cmd)));
});

test('a first turn whose profile sync fails never answers with the old personality, and the next one syncs again (2026-12-08)', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  // a deploy restarted the dashboard: this process has not written the profile yet. Its first write now fails.
  const applyFails = (cmd, opts) => (/mcb_profile_apply\.py$/.test(cmd) && !/"read":true/.test(opts.input || '') ? { stdout: '', stderr: 'disk full', sshCode: 1 } : null);
  f.set(applyFails);
  const svc2 = createBotsService({ stateDir: state, run: f.run, host: 'hermes-host' });
  const r = svc2.send('ops', { text: 'are you up to date?' });
  await svc2.inflight.get('ops');
  assert.equal(svc2.list().bots[0].status, 'failed');
  assert.match(svc2.thread('ops', r.thread).at(-1).text, /^Failed: could not run the turn: could not prepare the bot profile: disk full/);
  assert.ok(!f.calls.some((c) => /__MCB_STARTED/.test(c.cmd)), 'the bot never started its turn with the older profile');
  // the next turn (Retry) writes it again and then runs; a written profile is not synced a second time in this process
  f.set(null);
  const applies = () => f.calls.filter((c) => /mcb_profile_apply\.py$/.test(c.cmd) && !/"read":true/.test(c.input || '')).length;
  const runs = svc2.send('ops', { text: 'and now?', thread: r.thread });
  await svc2.inflight.get('ops');
  assert.equal(svc2.list().bots[0].status, 'done');
  assert.equal(svc2.thread('ops', runs.thread).at(-1).text, 'echo: and now?');
  const n = applies();
  svc2.send('ops', { text: 'one more', thread: r.thread });
  await svc2.inflight.get('ops');
  assert.equal(applies(), n, 'the profile is written once per server process');
});

test('a long message goes as a text file the bot reads, not a 200-line paste', async () => {
  const up = tmp('bots-long-');
  const { f, svc } = setup({ uploadsDir: up });
  await svc.create({ label: 'Ops' });
  f.set((cmd) => {
    if (!/__MCB_UP=/.test(cmd)) return null;
    const name = (/'([^']+)'$/.exec(cmd) || [])[1];
    return { stdout: `__MCB_UP=/home/h/hermes/work/ops/uploads/${name}\n`, stderr: '', sshCode: 0 };
  });
  const long = 'line\n'.repeat(600);
  const r = svc.send('ops', { text: long });
  await svc.inflight.get('ops');
  const copy = f.calls.find((c) => /__MCB_UP=/.test(c.cmd));
  assert.ok(copy, 'the long text is copied to the Hermes host');
  assert.equal(copy.input.toString(), long.trim(), 'the file holds the whole message');
  const name = (/'([^']+)'$/.exec(copy.cmd) || [])[1];
  assert.match(name, /^\d{10,16}-[0-9a-f]{6}-long-text\.txt$/);
  const saved = fs.readdirSync(up).find((n) => n === name);
  assert.ok(saved, 'the text file is in the uploads folder');
  assert.equal(fs.readFileSync(path.join(up, saved), 'utf8'), long.trim());
  assert.match(svc.thread('ops', r.thread)[0].text, /^Read @.*-long-text\.txt$/);
  assert.doesNotMatch(svc.threads('ops')[0].title, /Read|long-text/, 'the thread is titled from the owner text, not the generated path');
  assert.equal(f.turn().input, `Read /home/h/hermes/work/ops/uploads/${name}`);
});

test('rename thread: title only, no reorder; unknown thread 404, empty or too long 422', async () => {
  const { svc } = setup();
  await svc.create({ label: 'Ops' });
  const r = svc.send('ops', { text: 'first thread' });
  await svc.inflight.get('ops');
  const r2 = svc.send('ops', { text: 'second thread' });
  await svc.inflight.get('ops');
  const before = svc.threads('ops').map((x) => x.id);
  const t = svc.renameThread('ops', r.thread, '  Disk\ncheck  ');
  assert.equal(t.title, 'Disk check'); assert.equal(t.resumable, true); assert.equal(t.id, r.thread);
  assert.deepEqual(svc.threads('ops').map((x) => x.id), before);                       // lastAt untouched
  assert.equal(svc.threads('ops').find((x) => x.id === r.thread).title, 'Disk check');
  assert.throws(() => svc.renameThread('ops', 'nope', 'x'), (e) => e.status === 404);
  assert.throws(() => svc.renameThread('ops', r.thread, '   '), (e) => e.status === 422);
  assert.throws(() => svc.renameThread('ops', r.thread, 'x'.repeat(81)), (e) => e.status === 422);
});

test('close thread: hidden from the list, messages kept, send refused, unknown 404', async () => {
  const { svc } = setup();
  await svc.create({ label: 'Ops' });
  const r = svc.send('ops', { text: 'first thread' });
  await svc.inflight.get('ops');
  assert.throws(() => svc.closeThread('ops', 'nope'), (e) => e.status === 404);
  assert.deepEqual(svc.closeThread('ops', r.thread), { id: r.thread, closed: true });
  assert.equal(svc.threads('ops').length, 0);
  assert.ok(svc.thread('ops', r.thread).length >= 1);
  assert.throws(() => svc.send('ops', { text: 'x', thread: r.thread }), (e) => e.status === 404);
  assert.throws(() => svc.closeThread('ops', r.thread), (e) => e.status === 404);
});

test('a failed turn: failed + reason in the thread; ssh down and timeout', async () => {
  const { f, notes, svc } = setup();
  await svc.create({ label: 'Ops' });
  f.set((cmd) => (/ -z /.test(cmd) ? { stdout: '', stderr: 'ssh: connect to host x port 22: No route to host', sshCode: 255 } : null));
  const r = svc.send('ops', { text: 'hi' });
  await svc.inflight.get('ops');
  const b = svc.list().bots[0];
  assert.equal(b.status, 'failed'); assert.match(b.error, /^ssh: host unreachable/);
  assert.match(svc.thread('ops', r.thread).at(-1).text, /^Failed: ssh: host unreachable/);
  assert.equal(notes.at(-1).title, 'Ops failed');
  f.set((cmd) => (/ -z /.test(cmd) ? { stdout: '', stderr: '', sshCode: 255, timedOut: true } : null));
  svc.send('ops', { text: 'hi', thread: r.thread });
  await svc.inflight.get('ops');
  assert.match(svc.list().bots[0].error, /^timeout/);
});

test('send guards: empty, too long, unknown thread, unknown bot, non-hermes bot', async () => {
  const { state, svc } = setup();
  await svc.create({ label: 'Ops' });
  assert.throws(() => svc.send('ops', { text: '  ' }), /empty/);
  assert.throws(() => svc.send('ops', { text: 'x'.repeat(1_000_001) }), (e) => e.status === 413);   // a long text goes as a file; only 1MB is refused
  assert.throws(() => svc.send('ops', { text: 'x', thread: 'nope' }), (e) => e.status === 404);
  assert.throws(() => svc.send('ghost', { text: 'x' }), (e) => e.status === 404);
  const cfg = JSON.parse(fs.readFileSync(path.join(state, 'bots.json'), 'utf8'));
  cfg.bots.push({ id: 'oc', label: 'OpenClaw', type: 'remote-cli', sshHost: 'vm', cli: 'openclaw', remoteAgent: 'mycodebox' });
  fs.writeFileSync(path.join(state, 'bots.json'), JSON.stringify(cfg));
  assert.throws(() => svc.send('oc', { text: 'x' }), /not built yet/);
  const oc = svc.list().bots.find((b) => b.id === 'oc');
  assert.equal(oc.disabled, true);
});

test('settings: only allowed keys are stored, tools as own switches on the shared list; the profile is re-synced; the next turn passes them', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  await assert.rejects(svc.updateSettings('ops', { toolsets: ['todo', 'whatsapp'] }), (e) => e.status === 422);
  const b = await svc.updateSettings('ops', { label: 'Ops 2', model: 'MiniMax-M2.7-highspeed', toolsets: ['terminal', 'web', 'todo'], project: 'VirtualPyTest' });
  // terminal is a write toolset: the read-only shared setup blocks it whatever the bot asks
  assert.deepEqual([b.label, b.model, b.toolsets, b.project, b.sync.ok], ['Ops 2', 'MiniMax-M2.7-highspeed', ['todo', 'web'], 'VirtualPyTest', true]);
  const rec = JSON.parse(fs.readFileSync(path.join(state, 'bots.json'), 'utf8')).bots[0];
  assert.deepEqual([rec.toolsets, rec.toolsetsOn, rec.toolsetsOff], [undefined, ['web', 'terminal'], ['memory', 'session_search', 'skills', 'vision']]);
  const apply = f.calls.filter((c) => /mcb_profile_apply/.test(c.cmd) && !/"read":true/.test(c.input || '')).at(-1);
  assert.equal(JSON.parse(apply.input).set.model.default, 'MiniMax-M2.7-highspeed');
  svc.send('ops', { text: 'x' }); await svc.inflight.get('ops');
  assert.match(f.turn().cmd, / -m 'MiniMax-M2.7-highspeed' -t 'todo,web,mcp-housedocs' /);
  const eff = await svc.effective('ops');
  assert.deepEqual(eff.toolsets.filter((t) => t.id === 'terminal' || t.id === 'web' || t.id === 'memory').map((t) => [t.id, t.on, t.source]),
    [['memory', false, 'own'], ['web', true, 'own'], ['terminal', false, 'blocked']]);
});

test('shared layer: seeded, validated, a PUT re-syncs every profile; host scripts pushed once; own connector + repo', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  await svc.create({ label: 'Docs' });
  assert.equal(f.calls.filter((c) => /mcb_ro_mcp\.py'\.mcb-tmp/.test(c.cmd)).length, 1);   // installed once per process
  assert.match(f.calls.find((c) => /mcb_ro_mcp\.py'\.mcb-tmp/.test(c.cmd)).input, /def main/);
  assert.equal(svc.getShared().shared.readOnly, true);
  await assert.rejects(svc.putShared({ toolsets: ['todo', 'bogus'] }), (e) => e.status === 422);
  await assert.rejects(svc.putShared({ connectors: [{ id: 'x', label: 'X', kind: 'http', base: 'https://h', allow: ['/a/../b'] }] }), (e) => e.status === 422);
  // a toolset newly switched on in the shared list reaches a bot saved with a full (legacy) list
  const before = svc.getShared().shared.toolsets;
  await svc.putShared({ toolsets: [...before, 'search'] });
  for (const id of ['ops', 'docs']) {
    assert.deepEqual((await svc.effective(id)).toolsets.filter((t) => t.id === 'search').map((t) => [t.on, t.source]), [[true, 'shared']]);
  }
  const n = f.calls.length;
  const r = await svc.putShared({ soul: 'House rules v2.' });
  assert.deepEqual(r.sync.map((x) => [x.id, x.ok]), [['ops', true], ['docs', true]]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'bots-shared.json'), 'utf8')).soul, 'House rules v2.');
  const applies = f.calls.slice(n).filter((c) => /mcb_profile_apply/.test(c.cmd) && !/"read":true/.test(c.input || '')).map((c) => JSON.parse(c.input));
  assert.deepEqual(applies.map((a) => a.profile), ['mcb-ops', 'mcb-docs']);
  assert.match(applies[0].soul, /^House rules v2\./);
  await svc.updateSettings('ops', { repo: { github: 'acme/ops', clone: '~/hermes/work/repos/ops' }, connectors: [{ id: 'repo', label: 'Repo', kind: 'fs', roots: [{ name: 'repo', path: '{clone}' }], git: true }] });
  const last = JSON.parse(f.calls.filter((c) => /mcb_profile_apply/.test(c.cmd) && !/"read":true/.test(c.input || '')).at(-1).input);
  assert.deepEqual(Object.keys(last.set.mcp_servers), ['housedocs', 'github', 'repo']);
  assert.ok(last.set.mcp_servers.repo.args.includes('repo=~/hermes/work/repos/ops'));
  await assert.rejects(svc.updateSettings('ops', { connectors: [{ id: 'bad', label: 'Bad', kind: 'fs', roots: [{ name: 'r', path: '/etc' }] }] }), (e) => e.status === 422);
  // a read token: the panel learns from the sync whether its name is set on the VM, never the value
  const tok = (id, env) => ({ id, label: id, kind: 'http', base: 'https://vpt.example', allow: ['/server/health'], auth: { env, scheme: 'Bearer', allow: ['/server/devices*'] } });
  await svc.updateSettings('docs', { connectors: [tok('vptapi', 'MCB_RO_VPT'), tok('other', 'MCB_RO_SET')] });
  const sent = JSON.parse(f.calls.filter((c) => /mcb_profile_apply/.test(c.cmd) && !/"read":true/.test(c.input || '')).at(-1).input);
  assert.deepEqual([sent.checkEnv, sent.set.mcp_servers.vptapi.env], [['MCB_RO_VPT', 'MCB_RO_SET'], { MCB_RO_VPT: '${MCB_RO_VPT}' }]);
  assert.deepEqual((await svc.effective('docs')).connectors.filter((c) => c.auth).map((c) => [c.id, c.authSet]), [['vptapi', false], ['other', true]]);
  await assert.rejects(svc.updateSettings('docs', { connectors: [tok('k', 'MINIMAX_API_KEY')] }), (e) => e.status === 422);
  assert.equal((await svc.create({ label: 'Shared' })).id, 'shared-2');   // `shared` is the Shared row's id
});

test('a turn starts inside the bot\'s repo copy, so the repo rules load (TASK-280 Phase A, step 1)', async () => {
  const { f, svc } = setup();
  await svc.create({ label: 'Ops', project: 'mycodebox' });
  // no repo yet: the turn runs in the work folder
  svc.send('ops', { text: 'hello' });
  await svc.inflight.get('ops');
  assert.match(f.turn().cmd, /&& cd "\$HOME"\/'hermes\/work'\/'ops' &&/);
  // the bot gets a repo: the next turn starts inside its copy of the repo
  await svc.updateSettings('ops', { repo: { github: 'acme/mycodebox', clone: '~/hermes/work/repos/mycodebox' } });
  svc.send('ops', { text: 'read the rules' });
  await svc.inflight.get('ops');
  const cmd = f.turn().cmd;
  assert.match(cmd, /cd "\$HOME"\/'hermes\/work\/repos\/mycodebox'/);
  assert.match(cmd, /2>\/dev\/null \|\| cd "\$HOME"\/'hermes\/work'\/'ops'/);
});

test('the repo copy and the integration lane are checked before relying on them (suggestions 1 and 2, 2026-12-07)', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Voicebox', project: 'voicebox' });
  const codebox = { id: 'codebox', label: 'Codebox tools', kind: 'codebox', target: 'user@codebox' };
  await svc.updateSettings('voicebox', { repo: { github: 'angelstreet/voicebox', clone: '~/hermes/work/repos/voicebox' }, connectors: [codebox] });
  // the host says the copy is not there; bots-gate names the lane, integration.json does not register it
  f.set((c) => (/\[ -d /.test(c) && !/__MCB_TURN/.test(c) ? { stdout: 'no\n', stderr: '', sshCode: 0 } : null));
  fs.writeFileSync(path.join(state, 'bots-gate.json'), JSON.stringify({ bots: { voicebox: { checkout: '~/voicebox', lane: 'voicebox' } } }));
  fs.writeFileSync(path.join(state, 'integration.json'), JSON.stringify({ repos: { mycodebox: {} } }));
  let eff = await svc.effective('voicebox');
  assert.deepEqual(eff.repo, { github: 'angelstreet/voicebox', clone: '~/hermes/work/repos/voicebox', cloneExists: false });
  assert.deepEqual(eff.lane, { lane: 'voicebox', registered: false });
  assert.deepEqual(eff.warnings.map((w) => w.code), ['lane-missing', 'clone-missing']);
  const tools = eff.connectors.find((c) => c.id === 'codebox');
  assert.equal(tools.on, true);
  assert.match(tools.warn, /ship is refused until the lane "voicebox" is in integration\.json/);
  // the copy appears and the lane is registered: both checks pass, no warning, nothing to say on the connector
  f.set((c) => (/\[ -d /.test(c) && !/__MCB_TURN/.test(c) ? { stdout: 'yes\n', stderr: '', sshCode: 0 } : null));
  fs.writeFileSync(path.join(state, 'integration.json'), JSON.stringify({ repos: { voicebox: {} } }));
  eff = await svc.effective('voicebox');
  assert.equal(eff.repo.cloneExists, true);
  assert.deepEqual(eff.lane, { lane: 'voicebox', registered: true });
  assert.deepEqual(eff.warnings, []);
  assert.equal(eff.connectors.find((c) => c.id === 'codebox').warn, undefined);
});

test('a turn does not hand the repo connector to Hermes while its copy is missing', async () => {
  const { f, svc } = setup();
  await svc.create({ label: 'Ops' });
  const repo = { id: 'repo', label: 'Repo', kind: 'fs', roots: [{ name: 'repo', path: '{clone}' }], git: true };
  await svc.updateSettings('ops', { repo: { github: 'acme/x', clone: '~/hermes/work/repos/x' }, connectors: [repo] });
  f.set((c) => (/\[ -d /.test(c) && !/__MCB_TURN/.test(c) ? { stdout: 'no\n', stderr: '', sshCode: 0 } : null));
  svc.send('ops', { text: 'read it' });
  await svc.inflight.get('ops');
  assert.doesNotMatch(f.calls.filter((c) => / -z /.test(c.cmd)).at(-1).cmd, /mcp-repo/);
  f.set((c) => (/\[ -d /.test(c) && !/__MCB_TURN/.test(c) ? { stdout: 'yes\n', stderr: '', sshCode: 0 } : null));
  svc.send('ops', { text: 'read it again' });
  await svc.inflight.get('ops');
  assert.match(f.calls.filter((c) => / -z /.test(c.cmd)).at(-1).cmd, /mcp-repo/);
});

test('memory, skills, soul views; missing profile -> 404', async () => {
  const { f, svc } = setup();
  await svc.create({ label: 'Ops' });
  assert.deepEqual(await svc.memory('ops'), { memory: 'Owner is in France.', user: '' });
  assert.deepEqual((await svc.skills('ops')).map((s) => [s.name, s.source]), [['p5js', 'own'], ['arxiv', 'own']]);
  const sv = await svc.soul('ops');
  assert.deepEqual([sv.soul, sv.own], ['Short answers.', '']); assert.match(sv.shared, /House rules/);
  await svc.setSoul('ops', 'Be brief.');
  const applied = JSON.parse(f.calls.filter((c) => /mcb_profile_apply/.test(c.cmd) && !/"read":true/.test(c.input || '')).at(-1).input).soul;
  assert.match(applied, /House rules[\s\S]*## This bot\n\nBe brief\.\n$/);
  assert.equal((await svc.soul('ops')).own, 'Be brief.');
  await assert.rejects(svc.setSoul('ops', 'x'.repeat(20001)), (e) => e.status === 422);
  await svc.clearMemory('ops');
  assert.ok(f.calls.some((c) => /: > /.test(c.cmd)));
  f.set(() => ({ stdout: '', stderr: '', sshCode: 3 }));
  await assert.rejects(svc.memory('ops'), (e) => e.status === 404);
});

test('restart during a turn: the owner message is sent again once and its reply lands in the thread', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  const dir = path.join(state, 'bots', 'ops');
  fs.mkdirSync(dir, { recursive: true });
  // what the old process left: the running turn, the owner message it answers, its thread and the ssh pid still alive
  fs.writeFileSync(path.join(dir, 'threads.json'), JSON.stringify({ threads: [{ id: 't1', title: 'disk', sessionId: null, createdAt: 'x', lastAt: 'x' }] }));
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), JSON.stringify({ id: 'm1', at: '2026-12-07T18:51:00Z', thread: 't1', from: 'owner', text: 'disk left?' }) + '\n');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ unread: 0, running: { thread: 't1', msgId: 'm1', at: '2026-12-07T18:51:00Z', pid: 4242 } }));
  const stopped = [];
  const svc2 = createBotsService({ stateDir: state, run: f.run, host: 'hermes-host', stopOrphan: (pid, profile) => (stopped.push([pid, profile]), true) });
  svc2.recover();
  assert.equal(svc2.list().bots[0].status, 'working');
  // the lost turn's ssh is stopped before the resend (it would run the same turn beside it), which carries attempt 1
  assert.deepEqual(stopped, [[4242, 'mcb-ops']]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).running[0].attempt, 1);
  await svc2.inflight.get('ops');
  const b = svc2.list().bots[0];
  assert.equal(b.status, 'done'); assert.equal(b.unread, 1); assert.equal(b.error, null);
  // one question, one answer: the resend answers the owner message already on disk instead of adding it again
  assert.deepEqual(svc2.thread('ops', 't1').map((m) => [m.from, m.text]), [['owner', 'disk left?'], ['bot', 'echo: disk left?']]);
  assert.equal(f.calls.filter((c) => /__MCB_RC/.test(c.cmd)).length, 1);
});

test('restart: the lost turn is failed, never left working forever, when there is nothing to resend', async () => {
  const { state, svc } = setup();
  await svc.create({ label: 'Ops' });
  fs.mkdirSync(path.join(state, 'bots', 'ops'), { recursive: true });
  fs.writeFileSync(path.join(state, 'bots', 'ops', 'state.json'), JSON.stringify({ unread: 0, running: { thread: 't1', at: 'x' } }));
  const svc2 = createBotsService({ stateDir: state, run: async () => ({}), host: 'h' });
  assert.equal(svc2.list().bots[0].status, 'working');
  svc2.recover();
  assert.equal(svc2.list().bots[0].status, 'failed');
});

test('a dashboard restart mid-turn reattaches: the reply lands once, nothing is sent again (owner 2026-12-07)', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  // the old process starts the turn, then its wait never returns (the process died)
  let release;
  const held = new Promise((r) => { release = r; });
  f.set((cmd) => (/__MCB_TURN=/.test(cmd) ? held.then(() => ({ stdout: '__MCB_TURN=unknown\n', stderr: '', sshCode: 0 })) : null));
  const r = svc.send('ops', { text: 'long job' });
  while (!f.turn()) await new Promise((res) => setImmediate(res));
  await new Promise((res) => setTimeout(res, 10));
  const st = JSON.parse(fs.readFileSync(path.join(state, 'bots', 'ops', 'state.json'), 'utf8'));
  assert.equal(st.running[0].started, true); assert.ok(st.running[0].deadline);
  // the new process: the turn is still on the host, so it is collected, not failed
  f.set(null);
  const starts = f.calls.filter((c) => /__MCB_STARTED/.test(c.cmd)).length;
  const svc2 = createBotsService({ stateDir: state, run: f.run, host: 'hermes-host' });
  assert.equal(svc2.list().bots[0].status, 'working');
  svc2.recover();
  await svc2.inflight.get('ops');
  assert.equal(svc2.list().bots[0].status, 'done');
  assert.deepEqual(svc2.thread('ops', r.thread).map((m) => [m.from, m.text]), [['owner', 'long job'], ['bot', 'echo: long job']]);
  assert.equal(f.calls.filter((c) => /__MCB_STARTED/.test(c.cmd)).length, starts, 'nothing started again');
  await new Promise((res) => setImmediate(res));
  assert.ok(f.calls.some((c) => /^rm -rf "\$HOME"\/'hermes\/turns'\/'/.test(c.cmd)), 'the host folder is removed');
  assert.equal(svc2.threads('ops')[0].resumable, true);   // the session id came back through the recovered reply
  // the old wait coming back late adds nothing
  release();
  await svc.inflight.get('ops');
  assert.equal(svc2.thread('ops', r.thread).length, 2);
});

test('recover: a lost turn, a turn that never started, a turn past its deadline (killed)', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  const msgOf = (thread) => svc.thread('ops', thread).at(-1).text;
  const running = (extra) => {
    f.set(null);
    const r = svc.send('ops', { text: 'x' });
    return svc.inflight.get('ops').then(() => {
      const id = svc.thread('ops', r.thread)[0].id;
      fs.writeFileSync(path.join(state, 'bots', 'ops', 'state.json'), JSON.stringify({ unread: 0, running: { thread: r.thread, msgId: id, at: new Date().toISOString(), ...extra } }));
      fs.writeFileSync(path.join(state, 'bots', 'ops', 'messages.jsonl'), fs.readFileSync(path.join(state, 'bots', 'ops', 'messages.jsonl'), 'utf8').split('\n').filter((l) => !/"turnId"/.test(l)).join('\n'));
      return r.thread;
    });
  };
  const again = async () => { const s2 = createBotsService({ stateDir: state, run: f.run, host: 'hermes-host', sleep: async () => {} }); s2.recover(); await s2.inflight.get('ops'); return s2; };
  // the host lost it (rebooted)
  let t = await running({ started: true, deadline: new Date(Date.now() + 600000).toISOString() });
  f.set((cmd) => (/__MCB_TURN=/.test(cmd) ? { stdout: '__MCB_TURN=lost\n', stderr: '', sshCode: 0 } : null));
  let s2 = await again();
  assert.equal(s2.list().bots[0].status, 'failed'); assert.match(msgOf(t), /^Failed: the Hermes host lost the turn/);
  // the restart hit before the start: nothing ran there, so the message is sent again once (no acting connector on)
  t = await running({});
  s2 = await again();
  await s2.inflight.get('ops');
  assert.equal(msgOf(t), 'echo: x');
  assert.equal(s2.list().bots[0].status, 'done');
  // host unreachable and the deadline passed: killed there, failed here
  t = await running({ started: true, deadline: new Date(Date.now() - 1000).toISOString() });
  f.set((cmd) => (/__MCB_TURN=/.test(cmd) ? { stdout: '', stderr: 'No route to host', sshCode: 255 } : null));
  const n = f.calls.length;
  s2 = await again();
  assert.match(msgOf(t), /^Failed: timeout/);
  assert.ok(f.calls.slice(n).some((c) => /pkill -KILL -s/.test(c.cmd)));
});

test('a second restart during the resent turn fails it with Retry, never a restart loop', async () => {
  const { state, svc } = setup();
  await svc.create({ label: 'Ops' });
  const dir = path.join(state, 'bots', 'ops');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'threads.json'), JSON.stringify({ threads: [{ id: 't1', title: 'disk', sessionId: null, createdAt: 'x', lastAt: 'x' }] }));
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), JSON.stringify({ id: 'm1', at: '2026-12-07T18:51:00Z', thread: 't1', from: 'owner', text: 'disk left?' }) + '\n');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ unread: 0, running: { thread: 't1', msgId: 'm1', at: '2026-12-07T18:51:00Z', attempt: 1 } }));
  const svc2 = createBotsService({ stateDir: state, run: async () => ({}), host: 'h' });
  svc2.recover();
  assert.equal(svc2.list().bots[0].status, 'failed');
  const last = svc2.thread('ops', 't1').at(-1);
  assert.equal(last.error, 'restart'); assert.match(last.text, /reply was lost\. Send again\./);
});

test('a cut turn with an acting connector on is never resent automatically: a ship may already have happened', async () => {
  const { state, f, svc } = setup();
  // the codebox connector is the one that acts: an automatic resend could ship a branch twice
  const shared = { version: 1, skillsDir: '~/hermes/shared/skills', readOnly: true, toolsets: ['todo'], soul: 'House rules.',
    connectors: [{ id: 'codebox', label: 'codebox (run, lease, ship)', kind: 'codebox', target: 'user@host' }],
    models: { main: { provider: 'minimax', model: 'MiniMax-M3' }, fallbacks: [] }, retriesBeforeFallback: 1 };
  fs.writeFileSync(path.join(state, 'bots-shared.json'), JSON.stringify(shared));
  await svc.create({ label: 'Ops' });
  const dir = path.join(state, 'bots', 'ops');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'threads.json'), JSON.stringify({ threads: [{ id: 't1', title: 'ship', sessionId: null, createdAt: 'x', lastAt: 'x' }] }));
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), JSON.stringify({ id: 'm1', at: '2026-12-07T18:51:00Z', thread: 't1', from: 'owner', text: 'ship the branch' }) + '\n');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ unread: 0, running: { thread: 't1', msgId: 'm1', at: '2026-12-07T18:51:00Z', pid: 4242 } }));
  const stopped = [], turns = f.calls.length;
  const svc2 = createBotsService({ stateDir: state, run: f.run, host: 'hermes-host', stopOrphan: (pid) => (stopped.push(pid), true) });
  svc2.recover();
  // the owner decides with Retry: no turn ran again and the orphan is left alone
  assert.equal(svc2.list().bots[0].status, 'failed');
  const last = svc2.thread('ops', 't1').at(-1);
  assert.equal(last.error, 'restart'); assert.match(last.text, /reply was lost\. Send again\./);
  assert.equal(f.calls.slice(turns).filter((c) => / -z /.test(c.cmd)).length, 0);
  assert.deepEqual(stopped, []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).running, null);
});

test('colour: listed with each bot; a colour-only change is saved without touching the Hermes host', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  assert.ok(svc.list().colors.includes(svc.list().bots[0].color));
  const n = f.calls.length;
  const b = await svc.updateSettings('ops', { color: '#4fd6c8' });
  assert.equal(b.color, '#4fd6c8');
  assert.equal(f.calls.length, n);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'bots.json'), 'utf8')).bots[0].color, '#4fd6c8');
  await assert.rejects(svc.updateSettings('ops', { color: 'url(x)' }), (e) => e.status === 422);
});

test('two-way sync: an edit made in Hermes is read back into bots.json and the next push does not overwrite it', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  const profile = { model: 'MiniMax-M3', soul: null, modelAt: 1, soulAt: 1 };
  let written = null;
  f.set((cmd, opts) => {
    if (!/mcb_profile_apply\.py/.test(cmd) || !opts.input) return null;
    const req = JSON.parse(opts.input);
    if (req.read) return { stdout: JSON.stringify({ ok: true, current: profile }), stderr: '', sshCode: 0 };
    written = req;
    return { stdout: JSON.stringify({ ok: true, changed: [], env: {} }), stderr: '', sshCode: 0 };
  });
  profile.soul = (await svc.soul('ops')).soul;   // what the first push wrote (the fake file holds it)
  const base = JSON.parse(fs.readFileSync(path.join(state, 'bots.json'), 'utf8')).bots[0];
  profile.soul = null;
  // nobody edited: no pull, the push goes out
  assert.deepEqual((await svc.syncBot('ops')).pulled, undefined);
  // Hermes edit: new model and a new personality (base + own)
  const shared = svc.getShared().shared;
  profile.model = 'MiniMax-M2'; profile.soulAt = 5; profile.modelAt = 5;
  profile.soul = `${shared.soul.trim()}\n\n## This bot\n\nEdited in Hermes.\n`;
  const eff = await svc.effective('ops');
  assert.equal(eff.models.main.model, 'MiniMax-M2'); assert.equal(eff.soul.own, 'Edited in Hermes.');
  const stored = JSON.parse(fs.readFileSync(path.join(state, 'bots.json'), 'utf8')).bots[0];
  assert.equal(stored.model, 'MiniMax-M2'); assert.equal(stored.soulOwn, 'Edited in Hermes.');
  // a startup/shared sync pushes the Hermes values back, not the old ones
  await svc.syncAll();
  assert.equal(written.set.model.default, 'MiniMax-M2'); assert.match(written.soul, /Edited in Hermes\./);
  // a save here is newer than the profile: mycodebox wins and pushes
  await new Promise((r) => setTimeout(r, 5));
  profile.modelAt = 1;
  await svc.updateSettings('ops', { model: 'MiniMax-M3' });
  assert.equal(written.set.model.default, 'MiniMax-M3');
  assert.ok(base.applied);
});

test('close thread while the bot is still answering is allowed', async () => {
  const { svc } = setup();
  await svc.create({ label: 'Ops' });
  const r = svc.send('ops', { text: 'long one' });
  assert.deepEqual(svc.closeThread('ops', r.thread), { id: r.thread, closed: true });
  await svc.inflight.get('ops');
  assert.equal(svc.threads('ops').length, 0);
});

test('health: gateway status, scheduler heartbeat and jobs; a silent host reads down', async () => {
  const { f, svc } = setup();
  await svc.create({ label: 'Ops' });
  const status = JSON.stringify({ gateway_running: true, gateway_state: 'running', overall: 'ok', components: { storage: { status: 'ok' } } });
  const jobs = JSON.stringify({ jobs: [{ id: 'j1', name: 'digest', schedule_display: 'every 1h', enabled: true, last_status: 'ok' }] });
  const reply = (beat, st = status, j = jobs) => f.set(() => ({ stdout: `__MCB_NOW=1000\n__MCB_BEAT=${beat}\n__MCB_STATUS\n${st}\n__MCB_JOBS\n${j}`, stderr: '', sshCode: 0 }));
  reply('990.5 123');
  let h = await svc.health('ops');
  assert.equal(h.status, 'ok');
  assert.deepEqual(h.routines.map((r) => [r.name, r.schedule, r.enabled]), [['digest', 'every 1h', true]]);
  assert.match(f.calls.at(-1).cmd, /127\.0\.0\.1:9120\/api\/status/);
  reply('100 123', status, '');
  h = await svc.health('ops');
  assert.equal(h.status, 'warn');
  assert.deepEqual(h.routines, []);
  reply('990', '');
  assert.equal((await svc.health('ops')).status, 'down');
  f.set(() => ({ stdout: '', stderr: 'No route to host', sshCode: 255 }));
  h = await svc.health('ops');
  assert.equal(h.status, 'down');
  assert.equal(h.routines, null);
});

test('readFile: a file the bot named is read on its host, with the file panel name rules before and after (owner 2026-12-07)', async () => {
  const { f, svc } = setup();
  await svc.create({ label: 'Reader' });
  const host = (o) => (cmd, opts) => (/b64encode/.test(cmd) ? { stdout: `noise\n${JSON.stringify(o(JSON.parse(opts.input)))}\n`, stderr: '', sshCode: 0 } : null);
  f.set(host((req) => ({ path: '/home/u/hermes/work/reader/notes.md', name: 'notes.md', b64: Buffer.from(`# ${req.path} in ${req.dirs.join(',')}`).toString('base64'), size: 30 })));
  const r = await svc.readFile('reader', './notes.md', '/home/u/docs');
  assert.equal(r.name, 'notes.md'); assert.equal(r.truncated, false);
  assert.equal(r.text, '# notes.md in /home/u/docs,~/hermes/work/reader');   // the open document's folder first, then the work folder
  const before = f.calls.length;
  assert.equal((await svc.readFile('reader', 'secret.md')).status, 403);
  assert.equal((await svc.readFile('reader', 'shot.png')).status, 415);
  assert.equal(f.calls.length, before, 'a refused name never reaches the host');
  f.set(host(() => ({ path: '/home/u/x/api-key.md', name: 'api-key.md', b64: '', size: 0 })));
  assert.equal((await svc.readFile('reader', 'link.md')).status, 403, 'a symlink to a secret-like name is refused after');
  f.set(host(() => ({ path: '/home/u/x.md', name: 'x.md', b64: Buffer.from('a\0b').toString('base64'), size: 3 })));
  assert.equal((await svc.readFile('reader', 'x.md')).status, 415);
  f.set(host(() => ({ status: 404, error: 'no such file on the bot host' })));
  assert.deepEqual(await svc.readFile('reader', 'gone.md'), { status: 404, error: 'no such file on the bot host' });
  assert.equal((await svc.readFile('nobody', 'a.md')).status, 404);
});

const settle = async (svc, id) => { while (svc.inflight.has(id)) await svc.inflight.get(id); };

test('parallel threads: a second thread is taken while the first answers; the same thread and a fourth are queued and run after', async () => {
  const { svc } = setup();
  await svc.create({ label: 'Ops' });
  const a = svc.send('ops', { text: 'one' }), b = svc.send('ops', { text: 'two' });
  assert.deepEqual(svc.list().bots[0].runningThreads, [a.thread, b.thread]);
  const again = svc.send('ops', { text: 'again', thread: a.thread });
  assert.equal(again.queued, true); assert.equal(again.thread, a.thread);
  assert.deepEqual(svc.queued('ops', a.thread).map((m) => m.text), ['again']);
  assert.deepEqual(svc.thread('ops', a.thread).map((m) => m.text), ['one'], 'a queued message is not in the thread yet');
  svc.send('ops', { text: 'three' });
  const four = svc.send('ops', { text: 'four' });
  assert.equal(four.queued, true);
  assert.equal(svc.threads('ops').length, 4);
  await settle(svc, 'ops');
  assert.deepEqual(svc.list().bots[0].runningThreads, []);
  assert.deepEqual(svc.thread('ops', a.thread).map((m) => [m.from, m.text]), [['owner', 'one'], ['bot', 'echo: one'], ['owner', 'again'], ['bot', 'echo: again']]);
  assert.deepEqual(svc.thread('ops', four.thread).map((m) => m.from), ['owner', 'bot']);
  assert.deepEqual(svc.queued('ops', a.thread), []);
  for (const t of [b]) assert.deepEqual(svc.thread('ops', t.thread).map((m) => m.from), ['owner', 'bot']);
});

test('a queued message can be removed before it runs; closing the thread drops its queue', async () => {
  const { svc } = setup();
  await svc.create({ label: 'Ops' });
  const a = svc.send('ops', { text: 'one' });
  const q = svc.send('ops', { text: 'never', thread: a.thread });
  assert.deepEqual(svc.unqueue('ops', a.thread, q.msg.id), { removed: true });
  assert.deepEqual(svc.unqueue('ops', a.thread, q.msg.id), { removed: false });
  svc.send('ops', { text: 'dropped', thread: a.thread });
  svc.closeThread('ops', a.thread);
  await settle(svc, 'ops');
  assert.deepEqual(svc.thread('ops', a.thread).map((m) => m.text), ['one', 'echo: one']);
});

test('stop kills the running turn on the host, the thread says Stopped (no failure), and its queue runs next', async () => {
  const { f, notes, svc } = setup();
  await svc.create({ label: 'Ops' });
  // the first turn runs until it is killed: the wait answers `running`, then `lost` once the kill came
  let killed = false, first = null;
  f.set((cmd) => {
    if (/__MCB_STARTED/.test(cmd) && !first) first = turnIdOf(cmd);
    if (/pkill -KILL -s/.test(cmd)) { killed = true; return { stdout: '', stderr: '', sshCode: 0 }; }
    if (/__MCB_TURN=/.test(cmd) && turnIdOf(cmd) === first) {
      return killed ? { stdout: '__MCB_TURN=lost\n', stderr: '', sshCode: 0 } : new Promise((r) => setTimeout(() => r({ stdout: '__MCB_TURN=running\n', stderr: '', sshCode: 0 }), 5));
    }
    return null;
  });
  const a = svc.send('ops', { text: 'long job' });
  svc.send('ops', { text: 'do this instead', thread: a.thread });
  await new Promise((r) => setTimeout(r, 20));   // the turn has started on the host
  assert.deepEqual(await svc.stop('ops', a.thread), { stopped: true });
  assert.equal(killed, true);
  await settle(svc, 'ops');
  assert.deepEqual(svc.thread('ops', a.thread).map((m) => [m.from, m.text]), [['owner', 'long job'], ['system', 'Stopped.'], ['owner', 'do this instead'], ['bot', 'echo: do this instead']]);
  const b = svc.list().bots[0];
  assert.notEqual(b.status, 'failed'); assert.equal(b.error, null);
  assert.equal(notes.some((n) => /failed/.test(n.title)), false);
  assert.deepEqual(await svc.stop('ops', a.thread), { stopped: false }, 'nothing runs: nothing to stop');
});

test('stop on a turn no process follows (stale state) ends it at once', async () => {
  const { state, svc } = setup();
  await svc.create({ label: 'Ops' });
  const a = svc.send('ops', { text: 'one' });
  await settle(svc, 'ops');
  const file = path.join(state, 'bots', 'ops', 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...st, running: [{ thread: a.thread, msgId: 'abc-1', at: new Date().toISOString(), started: true }] }));
  assert.deepEqual(svc.list().bots[0].runningThreads, [a.thread]);
  assert.deepEqual(await svc.stop('ops', a.thread), { stopped: true });
  assert.deepEqual(svc.list().bots[0].runningThreads, []);
  assert.equal(svc.thread('ops', a.thread).at(-1).text, 'Stopped.');
});

test('a dashboard restart with two threads running reattaches both: one reply each, nothing sent again', async () => {
  const { state, f, svc } = setup();
  await svc.create({ label: 'Ops' });
  const a = svc.send('ops', { text: 'one' }), b = svc.send('ops', { text: 'two' });
  await svc.inflight.get('ops');
  // what a dashboard killed mid-turn leaves: both turns started, their replies not yet stored
  const dir = path.join(state, 'bots', 'ops');
  const kept = fs.readFileSync(path.join(dir, 'messages.jsonl'), 'utf8').split('\n').filter((l) => l && JSON.parse(l).from === 'owner');
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), kept.join('\n') + '\n');
  const deadline = new Date(Date.now() + 600000).toISOString();
  const running = [a, b].map((r) => ({ thread: r.thread, msgId: r.msg.id, at: r.msg.at, started: true, deadline, parallel: true }));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ unread: 0, running }));
  f.set((cmd) => (/__MCB_TURN/.test(cmd) ? { stdout: '__MCB_TURN=done\nback\n__MCB_RC=0\n{"session_id":"s1"}\n', stderr: '', sshCode: 0, timedOut: false } : null));
  const before = f.calls.length;
  const next = createBotsService({ stateDir: state, run: f.run, host: 'hermes-host', sleep: async () => {} });
  next.recover();
  await next.inflight.get('ops');
  for (const r of [a, b]) assert.deepEqual(next.thread('ops', r.thread).map((m) => m.from), ['owner', 'bot']);
  assert.deepEqual(next.list().bots[0].runningThreads, []);
  assert.equal(f.calls.slice(before).some((c) => /__MCB_STARTED/.test(c.cmd)), false);
});
