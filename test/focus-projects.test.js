// Focus projects (focus-projects.js, owner 2026-11-29): while it is on, another project's session never reaches the owner's Needs you
// (cards, suggestions, asks, voice queue, pushes) nor wakes the manager; switched off, all of it is back. Fake names only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { focusConfig, createFocus, createFocusBackfill, reportedProject, eventSessions, hiddenItems, switchFocus, validProject } from '../focus-projects.js';
import { keepDiskKeys } from '../config-write.js';
import { focusChipHtml, focusListHtml } from '../public/focus-view.js';
import { createPush, createAlerts } from '../push.js';
import { createManagerEvents } from '../manager-events.js';
import { createIntegrationNotify } from '../integration-notify.js';
import { displayState } from '../public/state.js';
import { isOwnersTurn } from '../public/ask-model.js';
import { waitServer } from './helpers/wait-server.js';

const quiet = { error() {} };
const ON = { focusProjects: { on: true, projects: ['mycodebox', 'virtualpytest*'], assign: { 'by-hand': 'otherapp' } } };

test('config: off by default, and on with no project list stays off', () => {
  for (const j of [{}, null, { focusProjects: { on: true } }, { focusProjects: { on: 'yes', projects: ['a'] } }]) assert.equal(focusConfig(j).on, false, JSON.stringify(j));
  assert.equal(focusConfig(ON).on, true);
});

test('a session is out of focus only when its known project is not listed; its name says nothing', () => {
  let cfg = focusConfig(ON);
  const f = createFocus({ config: () => cfg, managers: () => ['manager'], log: quiet });
  f.observe('virtualpytest-looking-name', 'otherapp');
  f.observe('otherapp-looking-name', 'mycodebox');
  f.observe('site', 'virtualpytest-website');
  f.observe('manager', 'otherapp');
  assert.equal(f.outOfFocus('virtualpytest-looking-name'), true);
  assert.equal(f.outOfFocus('manager:virtualpytest-looking-name'), true, 'the manager\'s ask about it');
  assert.equal(f.outOfFocus('by-hand'), true, 'assigned by hand');
  for (const n of ['otherapp-looking-name', 'site', 'never-seen', 'manager', '']) assert.equal(f.outOfFocus(n), false, n);
  f.observe('virtualpytest-looking-name', null);   // the name now runs where no repo says what it is
  assert.equal(f.outOfFocus('virtualpytest-looking-name'), false);
  f.observe('x', 'otherapp');
  cfg = focusConfig({});
  assert.equal(f.outOfFocus('x'), false, 'switched off');
});

test('a Mac folder that names no project is not a project', () => {
  assert.equal(reportedProject('unknown'), null);
  assert.equal(reportedProject('Downloads', '/Users/someone/Downloads'), null);
  assert.equal(reportedProject('someone', '/Users/someone'), null);
  assert.equal(reportedProject('otherapp', '/Users/someone/code/otherapp'), 'otherapp');
});

test('closed sessions keep their project across a restart; older ones are learned from their start record', async () => {
  const file = join(tmp('focus-file-'), 'session-projects.json');
  const make = () => createFocus({ config: () => focusConfig(ON), file, log: quiet });
  const a = make(); a.observe('closed', 'otherapp'); a.flush();
  const b = make();
  assert.equal(b.outOfFocus('closed'), true);
  const backfill = createFocusBackfill({ focus: b, cwdOf: (n) => (n === 'older' ? '/x/otherapp' : null), repoOf: async () => 'otherapp', macProjects: async () => new Map([['mac:old', 'otherapp']]), log: quiet });
  await backfill(['older', 'mac:old', 'no-record']);
  assert.deepEqual(['older', 'mac:old', 'no-record'].map(b.outOfFocus), [true, true, false]);
});

