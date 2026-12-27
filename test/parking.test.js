import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, mkdirSync, utimesSync } from 'node:fs';

import { join } from 'node:path';
import { createClaudeIndex, claudeOfPane, claudeAttachedOfPane, minimaxOfPane, minimaxPidsUnder, codexOfPane, opencodePidsUnder, opencodeOfPane, codexPidsUnder, codexMetaOf, codexRolloutsOf, codexResumeCommand, busyChildren, lastActivityOf, resumeCommand, leasesOfSession, capView, createParking, fmtIdle, readManualNotes, isWatcher, rcArchivedInTail, transcriptFile, autoParkArchived, ownChildTree, isDescendant } from '../parking.js';
import { spawn, execFileSync } from 'node:child_process';
import { tmp } from './helpers-tmp.js';
import { BARE_FLAGS } from '../bare-mode.js';

const table = (rows) => { // rows: [pid, ppid, args]
  const children = new Map(), args = new Map();
  for (const [pid, ppid, a] of rows) { args.set(pid, a); if (!children.has(ppid)) children.set(ppid, []); children.get(ppid).push(pid); }
  return { children, args, rss: new Map() };
};

test('claudeOfPane skips a bash -c wrapper and takes the claude that has a session file', () => {
  const t = table([[10, 1, 'tmux pane shell'], [11, 10, 'bash -c /home/u/.local/bin/claude --x; exec bash -l'], [12, 11, '/home/u/.local/bin/claude --dangerously-skip-permissions --remote-control A']]);
  const idx = new Map([[12, { pid: 12, sessionId: 's1', status: 'idle' }]]);
  assert.equal(claudeOfPane(10, t, idx).pid, 12);
  assert.equal(claudeOfPane(10, t, new Map()), null);
});

test('claudeAttachedOfPane finds the background session a `claude attach <job>` pane shows (session task317-streamer, 2026-12-09)', () => {
  // the pane holds only the attach client; the daemon's bg process (outside the pane) owns the session record
  const t = table([[10, 1, 'bash'], [11, 10, 'claude attach c240aa4e'], [50, 2, 'claude bg-spare --bg-spare /tmp/x.sock']]);
  const idx = new Map([[50, { pid: 50, sessionId: 'c240aa4e-be2e-4b58-9ba2-82fcd7a83c15', jobId: 'c240aa4e' }], [60, { pid: 60, sessionId: 'ffff0000-1111' }]]);
  assert.equal(claudeOfPane(10, t, idx), null);   // nothing in the pane itself owns a session
  assert.equal(claudeAttachedOfPane(10, t, idx).info.sessionId, 'c240aa4e-be2e-4b58-9ba2-82fcd7a83c15');
  assert.equal(claudeAttachedOfPane(10, t, idx).attachJob, 'c240aa4e');   // park stops it with `claude stop <job>`
  // a record without jobId is matched by the conversation id's prefix
  assert.equal(claudeAttachedOfPane(10, t, new Map([[50, { pid: 50, sessionId: 'c240aa4e-be2e' }]])).pid, 50);
  assert.equal(claudeAttachedOfPane(10, t, new Map([[60, { pid: 60, sessionId: 'ffff0000-1111' }]])), null);   // no such job: no guess
  assert.equal(claudeAttachedOfPane(10, table([[10, 1, 'bash'], [11, 10, 'claude --resume x']]), idx), null);   // not an attach pane
});

test('busyChildren ignores MCP servers, reports other children', () => {
  const t = table([[1, 0, 'claude'], [2, 1, 'node /x/mcp-server.js'], [3, 1, 'sleep 600']]);
  assert.deepEqual(busyChildren(1, t).map((c) => c.pid), [3]);
});

test('lastActivityOf takes the later of Claude stamp and reporter turn', () => {
  assert.deepEqual(lastActivityOf({ info: { statusUpdatedAt: 100 }, reporterAt: 50 }), { at: 100, source: 'claude' });
  assert.deepEqual(lastActivityOf({ info: { statusUpdatedAt: 100 }, reporterAt: 150 }), { at: 150, source: 'reporter' });
  assert.equal(lastActivityOf({ info: null, reporterAt: 0 }), null);
});

test('resumeCommand reuses the launch command, model and remote-control, then --resume id', () => {
  const base = 'claude --dangerously-skip-permissions';
  assert.equal(resumeCommand({ base, args: 'claude --dangerously-skip-permissions --model opus --remote-control X -n X', name: 'TASK 1', sessionId: 'abc' }),
    "claude --dangerously-skip-permissions --model opus --remote-control 'TASK 1' -n 'TASK 1' --resume abc");
  assert.equal(resumeCommand({ base, args: 'claude --dangerously-skip-permissions', name: 'n', sessionId: 'abc' }), "claude --dangerously-skip-permissions --remote-control 'n' -n 'n' --resume abc");
  // a name-less record (old entries) and a base that already sets Remote Control add nothing
  assert.equal(resumeCommand({ base, args: 'claude', sessionId: 'abc' }), 'claude --dangerously-skip-permissions --resume abc');
  assert.equal(resumeCommand({ base: 'claude --remote-control', args: 'claude', name: 'n', sessionId: 'abc' }), 'claude --remote-control --resume abc');
  // the unified move forwards its selected effort; a bad level is refused, never typed
  assert.equal(resumeCommand({ base, args: 'claude', name: 'n', sessionId: 'abc', effort: 'high' }), "claude --dangerously-skip-permissions --effort high --remote-control 'n' -n 'n' --resume abc");
  assert.throws(() => resumeCommand({ base, args: 'claude', sessionId: 'abc', effort: 'extreme' }), /invalid effort/);
});

test('leasesOfSession matches by session or Claude name, ignores others', () => {
  const ls = [{ id: 'l1', agent: 'TASK-33-games', purpose: '' }, { id: 'l2', agent: 'someone-else', purpose: 'deploy' }];
  assert.deepEqual(leasesOfSession(ls, ['TASK33-games', 'x']).map((l) => l.id), ['l1']);
  assert.deepEqual(leasesOfSession(ls, ['TASK99']), []);
});

test('capView: under the cap no candidates; over it lists idle-longest first', () => {
  const mk = (name, la, state = 'idle') => ({ name, agent: 'claude', state, lastActivity: la });
  const under = capView({ sessions: [mk('a', 1)], cap: 10, now: 1e6 });
  assert.equal(under.over, 0); assert.deepEqual(under.candidates, []);
  const sessions = [...Array.from({ length: 12 }, (_, i) => mk('s' + i, 1000 + i * 100)), mk('busy', 1, 'working'), { name: 'sh', agent: 'bash', state: 'idle' }];
  const v = capView({ sessions, cap: 10, now: 1e6 });
  assert.equal(v.live, 13); assert.equal(v.over, 3);
  assert.equal(v.candidates[0].name, 's0');           // oldest idle first; the working one is never a candidate
  assert.ok(!v.candidates.some((c) => c.name === 'busy' || c.name === 'sh'));
  assert.equal(fmtIdle(90), '90m'); assert.equal(fmtIdle(600), '10h'); assert.equal(fmtIdle(4320), '3d');
});

