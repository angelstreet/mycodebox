// A later merge gets no tester only when every line stands passed and it changes no line the tested merges wrote (tester-related.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { standingPass, touchesTested, lineFilesUnchanged, separateFixes } from '../tester-related.js';
import { createTesterWorker } from '../tester-worker.js';
import { createTasks } from '../tasks.js';
import { tmp } from './helpers-tmp.js';

// a repo with an old base, then one merge per branch, like the lane's
function repo() {
  const cwd = tmp('related-');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8' }).trim();
  const commit = (files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), body); } git('add', '-A'); git('commit', '-qm', 'c'); };
  git('init', '-q', '-b', 'main');
  commit({ 'app.js': 'a\nb\nc\nd\ne\nf\n', 'docs/n.md': 'one\n' });
  let n = 0;
  const merge = (files) => { git('checkout', '-qb', `b${++n}`); commit(files); git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', `m${n}`, `b${n}`); return git('rev-parse', 'HEAD'); };
  const fix = merge({ 'app.js': 'a\nb\nFIX1\nFIX2\nc\nd\ne\nf\n', 'new.js': 'x\ny\n', 'docs/n.md': 'two\n' });
  return { cwd, git, merge, fix };
}
const BASE = 'a\nb\nFIX1\nFIX2\nc\nd\ne\nf\n';
const check = async (files) => { const r = repo(); const mergeSha = r.merge(files); return touchesTested({ cwd: r.cwd, mergeSha, passSha: r.fix, testedShas: [r.fix] }); };

test('git: a new code file is related, also empty, renamed or beside an unrelated change', async () => {
  for (const files of [{ 'other.js': 'z\n' }, { 'lib/empty.js': '' }, { 'app.js': BASE.replace('e\n', 'E\n'), 'lib/more.js': 'z\n' }]) {
    const a = await check(files);
    assert.equal(a.related, true, JSON.stringify(files));
    assert.match(a.why, /adds a new code file/);
  }
  const r = repo();
  r.git('checkout', '-qb', 'mv'); r.git('mv', 'new.js', 'moved.js'); r.git('commit', '-qm', 'mv'); r.git('checkout', '-q', 'main'); r.git('merge', '-q', '--no-ff', '-m', 'mv', 'mv');
  assert.equal((await touchesTested({ cwd: r.cwd, mergeSha: r.git('rev-parse', 'HEAD'), passSha: r.fix, testedShas: [r.fix] })).related, true);
});

test('git: other lines, new docs and tests, and an insertion beside tested code are unrelated', async () => {
  for (const files of [
    { 'app.js': BASE.replace('e\n', 'E\n') }, { 'docs/new.md': 'n\n' }, { 'docs/n.md': 'three\n' }, { 'test/t.test.js': 't\n' }, { 'README.md': 'r\n' },
    { 'app.js': BASE.replace('FIX2\n', 'FIX2\nbeside\n') }, { 'app.js': `${BASE}end\n` },
  ]) assert.equal((await check(files)).related, false, JSON.stringify(files));
});

test('git: changing, removing or splitting tested lines, appending to or deleting a tested file are related', async () => {
  for (const files of [
    { 'app.js': BASE.replace('FIX1', 'changed') }, { 'app.js': BASE.replace('FIX2\n', '') },
    { 'app.js': BASE.replace('FIX1\n', 'FIX1\nreturn;\n') }, { 'new.js': 'x\ny\nz\n' }, { 'new.js': '' },
  ]) assert.equal((await check(files)).related, true, JSON.stringify(files));
});

test('git: cannot tell -> throws (unknown commit, binary file, a pass commit that already holds the merge)', async () => {
  const r = repo();
  await assert.rejects(touchesTested({ cwd: r.cwd, mergeSha: 'f'.repeat(40), passSha: r.fix, testedShas: [] }));
  await assert.rejects(touchesTested({ cwd: r.cwd, mergeSha: r.fix, passSha: r.fix, testedShas: [] }), /already part/);
  const bin = r.merge({ 'i.png': Buffer.from([0, 1, 2, 0]) });
  await assert.rejects(touchesTested({ cwd: r.cwd, mergeSha: bin, passSha: r.fix, testedShas: [] }), /binary/);
});

const LINES = ['the page shows X', 'count after a week'];
const pass = (x = {}) => ({ kind: 'tested', request: 'r1', verdict: 'pass', ...x });
const RUNS = [{ kind: 'run', request: 'r1', lineTexts: LINES }];

test('standing pass: every line not deferred; voided by a reopen, a hold, a due deferral or new wording', () => {
  const at = (events, o = {}) => standingPass({ lineTexts: LINES, events, runs: RUNS, ...o });
  assert.equal(at([pass()]), 'r1');
  assert.equal(at([pass({ covered: [{ line: '1', text: LINES[0] }] })], { deferred: [{ line: '2' }] }), 'r1');
  assert.equal(at([pass({ covered: [{ line: '1', text: LINES[0] }] })]), null);   // line 2 open
  assert.equal(at([]), null);
  assert.equal(at([pass()], { lineTexts: [...LINES, 'a new round line'] }), null);
  assert.equal(at([pass(), { kind: 'reopened', cause: 'tester', line: '1', lineText: LINES[0] }]), null);
  assert.equal(at([pass(), { kind: 'reopened', cause: 'live-mismatch' }]), null);
  assert.equal(at([pass(), { kind: 'held', lines: [{ line: '1', text: LINES[0] }] }]), null);
  assert.equal(at([pass(), { kind: 'deferred', line: '2', lineText: LINES[1], until: '2026-01-01' }]), null);
});