test('a second caller waits for a lookup already running: it never judges a session before its project is known', async () => {
  const f = createFocus({ config: () => focusConfig(ON), log: quiet });
  let release; const slow = new Promise((r) => { release = r; });
  const backfill = createFocusBackfill({ focus: f, cwdOf: () => '/x', repoOf: async () => { await slow; return 'otherapp'; }, macProjects: async () => new Map(), log: quiet });
  const first = backfill(['older']);
  let secondDone = false;
  const second = backfill(['older']).then(() => { secondDone = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(secondDone, false);
  release(); await Promise.all([first, second]);
  assert.equal(f.outOfFocus('older'), true);
});

test('manager events: parked in their own file while on, delivered when the same stop fires with focus off', async () => {
  assert.deepEqual(eventSessions({ key: 'mac:some-one:needs-manager' }), ['mac:some-one']);
  assert.deepEqual(eventSessions({ key: 'suggestions-owner:s1' }), ['s1']);
  assert.deepEqual(eventSessions({ key: 'a+b:overlap' }), ['a', 'b']);
  let cfg = focusConfig(ON);
  const f = createFocus({ config: () => cfg, log: quiet });
  f.observe('other', 'otherapp'); f.observe('box', 'mycodebox');
  const dir = tmp('focus-events-');
  const ev = createManagerEvents({ stateDir: dir, parks: f.hidesEvent });
  const keys = (file) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l).key) : []);
  for (const key of ['other:needs-manager', 'suggestions-manager:other', 'other+box:overlap', 'box:needs-manager', 'disk:/']) await ev.record({ key, body: `body ${key}` });
  await ev.record({ key: 'other:bug', body: 'b', bug: { repo: 'mycodebox' } });   // a bug in an in-focus repo, whoever filed it
  assert.deepEqual(keys('manager-events.jsonl'), ['other+box:overlap', 'box:needs-manager', 'disk:/', 'other:bug']);
  assert.deepEqual(keys('manager-events-parked.jsonl'), ['other:needs-manager', 'suggestions-manager:other']);
  cfg = focusConfig({});
  assert.equal(await ev.record({ key: 'other:needs-manager', body: 'body other:needs-manager' }), true);
});

// a check often wakes once only: what was held must reach the manager by itself, at the end of the feed (it reads from a byte cursor)
test('manager events: what was held comes back by itself when focus is off or the session is in focus again, once', async () => {
  let cfg = focusConfig(ON), t = Date.parse('2026-11-30T11:00:00Z');
  const f = createFocus({ config: () => cfg, log: quiet });
  f.observe('other', 'otherapp'); f.observe('second', 'otherapp');
  const dir = tmp('focus-release-');
  const ev = createManagerEvents({ stateDir: dir, parks: f.hidesEvent, now: () => t });
  const rows = (file) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  await ev.record({ key: 'done-but-failed:other', body: 'once only' });
  await ev.record({ key: 'integration:int-1:merged', session: 'second', body: 'merged' });   // the session is not in the key
  await ev.record({ key: 'other:needs-manager', body: 'sent again later' });
  assert.equal(await ev.release(), 0);   // focus still on: all stay
  assert.equal(rows('manager-events-parked.jsonl').length, 3);
  t += 60 * 60e3;
  cfg = focusConfig({ focusProjects: { ...ON.focusProjects, assign: { second: 'mycodebox' } } });
  assert.equal(await ev.release(), 1);
  assert.deepEqual(rows('manager-events.jsonl').map((r) => r.key), ['integration:int-1:merged']);
  cfg = focusConfig({});
  await ev.record({ key: 'other:needs-manager', body: 'sent again later' });   // its check fired again before the release: not delivered twice
  assert.equal(await ev.release(), 1);
  const live = rows('manager-events.jsonl');
  assert.deepEqual(live.map((r) => r.key), ['integration:int-1:merged', 'other:needs-manager', 'done-but-failed:other']);
  assert.deepEqual([live[2].at, live[2].heldAt, live[2].parkedAs], ['2026-11-30T12:00:00.000Z', '2026-11-30T11:00:00.000Z', undefined]);
  assert.deepEqual(rows('manager-events-parked.jsonl'), []);
  assert.equal(await ev.release(), 0);
});

