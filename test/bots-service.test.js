// bots-service.js with a fake ssh runner on a temp state dir: create/delete profile, send -> working -> done/failed, threads
// resume their Hermes session, notify + trace, settings, memory/soul views, restart recovery. No host, no live state.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createBotsService } from '../bots-service.js';

function fakeRun() {
  const calls = [];
  let next = null;
  const run = async (host, cmd, opts = {}) => {
    calls.push({ host, cmd, input: opts.input });
    if (next) { const r = next(cmd, opts); if (r) return r; }
    if (/ -z /.test(cmd)) {
      const sid = (/--resume '([^']+)'/.exec(cmd) || [])[1] || `local-${calls.length}`;
      return { stdout: `echo: ${opts.input}\n\n__MCB_RC=0\n${JSON.stringify({ session_id: sid, completed: true, failed: false, model: 'MiniMax-M3', input_tokens: 9 })}`, stderr: '', sshCode: 0, timedOut: false };
    }
    if (/__MCB_FILE/.test(cmd)) return { stdout: '__MCB_FILE=MEMORY.md\nOwner is in France.\n__MCB_FILE=USER.md\n', stderr: '', sshCode: 0 };
    if (/-name SKILL.md/.test(cmd)) return { stdout: './creative/p5js\n./research/arxiv\n', stderr: '', sshCode: 0 };
    if (/head -c 20000 .*SOUL.md/.test(cmd)) return { stdout: 'Short answers.', stderr: '', sshCode: 0 };
    return { stdout: '', stderr: '', sshCode: 0, timedOut: false };
  };
  return { run, calls, set: (f) => { next = f; } };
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
  assert.deepEqual(cfg.bots[0], { id: 'ops-assistant', label: 'Ops assistant', type: 'hermes', project: 'mycodebox', model: 'MiniMax-M3', toolsets: ['todo', 'memory', 'session_search', 'skills'], profile: 'mcb-ops-assistant' });
  // a second bot with the same name gets its own id and profile
  assert.equal((await svc.create({ label: 'Ops assistant' })).id, 'ops-assistant-2');
  await svc.remove('ops-assistant');
  assert.match(f.calls.at(-1).cmd, /profile delete -y 'mcb-ops-assistant'/);
  assert.deepEqual(svc.list().bots.map((x) => x.id), ['ops-assistant-2']);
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
  assert.throws(() => svc.send('ops', { text: 'again', thread: r.thread }), (e) => e.status === 409 && e.code === 'busy');
  await svc.inflight.get('ops');
  let b = svc.list().bots[0];
  assert.equal(b.status, 'done'); assert.equal(b.unread, 1);
  const first = f.calls.at(-1);
  assert.match(first.cmd, / -p 'mcb-ops' /); assert.match(first.cmd, / -t 'todo,memory,session_search,skills' /);
  assert.doesNotMatch(first.cmd, /--resume/);
  assert.equal(first.input, 'disk left?');
  assert.deepEqual(svc.thread('ops', r.thread).map((m) => [m.from, m.text]), [['owner', 'disk left?'], ['bot', 'echo: disk left?']]);
  assert.equal(notes.length, 1); assert.equal(notes[0].title, 'Ops replied'); assert.equal(notes[0].url, '/?bots=1&bot=ops');
  await new Promise((res) => setImmediate(res));
  assert.equal(traces.length, 1); assert.ok(traces[0][0].body.tags.includes('project:mycodebox'));
  // next turn in the same thread resumes the session Hermes returned
  svc.send('ops', { text: 'and now?', thread: r.thread });
  await svc.inflight.get('ops');
  assert.match(f.calls.at(-1).cmd, /--resume 'local-\d+'/);
  // a new thread starts a new session
  const r2 = svc.send('ops', { text: 'weekly report' });
  await svc.inflight.get('ops');
  assert.doesNotMatch(f.calls.at(-1).cmd, /--resume/);
  assert.notEqual(r2.thread, r.thread);
  assert.deepEqual(svc.threads('ops').map((t) => t.id), [r2.thread, r.thread]);
  assert.equal(svc.list().bots[0].unread, 3);
  b = svc.seen('ops');
  assert.equal(b.status, 'idle'); assert.equal(b.unread, 0);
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
  assert.throws(() => svc.send('ops', { text: 'x'.repeat(4001) }), (e) => e.status === 413);
  assert.throws(() => svc.send('ops', { text: 'x', thread: 'nope' }), (e) => e.status === 404);
  assert.throws(() => svc.send('ghost', { text: 'x' }), (e) => e.status === 404);
  const cfg = JSON.parse(fs.readFileSync(path.join(state, 'bots.json'), 'utf8'));
  cfg.bots.push({ id: 'oc', label: 'OpenClaw', type: 'remote-cli', sshHost: 'vm', cli: 'openclaw', remoteAgent: 'mycodebox' });
  fs.writeFileSync(path.join(state, 'bots.json'), JSON.stringify(cfg));
  assert.throws(() => svc.send('oc', { text: 'x' }), /not built yet/);
  const oc = svc.list().bots.find((b) => b.id === 'oc');
  assert.equal(oc.disabled, true);
});