function world({ relate = async () => ({ related: false, why: 'it changes no tested line' }), separate = async () => [], skipUnrelated, buildingOf } = {}) {
  const stateDir = tmp('related-w-'), tasks = createTasks({ stateDir }), started = [], asked = [];
  const reqs = [];
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'G', parts: LINES }),
    startSession: async (o) => { started.push(o.name); }, reopen: (t, o) => tasks.reopen(t, o), record: (t, k, d) => tasks.record(t, k, d),
    eventsOf: (t) => tasks.history(t), requestsOf: () => reqs, buildingOf, relate: (o) => { asked.push(o); return relate(o); }, separate, skipUnrelated, log: { error() {} } });
  const land = (n, session = 'dev-1') => { const r = { id: `int-00000000000${n}`, repo: 'mycodebox', state: 'deployed', deployScope: 'server', task: 'T-261129-abc123', session, mergeSha: String(n).repeat(40) }; reqs.push(r); return w.onLane(r, { final: true, state: 'deployed' }); };
  const say = (row, verdict = 'pass', extra = {}) => w.verdict({ request: row.request, verdict, by: row.tester, proof: '1. seen on live dev', ...extra });
  return { w, tasks, started, asked, land, say };
}

test('worker: after a pass an unrelated merge starts no tester and the run row says why', async () => {
  const x = world();
  await x.say(await x.land(1));
  const row = await x.land(2);
  assert.equal(x.started.length, 1);
  assert.deepEqual([row.started, row.unrelated], [false, true]);
  assert.match(row.skipped, /unrelated merge: every line that is not deferred passed \(int-000000000001\) and it changes no tested line/);
  assert.deepEqual([x.asked[0].mergeSha, x.asked[0].passSha, x.asked[0].testedShas], ['2'.repeat(40), '1'.repeat(40), ['1'.repeat(40)]]);
  await x.land(3);   // a skipped merge does not count as a tester still out
  assert.equal(x.started.length, 1);
});

test('worker: the live switch turns the skip off for the next merge, and back on, with no restart', async () => {
  let on = false;
  const x = world({ skipUnrelated: () => on });
  await x.say(await x.land(1));
  const row = await x.land(2);
  assert.deepEqual([x.started.length, x.asked.length, row.unrelated], [2, 0, undefined]);
  await x.say(row);
  on = true;
  assert.equal((await x.land(3)).unrelated, true);
  assert.equal(x.started.length, 2);
});

test('worker: a tester still starts for a related merge, an unknown answer, an open or reopened line, or a tester still out', async () => {
  for (const relate of [async () => ({ related: true, why: 'x' }), async () => { throw new Error('git'); }, async () => null]) {
    const x = world({ relate });
    await x.say(await x.land(1)); await x.land(2);
    assert.equal(x.started.length, 2);
  }
  const open = world();
  await open.land(1); await open.land(2);   // no verdict yet
  assert.equal(open.started.length, 2);
  const re = world();
  await re.say(await re.land(1), 'reopen', { line: '1' }); await re.land(2);
  assert.equal(re.started.length, 2);
  const out = world({ relate: async (o) => ({ related: o.mergeSha === '2'.repeat(40), why: 'x' }) });
  await out.say(await out.land(1)); await out.land(2); await out.land(3);   // 2 is related and has no verdict: 3 is not skipped
  assert.equal(out.started.length, 3);
});

test('worker: a deferred line stays out; on its day a skip row does not stand in for its tester', async () => {
  let at = Date.parse('2026-11-30T10:00:00Z');
  const stateDir = tmp('related-d-'), tasks = createTasks({ stateDir, now: () => at }), started = [];
  const w = createTesterWorker({ stateDir, mode: () => 'live', now: () => at, dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'G', parts: LINES }),
    startSession: async (o) => { started.push(o.name); }, record: (t, k, d) => tasks.record(t, k, d), eventsOf: (t) => tasks.history(t),
    deferredOf: (t) => tasks.deferred(t), everDeferred: (t) => tasks.everDeferred(t), separate: async () => [], relate: async () => ({ related: false, why: 'no tested line' }) });
  const land = (n) => w.onLane({ id: `int-00000000000${n}`, repo: 'mycodebox', state: 'deployed', deployScope: 'server', task: 'T-261129-abc123', session: 'dev-1', mergeSha: String(n).repeat(40) }, { final: true, state: 'deployed' });
  const first = await land(1);
  assert.equal(w.defer({ request: first.request, line: '2', until: '2026-12-06', why: 'needs a full week', by: 'manager-agent' }).status, 200);
  await w.verdict({ request: first.request, verdict: 'pass', by: first.tester, proof: '1. seen on live dev' });
  assert.equal((await land(2)).unrelated, true);
  at = Date.parse('2026-12-06T10:00:00Z');
  assert.equal((await land(3)).unrelated, undefined);   // line 2 is due and open
  assert.equal(started.length, 2);
  // and when the only row of the day is a skip, the due tester still starts
  const rows = w.read().filter((r) => r.request !== 'int-000000000003');
  writeFileSync(w.file, [...rows, { at: new Date(at).toISOString(), kind: 'run', task: 'T-261129-abc123', request: 'int-000000000004', mode: 'live', unrelated: true, skipped: 'x' }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  assert.equal((await w.onDue(tasks.read())).length, 1);
  assert.equal(started.length, 3);
});