// the lane repo says whose work a result is, whichever folder the requesting session started in
test('manager events: a lane result for a focus-project repo is delivered although its session is not; another repo stays parked', async () => {
  let cfg = focusConfig(ON);
  const f = createFocus({ config: () => cfg, log: quiet });
  f.observe('other', 'otherapp');
  const dir = tmp('focus-lane-');
  const ev = createManagerEvents({ stateDir: dir, parks: f.hidesEvent });
  const notify = createIntegrationNotify({ managerEvent: (e) => ev.record(e) });
  const result = (id, repo) => notify({ id, repo, state: 'merged', session: 'other', branch: 'feat/x', target: 'main', sha: 'a'.repeat(40) });
  const keys = (file) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : []);
  await result('int-1', 'virtualpytest');
  await result('int-2', 'mycodebox');
  await result('int-3', 'otherapp');
  assert.deepEqual(keys('manager-events.jsonl'), ['integration:int-1:merged', 'integration:int-2:merged']);
  assert.deepEqual(keys('manager-events-parked.jsonl'), ['integration:int-3:merged']);
  assert.equal(await ev.release(), 0);
  assert.equal(f.outOfFocus('other'), true, 'the session itself stays out of focus');
  cfg = focusConfig({ focusProjects: { on: true, projects: ['otherrepo', 'otherapp'] } });
  assert.equal(await ev.release(), 1);
});

// the checks name themselves first and the session after: every one of those wakes must read the session
test('manager events: a check that puts its own name first is still about the session after it', async () => {
  const named = ['done-but-failed', 'done-check', 'done-check-left-cap', 'done-check-eq', 'goal-check', 'goal-check-cap', 'time-box', 'proof-risk', 'reflection-relay',
    'worker-auto-closed', 'worker-auto-close-kept', 'suggestion-orphan', 'suggestions-answered', 'job:unseen', 'health:session-closed'];
  const f = createFocus({ config: () => focusConfig(ON), log: quiet });
  f.observe('other', 'otherapp'); f.observe('box', 'mycodebox');
  for (const head of named) {
    assert.equal(f.hidesEvent({ key: `${head}:other` }), true, head);
    assert.equal(f.hidesEvent({ key: `${head}:box` }), false, head);
    assert.equal(f.hidesItem({ key: `${head}:other` }), true, head);
  }
  assert.deepEqual(eventSessions({ key: 'suggestion-orphan:other:2' }), ['other']);
  assert.deepEqual(eventSessions({ key: 'done-check:mac:some-one' }), ['mac:some-one']);
});

test('pushes: a hidden notice is kept but never sent, to push or ntfy, alone or in a digest; focus off serves it again', async () => {
  let cfg = focusConfig(ON);
  const asked = new Map([['Q7', 'other']]);
  const f = createFocus({ config: () => cfg, askSession: (id) => asked.get(id), log: quiet });
  f.observe('other', 'otherapp'); f.observe('box', 'mycodebox'); f.observe('later', 'mycodebox');
  const ntfy = [], fired = [];
  const push = createPush({ stateDir: tmp('focus-push-'), hidden: f.hidesItem, log: quiet });
  let t = Date.parse('2026-11-30T11:00:00Z');
  const a = createAlerts({ push, hidden: f.hidesItem, ntfyTopic: 'fake-topic', fetchImpl: async (u, o) => { ntfy.push(o.body); return { ok: true }; }, now: () => t,
    onFired: (e) => fired.push(e.key), tiering: { config: () => ({ digestMinutes: 1, awakeFrom: '00:00', awakeTo: '23:59', timezone: 'UTC', interruptPct: 95 }) } });
  const titles = () => push.feedSince(0).map((i) => i.title).sort();
  a.alert('other:asks', { title: 'other urgent', priority: 'urgent' });
  a.alert('manager-agent:ask-Q7', { title: 'other ask', tag: 'ask-Q7', priority: 'urgent' });
  a.alert('other:done', { title: 'other digest', url: '/?s=other' });
  a.alert('box:asks', { title: 'box urgent', priority: 'urgent', url: '/?s=box' });
  a.alert('later:done', { title: 'later digest' });
  push.record({ title: 'other notice', url: '/?s=other' });
  assert.deepEqual(titles(), ['box urgent']);
  assert.deepEqual(ntfy, ['box urgent']);
  assert.equal(push.feedSince(undefined)[0].title, 'box urgent');
  assert.equal(fired.length, 5, 'the manager event is still produced (and parked there)');
  f.observe('later', 'otherapp');   // became hidden while it waited for the digest
  assert.equal(a.digestTick(), false);
  assert.deepEqual(ntfy, ['box urgent']);
  cfg = focusConfig({});
  assert.deepEqual(titles(), ['box urgent', 'later digest', 'other ask', 'other digest', 'other notice', 'other urgent']);
});