test('settings: only allowed keys and toolsets are stored, and the next turn passes them', async () => {
  const { f, svc } = setup();
  await svc.create({ label: 'Ops' });
  assert.throws(() => svc.updateSettings('ops', { toolsets: ['todo', 'whatsapp'] }), (e) => e.status === 422);
  const b = svc.updateSettings('ops', { label: 'Ops 2', model: 'MiniMax-M2.7-highspeed', toolsets: ['terminal', 'todo'], project: 'VirtualPyTest' });
  assert.deepEqual([b.label, b.model, b.toolsets, b.project], ['Ops 2', 'MiniMax-M2.7-highspeed', ['todo', 'terminal'], 'VirtualPyTest']);
  svc.send('ops', { text: 'x' }); await svc.inflight.get('ops');
  assert.match(f.calls.at(-1).cmd, / -m 'MiniMax-M2.7-highspeed' -t 'todo,terminal' /);
});

test('memory, skills, soul views; missing profile -> 404', async () => {
  const { f, svc } = setup();
  await svc.create({ label: 'Ops' });
  assert.deepEqual(await svc.memory('ops'), { memory: 'Owner is in France.', user: '' });
  assert.deepEqual((await svc.skills('ops')).map((s) => s.name), ['p5js', 'arxiv']);
  assert.deepEqual(await svc.soul('ops'), { soul: 'Short answers.' });
  await svc.setSoul('ops', 'Be brief.');
  assert.equal(f.calls.find((c) => /SOUL.md.mcb-tmp/.test(c.cmd)).input, 'Be brief.');
  await assert.rejects(svc.setSoul('ops', '  '), (e) => e.status === 422);
  await svc.clearMemory('ops');
  assert.ok(f.calls.some((c) => /: > /.test(c.cmd)));
  f.set(() => ({ stdout: '', stderr: '', sshCode: 3 }));
  await assert.rejects(svc.memory('ops'), (e) => e.status === 404);
});

test('restart during a turn: the lost turn is failed, not working forever', async () => {
  const { state, svc } = setup();
  await svc.create({ label: 'Ops' });
  fs.mkdirSync(path.join(state, 'bots', 'ops'), { recursive: true });
  fs.writeFileSync(path.join(state, 'bots', 'ops', 'state.json'), JSON.stringify({ unread: 0, running: { thread: 't1', at: 'x' } }));
  const svc2 = createBotsService({ stateDir: state, run: async () => ({}), host: 'h' });
  assert.equal(svc2.list().bots[0].status, 'working');
  svc2.recover();
  assert.equal(svc2.list().bots[0].status, 'failed');
});