test('claude index reads session files and ignores junk', async () => {
  const dir = tmp('cs-');
  writeFileSync(join(dir, '5.json'), JSON.stringify({ pid: 5, sessionId: 'x', cwd: '/c' }));
  writeFileSync(join(dir, '6.json'), '{half');
  writeFileSync(join(dir, '7.key'), 'k');
  const m = await createClaudeIndex({ dir }).get();
  assert.deepEqual([...m.keys()], [5]);
});

function harness({ exits = true, hasSendKey = false } = {}) {
  const dir = tmp('pk-');
  const log = [];
  let alive = true, exists = true;
  const tmux = { exists: async () => exists, kill: async (n) => { log.push('kill ' + n); exists = false; }, sendText: async (n, t) => log.push('text ' + t), sendEnter: async () => { log.push('enter'); if (exits) alive = false; },
    ...(hasSendKey ? { sendKey: async (_n, k) => log.push('key ' + k) } : {}),
    create: async (n, cwd) => { log.push('create ' + cwd); exists = true; } };
  const p = createParking({ file: join(dir, 'parked.json'), tmux, exitWaitMs: 50, pollMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) });
  const facts = { claude: { pid: 9, info: { status: 'idle', sessionId: 'sid', cwd: '/w', name: 'N', statusUpdatedAt: 7 }, args: 'claude --dangerously-skip-permissions --remote-control N' }, state: 'idle', attached: false, reporterWaiting: false, backgroundWork: 0, busy: [], leases: [], rssMb: 300, priority: 'P1' };
  return { p, log, facts, file: join(dir, 'parked.json'), isAlive: async () => alive };
}

test('checks refuse every unsafe case', () => {
  const { p, facts } = harness();
  assert.deepEqual(p.checks(facts), []);
  const bad = (patch) => p.checks({ ...facts, ...patch });
  assert.match(bad({ claude: { ...facts.claude, info: { ...facts.claude.info, status: 'busy' } } })[0], /not idle/);
  assert.match(bad({ state: 'working' })[0], /board state/);
  assert.match(bad({ attached: true })[0], /attached/);
  assert.match(bad({ reporterWaiting: true })[0], /pending/);
  assert.match(bad({ backgroundWork: 2 })[0], /background/);
  assert.match(bad({ busy: [{ pid: 1, args: 'sleep 9' }] })[0], /child process/);
  assert.match(bad({ leases: null })[0], /vpt-lease/);
  assert.match(bad({ leases: [{ id: 'L' }] })[0], /holds vpt-lease: L/);
  assert.match(bad({ claude: null })[0], /no Claude/);
});

test('park never types /exit onto a person\'s unsent text', async () => {
  const h = harness();
  await assert.rejects(h.p.park('S', h.facts, { claudeAlive: h.isAlive, keepDraft: async () => true }), (e) => e.status === 409 && /unsent text/.test(e.message));
  assert.deepEqual(h.log, []);                       // nothing typed, nothing killed
  assert.deepEqual(await h.p.list(), []);
  await h.p.park('S', h.facts, { claudeAlive: h.isAlive, keepDraft: async () => false });
  assert.equal(h.log[0], 'text /exit');
});

test('park: record first, /exit, kill only after claude is gone; resume recreates and removes the record', async () => {
  const h = harness();
  const rec = await h.p.park('S', h.facts, { claudeAlive: h.isAlive });
  assert.equal(rec.sessionId, 'sid');
  assert.deepEqual(h.log, ['text /exit', 'enter', 'kill S']);
  assert.equal(JSON.parse(readFileSync(h.file, 'utf8')).parked.S.cwd, '/w');
  const started = [];
  const out = await h.p.resume('S', { base: 'claude --dangerously-skip-permissions', start: async (n, r, cmd) => started.push(cmd) });
  assert.equal(started[0], "claude --dangerously-skip-permissions --remote-control 'N' -n 'N' --resume sid");
  assert.equal(out.sessionId, 'sid');
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')).parked, {});
  await assert.rejects(h.p.resume('S', { base: 'c', start: async () => {} }), /not parked/);
});

test('a session without the harness keeps it: the parked record carries it and resume starts --safe-mode', async () => {
  const h = harness();
  const facts = { ...h.facts, noHarness: true };
  const rec = await h.p.park('S', facts, { claudeAlive: h.isAlive });
  assert.equal(rec.noHarness, true);
  assert.equal(JSON.parse(readFileSync(h.file, 'utf8')).parked.S.noHarness, true);
  const started = [];
  const out = await h.p.resume('S', { base: 'claude --dangerously-skip-permissions', start: async (n, r, cmd) => started.push(cmd) });
  assert.equal(out.noHarness, true);
  assert.equal(started[0], `claude --dangerously-skip-permissions${BARE_FLAGS} --remote-control 'N' -n 'N' --resume sid`);
});

test('park: a `claude attach <job>` pane stops the background session, never types /exit (task317-streamer, 2026-12-09)', async () => {
  const h = harness({ hasSendKey: true });
  let alive = true;
  const facts = { ...h.facts, claude: { ...h.facts.claude, attachJob: 'c240aa4e' } };
  const stopped = [];
  const rec = await h.p.park('S', facts, { claudeAlive: async () => alive, stopBackground: async (job, pid) => { stopped.push([job, pid]); alive = false; } });
  assert.deepEqual(stopped, [['c240aa4e', 9]]);
  assert.deepEqual(h.log, ['kill S']);                // the attach client gets no keystroke; the pane closes once the session is gone
  assert.equal(rec.sessionId, 'sid');                 // resume is the usual `claude --resume <id>`
  // a stop that fails or never takes leaves everything running and no record
  const h2 = harness();
  const f2 = { ...h2.facts, claude: { ...h2.facts.claude, attachJob: 'c240aa4e' } };
  await assert.rejects(h2.p.park('S', f2, { claudeAlive: async () => true, stopBackground: async () => { throw new Error('boom'); } }), (e) => e.status === 500 && /not stopped: boom/.test(e.message));
  await assert.rejects(h2.p.park('S', f2, { claudeAlive: async () => true, stopBackground: async () => {} }), /did not stop/);
  assert.deepEqual(h2.log, []);
  assert.deepEqual(await h2.p.list(), []);
});

test('park: claude that does not exit leaves the session alive and no record', async () => {
  const h = harness({ exits: false });
  await assert.rejects(h.p.park('S', h.facts, { claudeAlive: h.isAlive }), /did not exit/);
  assert.ok(!h.log.some((l) => l.startsWith('kill')));
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')).parked, {});
});