test('worker: a self deploy skips an unrelated merge without waiting for the restart; a waiting tester counts as still out', async () => {
  const stateDir = tmp('related-l-'), tasks = createTasks({ stateDir }), started = [];
  let loaded = true, related = false;
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'G', parts: LINES }),
    startSession: async (o) => { started.push(o.name); }, record: (t, k, d) => tasks.record(t, k, d), eventsOf: (t) => tasks.history(t),
    loadedOf: async () => ({ loaded }), separate: async () => [], relate: async () => ({ related, why: 'no tested line' }) });
  const land = (n) => w.onLane({ id: `int-00000000000${n}`, repo: 'mycodebox', state: 'deployed', deployScope: 'server', task: 'T-261129-abc123', session: 'dev-1', mergeSha: String(n).repeat(40), selfDeploy: { restart: 'scheduled' } }, { final: true, state: 'deployed' });
  const first = await land(1);
  await w.verdict({ request: first.request, verdict: 'pass', by: first.tester, proof: '1. seen on live dev' });
  loaded = false;
  assert.equal((await land(2)).unrelated, true);
  related = true;
  assert.equal((await land(3)).kind, 'wait-load');
  related = false;
  assert.equal((await land(4)).kind, 'wait-load');   // 3 still waits for its tester
  loaded = true;
  await w.onLoaded();
  assert.equal(started.length, 3);
});

// 2026-11-30: a merge that began to wait before the first pass got its own tester after it, though it changed nothing tested
const waiting = () => {
  const stateDir = tmp('related-d-'), tasks = createTasks({ stateDir }), started = [];
  const o = { loaded: false, related: false, doubt: false };
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'G', parts: LINES }),
    startSession: async (x) => { started.push(x.name); }, record: (t, k, d) => tasks.record(t, k, d), eventsOf: (t) => tasks.history(t), loadedOf: async () => ({ loaded: o.loaded }),
    requestsOf: () => [], separate: async () => [], relate: async () => { if (o.doubt) throw new Error('cannot tell'); return { related: o.related, codeFree: o.codeFree, why: 'no tested line' }; }, log: { error() {} } });
  const land = (n, restart = 'scheduled') => w.onLane({ id: `int-00000000000${n}`, repo: 'mycodebox', state: 'deployed', deployScope: 'server', task: 'T-261129-abc123', session: 'dev-1', mergeSha: String(n).repeat(40), selfDeploy: { restart } }, { final: true, state: 'deployed' });
  // 1 is tested at once, 2 starts waiting before 1 has its verdict
  const overlap = async () => { const first = await land(1, 'skipped'); assert.equal((await land(2)).kind, 'wait-load'); return () => w.verdict({ request: first.request, verdict: 'pass', by: first.tester, proof: '1. seen on live dev' }); };
  return { w, o, started, overlap };
};

test('worker: a waiting tester asks the skip rule again when due, past its own wait row', async () => {
  const t = waiting(), passFirst = await t.overlap();
  await passFirst();
  assert.deepEqual(await t.w.onLoaded(), []);   // still waits: nothing is decided before the restart is in
  t.o.loaded = true;
  const [row] = await t.w.onLoaded();
  assert.equal(row.unrelated, true);
  assert.match(row.skipped, /unrelated merge/);
  assert.equal(t.started.length, 1);
  assert.deepEqual(await t.w.onLoaded(), []);   // the skip row answers the wait
});

test('worker: a waiting tester still starts on any doubt: no verdict yet, a tested line changed, git cannot tell', async () => {
  for (const set of [{ noVerdict: true }, { related: true }, { doubt: true }]) {
    const t = waiting(), passFirst = await t.overlap();
    if (!set.noVerdict) await passFirst();
    Object.assign(t.o, { loaded: true, related: !!set.related, doubt: !!set.doubt });
    const [row] = await t.w.onLoaded();
    assert.equal(row.started, true, JSON.stringify(set));
    assert.equal(t.started.length, 2, JSON.stringify(set));
  }
});

test('worker: another task\'s earlier pass never skips the tester of a builder\'s code filed under it', async () => {
  const x = world({ buildingOf: (dev) => dev === 'tester-builder' });
  await x.say(await x.land(1));
  const row = await x.land(2, 'tester-builder');
  assert.deepEqual([x.started.length, row.started, row.unrelated, x.asked.length], [2, true, undefined, 0]);
});

