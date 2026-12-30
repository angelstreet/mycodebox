// Cloud sessions as dashboard cards (cloud-remote.js). Fakes only: no network, no real login, no claude run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { parseItem, stateOfItem, sendWithCli, createCloudRemote, urlOf, HIDDEN_FILE, needsOwnerText } from '../cloud-remote.js';
import { panelOfText } from '../session-panel.js';
import { CLOUD_LOG } from '../cloud-sessions.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const NOW = Date.parse('2026-01-10T12:00:00Z');
const item = (over = {}) => ({
  id: 'cse_FAKE0000000001', title: 'Fix the thing', environment_kind: 'anthropic_cloud', status: 'active', worker_status: 'idle', status_bucket: 'completed',
  created_at: '2026-01-10T10:00:00Z', last_event_at: '2026-01-10T11:00:00Z',
  config: { model: 'haiku', sources: [{ url: 'https://example.invalid/org/demo.git', revision: 'main' }] },
  external_metadata: { current_branches: { demo: 'claude/fix' }, context_usage: { used_tokens: 25, max_tokens: 100 } }, ...over,
});
const rec = (type, text) => ({ type, timestamp: '2026-01-10T11:00:00Z', message: { role: type, content: [{ type: 'text', text }] } });

test('only live cloud VM sessions of the last week become cards', () => {
  const p = parseItem(item(), NOW);
  assert.deepEqual([p.state, p.repo, p.branch, p.contextLeft, p.model], ['done', 'demo', 'claude/fix', 75, 'haiku']);
  for (const bad of [{ environment_kind: 'bridge' }, { status: 'archived' }, { id: '../x' }, { last_event_at: '2025-12-01T00:00:00Z' }]) assert.equal(parseItem(item(bad), NOW), null, JSON.stringify(bad));
});

test('state: running is working, a request for the user is waiting, a finished turn is done', () => {
  assert.equal(stateOfItem({ worker_status: 'running', status_bucket: 'completed' }), 'working');
  assert.equal(stateOfItem({ worker_status: 'requires_action' }), 'waiting');
  assert.equal(stateOfItem({ worker_status: 'idle', status_bucket: 'blocked' }), 'waiting');
  assert.equal(stateOfItem({ worker_status: 'idle', status_bucket: 'working' }), 'working');
  assert.equal(stateOfItem({ worker_status: 'idle', status_bucket: 'completed' }), 'done');
  assert.equal(stateOfItem({}), 'idle');
});

function setup({ items = [item()], pages, send = async () => {} } = {}) {
  const stateDir = makeTmp('cloud-remote-');
  const calls = [];
  let t = NOW;
  const data = { items };
  const fetchImpl = async (url, opt) => {
    calls.push({ url, opt });
    if (!url.includes('teleport-events')) return { ok: true, json: async () => ({ data: data.items }) };
    const cursor = new URL(url).searchParams.get('cursor');
    const all = pages || [[rec('user', 'hello cloud'), rec('assistant', 'hello back')]];
    const n = Number(cursor || 0);
    return { ok: true, json: async () => ({ data: all[n].map((payload) => ({ payload })), ...(n + 1 < all.length ? { next_cursor: String(n + 1) } : {}) }) };
  };
  const deps = { stateDir, accounts: () => [{ id: 'one', configDir: '/nonexistent/one' }], fetchImpl, send, token: () => 'fake-token', now: () => t, log: () => {} };
  return { stateDir, calls, data, deps, cloud: createCloudRemote(deps), tick: (ms) => { t += ms; } };
}

test('rows: named after the logged label, else the title; equal names stay apart; the list is not refetched at once', async () => {
  const s = setup({ items: [item(), item({ id: 'cse_FAKE0000000002', created_at: '2026-01-10T10:30:00Z' }), item({ id: 'cse_FAKE0000000003', title: 'Other words' })] });
  writeFileSync(join(s.stateDir, CLOUD_LOG), JSON.stringify({ id: 'session_FAKE0000000003', label: 'fix-a', url: 'https://claude.ai/code/session_FAKE0000000003', at: '2026-01-10T10:00:00Z', repo: 'demo' }) + '\n');
  await s.cloud.refresh();
  await s.cloud.refresh();
  assert.equal(s.calls.filter((c) => !c.url.includes('teleport-events')).length, 1);
  const rows = s.cloud.rows();
  const names = Object.keys(rows);
  assert.equal(names.length, 3);
  assert.ok(names.includes('cloud:fix-a'), names.join());
  assert.equal(new Set(names).size, 3);
  assert.ok(names.every((n) => s.cloud.owns(n)));
  const row = rows['cloud:fix-a'];
  assert.deepEqual([row.state, row.agent, row.project, row.cols, row.cloud.url], ['done', 'claude', 'demo', 0, urlOf('cse_FAKE0000000003')]);
  assert.equal(row.cloud.account, 'one');
  assert.ok(!JSON.stringify(rows).includes('fake-token'));
  assert.equal(s.calls[0].opt.method, undefined, 'GET only');
});