test('park refuses with reasons and does not touch tmux', async () => {
  const h = harness();
  await assert.rejects(h.p.park('S', { ...h.facts, leases: [{ id: 'L' }] }, { claudeAlive: h.isAlive }), (e) => e.status === 409 && e.reasons.length === 1);
  assert.deepEqual(h.log, []);
  assert.ok(!existsSync(h.file));
});

test('dead park: no agent in the pane -> records dead:true, skips /exit, kills tmux; resume runs claude --resume', async () => {
  const h = harness();
  const facts = { ...h.facts, claude: null, minimax: null, dead: true, cwd: '/w/dead', sessionId: 'dead-sid' };
  assert.deepEqual(h.p.checks(facts), []);                 // the only refusal that used to fire is gone
  const rec = await h.p.park('D', facts, { claudeAlive: h.isAlive });
  assert.equal(rec.dead, true);
  assert.equal(rec.sessionId, 'dead-sid');
  assert.equal(rec.cwd, '/w/dead');
  assert.equal(rec.claudeName, 'D');                       // same shape as a live Claude park, so resume is unchanged
  assert.deepEqual(h.log, ['kill D']);                     // no /exit, no wait: nothing was running
  assert.equal(JSON.parse(readFileSync(h.file, 'utf8')).parked.D.dead, true);
  const started = [];
  const out = await h.p.resume('D', { base: 'claude --dangerously-skip-permissions', start: async (n, r, cmd) => started.push(cmd) });
  assert.equal(started[0], "claude --dangerously-skip-permissions --remote-control 'D' -n 'D' --resume dead-sid");
  assert.equal(out.dead, true);
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')).parked, {});
});

test('dead park without a conversation id still parks (sessionId null); resume refuses before creating tmux', async () => {
  const h = harness();
  const facts = { ...h.facts, claude: null, minimax: null, dead: true, cwd: '/w/dead', sessionId: null };
  const rec = await h.p.park('D', facts, { claudeAlive: h.isAlive });
  assert.equal(rec.sessionId, null);
  assert.equal(rec.dead, true);
  assert.deepEqual(h.log, ['kill D']);
  let started = false;
  await assert.rejects(h.p.resume('D', { base: 'claude', start: async () => { started = true; } }), (e) => e.status === 400 && /no conversation id/.test(e.message));
  assert.equal(started, false);                            // refused before anything was launched
  assert.ok(!h.log.includes('create /w/dead'));             // and before a tmux session was created
  assert.equal(JSON.parse(readFileSync(h.file, 'utf8')).parked.D.sessionId, null);   // still parked, nothing lost
});

test('dead park keeps the other refusals: lease held, busy children, no lease readable; an unknown pane is still refused', async () => {
  const h = harness();
  const dead = { ...h.facts, claude: null, minimax: null, dead: true, cwd: '/w', sessionId: 'x' };
  assert.match(h.p.checks({ ...dead, leases: [{ id: 'L' }] })[0], /holds vpt-lease: L/);
  assert.match(h.p.checks({ ...dead, busy: [{ pid: 1, args: 'sleep 9' }] })[0], /child process/);
  assert.match(h.p.checks({ ...dead, leases: null })[0], /vpt-lease/);
  assert.match(h.p.checks({ ...dead, attached: true })[0], /attached/);
  assert.match(h.p.checks({ claude: null, minimax: null })[0], /no Claude, Codex, MiniMax or OpenCode/);   // no dead flag -> unchanged refusal
  await assert.rejects(h.p.park('D', { ...dead, leases: [{ id: 'L' }] }, { claudeAlive: h.isAlive }), (e) => e.status === 409);
  assert.deepEqual(h.log, []);
});

test('readManualNotes parses valid entries (newest first), skips bad rows, tolerates missing/corrupt file', async () => {
  const dir = tmp('ghosty-mn-');
  const file = join(dir, 'parked.json');
  assert.deepEqual(await readManualNotes(file), []);                     // missing file -> []
  writeFileSync(file, '{not json');                                       // corrupt JSON -> []
  assert.deepEqual(await readManualNotes(file), []);
  writeFileSync(file, JSON.stringify({                                     // valid: newest first, non-object row skipped
    a: { resume: 'tmux new -A -s a', parkedAt: '2026-10-04T12:00:00Z', how: 'reason a' },
    b: 'not an object',
    c: { resume: 'tmux new -A -s c', parkedAt: '2026-10-06T08:00:00Z', how: 'reason c' },
  }));
  const out = await readManualNotes(file);
  assert.deepEqual(out.map((m) => m.session), ['c', 'a']);
  assert.equal(out[0].parkedAt, Date.parse('2026-10-06T08:00:00Z'));
  assert.equal(out[0].how, 'reason c');
  assert.equal(out[0].resume, 'tmux new -A -s c');
  assert.equal(out[1].how, 'reason a');
  writeFileSync(file, JSON.stringify({ x: { resume: 'r', parkedAt: 'not-a-date', how: 'h' } }));   // invalid ISO -> null
  const one = await readManualNotes(file);
  assert.equal(one.length, 1);
  assert.equal(one[0].session, 'x');
  assert.equal(one[0].parkedAt, null);
});

test('session-cap-check: no finding under the cap, one finding listing idle-longest over it', async () => {
  const { summarize } = await import('../scripts/session-cap-check.js');
  assert.deepEqual(summarize({ live: 9, cap: 10, over: 0, candidates: [], parked: [{}], ramSavedMb: 300 }).findings, []);
  assert.deepEqual(summarize({ live: 12, cap: 10, over: 2, candidates: [{ name: 'a', idleMin: 3000, rssMb: 300 }], parked: [] }, 6000).findings, []);   // RAM to spare: no finding
  const f = summarize({ live: 12, cap: 10, over: 2, candidates: [{ name: 'a', idleMin: 3000, rssMb: 300 }], parked: [] }, 2000).findings;
  assert.equal(f.length, 1); assert.match(f[0].body, /a \(2d\)/);
});
// MiniMax harness: same shape as harness() above, but the pane's agent is minimax-code / mcode; no claude session file.
function mmHarness({ exits = true, hasCtrlC = true, hasSendKey = false } = {}) {
  const dir = tmp('pk-mm-');
  const log = [];
  let alive = true, exists = true;
  const tmux = {
    exists: async () => exists,
    kill: async (n) => { log.push('kill ' + n); exists = false; },
    sendText: async (n, t) => log.push('text ' + t),
    sendEnter: async () => { log.push('enter'); if (exits) alive = false; },
    ...(hasSendKey ? { sendKey: async (_n, k) => log.push('key ' + k) } : {}),
    ...(hasCtrlC ? { sendCtrlC: async () => log.push('ctrlc') } : {}),
    create: async (n, cwd) => { log.push('create ' + cwd); exists = true; },
  };
  const p = createParking({ file: join(dir, 'parked.json'), tmux, exitWaitMs: 50, pollMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) });
  const facts = { minimax: { pid: 12, cwd: '/w', args: 'mcode' }, state: 'idle', attached: false, reporterWaiting: false, backgroundWork: 0, busy: [], leases: [], rssMb: 200, priority: 'P1' };
  return { p, log, facts, file: join(dir, 'parked.json'), isAlive: async () => alive };
}

