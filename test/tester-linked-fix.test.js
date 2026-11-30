// A tester reopen fixed under another task (tester-worker.js link): the link alone closes nothing. The fixing task's tester is shown the
// failure and closes it with `--confirms`; after a pass already given, only the manager's or the owner's link does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTesterWorker, testerName } from '../tester-worker.js';
import { taskLinesOf } from '../goal-check.js';
import { createTasks } from '../tasks.js';
import { tmp } from './helpers-tmp.js';

const OLD = 'T-261130-aaaaaa', FIX = 'T-261130-bbbbbb';
const FINAL = { final: true, state: 'deployed' };
const req = (id, task, session) => ({ id, repo: 'mycodebox', branch: `feat/${session}`, state: 'deployed', deployScope: 'server', task, session, mergeSha: 'a'.repeat(40) });
const FAILURE = 'a draft is submitted while the command list is open';
const WHY = 'it reads the box under the command list';

async function world() {
  const stateDir = tmp('linked-');
  let at = Date.parse('2026-11-30T10:00:00Z');
  const now = () => (at += 1000);
  const tasks = createTasks({ stateDir, now });
  const briefs = {}, sent = [];
  const parts = { 'dev-old': ['a draft is never submitted'], 'dev-fix': ['a draft is held while the command list is open'] };
  const w = createTesterWorker({ stateDir, now, mode: () => 'live', dirOf: () => '/tmp/checkout',
    goalOf: async (dev) => ({ goal: 'G', parts: parts[dev] }),
    startSession: async (o) => { const { readFileSync } = await import('node:fs'); briefs[o.name] = readFileSync(o.promptFile, 'utf8'); },
    sendToSession: async (n, t) => { sent.push([n, t]); },
    reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data),
    eventsOf: (task) => tasks.history(task), openLinksOf: (task) => tasks.openLinks(task), openReopensOf: (task) => tasks.openReopens(task) });
  tasks.record(OLD, 'goal', { session: 'dev-old' });
  tasks.record(FIX, 'goal', { session: 'dev-fix' });
  const test1 = async (r, body) => { await w.onLane(r, FINAL); return w.verdict({ request: r.id, by: testerName(r), proof: 'what was run and seen', ...body }); };
  const oldReq = req('int-1a2290000000aaaaa', OLD, 'dev-old');
  await test1(oldReq, { verdict: 'reopen', line: '1', proof: FAILURE });
  const fixReq = req('int-1a2290000000bbbbb', FIX, 'dev-fix');
  const link = (extra = {}, opts) => w.link({ task: FIX, fixes: OLD, why: WHY, session: 'dev-fix', ...extra }, opts);
  return { w, tasks, briefs, sent, fixReq, link, test1 };
}

test('without a link, a pass of another task leaves the reopen open', async () => {
  const { tasks, fixReq, test1, briefs } = await world();
  assert.equal((await test1(fixReq, { verdict: 'pass' })).status, 200);
  assert.doesNotMatch(briefs[testerName(fixReq)], /LINKED FIX/);
  assert.equal(tasks.openReopen(OLD)?.cause, 'tester');
});