test('conversation: every page, the same renderer as a local session, cached until a new event; last reply and side panel', async () => {
  const s = setup({ pages: [[rec('user', 'hello cloud')], [rec('assistant', 'hello back')]] });
  await s.cloud.refresh();
  const [name] = s.cloud.names();
  const { text, partial } = await s.cloud.transcript(name);
  assert.ok(text.indexOf('hello cloud') >= 0 && text.indexOf('hello back') > text.indexOf('hello cloud'), text);
  assert.equal(partial, false);
  const n = s.calls.length;
  await s.cloud.transcript(name);
  assert.equal(s.calls.length, n, 'cached');
  assert.equal((await s.cloud.transcript(name, 12)).partial, true);
  assert.match(JSON.stringify(await s.cloud.lastReply(name)), /hello back/);
  assert.equal(typeof panelOfText((await s.cloud.records(name)).jsonl), 'object');
  await assert.rejects(s.cloud.transcript('cloud:nobody'), (e) => e.status === 404);
});

test('send: in order, working until the cloud reports, a failure says so', async () => {
  const got = [];
  const s = setup({ send: async ({ text, id, account }) => { await new Promise((ok) => setImmediate(ok)); got.push([id, account.id, text]); if (text === 'bad') throw new Error('refused'); } });
  await s.cloud.refresh();
  const [name] = s.cloud.names();
  s.tick(1000);
  await Promise.all([s.cloud.send(name, 'first'), s.cloud.send(name, 'second')]);
  assert.deepEqual(got.map((g) => g[2]), ['first', 'second']);
  assert.equal(s.cloud.rows()[name].state, 'working');
  assert.ok(s.cloud.rows()[name].lastSendAck);
  s.tick(25e3);
  assert.equal(s.cloud.rows()[name].state, 'done', 'the hold ends');
  await assert.rejects(s.cloud.send(name, 'bad'), (e) => e.status === 502 && /refused/.test(e.message));
});

test('remove: off the dashboard and remembered over a restart', async () => {
  const s = setup();
  await s.cloud.refresh();
  const [name] = s.cloud.names();
  await s.cloud.hide(name);
  assert.deepEqual(s.cloud.names(), []);
  assert.deepEqual(JSON.parse(readFileSync(join(s.stateDir, HIDDEN_FILE), 'utf8')), ['cse_FAKE0000000001']);
  const again = createCloudRemote(s.deps);
  await again.refresh();
  assert.deepEqual(again.names(), []);
});

test('the claude run: text on stdin, no API key, success only on its confirmation', async () => {
  const run = async (out, code, text = '-x\nsecond line') => {
    const seen = {};
    const spawnImpl = (bin, args, opt) => {
      Object.assign(seen, { bin, args, env: opt.env });
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.stdin = Object.assign(new EventEmitter(), { end: (t) => { seen.stdin = t; setImmediate(() => { child.stdout.emit('data', out); child.emit('close', code); }); } });
      return child;
    };
    process.env.ANTHROPIC_API_KEY = 'fake-key';
    try { await sendWithCli({ id: 'cse_FAKE0000000001', text, account: { id: 'one', configDir: '/nonexistent/one' }, bin: 'claude-fake', spawnImpl }); }
    finally { delete process.env.ANTHROPIC_API_KEY; }
    return seen;
  };
  const ok = await run('Sent to cloud session.\n', 0);
  assert.deepEqual(ok.args, ['-p', '--cloud', 'session_FAKE0000000001']);
  assert.equal(ok.stdin, '-x\nsecond line');
  assert.equal(ok.env.ANTHROPIC_API_KEY, undefined);
  await assert.rejects(run('Error: not allowed\n', 1), /not allowed/);
  await assert.rejects(run('something else\n', 0), /something else/);
});