test('minimaxOfPane finds the minimax-code pid in the tree', () => {
  const t = table([[10, 1, 'tmux pane shell'], [11, 10, 'bash -c mcode -c; exec bash -l'], [12, 11, '/home/u/.local/node-v24.21.0-linux-x64/bin/mcode']]);
  assert.equal(minimaxOfPane(10, t, '/w').pid, 12);
  assert.equal(minimaxOfPane(10, t, '/w').cwd, '/w');
  assert.equal(minimaxOfPane(10, t, '/w').args, '/home/u/.local/node-v24.21.0-linux-x64/bin/mcode');
  assert.equal(minimaxOfPane(99, t, '/w'), null);
  const t2 = table([[1, 0, 'tmux pane'], [2, 1, '/opt/minimax-code --something']]);
  assert.equal(minimaxOfPane(1, t2, '/w').pid, 2);
  assert.equal(minimaxOfPane(12, table([[12, 0, '/usr/bin/python3']]), '/w'), null);
});

test('minimaxPidsUnder returns empty when no minimax-code / mcode is in the tree', () => {
  const t = table([[1, 0, 'bash'], [2, 1, 'claude --dangerously-skip-permissions']]);
  assert.deepEqual(minimaxPidsUnder(1, t), []);
});

test('checks for a minimax session: busy / lease / attached / reporter refusals; no Claude-specific reasons', () => {
  const { p, facts } = mmHarness();
  assert.deepEqual(p.checks(facts), []);
  const bad = (patch) => p.checks({ ...facts, ...patch });
  assert.match(bad({ minimax: null })[0], /no Claude, Codex, MiniMax or OpenCode/);
  assert.match(bad({ state: 'working' })[0], /board state/);
  assert.match(bad({ attached: true })[0], /attached/);
  assert.match(bad({ reporterWaiting: true })[0], /pending/);
  assert.match(bad({ backgroundWork: 2 })[0], /background/);
  assert.match(bad({ busy: [{ pid: 1, args: 'sleep 9' }] })[0], /child process/);
  assert.match(bad({ leases: null })[0], /vpt-lease/);
  assert.match(bad({ leases: [{ id: 'L' }] })[0], /holds vpt-lease: L/);
});

test('minimax park: records agent + cwd, /exit + Enter, kills tmux; resume runs base -c', async () => {
  const h = mmHarness();
  const rec = await h.p.park('S', h.facts, { claudeAlive: h.isAlive });
  assert.equal(rec.agent, 'minimax');
  assert.equal(rec.cwd, '/w');
  assert.equal(rec.priority, 'P1');
  assert.equal(rec.rssMb, 200);
  assert.ok(!('sessionId' in rec));
  assert.ok(!('claudeName' in rec));
  assert.deepEqual(h.log, ['text /exit', 'enter', 'kill S']);
  const stored = JSON.parse(readFileSync(h.file, 'utf8')).parked.S;
  assert.equal(stored.agent, 'minimax');
  assert.equal(stored.cwd, '/w');
  const started = [];
  const out = await h.p.resume('S', { base: 'PATH=$HOME/.local/node-v24.21.0-linux-x64/bin:$PATH mcode', start: async (n, r, cmd) => started.push(cmd) });
  assert.equal(started[0], 'PATH=$HOME/.local/node-v24.21.0-linux-x64/bin:$PATH mcode -c');
  assert.equal(out.cwd, '/w');
  assert.equal(out.agent, 'minimax');
  assert.equal(out.cmd, 'PATH=$HOME/.local/node-v24.21.0-linux-x64/bin:$PATH mcode -c');
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')).parked, {});
  await assert.rejects(h.p.resume('S', { base: 'mcode', start: async () => {} }), /not parked/);
});

test('minimax park: /exit did not take -> Ctrl-C twice then kill tmux anyway', async () => {
  const h = mmHarness({ exits: false });
  const rec = await h.p.park('S', h.facts, { claudeAlive: h.isAlive });
  assert.equal(rec.agent, 'minimax');
  assert.deepEqual(h.log, ['text /exit', 'enter', 'ctrlc', 'ctrlc', 'kill S']);
});

test('minimax park: missing sendCtrlC falls through to kill (still finishes)', async () => {
  const h = mmHarness({ exits: false, hasCtrlC: false });
  const rec = await h.p.park('S', h.facts, { claudeAlive: h.isAlive });
  assert.equal(rec.agent, 'minimax');
  assert.deepEqual(h.log, ['text /exit', 'enter', 'kill S']);
});

// A usage-limit stop leaves the submitted prompt in the box ("Your prompt is preserved"): /exit typed into it is
// appended to the draft and submitted, so the agent never quits and the park hangs (2026-12-03). Ctrl-U clears the
// box first, in every agent (Claude, MiniMax, OpenCode, Codex); an empty box is unaffected.
test('park clears a preserved prompt with Ctrl-U before the quit command, for every agent', async () => {
  const c = harness({ hasSendKey: true });
  await c.p.park('S', c.facts, { claudeAlive: c.isAlive });
  assert.deepEqual(c.log, ['key C-u', 'text /exit', 'enter', 'kill S']);

  const m = mmHarness({ hasSendKey: true });
  await m.p.park('S', m.facts, { claudeAlive: m.isAlive });
  assert.deepEqual(m.log, ['key C-u', 'text /exit', 'enter', 'kill S']);

  const x = mmHarness({ hasSendKey: true });
  const codex = { codex: { pid: 12, cwd: '/w', args: 'codex', sessionId: 'c1' }, state: 'idle', attached: false, reporterWaiting: false, backgroundWork: 0, busy: [], leases: [], rssMb: 200 };
  await x.p.park('S', codex, { claudeAlive: x.isAlive });
  assert.deepEqual(x.log, ['key C-u', 'text /quit', 'enter', 'kill S']);
});

test('minimax park refuses with reasons and does not touch tmux', async () => {
  const h = mmHarness();
  await assert.rejects(h.p.park('S', { ...h.facts, leases: [{ id: 'L' }] }, { claudeAlive: h.isAlive }), (e) => e.status === 409 && e.reasons.length === 1);
  assert.deepEqual(h.log, []);
  assert.ok(!existsSync(h.file));
});
test('resume validates saved records before creating tmux or executing a command', async () => {
  const h = harness();
  await h.p.park('S', h.facts, { claudeAlive: h.isAlive });
  h.log.length = 0;
  await assert.rejects(h.p.resume('S', { base: 'claude', validate: async () => { throw new Error('invalid saved cwd'); }, start: async () => { throw new Error('must not start'); } }), /invalid saved cwd/);
  assert.deepEqual(h.log, []);
  const saved = JSON.parse(readFileSync(h.file, 'utf8'));
  saved.parked.S.sessionId = 'fake;echo nope';
  writeFileSync(h.file, JSON.stringify(saved));
  const fresh = createParking({ file: h.file, tmux: { exists: async () => false, create: async () => h.log.push('create') } });
  await assert.rejects(fresh.resume('S', { base: 'claude', start: async () => h.log.push('start') }), /invalid resume session id/);
  assert.deepEqual(h.log, []);
});