test('standing pass: with `failed`, a failed deploy is listed instead of voiding; a later pass and other reopens still void', () => {
  const dead = (request) => ({ kind: 'reopened', cause: 'deploy_failed', request });
  const at = (events, lineTexts = LINES) => { const failed = new Set(); return [standingPass({ lineTexts, events, runs: RUNS, failed }), [...failed]]; };
  assert.deepEqual(at([pass(), dead('f1'), dead('f2')]), ['r1', ['f1', 'f2']]);
  assert.equal(standingPass({ lineTexts: LINES, events: [pass(), dead('f1')], runs: RUNS }), null);   // not asked for: voids
  assert.equal(at([pass(), dead(null)])[0], null);
  for (const cause of ['returned_after_deploy', 'not_live']) assert.equal(at([pass(), dead('f1'), { kind: 'reopened', cause, request: 'f1' }])[0], null, cause);
  // line 1 passed before the failure, only line 2 after it: line 1 was not seen since
  const one = (n) => pass({ request: `r${n}`, covered: [{ line: String(n), text: LINES[n - 1] }] });
  assert.deepEqual(at([one(1), dead('f1'), one(2)]), [null, []]);
  assert.deepEqual(at([pass(), dead('f1'), pass({ request: 'r2', covered: [...LINES.map((text, i) => ({ line: String(i + 1), text }))] })]), ['r2', []]);
});

// pass on 1, then 2's deploy fails, then 3 deploys (and carries 2's merge)
async function afterFailedDeploy({ relate, separate = async () => [], failedReq = {}, next = {} } = {}) {
  const stateDir = tmp('related-f-'), tasks = createTasks({ stateDir }), started = [], reqs = [], asked = [];
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'G', parts: LINES }),
    startSession: async (o) => { started.push(o.name); }, record: (t, k, d) => tasks.record(t, k, d), eventsOf: (t) => tasks.history(t), requestsOf: () => reqs,
    separate, relate: async (o) => { asked.push(o.mergeSha[0]); return relate ? relate(o) : { related: false, why: 'it changes no tested line' }; }, log: { error() {} } });
  const req = (n, x = {}) => { const r = { id: `int-00000000000${n}`, repo: 'mycodebox', state: 'deployed', deployScope: 'server', task: 'T-261129-abc123', session: 'dev-1', mergeSha: String(n).repeat(40), ...x }; reqs.push(r); return r; };
  const land = (r) => w.onLane(r, { final: true, state: r.state });
  const first = await land(req(1));
  await w.verdict({ request: first.request, verdict: 'pass', by: first.tester, proof: '1. seen on live dev' });
  const dead = req(2, { state: 'deploy_failed', ...failedReq });
  await land(dead);
  tasks.reopen(dead.task, { request: dead.id, cause: 'deploy_failed' });
  return { row: await land(req(3, next)), started, asked };
}

test('worker: a failed deploy since the pass still skips when its merge and the later one are both unrelated', async () => {
  const x = await afterFailedDeploy();
  assert.deepEqual([x.row.unrelated, x.started.length, x.asked], [true, 1, ['2', '3']]);
  assert.match(x.row.skipped, /passed \(int-000000000001\).*the failed deploy it carries: int-000000000002/);
  assert.equal((await afterFailedDeploy({ next: { deployScope: 'full' } })).row.unrelated, true);
});

test('worker: after a failed deploy a tester starts on any doubt about its code or whether the later deploy carries it', async () => {
  for (const [name, o] of Object.entries({
    'failed merge touches tested code': { relate: (a) => ({ related: a.mergeSha[0] === '2', why: 'x' }) },
    'later merge touches tested code': { relate: (a) => ({ related: a.mergeSha[0] === '3', why: 'x' }) },
    'git cannot tell about the failed merge': { relate: (a) => { if (a.mergeSha[0] === '2') throw new Error('git'); return { related: false, why: 'x' }; } },
    'failed request has no merge': { failedReq: { mergeSha: null } },
    'failed in another repo': { failedReq: { repo: 'virtualpytest' } },
    'another deploy scope': { failedReq: { deployScope: 'host' } },
    'later request only merged': { next: { state: 'merged', deployScope: null } },
  })) {
    const x = await afterFailedDeploy(o);
    assert.deepEqual([x.row.unrelated, x.started.length], [undefined, 2], name);
  }
});

// 2026-11-30: one suggestion line, five passes. Its own files never changed: other work of the task, and other testers, kept starting more
const SLINE = 'suggestion 7 - pin the parser';
function lineRepo() {
  const r = repo();
  const named = (files, message) => { const merge = r.merge(files); return { merge, commit: { sha: r.git('rev-parse', `${merge}^2`), message }, id: `int-aaaa${merge.slice(0, 6)}` }; };
  const work = named({ 'parser.js': 'p\n', 'test/parser.test.js': 't\n', 'docs/n.md': 'work\n' }, 'fix\n\nApproved suggestion 7 of dev-1.');
  const landed = [{ id: work.id, repo: 'mycodebox', commits: [work.commit] }];
  const ask = (mergeSha, o = {}) => lineFilesUnchanged({ cwd: r.cwd, mergeSha, passSha: work.merge, lines: [SLINE], landed, proof: `1. pass, commit ${work.commit.sha.slice(0, 12)}`, ...o });
  return { ...r, named, work, landed, ask };
}