test('wiring: cloud rows reach the page only, and the page never links a cloud card to claude.ai', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const server = read('server.js'), app = read('public/app.js');
  assert.match(server, /const cloudCards = process\.env\.GHOSTY_CLOUD_CARDS !== '0' && !process\.env\.NODE_TEST_CONTEXT;/);
  assert.doesNotMatch(server, /Object\.assign\(status, cloudRemote\.rows\(\)\)/, 'never in the poll status the harness acts on');
  assert.match(server, /if \(cloudRemote\.owns\(session\)\) return json\(res, 200, await sendCloud\(session, by, payload\)\);/);
  assert.match(app, /fetch\('\/api\/sessions\?cloud=1'\)/);
  assert.match(app, /classList\.toggle\('target-cloud', !!n && !dock\.multi && isCloud\(n\)\)/);
  assert.match(read('public/style.css'), /\.dock\.target-cloud \.keys\{ display:none; \}/);
  assert.doesNotMatch(app + read('public/cloud-view.js') + read('public/index.html'), /href="\$\{[^}]*c\.url|cloudSideList/);
});

test('a cloud session whose last STATUS is needs-manager raises one manager item, and the owner sees it after 5 minutes without an answer', async () => {
  const raised = [];
  const s = setup({ items: [item({ last_event_at: '2026-01-10T11:59:00Z' })], pages: [[rec('user', 'do it'), rec('assistant', 'Done what I can.\n\nSTATUS: needs-manager: run integrate request ccr-1 and the Atlas check')]] });
  const cloud = createCloudRemote({ ...s.deps, onNeedsManager: (e) => raised.push(e) });
  await cloud.refresh();
  for (let i = 0; i < 50 && !raised.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(raised.length, 1);
  assert.match(raised[0].text, /^run integrate request ccr-1/);
  assert.equal(raised[0].session, 'cloud:Fix-the-thing');
  let row = Object.values(cloud.rows())[0];
  assert.equal(row.stall.escalatedTo, 'manager', 'inside the window the manager has it');
  assert.equal(row.stall.managerSilent, undefined);
  await cloud.refresh({ force: true });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(raised.length, 1, 'one item per event, not per refresh');
  s.tick(5 * 60e3 + 1000);
  row = Object.values(cloud.rows())[0];
  assert.equal(row.stall.managerSilent, true);
  assert.equal(row.stall.escalatedTo, 'owner');
  assert.match(row.stall.question, /^manager has not answered \(5 min\): run integrate request/);
});

test('a manager message to the cloud session answers its needs-manager request', async () => {
  const s = setup({ items: [item({ last_event_at: '2026-01-10T11:59:00Z' })], pages: [[rec('assistant', 'STATUS: needs-manager: do the thing')]] });
  const raised = [];
  const cloud = createCloudRemote({ ...s.deps, onNeedsManager: (e) => raised.push(e) });
  await cloud.refresh();
  for (let i = 0; i < 50 && !raised.length; i++) await new Promise((r) => setTimeout(r, 10));
  const [name] = Object.keys(cloud.rows());
  await cloud.send(name, 'Manager: taken.');
  s.tick(6 * 60e3);
  const row = cloud.rows()[name];
  assert.notEqual(row.stall?.managerSilent, true, 'answered: never pushed to the owner');
});

test('a cloud session whose last STATUS is done asks for its lane hand-off once per event, with its branch and label', async () => {
  const done = [];
  const s = setup({ pages: [[rec('assistant', 'Finished.\n\nSTATUS: done — pushed claude/fix')]] });
  writeFileSync(join(s.stateDir, CLOUD_LOG), JSON.stringify({ id: 'session_FAKE0000000001', label: 'fix-a', branch: 'claude/fix', at: '2026-01-10T10:00:00Z', url: 'https://claude.ai/code/session_FAKE0000000001', repo: 'demo', base: 'main' }) + '\n');
  const cloud = createCloudRemote({ ...s.deps, onDone: (e) => done.push(e) });
  await cloud.refresh();
  for (let i = 0; i < 50 && !done.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(done.length, 1);
  assert.deepEqual([done[0].session, done[0].id, done[0].branch, done[0].label, done[0].sourceUrl, done[0].repo],
    ['cloud:fix-a', 'cse_FAKE0000000001', 'claude/fix', 'fix-a', 'https://example.invalid/org/demo.git', 'demo']);
  assert.equal(done[0].pushBranch, 'claude/fix', 'the branch cloud-start assigned goes along');
  assert.equal(await cloud.nameOfLabel('fix-a'), 'cloud:fix-a');
  assert.equal(await cloud.nameOfLabel('nope'), null);
  await cloud.refresh({ force: true });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(done.length, 1, 'one hand-off per event, not per refresh');
});

test('no hand-off: a session held for the owner (needs-owner), or one ending on another STATUS', async () => {
  for (const [over, text] of [[{ status_bucket: 'blocked' }, 'STATUS: done — pushed'], [{ worker_status: 'requires_action' }, 'STATUS: done — pushed'],
    [{}, 'STATUS: needs-manager: run it'], [{}, 'STATUS: running: work'], [{}, 'all done here']]) {
    const done = [];
    const s = setup({ items: [item(over)], pages: [[rec('assistant', text)]] });
    const cloud = createCloudRemote({ ...s.deps, onDone: (e) => done.push(e) });
    await cloud.refresh();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(done.length, 0, `${JSON.stringify(over)} ${text}`);
  }
});

test('a session that needs you never reads STATUS: done, only its last line changes', () => {
  assert.equal(needsOwnerText('STATUS: done — a\n\ntext\n\nSTATUS: done — pushed'), 'STATUS: done — a\n\ntext\n\nSTATUS: needs-owner — pushed');
  assert.equal(needsOwnerText('**STATUS:** done'), '**STATUS:** needs-owner');
  assert.equal(needsOwnerText('STATUS: blocked: x'), 'STATUS: blocked: x');
});
test('a blocked cloud session that ended done is served as needs-owner, in the chat and the last reply', async () => {
  const s = setup({ items: [item({ status_bucket: 'blocked' })], pages: [[rec('user', 'go'), rec('assistant', 'STATUS: done — pushed')]] });
  await s.cloud.refresh();
  const [name] = s.cloud.names();
  assert.match((await s.cloud.transcript(name)).text, /STATUS: needs-owner — pushed/);
  assert.equal(await s.cloud.lastReply(name), 'STATUS: needs-owner — pushed');
});

const said = (id, output, over = {}) => ({ type: 'assistant', timestamp: '2026-01-10T11:00:00Z', sessionId: 's1',
  message: { id, role: 'assistant', model: 'claude-x', content: [], usage: { input_tokens: 2, output_tokens: output, cache_read_input_tokens: 20, cache_creation_input_tokens: 3 } }, ...over });
const settle = async () => { for (let n = 0; n < 20; n++) await new Promise((ok) => setImmediate(ok)); };

test('tokens: the card and the dock line count the conversation, a repeated message once, without opening it', async () => {
  const s = setup({ pages: [[said('m1', 1), said('m1', 5)], [said('m0', 10, { timestamp: '2026-01-09T11:00:00Z' })]] });
  await s.cloud.refresh();
  const [name] = s.cloud.names();
  assert.equal(s.cloud.rows()[name].usage, null, 'not counted yet');
  await settle();
  const u = s.cloud.rows()[name].usage;
  assert.deepEqual([u.totalTokens, u.todayTokens, u.todayOutput, u.todayFresh], [65, 30, 5, true]);
  const d = await s.cloud.usage(name);
  assert.deepEqual([d.total.tokens, d.context.used, d.context.window, d.cachePct], [65, 25, 100, 80]);
});

test('tokens: read again only after a new event, at most every 30 s; a failed read keeps the last figures', async () => {
  const pages = [[said('m1', 5)]];
  const s = setup({ items: [item({ last_event_at: '2026-01-10T01:00:00Z' })], pages });   // too old for the STATUS scan
  const reads = () => s.calls.filter((c) => c.url.includes('teleport-events')).length;
  const turn = async (ms) => { s.tick(ms); await s.cloud.refresh({ force: true }); await settle(); return s.cloud.rows()[s.cloud.names()[0]].usage.totalTokens; };
  assert.equal(await turn(0), 30);
  await turn(60e3);
  assert.equal(reads(), 1, 'no new event');
  pages[0].push(said('m2', 5));
  s.data.items = [item({ last_event_at: '2026-01-10T01:01:00Z' })];
  assert.equal(await turn(0), 60);
  s.data.items = [item({ last_event_at: '2026-01-10T01:02:00Z' })];
  await turn(5e3);
  assert.equal(reads(), 2, 'too soon');
  const good = pages[0]; pages[0] = null;
  assert.equal(await turn(60e3), 60, 'the read failed');
  pages[0] = [...good, said('m3', 5)];
  assert.equal(await turn(60e3), 90);
});

test('a cloud session whose last STATUS is running reads working (green), not grey idle', async () => {
  const s = setup({ items: [item({ worker_status: 'idle', status_bucket: 'review_ready' })],
    pages: [[rec('user', 'go'), rec('assistant', 'Both new tests were skipped.\n\nSTATUS: running: frontend type-check and the integration request — both still open')]] });
  await s.cloud.refresh();
  for (let i = 0; i < 50 && Object.values(s.cloud.rows())[0]?.state !== 'working'; i++) await new Promise((r) => setTimeout(r, 10));
  const row = Object.values(s.cloud.rows())[0];
  assert.equal(row.state, 'working');
  assert.equal(row.stall, null);
});

const PERM = { request_id: 'req-perm-1', tool_name: 'mcp__remote__add_repo', display_tool_name: 'Add Repo', mcp_server: { name: 'remote' }, action_description: '', input: { owner: 'org', repo: 'demo', access: 'push' } };
const ASK = { request_id: 'req-ask-1', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which lib?', header: 'Lib', multiSelect: false, options: [{ label: 'A', description: 'first' }, { label: 'B' }] }] } };
const waiting = (actions) => item({ worker_status: 'requires_action', external_metadata: { pending_actions: actions } });

test('pending prompt: a waiting card carries the tool, short fields and questions, never the raw input', async () => {
  const s = setup({ items: [waiting([PERM, ASK, { request_id: '../bad' }])] });
  await s.cloud.refresh();
  const [row] = Object.values(s.cloud.rows());
  assert.equal(row.state, 'waiting');
  assert.deepEqual(row.cloud.pending.map((p) => p.requestId), ['req-perm-1', 'req-ask-1']);
  assert.deepEqual(row.cloud.pending[0].fields, [['owner', 'org'], ['repo', 'demo'], ['access', 'push']]);
  assert.deepEqual([row.cloud.pending[0].display, row.cloud.pending[0].server], ['Add Repo', 'remote']);
  assert.deepEqual(row.cloud.pending[1].questions[0].options.map((o) => o.label), ['A', 'B']);
  assert.ok(!('input' in row.cloud.pending[0]));
});

test('answer: allow posts one control_response with the input; the prompt leaves the card; a stale id is refused', async () => {
  const s = setup({ items: [waiting([PERM])] });
  await s.cloud.refresh();
  const [name] = s.cloud.names();
  assert.deepEqual(await s.cloud.answer(name, { requestId: 'req-perm-1', behavior: 'allow' }), { tool: 'mcp__remote__add_repo', behavior: 'allow' });
  const post = s.calls.find((c) => c.opt.method === 'POST');
  assert.match(post.url, /\/cse_FAKE0000000001\/events$/);
  assert.deepEqual(JSON.parse(post.opt.body), { events: [{ event_type: 'control_response', payload: { type: 'control_response',
    response: { subtype: 'success', request_id: 'req-perm-1', response: { behavior: 'allow', updatedInput: PERM.input } } } }] });
  assert.equal(s.cloud.rows()[name].state, 'working');
  await assert.rejects(s.cloud.answer(name, { requestId: 'req-perm-1', behavior: 'allow' }), (e) => e.status === 409);
});

test('answer: deny sends a deny; a question needs a listed option and sends the answers with its input', async () => {
  const s = setup({ items: [waiting([PERM, ASK])] });
  await s.cloud.refresh();
  const [name] = s.cloud.names();
  await assert.rejects(s.cloud.answer(name, { requestId: 'req-perm-1', behavior: 'maybe' }), (e) => e.status === 400);
  await s.cloud.answer(name, { requestId: 'req-perm-1', behavior: 'deny' });
  await assert.rejects(s.cloud.answer(name, { requestId: 'req-ask-1', behavior: 'allow', answers: { 'Which lib?': 'C' } }), (e) => e.status === 400);
  await s.cloud.answer(name, { requestId: 'req-ask-1', behavior: 'allow', answers: { 'Which lib?': 'B' } });
  const [deny, ask] = s.calls.filter((c) => c.opt.method === 'POST').map((c) => JSON.parse(c.opt.body).events[0].payload.response.response);
  assert.equal(deny.behavior, 'deny');
  assert.deepEqual(ask, { behavior: 'allow', updatedInput: { ...ASK.input, answers: { 'Which lib?': 'B' } } });
});