test('busyChildren ignores the mcode helper every MiniMax session runs, still reports real work under it', () => {
  const helper = 'node --input-type=module --eval\nimport { spawn } from "node:child_process";\nimport x from "y";';
  const t = { children: new Map([[1, [2, 3]]]), args: new Map([[2, helper], [3, 'npm test']]) };
  assert.deepEqual(busyChildren(1, t).map((c) => c.pid), [3]);
  assert.deepEqual(busyChildren(1, { children: new Map([[1, [2]]]), args: new Map([[2, helper.replace(/\n/g, '\\012')]]) }), []);
  assert.deepEqual(busyChildren(1, { children: new Map([[1, [2]]]), args: new Map([[2, 'node --input-type=module --eval "doWork()"']]) }).length, 1);
});

const WATCH = "/bin/bash -c source /h/.claude/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && eval 'until ! pgrep -f gate >/dev/null; do sleep 3; done; tail -3 /x/log'";
const okFacts = { claude: { pid: 5, info: { status: 'idle', sessionId: 's' }, args: 'claude' }, state: 'done', busy: [], leases: [] };
const mkP = () => createParking({ file: join(tmp('park-'), 'p.json'), tmux: {} });

test('a finished session whose only leftovers are watcher loops parks (status shell, reporter job count ignored)', () => {
  assert.equal(isWatcher(WATCH), true);
  assert.equal(isWatcher('/bin/bash -c source /h/.claude/shell-snapshots/snapshot-1.sh && eval "npm test"'), false);
  const p = mkP();
  const f = { ...okFacts, claude: { ...okFacts.claude, info: { status: 'shell', sessionId: 's' } }, busy: [{ pid: 7, args: WATCH }, { pid: 8, args: WATCH }], backgroundWork: 2 };
  assert.deepEqual(p.checks(f), []);
});

test('real work still blocks: a build child, a busy turn, a held lease, shell status with a non-watcher child', () => {
  const p = mkP();
  const sh = { ...okFacts.claude, info: { status: 'shell', sessionId: 's' } };
  const r = p.checks({ ...okFacts, claude: sh, busy: [{ pid: 7, args: WATCH }, { pid: 9, args: 'npm test' }] });
  assert.ok(r.some((x) => /running child process: npm test/.test(x)) && r.some((x) => /not idle/.test(x)));
  assert.match(p.checks({ ...okFacts, claude: { ...okFacts.claude, info: { status: 'busy', sessionId: 's' } } })[0], /"busy", not idle/);
  assert.match(p.checks({ ...okFacts, leases: [{ id: 'L1' }] })[0], /holds vpt-lease: L1/);
  assert.match(p.checks({ ...okFacts, backgroundWork: 1 })[0], /1 background job/);
});

const TAKEOVER = '{"type":"system","subtype":"informational","content":"Remote Control disconnected \u2014 another connection took over this session (usually another device or Claude Code session) \u2014 this device is standing down (code 4090)"}';
const GONE = '{"type":"system","subtype":"informational","content":"Remote Control disconnected \u2014 this session was ended or archived from another device or app (code 4090)"}';
test('rcArchivedInTail: the 4090 line archives, a later bridge_status reconnects, other text does not', () => {
  const ACTIVE = '{"type":"system","subtype":"bridge_status","content":"/remote-control is active \u00b7 x"}';
  assert.equal(rcArchivedInTail(GONE), true);
  assert.equal(rcArchivedInTail(`${ACTIVE}\n${GONE}\n`), true);
  assert.equal(rcArchivedInTail(`${GONE}\n${ACTIVE}\n`), false);
  assert.equal(rcArchivedInTail('nothing about it'), false);
  // a take-over shares code 4090 but the owner keeps working elsewhere: never archived
  assert.equal(rcArchivedInTail(TAKEOVER), false);
  assert.equal(transcriptFile('/p', '/home/u/my.proj', 'sid'), '/p/-home-u-my-proj/sid.jsonl');
});

test('autoParkArchived parks only archived + parkable sessions, announces a refusal once, skips managers and live bridges', async () => {
  const claude = (bridge) => ({ pid: 5, info: { status: 'idle', sessionId: 's', cwd: '/w', bridgeSessionId: bridge } });
  const tails = { done: GONE, held: GONE, live: GONE, mgr: GONE, plain: 'no marker', taken: TAKEOVER };
  const panes = ['done', 'held', 'live', 'mgr', 'plain', 'taken'].map((name) => ({ name, claude: claude(name === 'live' ? 'session_x' : null) }));
  const parked = [], notices = [], seen = new Map();
  const p = mkP();
  const run = () => autoParkArchived({
    panes, tailOf: async (info) => tails[panes.find((x) => x.claude.info === info).name], seen, skip: (n) => n === 'mgr',
    factsOf: async (n) => ({ ...okFacts, leases: n === 'held' ? [{ id: 'L9' }] : [] }), checks: (f) => p.checks(f),
    park: async (n) => { parked.push(n); }, notice: async (x) => { notices.push(x); },
  });
  assert.deepEqual(await run(), ['done']);
  await run();
  assert.deepEqual(parked, ['done', 'done']);
  const held = notices.filter((n) => n.session === 'held');
  assert.equal(held.length, 1); assert.match(held[0].reasons[0], /holds vpt-lease: L9/);
  assert.ok(!notices.some((n) => ['live', 'mgr', 'plain', 'taken'].includes(n.session)));
});

const MENU = 'Background work is running\n 1. Exit and stop tasks\n 2. Move to background and exit\n 3. Stay';
function menuHarness(busy) {
  const sent = []; let alive = true;
  const tmux = { sendText: async (_n, t) => { sent.push(t); if (t === '1') alive = false; }, sendEnter: async () => {}, kill: async () => { sent.push('kill'); } };
  const p = createParking({ file: join(tmp('park-'), 'p.json'), tmux, exitWaitMs: 200, pollMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) });
  const facts = { ...okFacts, busy: [], backgroundWork: 0 };
  return { p, sent, facts, opts: { claudeAlive: async () => alive, readPane: async () => MENU, busyNow: async () => busy } };
}

test('exit menu with watcher loops only: sends 1 and parks', async () => {
  const h = menuHarness([{ pid: 7, args: WATCH }]);
  const rec = await h.p.park('s', h.facts, h.opts);
  assert.equal(rec.session, 's');
  assert.deepEqual(h.sent.filter((x) => x !== '/exit'), ['1', 'kill']);
});