// ---- the real server ----
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((fn) => { try { fn(); } catch { /* gone */ } }));

test('a declared project beats what the folder shows, and a later session under the same name does not inherit it', () => {
  const dir = tmp('focus-declared-'), file = join(dir, 'session-projects.json'), declaredFile = join(dir, 'declared.json');
  const make = () => createFocus({ config: () => focusConfig(ON), file, declaredFile, log: quiet });
  const f = make();
  f.declare('from-home', 'otherapp', 100);
  f.observe('from-home', null);   // a home folder names no repo: that does not erase what was declared
  f.seen('from-home', 100);
  assert.equal(f.outOfFocus('from-home'), true);
  assert.equal(f.knows('from-home'), true, 'no backfill over a declaration');
  assert.equal(make().outOfFocus('from-home'), true, 'kept across a restart, also once the session is gone');
  f.seen('from-home', 90);   // a listing taken before this session started must not drop it
  assert.equal(f.outOfFocus('from-home'), true);
  f.seen('from-home', 200);   // a newer tmux session under the name, started without telling ghosty
  assert.equal(f.outOfFocus('from-home'), false);
  assert.equal(make().outOfFocus('from-home'), false);
  f.observe('reused', 'otherapp');
  f.declare('reused', 'mycodebox', 100);
  assert.equal(f.outOfFocus('reused'), false, 'declared into focus');
  f.declare('reused', null, 300);   // started again without a declaration: nothing of the earlier one is left
  assert.equal(f.projectOf('reused'), null);
  f.declare('by-hand', 'mycodebox', 1);
  assert.equal(f.outOfFocus('by-hand'), true, 'a hand assignment still wins');
  for (const [p, ok] of [['otherapp', true], ['virtualpytest-website', true], ['', false], ['two words', false], ['a/b', false], ['x'.repeat(65), false], [7, false]]) assert.equal(validProject(p), ok, String(p));
});

test('the hidden list: stops that would need the owner, suggestions and questions of other projects, and nothing else', () => {
  const f = createFocus({ config: () => focusConfig(ON), log: quiet });
  for (const n of ['o-stop', 'o-asks', 'o-idle', 'o-mgr']) f.observe(n, 'otherapp');
  f.observe('mine', 'mycodebox');
  const items = hiddenItems({ focus: f,
    status: { 'o-stop': { state: 'waiting', outOfFocus: true }, 'o-asks': { state: 'waiting', outOfFocus: true }, 'o-idle': { state: 'idle', outOfFocus: true }, 'o-mgr': { state: 'waiting', outOfFocus: true, managerStarted: true }, mine: { state: 'waiting' } },
    asks: [{ session: 'o-asks', question: 'Pay it?' }, { session: 'mine', question: 'Mine?' }],
    suggestions: [{ session: 'mine', n: 1, text: 'shared idea', also: [{ session: 'o-idle', n: 2 }] }] });
  assert.deepEqual(items.map((i) => [i.session, i.project, i.kind, i.text]), [
    ['o-asks', 'otherapp', 'question', 'Pay it?'], ['o-idle', 'otherapp', 'suggestion', 'shared idea'], ['o-stop', 'otherapp', 'stopped', 'Waiting for you']]);
});