test('linked: the tester is shown the failure, and only its pass with --confirms closes the reopen', async () => {
  const { tasks, fixReq, link, w, briefs } = await world();
  const l = link();
  assert.equal(l.status, 200);
  assert.equal(l.body.closed, false);
  assert.ok(tasks.openReopen(OLD), 'the link alone closes nothing');
  await w.onLane(fixReq, FINAL);
  const brief = briefs[testerName(fixReq)];
  assert.match(brief, /LINKED FIX/);
  assert.ok(brief.includes(FAILURE) && brief.includes(`--confirms`) && brief.includes(OLD));
  assert.deepEqual(taskLinesOf(brief), ['a draft is held while the command list is open'], 'the other task adds no Done-when line');
  const r = await w.verdict({ request: fixReq.id, by: testerName(fixReq), verdict: 'pass', confirms: OLD, proof: 'line 1 held; the old failure is gone' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.closedLinked, [{ task: OLD, line: '1', failures: ['int-1a2290000000aaaaa'] }]);
  assert.equal(tasks.openReopen(OLD), null);
  const row = tasks.history(OLD).at(-1);
  assert.deepEqual([row.kind, row.from, row.session, row.request], ['linked-pass', FIX, testerName(fixReq), fixReq.id]);
});

test('linked: no merge of the fixing task is skipped as unrelated', async () => {
  const stateDir = tmp('linked-skip-');
  const tasks = createTasks({ stateDir });
  const asked = [];
  let linked = [];
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'G', parts: ['held'] }),
    reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data), eventsOf: (task) => tasks.history(task),
    openLinksOf: () => linked, separate: async () => [], relate: async () => { asked.push(1); return { related: false, why: 'it touches nothing tested' }; } });
  tasks.record(FIX, 'goal', { session: 'dev-fix' });
  const first = req('int-1a2290000000ccccc', FIX, 'dev-fix');
  await w.onLane(first, FINAL);
  await w.verdict({ request: first.id, by: testerName(first), verdict: 'pass', proof: 'what was run and seen' });
  assert.match((await w.onLane(req('int-1a2290000000ddddd', FIX, 'dev-fix'), FINAL)).skipped, /^unrelated merge/);
  linked = [{ link: { fixes: OLD, line: '1', lineText: 'x' }, reopens: [{ request: 'int-old' }] }];
  const run = await w.onLane(req('int-1a2290000000eeeee', FIX, 'dev-fix'), FINAL);
  assert.ok(!run.skipped, run.skipped);
});

test('linked: a pass without --confirms says the other task stays reopened; a later reopen is not undone by an old confirmation', async () => {
  const { tasks, fixReq, link, test1 } = await world();
  link();
  const r = await test1(fixReq, { verdict: 'pass' });
  assert.deepEqual(r.body.linkedStillOpen, [OLD]);
  assert.ok(tasks.openReopen(OLD));
  tasks.record(OLD, 'linked-pass', { line: '1', lineText: 'a draft is never submitted' });
  assert.equal(tasks.openReopen(OLD), null);
  tasks.reopen(OLD, { request: 'int-later', cause: 'tester', line: '1', lineText: 'a draft is never submitted' });
  assert.ok(tasks.openReopen(OLD));
});

test('--confirms is refused without a link, on another verdict, and records nothing', async () => {
  const { tasks, fixReq, link, w } = await world();
  await w.onLane(fixReq, FINAL);
  const post = (body) => w.verdict({ request: fixReq.id, by: testerName(fixReq), proof: 'what was run and seen', ...body });
  assert.equal((await post({ verdict: 'pass', confirms: OLD })).status, 409);
  link();
  assert.equal((await post({ verdict: 'reopen', line: '1', confirms: OLD })).status, 400);
  assert.equal((await post({ verdict: 'found-bug', bug: 'bug-1', confirms: OLD })).status, 400);
  assert.ok(!w.read().some((x) => x.kind === 'verdict' && x.request === fixReq.id));
  assert.ok(tasks.openReopen(OLD));
});