test('exit menu with a real child: sends 3 (Stay), reports the reason, does not park', async () => {
  const h = menuHarness([{ pid: 7, args: WATCH }, { pid: 9, args: 'npm test' }]);
  await assert.rejects(h.p.park('s', h.facts, h.opts), (e) => e.status === 409 && /npm test/.test(e.reasons[0]));
  assert.deepEqual(h.sent.filter((x) => x !== '/exit'), ['3']);
  assert.equal(await h.p.get('s'), null);
});

// ---------------------------------------------------------------------------------------------
// Codex: the pane is found through the process tree, the conversation through its rollout file.
// ---------------------------------------------------------------------------------------------
// A temp ~/.codex/sessions tree: `rollouts` writes rollout-<name>.jsonl under <dir>/YYYY/MM/DD with a first line
// holding the session meta, and an explicit mtime so "newest wins" is deterministic (no sleeping in tests).
function rollout(sessionsDir, { day = '2026/10/20', id, cwd, at = 1000, tail = '', flat = false } = {}) {
  const dir = join(sessionsDir, day);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rollout-2026-10-20T10-00-00-${id}.jsonl`);
  const meta = { id, cwd, originator: 'codex_cli_rs', cli_version: '0.0.0' };
  const line = flat ? JSON.stringify({ sessionId: id, cwd }) : JSON.stringify({ timestamp: '2026-10-20T10:00:00.000Z', type: 'session_meta', payload: meta });
  writeFileSync(file, line + '\n' + tail);
  utimesSync(file, at / 1000, at / 1000);
  return file;
}

test('codexMetaOf reads the session meta off the first line (payload or flat record), ignores junk', () => {
  assert.deepEqual(codexMetaOf('{"type":"session_meta","payload":{"id":"abc","cwd":"/w"}}'), { sessionId: 'abc', cwd: '/w' });
  assert.deepEqual(codexMetaOf('{"sessionId":"old","cwd":"/w"}'), { sessionId: 'old', cwd: '/w' });   // older layout
  assert.equal(codexMetaOf('{not json'), null);
  assert.equal(codexMetaOf('{"type":"session_meta","payload":{"cwd":"/w"}}'), null);                  // no id
});

test('codexPidsUnder finds the codex binary, skips a `bash -c codex` wrapper, and nothing else matches', () => {
  const t = table([[10, 1, 'tmux pane shell'], [11, 10, 'bash -c codex; exec bash -l'], [12, 11, '/home/u/.local/bin/codex --dangerously-bypass-approvals-and-sandbox']]);
  assert.deepEqual(codexPidsUnder(10, t), [12]);                       // pid 11 is the wrapper: parking waits on the real agent
  assert.deepEqual(codexPidsUnder(10, table([[10, 1, 'tmux pane'], [11, 10, 'codex --dangerously-bypass-approvals-and-sandbox']])), [11]);
  assert.deepEqual(codexPidsUnder(10, table([[10, 1, 'bash'], [11, 10, 'claude --dangerously-skip-permissions']])), []);
});

test('codexRolloutsOf lists the logs of the pane cwd, newest first; another cwd is left out', async () => {
  const dir = tmp('cx-sessions-');
  rollout(dir, { id: 'other-newer', cwd: '/w/other', at: 9000 });
  rollout(dir, { id: 'ours-old', cwd: '/w', at: 1000 });
  rollout(dir, { id: 'ours-new', cwd: '/w', at: 5000 });
  const ids = async (cwd) => (await codexRolloutsOf(dir, cwd)).map((f) => codexMetaOf(readFileSync(f, 'utf8').split('\n')[0]).sessionId);
  assert.deepEqual(await ids('/w'), ['ours-new', 'ours-old']);
  assert.deepEqual(await ids('/w (deleted)'), ['ours-new', 'ours-old']);
  assert.deepEqual(await ids('/w/unknown'), []);
  assert.deepEqual(await codexRolloutsOf(join(dir, 'nope'), '/w'), []);   // missing tree
  // Only the first line is read: a huge conversation body does not matter, and a cwd later in the file cannot win over the meta.
  rollout(dir, { id: 'ours-big', cwd: '/w', at: 7000, tail: ('{"type":"event_msg","payload":{"cwd":"/elsewhere"}}\n').repeat(5000) });
  assert.deepEqual(await ids('/w'), ['ours-big', 'ours-new', 'ours-old']);
  assert.deepEqual(await ids('/elsewhere'), []);                          // the body cwd never counts
});

test('codexOfPane: the id comes only from the log proven to be this pane, never from the folder alone', async () => {
  const dir = tmp('cx-pane-');
  rollout(dir, { id: 'sid-older-proven', cwd: '/w', at: 1000 });
  rollout(dir, { id: 'sid-newer-other', cwd: '/w', at: 5000 });
  const [newer, older] = await codexRolloutsOf(dir, '/w');
  const t = table([[10, 1, 'tmux pane shell'], [11, 10, 'bash -c codex; exec bash -l'], [12, 11, '/usr/local/bin/codex --dangerously-bypass-approvals-and-sandbox']]);
  const asked = [];
  const found = await codexOfPane(10, t, '/w', async (q) => { asked.push(q); return older; });
  assert.deepEqual(asked, [{ pid: 12, cwd: '/w' }]);
  assert.equal(found.sessionId, 'sid-older-proven');
  assert.equal(found.file, older);
  assert.notEqual(found.file, newer);
  assert.equal(found.cwd, '/w');
  assert.equal(found.args, '/usr/local/bin/codex --dangerously-bypass-approvals-and-sandbox');
  assert.equal(await codexOfPane(10, table([[10, 1, 'bash']]), '/w', async () => older), null);   // no codex process
  for (const logOf of [async () => null, async () => { throw new Error('no screen'); }, async () => join(dir, 'gone.jsonl')]) {
    const unproven = await codexOfPane(10, t, '/w', logOf);   // process found, nothing to resume and no usage to report
    assert.deepEqual([unproven.pid, unproven.sessionId, unproven.file], [12, null, null]);
  }
});

// Codex harness: same shape as mmHarness(), the pane's agent is `codex` and the conversation id is known.
function cxHarness({ exits = true, sessionId = 'cx-sid', hasCtrlC = true } = {}) {
  const dir = tmp('pk-cx-');
  const log = [];
  let alive = true, exists = true;
  const tmux = {
    exists: async () => exists,
    kill: async (n) => { log.push('kill ' + n); exists = false; },
    sendText: async (n, t) => log.push('text ' + t),
    sendEnter: async () => { log.push('enter'); if (exits) alive = false; },
    ...(hasCtrlC ? { sendCtrlC: async () => log.push('ctrlc') } : {}),
    create: async (n, cwd) => { log.push('create ' + cwd); exists = true; },
  };
  const p = createParking({ file: join(dir, 'parked.json'), tmux, exitWaitMs: 50, pollMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) });
  const facts = { codex: { pid: 12, cwd: '/w', args: 'codex --dangerously-bypass-approvals-and-sandbox', sessionId }, state: 'idle', attached: false, reporterWaiting: false, backgroundWork: 0, busy: [], leases: [], rssMb: 180, priority: 'P1' };
  return { p, log, facts, file: join(dir, 'parked.json'), isAlive: async () => alive };
}

test('checks for a codex session: ok when it has an id; a busy child, a held lease, a missing id all refuse', () => {
  const { p, facts } = cxHarness();
  assert.deepEqual(p.checks(facts), []);
  const bad = (patch) => p.checks({ ...facts, ...patch });
  assert.match(bad({ codex: null })[0], /no Claude, Codex, MiniMax or OpenCode/);
  assert.match(bad({ codex: { ...facts.codex, sessionId: null } })[0], /no resumable codex session id/);
  assert.match(bad({ state: 'working' })[0], /board state/);
  assert.match(bad({ attached: true })[0], /attached/);
  assert.match(bad({ busy: [{ pid: 1, args: 'sleep 9' }] })[0], /child process/);
  assert.match(bad({ leases: null })[0], /vpt-lease/);
  assert.match(bad({ leases: [{ id: 'L' }] })[0], /holds vpt-lease: L/);
});

test('codex park refuses a busy pane and does not touch tmux', async () => {
  const h = cxHarness();
  await assert.rejects(h.p.park('S', { ...h.facts, busy: [{ pid: 30, args: 'npm run build' }] }, { claudeAlive: h.isAlive }),
    (e) => e.status === 409 && /running child process: npm run build/.test(e.reasons[0]));
  assert.deepEqual(h.log, []);
  assert.ok(!existsSync(h.file));
});

test('codex park: records agent + sessionId, /quit, kills tmux; resume runs `codex resume <id>` in the recorded cwd', async () => {
  const h = cxHarness();
  const rec = await h.p.park('S', h.facts, { claudeAlive: h.isAlive });
  assert.equal(rec.agent, 'codex');
  assert.equal(rec.sessionId, 'cx-sid');
  assert.equal(rec.cwd, '/w');
  assert.deepEqual(h.log, ['text /quit', 'enter', 'kill S']);            // Codex quits on /quit, not /exit
  const stored = JSON.parse(readFileSync(h.file, 'utf8')).parked.S;
  assert.equal(stored.agent, 'codex');
  assert.equal(stored.sessionId, 'cx-sid');
  const started = [];
  const out = await h.p.resume('S', { base: 'codex --dangerously-bypass-approvals-and-sandbox', start: async (n, r, cmd) => started.push([n, r.cwd, cmd]) });
  assert.deepEqual(started, [['S', '/w', 'codex --dangerously-bypass-approvals-and-sandbox resume cx-sid']]);
  assert.deepEqual(h.log, ['text /quit', 'enter', 'kill S', 'create /w']);
  assert.equal(out.cmd, 'codex --dangerously-bypass-approvals-and-sandbox resume cx-sid');
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')).parked, {});
});

test('codex park: /quit did not take -> Ctrl-C twice then kill tmux anyway', async () => {
  const h = cxHarness({ exits: false });
  const rec = await h.p.park('S', h.facts, { claudeAlive: h.isAlive });
  assert.equal(rec.agent, 'codex');
  assert.deepEqual(h.log, ['text /quit', 'enter', 'ctrlc', 'ctrlc', 'kill S']);
});

test('codexResumeCommand keeps the launch flags and refuses a tampered id', () => {
  assert.equal(codexResumeCommand({ base: 'codex --dangerously-bypass-approvals-and-sandbox', sessionId: 'abc-123' }), 'codex --dangerously-bypass-approvals-and-sandbox resume abc-123');
  assert.equal(codexResumeCommand({ base: 'codex', sessionId: 's' }), 'codex resume s');
  assert.throws(() => codexResumeCommand({ base: 'codex', sessionId: 'x; rm -rf /' }), /invalid resume session id/);
  assert.throws(() => codexResumeCommand({ base: 'codex', sessionId: null }), /invalid resume session id/);
});

test('force park (owner): the refusals that are busy/job/lease/board state are waived, the interrupt runs before /exit, killed list comes back', async () => {
  const h = harness();
  const busy = { ...h.facts, claude: { ...h.facts.claude, info: { ...h.facts.claude.info, status: 'busy' } }, state: 'working', backgroundWork: 1, busy: [{ pid: 5, args: 'sleep 99' }], leases: [{ id: 'L1' }], attached: true };
  await assert.rejects(h.p.park('S', busy, { claudeAlive: h.isAlive }), (e) => e.status === 409);   // the safe path still refuses
  let ran = 0;
  const rec = await h.p.park('S', busy, { claudeAlive: h.isAlive, force: true, interrupt: async () => { ran++; h.log.push('interrupt'); return [{ pid: 5, cmd: 'sleep 99' }]; } });
  assert.equal(ran, 1);
  assert.deepEqual(h.log, ['interrupt', 'text /exit', 'enter', 'kill S']);
  assert.deepEqual(rec.killed, [{ pid: 5, cmd: 'sleep 99' }]);
  // a session with no resumable id is still refused, even forced
  const h2 = harness();
  await assert.rejects(h2.p.park('S', { ...h2.facts, claude: { ...h2.facts.claude, info: { ...h2.facts.claude.info, sessionId: null } } }, { claudeAlive: h2.isAlive, force: true }), /resumable/);
});

test('ownChildTree: busy children and their subtrees only; MCP, helpers and other sessions stay', () => {
  const t = table([[1, 0, 'claude'], [2, 1, 'node /x/mcp-server.js'], [3, 1, '/bin/bash -c source snap; sleep 600'], [4, 3, 'sleep 600'], [50, 0, 'claude other'], [51, 50, 'sleep 600']]);
  assert.deepEqual(ownChildTree(1, t).map((c) => c.pid), [3, 4]);
  assert.equal(isDescendant(1, 4, t), true);
  assert.equal(isDescendant(1, 51, t), false);
  assert.equal(isDescendant(1, 1, t), false);
});

test('ownChildTree on a real process tree: a fake claude bash with a sleep child; an unrelated sleep is not listed', async () => {
  const fake = spawn('bash', ['-c', 'sleep 61 & wait'], { stdio: 'ignore' });   // stands for the Claude pane process
  const other = spawn('sleep', ['62'], { stdio: 'ignore' });                      // another session's job
  try {
    await new Promise((r) => setTimeout(r, 400));
    const children = new Map(), args = new Map();
    for (const line of execFileSync('ps', ['-eo', 'pid=,ppid=,args=']).toString().split('\n')) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/); if (!m) continue;
      args.set(Number(m[1]), m[3]); const pp = Number(m[2]); if (!children.has(pp)) children.set(pp, []); children.get(pp).push(Number(m[1]));
    }
    const t = { children, args };
    const own = ownChildTree(fake.pid, t);
    assert.equal(own.length, 1);
    assert.match(own[0].args, /sleep 61/);
    assert.ok(!own.some((c) => c.pid === other.pid));
    assert.equal(isDescendant(fake.pid, own[0].pid, t), true);
    assert.equal(isDescendant(fake.pid, other.pid, t), false);
    process.kill(own[0].pid, 'SIGTERM');
    await new Promise((r) => fake.once('exit', r));
    process.kill(other.pid, 0);   // the unrelated sleep is still alive
  } finally { try { process.kill(other.pid, 'SIGKILL'); } catch {} try { fake.kill('SIGKILL'); } catch {} }
});

test('forget: the X on a Parked row drops only the record; an unknown name is null, a bad name 400', async () => {
  const h = harness();
  await h.p.park('S', h.facts, { claudeAlive: h.isAlive });
  assert.equal((await h.p.list()).length, 1);
  assert.equal((await h.p.forget('S')).sessionId, 'sid');
  assert.equal((await h.p.list()).length, 0);
  assert.equal(await h.p.forget('S'), null);
  await assert.rejects(() => h.p.forget('../x'), /invalid session name/);
});

test('busyChildren ignores the Codex app-server daemon, so an idle Codex session can be parked; other codex work still counts', () => {
  const bin = '/home/u/.codex/packages/app-server-daemon/releases/0.172.0-x86_64-unknown-linux-musl/bin/codex';
  const tree = (...cmds) => ({ children: new Map([[1, cmds.map((_, i) => i + 2)]]), args: new Map(cmds.map((c, i) => [i + 2, c])) });
  const daemon = [`${bin} app-server daemon pid-update-loop`, `${bin} app-server --listen unix:// --analytics-default-enabled --managed-daemon`];
  assert.deepEqual(busyChildren(1, tree(...daemon)), []);
  const work = [`${bin} exec "fix the bug"`, `${bin} app-server --listen unix://`, 'bash -c npm test', 'bash -c echo codex app-server daemon pid-update-loop'];
  assert.deepEqual(busyChildren(1, tree(...daemon, ...work)).map((c) => c.args), work);
  const facts = { codex: { sessionId: 'abc' }, state: 'idle', leases: [], backgroundWork: 0 };
  const park = createParking({ file: '/nonexistent/parked.json', tmux: {} });
  assert.deepEqual(park.checks({ ...facts, busy: busyChildren(1, tree(...daemon)) }), []);
  assert.match(park.checks({ ...facts, busy: busyChildren(1, tree(...daemon, 'bash -c npm test')) })[0], /^running child process: bash -c npm test/);
});