test('the chip and the list: the count, the items and the switch; off shows a way back on; nothing when focus was never set up', () => {
  assert.equal(focusChipHtml({ on: false, items: [], projects: [] }), '');
  const offState = { on: false, items: [], projects: ['mycodebox', 'a<b'] };
  assert.match(focusChipHtml(offState, 'ON', 'OFF').replace(/<[^>]+>/g, ''), /^OFFFocus off$/);
  assert.match(focusListHtml(offState), /data-focus-switch="on"/);
  assert.match(focusListHtml(offState), /mycodebox, a&lt;b/);
  assert.equal(focusChipHtml(null), '');
  const focus = { on: true, items: [{ session: 'o<1', project: 'otherapp', kind: 'suggestion', text: 'a <b> idea' }] };
  const chip = focusChipHtml(focus);
  assert.match(chip.replace(/<[^>]+>/g, ''), /Focus on · 1 hidden/);
  const list = focusListHtml(focus);
  assert.match(list, /o&lt;1/); assert.match(list, /a &lt;b&gt; idea/); assert.match(list, /otherapp/);
  assert.match(list, /data-focus-switch="off"/);
  assert.match(focusListHtml({ on: true, items: [] }), /Nothing is hidden/);
});

test('the switch changes only focusProjects.on, both ways', () => {
  const file = join(tmp('focus-off-'), 'manager.json');
  const before = { autoSend: false, testerWorker: { on: true }, focusProjects: { on: true, projects: ['mycodebox'], assign: { a: 'b' }, note: 'kept' } };
  writeFileSync(file, JSON.stringify(before));
  chmodSync(file, 0o600);
  assert.equal(switchFocus(file, false), true);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...before, focusProjects: { ...before.focusProjects, on: false } });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(switchFocus(file, false), false, 'already off');
  assert.equal(switchFocus(file, true), true);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), before);
  assert.equal(switchFocus(file, true), false, 'already on');
  writeFileSync(file, JSON.stringify({ autoSend: true }));
  assert.throws(() => switchFocus(file, true), (e) => e.status === 409, 'no project list: nothing to turn on');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { autoSend: true });
  writeFileSync(file, '{ half');
  assert.throws(() => switchFocus(file, false));
  assert.equal(readFileSync(file, 'utf8'), '{ half', 'an unreadable file is not replaced');
});

test('a later settings save does not undo a switch or a hand edit made since the server read the file', () => {
  const memory = { autoSend: true, delayMs: 5, focusProjects: { on: true }, handKey: 1 };   // as read at start
  const disk = { autoSend: true, focusProjects: { on: false }, testerWorker: { on: true } };   // edited since
  assert.deepEqual(keepDiskKeys({ before: memory, after: { ...memory, delayMs: 9 }, disk }),
    { autoSend: true, delayMs: 9, focusProjects: { on: false }, testerWorker: { on: true }, handKey: 1 });
  assert.deepEqual(keepDiskKeys({ before: memory, after: memory, disk: null }), memory);
  assert.equal(Object.hasOwn(keepDiskKeys({ before: memory, after: memory, disk: { autoSend: true } }), 'focusProjects'), false, 'a removed focus key stays removed');
});