test('git: a suggestion line\'s own files unchanged since the pass, whatever else the merge does', async () => {
  const x = lineRepo();
  const other = x.merge({ 'brand-new.js': 'n\n', 'app.js': BASE.replace('FIX1', 'changed'), 'docs/n.md': 'x\n' });
  assert.deepEqual(await x.ask(other), { files: ['parser.js', 'test/parser.test.js'], work: [{ suggestion: '7', sha: x.work.commit.sha.slice(0, 12), request: x.work.id }] });
  assert.ok(await x.ask(other, { proof: `1. pass, merged by ${x.work.id}` }));   // citing the request is enough
});

test('git: the line\'s code or test file changed or gone -> not reusable, also by an earlier merge in between', async () => {
  for (const files of [{ 'parser.js': 'q\n' }, { 'test/parser.test.js': 'u\n' }]) {
    const x = lineRepo();
    assert.equal(await x.ask(x.merge(files)), null);
    assert.equal(await x.ask(x.merge({ 'app.js': 'z\n' })), null);   // the change is still in the next merge
  }
  const x = lineRepo();
  x.git('rm', '-q', 'parser.js'); x.git('commit', '-qm', 'rm');
  assert.equal(await x.ask(x.git('rev-parse', 'HEAD')), null);
});

test('git: unsure -> not reusable: not a suggestion line, work not cited, newer work on the line, only tests or docs named', async () => {
  const x = lineRepo(), other = x.merge({ 'app.js': 'z\n' });
  assert.equal(await x.ask(other, { lines: ['the page shows X'] }), null);
  assert.equal(await x.ask(other, { lines: [SLINE, 'the page shows X'] }), null);   // every open line must be known
  assert.equal(await x.ask(other, { lines: [SLINE, 'suggestion 8 - no commit names it'] }), null);
  assert.equal(await x.ask(other, { proof: '1. seen on live dev' }), null);
  const more = x.named({ 'second.js': 's\n' }, 'follow-up (suggestion 7)');
  assert.equal(await x.ask(more.merge, { landed: [...x.landed, { id: more.id, commits: [more.commit] }] }), null);
  const only = x.named({ 'test/only.test.js': 'o\n', 'docs/o.md': 'o\n' }, 'tests (suggestion 9)');
  assert.equal(await x.ask(only.merge, { passSha: only.merge, lines: ['suggestion 9 - y'], landed: [{ id: only.id, commits: [only.commit] }], proof: only.id }), null);
  await assert.rejects(x.ask('f'.repeat(40)));
});

test('worker: unchanged line files reuse the pass, even with other testers waiting or without a verdict and a related merge', async () => {
  const x = lineRepo(), stateDir = tmp('related-lf-'), tasks = createTasks({ stateDir }), started = [];
  let loaded = true, broken = false;
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => x.cwd, goalOf: async () => ({ goal: 'G', parts: [SLINE] }),
    startSession: async (o) => { started.push(o.name); }, record: (t, k, d) => tasks.record(t, k, d), eventsOf: (t) => tasks.history(t), loadedOf: async () => ({ loaded }),
    landedOf: async () => { if (broken) throw new Error('lane'); return x.landed; }, relate: async () => ({ related: true, why: 'other task code' }), log: { error() {} } });
  const land = (n, mergeSha) => w.onLane({ id: `int-00000000000${n}`, repo: 'mycodebox', state: 'deployed', deployScope: 'server', task: 'T-261129-abc123', session: 'dev-1', mergeSha, selfDeploy: { restart: 'scheduled' } }, { final: true, state: 'deployed' });
  const first = await land(1, x.work.merge);
  await w.verdict({ request: first.request, verdict: 'pass', by: first.tester, proof: `1. pass, commit ${x.work.commit.sha.slice(0, 12)}` });
  loaded = false;
  const changed = x.merge({ 'parser.js': 'q\n' });
  x.git('revert', '-m', '1', '--no-edit', 'HEAD');
  const undone = x.git('rev-parse', 'HEAD');
  assert.equal((await land(2, changed)).kind, 'wait-load');   // it changes the line's code: tested
  const row = await land(3, undone);   // while 2 waits
  assert.equal(row.unrelated, true);
  assert.match(row.skipped, /int-000000000001\) and the lines' own code and test files are unchanged since \(parser\.js, test\/parser\.test\.js\)/);
  broken = true;
  assert.equal((await land(4, x.merge({ 'app.js': 'z\n' }))).kind, 'wait-load');   // cannot tell: the old rule, which says related
  assert.equal(started.length, 1);
});

test('git: codeFree only when no file outside docs, test/ and markdown changed', async () => {
  for (const files of [{ 'docs/n.md': 'three\n' }, { 'test/t.test.js': 't\n' }, { 'README.md': 'r\n', 'test/u.test.js': 'u\n' }]) assert.equal((await check(files)).codeFree, true, JSON.stringify(files));
  assert.equal((await check({ 'app.js': BASE.replace('e\n', 'E\n'), 'test/t.test.js': 't\n' })).codeFree, false);
  // an empty file removed or a mode change has no changed line, and is still code
  for (const act of [(r) => r.git('rm', '-q', 'empty.js'), (r) => r.git('update-index', '--chmod=+x', 'app.js')]) {
    const r = repo();
    const pre = r.merge({ 'empty.js': '' });
    r.git('checkout', '-qb', 'x'); act(r); r.git('commit', '-qm', 'x'); r.git('checkout', '-qf', 'main'); r.git('merge', '-q', '--no-ff', '-m', 'x', 'x');
    const a = await touchesTested({ cwd: r.cwd, mergeSha: r.git('rev-parse', 'HEAD'), passSha: pre, testedShas: [r.fix] });
    assert.deepEqual([a.related, a.codeFree], [false, false]);
  }
});