test('park: text typed while a forced interrupt ran still stops /exit', async () => {
  const h = harness();
  let typed = false;
  await assert.rejects(h.p.park('S', h.facts, { claudeAlive: h.isAlive, force: true, keepDraft: async () => typed, interrupt: async () => { typed = true; return []; } }), /unsent text/);
  assert.deepEqual(h.log, []);
  assert.deepEqual(await h.p.list(), []);
});

test('server wiring: parking reads the box with the check that treats an unreadable pane as a draft', () => {
  assert.match(readFileSync(new URL('../server.js', import.meta.url), 'utf8'), /keepDraft: ownerAsked && force \? null : \(\) => liveDraft\(name\)/);
});

test('park: a pane that closed together with Claude is a successful park; a pane that cannot be closed still fails', async () => {
  const run = async (stillThere) => {
    const h = harness();
    const file = h.file + '.closed';
    const tmux = { exists: async () => stillThere, kill: async () => { throw Object.assign(new Error('no such session'), { status: 404 }); }, sendText: async () => {}, sendEnter: async () => {} };
    const p = createParking({ file, tmux, exitWaitMs: 20, pollMs: 5, sleep: async () => {} });
    return p.park('S', h.facts, { claudeAlive: async () => false, readPane: async () => '', busyNow: async () => [] });
  };
  assert.equal((await run(false)).sessionId, 'sid');
  await assert.rejects(run(true), /no such session/);
});