test('a pass that holds a line confirms a linked fix only with --fix-landed, which is kept', async () => {
  const stateDir = tmp('linked-held-');
  let at = Date.parse('2026-11-30T10:00:00Z');
  const tasks = createTasks({ stateDir, now: () => (at += 1000) });
  const briefs = {};
  const held = req('int-1a2290000000fffff', FIX, 'dev-fix');
  const unlanded = { ...held, id: 'int-1a2290000000ggggg', branch: 'feat/other', state: 'returned_after_deploy' };
  const w = createTesterWorker({ stateDir, now: () => (at += 1000), mode: () => 'live', dirOf: () => '/tmp/checkout',
    goalOf: async () => ({ goal: 'G', parts: ['needs the other request', 'the release note is written'] }), requestsOf: () => [held, unlanded],
    startSession: async (o) => { const { readFileSync } = await import('node:fs'); briefs[o.name] = readFileSync(o.promptFile, 'utf8'); }, sendToSession: async () => {},
    reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data),
    eventsOf: (task) => tasks.history(task), openLinksOf: (task) => tasks.openLinks(task), openReopensOf: (task) => tasks.openReopens(task) });
  tasks.record(OLD, 'goal', { session: 'dev-old' });
  tasks.record(FIX, 'goal', { session: 'dev-fix' });
  tasks.reopen(OLD, { session: 'dev-old', request: 'int-old', cause: 'tester', line: '1', lineText: 'a draft is never submitted', detail: FAILURE });
  assert.equal(w.link({ task: FIX, fixes: OLD, why: WHY, session: 'dev-fix' }).status, 200);
  await w.onLane(held, FINAL);
  assert.match(briefs[testerName(held)], /--fix-landed/);
  assert.deepEqual(taskLinesOf(briefs[testerName(held)]), ['needs the other request', 'the release note is written']);
  const post = (extra) => w.verdict({ request: held.id, by: testerName(held), verdict: 'pass', waiting: '1', confirms: OLD, proof: 'the old failure is gone on live', ...extra });
  for (const fixLanded of [undefined, '  ', 'yes']) {
    const no = await post({ fixLanded });
    assert.deepEqual([no.status, /--fix-landed/.test(no.body.error)], [400, true], String(fixLanded));
  }
  assert.ok(!w.read().some((x) => x.kind === 'verdict'));
  assert.ok(tasks.openReopen(OLD));
  const why = 'the fix is in the request under test; the unlanded one only touches line 1';
  const ok = await post({ fixLanded: why });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.closedLinked.map((c) => c.task), [OLD]);
  assert.equal(ok.body.verdict.fixLanded, why);
  assert.equal(tasks.openReopen(OLD), null);
  assert.equal(tasks.history(OLD).at(-1).fixLanded, why);
});

test('after the pass: the developer cannot close with it, the manager or the owner can', async () => {
  const { tasks, fixReq, link, test1 } = await world();
  await test1(fixReq, { verdict: 'pass' });
  const dev = link();
  assert.equal(dev.body.closed, false);
  assert.match(dev.body.next, /already passed without this check/);
  assert.ok(tasks.openReopen(OLD));
  const mgr = link({ session: 'mgr', by: 'manager-agent' }, { manager: true });
  assert.equal(mgr.body.closed, true);
  assert.equal(mgr.body.pass, fixReq.id);
  assert.equal(tasks.openReopen(OLD), null);
});

test('a manager link closes nothing while the fixing task has no pass, or is itself reopened', async () => {
  const { tasks, fixReq, link, test1 } = await world();
  assert.equal(link({ session: '', by: 'manager-agent' }, { manager: true }).body.closed, false);
  await test1(fixReq, { verdict: 'reopen', line: '1' });
  assert.equal(link({ session: '', by: 'manager-agent' }, { manager: true }).body.closed, false);
  assert.ok(tasks.openReopen(OLD));
});

test('who may link, and to what', async () => {
  const { link, tasks } = await world();
  assert.equal(link({ session: 'somebody' }).status, 403);
  assert.equal(link({ session: 'tester-1' }).status, 403);
  // a tester that built the fix in its own approved round is its developer
  tasks.record(FIX, 'goal', { session: 'tester-2', source: 'cbsession' });
  assert.equal(link({ session: 'tester-2' }).status, 403);
  tasks.record(FIX, 'goal', { session: 'tester-2', source: 'suggestions' });
  assert.equal(link({ session: 'tester-2' }).status, 200);
  assert.equal(link({ session: 'dev-fix', by: 'manager-agent' }, { manager: true }).status, 403);
  assert.equal(link({ fixes: FIX }).status, 400);
  assert.equal(link({ why: 'short' }).status, 400);
  assert.equal(link({ line: '2' }).status, 409);
  assert.equal(link({ fixes: 'T-261130-cccccc' }).status, 409);
  assert.equal(link({ task: 'T-261130-cccccc' }).status, 404);
});