const docsOnly = (codeFree) => async (o) => ({ related: false, codeFree: codeFree(o.mergeSha[0]), why: 'it changes no tested line' });

test('worker: with a tester still out a docs or test only merge is skipped, and that tester\'s merge stays open', async () => {
  const y = world({ relate: async (o) => ({ related: o.mergeSha[0] === '2', codeFree: o.mergeSha[0] === '3', why: 'x' }) });
  await y.say(await y.land(1));
  const pending = await y.land(2);   // related: its tester is out
  const docs = await y.land(3);
  assert.deepEqual([docs.unrelated, y.started.length], [true, 2]);
  assert.match(docs.skipped, /another tester is still out, and no code changed here/);
  // that tester ends with no verdict: its merge has none, and a later code merge still gets a tester although it touches nothing tested
  assert.equal(y.w.read().some((r) => r.kind === 'verdict' && r.request === pending.request), false);
  assert.equal((await y.land(4)).started, true);
  assert.equal(y.started.length, 3);
});

test('worker: with a tester still out a merge with code, or an answer without codeFree, still starts one; so does docs only with no pass', async () => {
  for (const codeFree of [false, undefined]) {
    const x = world({ relate: async (o) => ({ related: o.mergeSha[0] === '2', codeFree: o.mergeSha[0] === '3' ? codeFree : false, why: 'x' }) });
    await x.say(await x.land(1)); await x.land(2); await x.land(3);
    assert.equal(x.started.length, 3, String(codeFree));
  }
  const open = world({ relate: docsOnly(() => true) });
  await open.land(1); await open.land(2);   // no line has passed
  assert.equal(open.started.length, 2);
});

test('worker: a waiting tester counts as still out: docs only is skipped, and the waiting one still starts after the restart', async () => {
  const t = waiting(), passFirst = await t.overlap();   // 2 waits
  await passFirst();
  t.o.codeFree = true;
  const lane = (n) => ({ id: `int-00000000000${n}`, repo: 'mycodebox', state: 'merged', task: 'T-261129-abc123', session: 'dev-1', mergeSha: String(n).repeat(40) });
  assert.equal((await t.w.onLane(lane(3), { final: true, state: 'merged' })).unrelated, true);
  t.o.codeFree = false;
  assert.equal((await t.w.onLane(lane(4), { final: true, state: 'merged' })).started, true);
  t.o.loaded = true; t.o.related = true;
  assert.equal((await t.w.onLoaded())[0].started, true);
});

test('worker: with a tester still out, a failed deploy\'s carried code blocks the docs only skip', async () => {
  for (const [carriedFree, skipped] of [[false, undefined], [true, true]]) {
    const stateDir = tmp('related-c-'), tasks = createTasks({ stateDir }), reqs = [], started = [];
    const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'G', parts: LINES }),
      startSession: async (o) => { started.push(o.name); }, record: (t, k, d) => tasks.record(t, k, d), eventsOf: (t) => tasks.history(t), requestsOf: () => reqs, log: { error() {} },
      separate: async () => [], relate: async (o) => ({ related: o.mergeSha[0] === '2', codeFree: o.mergeSha[0] === '4' || (o.mergeSha[0] === '3' && carriedFree), why: 'x' }) });
    const req = (n, state = 'deployed') => { const r = { id: `int-00000000000${n}`, repo: 'mycodebox', state, deployScope: 'server', task: 'T-261129-abc123', session: 'dev-1', mergeSha: String(n).repeat(40) }; reqs.push(r); return r; };
    const land = (r) => w.onLane(r, { final: true, state: r.state });
    const first = await land(req(1));
    await w.verdict({ request: first.request, verdict: 'pass', by: first.tester, proof: '1. seen on live dev' });
    await land(req(2));   // out
    tasks.reopen('T-261129-abc123', { request: req(3, 'deploy_failed').id, cause: 'deploy_failed' });
    tasks.record('T-261129-abc123', 'tested', { request: 'none', verdict: 'found-bug' });
    assert.equal((await land(req(4))).unrelated, skipped, String(carriedFree));
  }
});

test('git: a tested sha git does not have (a returned merge never pushed) is skipped, not fatal (bug-9e4dd79f)', async () => {
  const r = repo(); const mergeSha = r.merge({ 'other.js': 'z\n' });
  const a = await touchesTested({ cwd: r.cwd, mergeSha, passSha: r.fix, testedShas: ['e'.repeat(40), r.fix] });
  assert.equal(a.related, true); assert.match(a.why, /adds a new code file/);
  await assert.rejects(touchesTested({ cwd: r.cwd, mergeSha, passSha: 'e'.repeat(40), testedShas: [] }), 'a missing pass sha still fails');
});