// OpenCode (owner 2026-12-02: "we need to be able to park opencode session"): quits on /exit, resumes with `opencode -s <id>`, the id from its own database.
test('opencodeOfPane finds the opencode process and asks for the id of its folder', async () => {
  const t = table([[10, 1, 'tmux pane shell'], [11, 10, 'bash -c opencode; exec bash -l'], [12, 11, '/home/u/.local/bin/opencode -m openrouter/x:free']]);
  assert.deepEqual(opencodePidsUnder(10, t), [12]);
  const asked = [];
  const got = await opencodeOfPane(10, t, '/w', async (cwd, who) => { asked.push([cwd, who.pid]); return 'ses_abc123XYZ'; });
  assert.deepEqual([got.pid, got.cwd, got.sessionId], [12, '/w', 'ses_abc123XYZ']);
  assert.deepEqual(asked, [['/w', 12]]);
  assert.equal((await opencodeOfPane(10, t, '/w', async () => { throw new Error('db'); })).sessionId, null);
  assert.equal(await opencodeOfPane(10, table([[10, 1, 'bash']]), '/w', async () => 'x'), null);
});

test('opencode park: records agent + sessionId, /exit, kills tmux; resume runs `opencode -s <id>`; no id refuses; a tampered id is refused', async () => {
  const h = cxHarness();
  const facts = { ...h.facts, codex: null, opencode: { pid: 12, cwd: '/w', args: 'opencode -m m', sessionId: 'ses_abc123XYZ' } };
  assert.match(h.p.checks({ ...facts, opencode: { ...facts.opencode, sessionId: null } })[0], /no resumable opencode session id/);
  assert.deepEqual(h.p.checks(facts), []);
  const rec = await h.p.park('S', facts, { claudeAlive: h.isAlive });
  assert.deepEqual([rec.agent, rec.sessionId, rec.cwd], ['opencode', 'ses_abc123XYZ', '/w']);
  assert.deepEqual(h.log, ['text /exit', 'enter', 'kill S']);
  const started = [];
  await h.p.resume('S', { base: 'opencode', start: async (n, r, cmd) => started.push([n, r.cwd, cmd]) });
  assert.deepEqual(started, [['S', '/w', 'opencode -s ses_abc123XYZ']]);
  const h2 = cxHarness();
  await h2.p.park('T', { ...facts, opencode: { ...facts.opencode, sessionId: 'x; rm -rf /' } }, { claudeAlive: h2.isAlive });
  await assert.rejects(h2.p.resume('T', { base: 'opencode', start: async () => {} }), (e) => e.status === 400 && /valid conversation id/.test(e.message));
});

test('concurrent writes of the parked list do not collide on the temp file (2026-12-27: swap failed with ENOENT rename)', async () => {
  const file = join(tmp(), 'parked-sessions.json');
  const names = Array.from({ length: 8 }, (_, i) => `s${i}`);
  writeFileSync(file, JSON.stringify({ parked: Object.fromEntries(names.map((n) => [n, { name: n }])) }));
  const parking = createParking({ file, tmux: {} });
  await parking.list();
  await Promise.all(names.map((n) => parking.forget(n)));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).parked, {});
});