test('server: the other project is absent from Needs you, suggestions, asks, voice queue, pushes and manager wakes, and back with focus off', { timeout: 200_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('focus-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  const repo = (name) => {
    const dir = join(home, 'repos', `checkout-${name}`);
    mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', `https://example.test/fake/${name}.git`]);
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '--allow-empty', '-m', 'init']);
    return dir;
  };
  const boxRepo = repo('mycodebox'), otherRepo = repo('otherapp');
  const config = (on) => writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false,
    focusProjects: { on, projects: ['mycodebox', 'virtualpytest*'] } }));
  config(true);
  const at = Date.now();
  const parkedItem = (text) => ({ items: [{ n: 1, tier: 'worth', text, at, answer: 'owner', by: 'opus', via: 'triage', proposed: 'yes', why: 'product choice', answeredAt: at }] });
  writeFileSync(join(state, 'suggestions.json'), JSON.stringify({ since: at - 1000, s: { 'gone-other': parkedItem('split the other page'), 'gone-box': parkedItem('split the box page'),
    'removed-other': parkedItem('drop the old page'), 'mac:past-other': parkedItem('sign the build') } }));
  // a Mac session that is not in memory: only its recorded stop says which project it was
  writeFileSync(join(state, 'stalls.jsonl'), `${JSON.stringify({ type: 'stall', session: 'mac:past-other', project: 'otherapp', at: new Date(at).toISOString() })}\n`);
  // sessions that closed before the server ever saw them: only their start records say where they ran; one worktree is removed by now
  writeFileSync(join(state, 'session-history.jsonl'), [['gone-other', otherRepo], ['gone-box', boxRepo], ['removed-other', `${otherRepo}-removed-task`]].map(([name, cwd]) =>
    JSON.stringify({ schema_version: 1, kind: 'session.started', name, provider: 'claude', model: null, cwd, started_by: 'unknown', prompt_ref: null, handover_ref: null, ts: at - 5000 })).join('\n') + '\n');
  writeFileSync(join(state, 'manager-owner-asks.jsonl'), [['Q1', 'gone-other'], ['Q2', 'gone-box']].map(([id, session]) =>
    JSON.stringify({ at: new Date(at).toISOString(), id, state: 'open', session, question: `Pay the plan for ${session}?`, what: 'a paid plan', why: 'it costs money', floor: 'money', options: ['1 yes', '2 no'], recommendation: '2 - no' })).join('\n') + '\n');

  const socket = `focuswire${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
box() { printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'; }
n=0
box
while read -r line; do
  [ -z "$line" ] && continue
  n=$((n+1))
  clear
  for i in 1 2 3 4 5 6; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' $i; sleep 0.5; done
  clear
  printf '● Turn %s is over.\\n\\n  STATUS: needs-owner: which customer layout should %s keep in turn %s?\\n\\n✻ Crunched for 3s\\n\\n' $n "$1" $n
  box
done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const names = ['live-other', 'live-box'];
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'live-other', '-x', '200', '-y', '50', '-c', otherRepo, join(bin, 'claude'), 'live-other']);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'live-box', '-x', '200', '-y', '50', '-c', boxRepo, join(bin, 'claude'), 'live-box']);
  // parking asks the lease registry first, over ssh: a fake `ssh` first on the PATH holds nothing, so no call can reach a real one
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\necho ssh >> ${join(base, 'ssh.calls')}\necho '{"leases":[]}'\n`); chmodSync(join(bin, 'ssh'), 0o755);
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: `${bin}:${process.env.PATH}`, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    AGENT_CMD_CLAUDE: join(bin, 'claude'), DEPLOY_REGISTRY: JSON.stringify([join(bin, 'ssh')]), TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000', GHOSTY_ALERT_DEBOUNCE_MS: '0' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log);
  await sleep(4000);

  const get = async (path) => (await fetch(url + path)).json();
  const jsonl = (file) => (existsSync(join(state, file)) ? readFileSync(join(state, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const about = (list, name) => list.filter((x) => JSON.stringify(x).includes(name));
  // what the owner and the manager see right now, per surface
  const seen = async () => {
    const { status, sessions } = await get('/api/sessions');
    const asks = (await get('/api/owner-asks')).asks;
    return {
      status, sessions, asks,
      suggestions: (await get('/api/suggestions/owner')).items,
      voice: await get('/api/voice/queue'),
      feed: (await get('/api/push/feed?since=0')).items,
      wakes: jsonl('manager-events.jsonl'),
    };
  };
  const until = async (ok, what) => { let v; for (let i = 0; i < 80; i++) { v = await seen(); if (ok(v)) return v; await sleep(500); } throw new Error(`${what}\n${JSON.stringify(v)}\n${log.slice(-3000)}`); };
  const stop = async () => { for (const n of names) assert.equal((await fetch(`${url}/api/send/${n}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: JSON.stringify({ keys: 'start the task' }) })).status, 200); };
  const reached = (v, name) => about(v.voice.items ?? v.voice, name).length > 0 && about(v.feed, name).length > 0 && about(v.wakes, name).length > 0;

  await stop();
  const on = await until((v) => reached(v, 'live-box') && jsonl('manager-events-parked.jsonl').some((e) => e.session === 'live-other'), 'both stops are in');
  await sleep(3000);
  const v1 = await seen();
  assert.equal(v1.status['live-other'].outOfFocus, true);
  assert.equal(isOwnersTurn(v1.status['live-other']), false);
  assert.notEqual(displayState(v1.status['live-other']), 'waiting');
  assert.equal(isOwnersTurn(v1.status['live-box']), true, JSON.stringify(on.status['live-box']));
  assert.equal(v1.status['live-box'].outOfFocus, undefined);
  for (const surface of ['suggestions', 'asks', 'voice', 'feed', 'wakes']) {
    assert.deepEqual(about([v1[surface]].flat(), 'live-other').concat(about([v1[surface]].flat(), 'gone-other')), [], `${surface} must not name the other project`);
  }
  assert.deepEqual(v1.suggestions.map((i) => i.session), ['gone-box']);
  assert.deepEqual(v1.asks.map((a) => a.session), ['gone-box']);
  assert.deepEqual((await get('/api/owner-asks')).focusHidden, ['Q1']);
  assert.ok(v1.status['live-other'], 'the session is still there');

  // started from the home folder, which names no repo: only the declared project can hide it
  const homeStart = () => execFileSync(tmuxBin, ['new-session', '-d', '-s', 'live-home', '-x', '200', '-y', '50', '-c', home, join(bin, 'claude'), 'live-home']);
  const post = (path, body, headers = {}) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const report = (extra) => post('/api/history/started', { name: 'live-home', provider: 'claude', cwd: home, started_by: 'cbsession', ...extra }, { 'x-ghosty-reporter-token': readFileSync(join(state, 'reporter.token'), 'utf8').trim() });
  homeStart();
  assert.equal((await report({ project: 'two words' })).status, 400);
  assert.equal((await report({ project: 'otherapp' })).status, 200);
  await until((v) => v.status['live-home']?.outOfFocus === true, 'hidden by its declared project');
  // the name is taken again by a start that declares nothing: reported, then not even reported
  execFileSync(tmuxBin, ['kill-session', '-t', '=live-home']);
  await sleep(1500);   // tmux start times are in seconds
  homeStart();
  await until((v) => v.status['live-home'] && !v.status['live-home'].outOfFocus, 'a newer session of the name, reported by nobody, inherits nothing');
  assert.equal((await report({ project: 'mycodebox' })).status, 200);
  assert.equal((await seen()).status['live-home'].outOfFocus, undefined);
  assert.equal((await report({ project: 'otherapp' })).status, 200);
  await until((v) => v.status['live-home']?.outOfFocus === true, 'declared again');
  assert.equal((await report({})).status, 200);
  await until((v) => !v.status['live-home'].outOfFocus, 'a start without a declaration clears it');

  // park and restore: the same conversation comes back in a new tmux session with its declared project
  const projectDir = join(home, '.claude', 'projects', home.replace(/[/.]/g, '-'));
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, 'abc123.jsonl'), `${JSON.stringify({ type: 'custom-title', customTitle: 'parked-other', cwd: home })}\n`);
  const shell = () => execFileSync(tmuxBin, ['new-session', '-d', '-s', 'parked-other', '-x', '200', '-y', '50', '-c', home, 'bash --norc --noprofile']);   // the agent is gone: a bare shell
  shell();
  assert.equal((await report({ name: 'parked-other', project: 'otherapp' })).status, 200);
  await until((v) => v.status['parked-other']?.outOfFocus === true, 'hidden before parking');
  const parked = await (await post('/api/sessions/parked-other/park', {}, { origin: url })).json();
  assert.equal(parked.parked?.sessionId, 'abc123', JSON.stringify(parked));
  assert.equal(parked.parked.declaredProject, 'otherapp');
  assert.ok(existsSync(join(base, 'ssh.calls')), 'the lease view came from the fake');
  await sleep(1500);   // tmux start times are in seconds: the restored session is a newer one
  const restored = await (await post('/api/sessions/parked-other/resume', {}, { origin: url })).json();
  assert.match(restored.resumed?.cmd || '', /--resume abc123/, JSON.stringify(restored));
  await sleep(2000);   // several polls see the new tmux session
  await until((v) => v.status['parked-other']?.outOfFocus === true, 'still hidden after the restore');
  execFileSync(tmuxBin, ['kill-session', '-t', '=parked-other']);
  await sleep(1500);
  shell();
  await until((v) => v.status['parked-other'] && !v.status['parked-other'].outOfFocus, 'any other new session of the name inherits nothing');
  execFileSync(tmuxBin, ['kill-session', '-t', '=parked-other']);
  await until((v) => !v.status['parked-other'], 'gone');

  // the chip's list, then the switch: only the owner's dashboard, and only the on/off setting changes
  const shown = await get('/api/focus');
  assert.equal(shown.on, true);
  assert.deepEqual(shown.items.map((i) => `${i.session} ${i.kind}`), ['gone-other question', 'gone-other suggestion', 'live-other stopped', 'mac:past-other suggestion', 'removed-other suggestion']);
  assert.equal((await post('/api/focus', { on: false })).status, 403, 'no browser origin');
  assert.equal((await post('/api/focus', { on: false, by: 'manager-agent' }, { origin: url })).status, 403);
  assert.equal((await post('/api/focus', { on: 'no' }, { origin: url })).status, 400);
  const cfgBefore = JSON.parse(readFileSync(join(state, 'manager.json'), 'utf8'));
  assert.equal((await post('/api/focus', { on: false }, { origin: url })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(state, 'manager.json'), 'utf8')), { ...cfgBefore, focusProjects: { ...cfgBefore.focusProjects, on: false } });
  const offView = await get('/api/focus');
  assert.deepEqual([offView.on, offView.items, offView.projects], [false, [], cfgBefore.focusProjects.projects.map((x) => x.toLowerCase())]);
  // a settings save by the dashboard must not put the old focus setting back
  assert.equal((await post('/api/manager', { delayMs: 4000 }, { origin: url })).status, 200);
  assert.equal(JSON.parse(readFileSync(join(state, 'manager.json'), 'utf8')).focusProjects.on, false);

  const off = await until((v) => about(v.voice.items ?? v.voice, 'live-other').length > 0 && about(v.feed, 'live-other').length > 0, 'back in the voice queue and the feed');
  assert.equal(off.status['live-other'].outOfFocus, undefined);
  assert.equal(isOwnersTurn(off.status['live-other']), true);
  assert.deepEqual(off.suggestions.map((i) => i.session).sort(), ['gone-box', 'gone-other', 'mac:past-other', 'removed-other']);
  assert.deepEqual(off.asks.map((a) => a.session).sort(), ['gone-box', 'gone-other']);
  await until((v) => about(v.wakes, 'live-other').length > 0, 'the held wake reaches the manager without the session stopping again');
  // and back on from the dashboard: not by another sender, and again only the on/off setting
  const offCfg = JSON.parse(readFileSync(join(state, 'manager.json'), 'utf8'));
  assert.equal((await post('/api/focus', { on: true })).status, 403);
  assert.equal((await post('/api/focus', { on: true, by: 'manager-agent' }, { origin: url })).status, 403);
  assert.equal((await post('/api/focus', { on: true }, { origin: url })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(state, 'manager.json'), 'utf8')), { ...offCfg, focusProjects: { ...offCfg.focusProjects, on: true } });
  await until((v) => v.status['live-other']?.outOfFocus === true && v.suggestions.every((i) => i.session === 'gone-box'), 'hidden again');
  // nothing was answered for anyone
  const ledger = JSON.parse(readFileSync(join(state, 'suggestions.json'), 'utf8')).s['gone-other'].items[0];
  assert.deepEqual([ledger.answer, ledger.by], ['owner', 'opus']);
});