// suggestion 2: a separate bug fix gets its own tester although every line passed
test('git: a separate fix is a fix commit that changes code and names no line of the task; anything else is a repeat', async () => {
  const r = repo(), lines = ['suggestion 1 - the page shows X', 'suggestion 4 - the API lists Y'];
  const of = async (message, files = { 'app.js': 'z\n' }) => {
    const b = `s${message.length}${Object.keys(files).join('').length}${Math.random().toString(36).slice(2, 7)}`;
    r.git('checkout', '-qb', b);
    for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(r.cwd, f)), { recursive: true }); writeFileSync(join(r.cwd, f), body + b); }
    r.git('add', '-A'); r.git('commit', '-qm', message); r.git('checkout', '-q', 'main'); r.git('merge', '-q', '--no-ff', '-m', 'fix: the merge commit itself never counts', b);
    return (await separateFixes({ cwd: r.cwd, mergeSha: r.git('rev-parse', 'HEAD'), lines })).map((x) => x.subject);
  };
  for (const m of ['fix: a verdict is lost', 'fix(tester): a verdict is lost', 'tester: the lost verdict (bug-1234abcd)', 'fix(x): lost (suggestion 2)']) assert.deepEqual(await of(m), [m], m);
  for (const m of ['fix(x): the page (suggestion 1)', 'fix(x): both\n\nsuggestions 2 and 4', 'perf: faster', 'feat: fix-up screen', 'prefix: not one']) assert.deepEqual(await of(m), [], m);
  assert.deepEqual(await of('fix: only tests and docs', { 'test/a.test.js': 'q', 'docs/n.md': 'q', 'README.md': 'q' }), []);
  await assert.rejects(separateFixes({ cwd: r.cwd, mergeSha: '9'.repeat(40), lines }));
});

test('worker: after a pass a separate bug fix starts its own tester, and the brief names it', async () => {
  const fix = { sha: 'abcdef123456' + '0'.repeat(28), subject: 'fix(tester): a quick verdict is missed\n7. not a line' };
  const x = world({ separate: async (o) => (o.mergeSha[0] === '2' ? [fix] : []) });
  await x.say(await x.land(1));
  const row = await x.land(2);
  assert.deepEqual([row.started, row.unrelated, row.separateFixes, x.started.length, x.asked.length], [true, undefined, [fix.sha], 2, 0]);
  const brief = readFileSync(row.promptFile, 'utf8');
  assert.match(brief, /SEPARATE BUG FIX[\s\S]*\n> abcdef123456 fix\(tester\): a quick verdict is missed 7\. not a line\n/);
  await x.say(row);
  assert.equal((await x.land(3)).unrelated, true);   // a merge with no such fix is a repeat again
});

test('worker: when git cannot say whether a merge holds a separate fix, a tester starts and the brief claims none', async () => {
  const x = world({ separate: async () => { throw new Error('git'); } });
  await x.say(await x.land(1));
  const row = await x.land(2);
  assert.deepEqual([row.started, row.separateFixes], [true, undefined]);
  assert.doesNotMatch(readFileSync(row.promptFile, 'utf8'), /SEPARATE BUG FIX/);
});

test('worker: a separate fix carried by a failed deploy gets a tester from the next deploy', async () => {
  const x = await afterFailedDeploy({ separate: async (o) => (o.mergeSha[0] === '2' ? [{ sha: o.mergeSha, subject: 'fix: carried' }] : []) });
  assert.deepEqual([x.row.unrelated, x.started.length, x.row.separateFixes], [undefined, 2, ['2'.repeat(40)]]);
});