test('a line reopened several times: the tester and the link reply get every failure, and a close takes them all', async () => {
  const { tasks, fixReq, link, w, briefs, test1 } = await world();
  const second = 'the same draft is submitted after a slash command';
  await test1(req('int-1a2290000000aaaab', OLD, 'dev-old'), { verdict: 'reopen', line: '1', proof: second });
  const l = link();
  assert.equal(l.body.count, 2);
  assert.deepEqual(l.body.closes.map((f) => [f.request, f.proof]), [['int-1a2290000000aaaaa', FAILURE], ['int-1a2290000000aaaab', second]]);
  await w.onLane(fixReq, FINAL);
  const brief = briefs[testerName(fixReq)];
  assert.ok(brief.includes('failure 1 of 2') && brief.includes('failure 2 of 2') && brief.includes(FAILURE) && brief.includes(second));
  assert.deepEqual(taskLinesOf(brief), ['a draft is held while the command list is open']);
  // seen after the briefing: the confirmation does not cover it
  await test1(req('int-1a2290000000aaaac', OLD, 'dev-old'), { verdict: 'reopen', line: '1', proof: 'a third failure, after the briefing' });
  const r = await w.verdict({ request: fixReq.id, by: testerName(fixReq), verdict: 'pass', confirms: OLD, proof: 'both listed failures are gone' });
  assert.deepEqual(r.body.closedLinked, [{ task: OLD, line: '1', failures: ['int-1a2290000000aaaaa', 'int-1a2290000000aaaab'] }]);
  assert.deepEqual(r.body.linkedStillOpen, [OLD]);
  assert.deepEqual(tasks.openReopens(OLD).map((o) => o.request), ['int-1a2290000000aaaac']);
});

test('the manager closing after the pass is told every failure that went with it', async () => {
  const { tasks, fixReq, link, test1 } = await world();
  await test1(req('int-1a2290000000aaaab', OLD, 'dev-old'), { verdict: 'reopen', line: '1', proof: 'a second way it is submitted' });
  await test1(fixReq, { verdict: 'pass' });
  const l = link({ session: '', by: 'manager-agent' }, { manager: true });
  assert.deepEqual([l.body.closed, l.body.count], [true, 2]);
  assert.equal(tasks.openReopen(OLD), null);
});

test('preview: the same checks and list, nothing recorded or closed', async () => {
  const { tasks, fixReq, link, test1 } = await world();
  await test1(fixReq, { verdict: 'pass' });
  const rows = () => [OLD, FIX].map((id) => tasks.history(id).length);
  const before = rows();
  const mine = link({ session: '', by: 'manager-agent', preview: true }, { manager: true });
  assert.deepEqual([mine.status, mine.body.preview, mine.body.closed, mine.body.wouldClose, mine.body.count], [200, true, false, true, 1]);
  assert.equal(mine.body.closes[0].proof, FAILURE);
  assert.equal(link({ preview: true }).body.wouldClose, false, 'the developer\'s link only records');
  assert.equal(link({ session: 'tester-1', preview: true }).status, 403);
  assert.deepEqual(rows(), before);
  assert.ok(tasks.openReopen(OLD));
  assert.equal(link({ session: '', by: 'manager-agent' }, { manager: true }).body.closed, true);
});

test('task-link: --preview is sent whatever its place; an unknown argument sends nothing', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const got = [];
  const server = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push(JSON.parse(b)); res.end('{"ok":true}'); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const run = (...args) => new Promise((r) => execFile(process.execPath, ['scripts/task-link', ...args],
    { env: { PATH: process.env.PATH, GHOSTY_URL: `http://127.0.0.1:${server.address().port}` } }, (err) => r(err ? err.code : 0)));
  try {
    assert.equal(await run('--fixes', OLD, '--preview', '--by', 'manager-agent', '--why', WHY), 0);
    assert.deepEqual([got[0].preview, got[0].by, got[0].why], [true, 'manager-agent', WHY]);
    for (const bad of ['--dry-run', '--preveiw', 'preview']) assert.equal(await run('--fixes', OLD, '--why', WHY, bad), 2, bad);
    assert.equal(got.length, 1);
  } finally { server.close(); }
});


test('no --task and no task of the session\'s own: the refusal says so and asks for --task', async () => {
  const { tasks, link } = await world();
  const rows = tasks.history(FIX).length;
  for (const [session, said] of [['dev-none', /session dev-none has no recorded task of its own/], ['', /no session was named/]]) {
    const r = link({ task: '', session });
    assert.equal(r.status, 400);
    assert.match(r.body.error, said);
    assert.match(r.body.error, /pass --task/);
  }
  assert.match(link({ task: OLD }).body.error, /two different task ids/);
  assert.equal(tasks.history(FIX).length, rows);
});