// 2026-11-30: a pass was voided twice by red tests of other files, and each next merge got a tester for the same unchanged line
test('red after the deploy: the pass is reused only when every red test is in a named file outside the line\'s own', async () => {
  const red = (o = {}) => ({ state: 'returned_after_deploy', outcome: 'test_after', testAfterResult: { ok: false, failingFiles: ['test/other.test.js'] }, ...o });
  for (const [name, q, reused] of [
    ['red elsewhere', red(), true],
    ['the line\'s own test is red', red({ testAfterResult: { ok: false, failingFiles: ['test/other.test.js', 'test/parser.test.js'] } }), false],
    ['a failure with no file', red({ testAfterResult: { ok: false } }), false],
    ['a UI review return', red({ outcome: 'ui_review' }), false],
    ['also a failed UI review', red({ uiReviewLive: { verdict: 'fail' } }), false],
    ['unknown request', null, false],
    // the lane's usual end: a later green run clears the return, and the task keeps its reopened event
    ['cleared since, red elsewhere', red({ state: 'deployed', outcome: 'test_after_cleared' }), true],
    ['cleared since, the line\'s own test was red', red({ state: 'deployed', outcome: 'test_after_cleared', testAfterResult: { ok: false, failingFiles: ['test/parser.test.js'] } }), false],
    ['cleared since, a UI review failed later', red({ state: 'deployed', outcome: 'test_after_cleared', uiLateFail: true }), false],
    ['deployed some other way', red({ state: 'deployed', outcome: 'deployed' }), false],
  ]) {
    for (const fix of [false, true]) {
      const x = lineRepo(), stateDir = tmp('related-red-'), tasks = createTasks({ stateDir }), reqs = [];
      const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => x.cwd, goalOf: async () => ({ goal: 'G', parts: [SLINE] }),
        startSession: async () => {}, record: (t, k, d) => tasks.record(t, k, d), eventsOf: (t) => tasks.history(t), requestsOf: () => reqs,
        landedOf: async () => x.landed, relate: async () => ({ related: false, why: 'no tested line' }),
        separate: async ({ mergeSha }) => (fix && mergeSha !== x.work.merge ? [{ sha: mergeSha, subject: 'fix: other' }] : []), log: { error() {} } });
      const land = (n, mergeSha) => w.onLane({ id: `int-00000000000${n}`, repo: 'mycodebox', state: 'deployed', deployScope: 'server', task: 'T-261129-abc123', session: 'dev-1', mergeSha }, { final: true, state: 'deployed' });
      const first = await land(1, x.work.merge);
      await w.verdict({ request: first.request, verdict: 'pass', by: first.tester, proof: `1. pass, commit ${x.work.commit.sha.slice(0, 12)}` });
      if (q) reqs.push({ id: 'int-0000000000r1', ...q });
      tasks.reopen('T-261129-abc123', { request: 'int-0000000000r1', cause: 'returned_after_deploy' });
      const row = await land(2, x.merge({ 'app.js': 'z\n' }));
      const brief = row.promptFile ? readFileSync(row.promptFile, 'utf8') : '';
      if (!fix) {
        assert.equal(!!row.unrelated, reused, name);
        if (reused) assert.equal(row.notReused, undefined, name);
        else assert.match(row.notReused, /^a return after the deploy since the pass is not only red tests in named files: int-0000000000r1$|a red test after the deploy is in the lines' own files \(int-0000000000r1\); changed lines: not asked after a red return$/, name);
        if (reused) assert.match(row.skipped, /unchanged since .*; the red tests after the deploy since are in other files \(int-0000000000r1\)$/);
        assert.doesNotMatch(brief, /DO NOT TEST/, name);
      } else {   // the fix still gets its tester; only the brief differs
        assert.equal(row.started, true, name);
        assert.equal(row.reused, reused ? first.request : undefined, name);
        assert.equal(!!row.notReused, !reused, name);
        assert.equal(brief.includes(`"pass, reused from ${first.request}"`), reused, name);
        if (reused) assert.ok(brief.includes(`> suggestion 7: commit ${x.work.commit.sha.slice(0, 12)}, ${x.work.id}`));
      }
    }
  }
});

test('worker: a started tester\'s row says which check stopped the reuse; nothing is said before every line has passed', async () => {
  const why = async (opts, before = async () => {}) => {
    const x = world(opts), first = await x.land(1);
    assert.equal(first.notReused, undefined);   // nothing had passed yet
    await x.say(first);
    await before(x);
    const row = await x.land(2);
    assert.equal(row.started, true);
    return row.notReused;
  };
  assert.equal(await why({ relate: async () => ({ related: true, why: 'it changes a tested line' }) }),
    'own files: a line is not a suggestion line, so its files are not known; changed lines: 222222222222 is related: it changes a tested line');
  assert.match(await why({ relate: async () => { throw new Error('git says no'); } }), /^a check failed: git says no$/);
  assert.equal(await why({ skipUnrelated: () => false }), 'the skip is switched off (testerWorker.skipUnrelated)');
  assert.match(await why({}, (x) => x.tasks.reopen('T-261129-abc123', { request: 'int-0000000000r2', cause: 'live-mismatch' })),
    /^the pass was voided by: reopened live-mismatch \(int-0000000000r2\)$/);
  const x = world({ relate: async () => ({ related: true, why: 'x' }) });
  await x.land(1);   // no verdict yet
  assert.equal((await x.land(2)).notReused, undefined);
});

test('git: a refusal names its check', async () => {
  const x = lineRepo(), other = x.merge({ 'app.js': 'z\n' });
  const said = async (mergeSha, o = {}) => { let why; assert.equal(await x.ask(mergeSha, { ...o, no: (w) => { why = w; } }), null); return why; };
  assert.equal(await said(other, { proof: '1. seen on live dev' }), 'the passing proof cites no landed work of suggestion 7');
  assert.equal(await said(x.merge({ 'parser.js': 'q\n' })), "the lines' own files changed since the pass: parser.js");
});

test('standing pass: a return after the deploy voids unless asked for, and a later pass voids the older ones', () => {
  const back = { kind: 'reopened', cause: 'returned_after_deploy', request: 'x1' };
  const at = (events) => { const red = new Set(); return [standingPass({ lineTexts: LINES, events, runs: RUNS, red }), [...red]]; };
  assert.equal(standingPass({ lineTexts: LINES, events: [pass(), back], runs: RUNS }), null);
  assert.deepEqual(at([pass(), back]), ['r1', ['x1']]);
  assert.deepEqual(at([pass(), back, pass({ covered: [{ line: '1', text: LINES[0] }] })]), [null, []]);
  assert.deepEqual(at([pass(), back, { kind: 'reopened', cause: 'not_live' }]), [null, ['x1']]);
});
