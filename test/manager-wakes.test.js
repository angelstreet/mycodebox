// manager-wakes.js: splitting a (synthetic) Claude transcript into wakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { splitWakes, parseJsonl, summarizeWakes, wakesOfDay, classifyTrigger, findManagerTranscripts, computeWakes, writeWakesFile, createWakesView } from '../manager-wakes.js';
import { tmp } from './helpers-tmp.js';

const PRICES = { models: { 'claude-test-1': { input: 10, output: 50, cache_write: 12.5, cache_write_1h: 20, cache_read: 1 } } };
const T = (m, s = 0) => new Date(Date.UTC(2026, 0, 1, 10, m, s)).toISOString();
const user = (at, content, extra = {}) => ({ type: 'user', timestamp: at, message: { role: 'user', content }, ...extra });
const owner = (at, text) => user(at, text, { origin: { kind: 'human' }, promptSource: 'typed' });
const notif = (at, body, extra = {}) => user(at, `<task-notification>\n${body}\n</task-notification>`, { origin: { kind: 'task-notification' }, ...extra });
const asst = (at, id, blocks, usage = { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 }) =>
  ({ type: 'assistant', timestamp: at, message: { id, model: 'claude-test-1', role: 'assistant', content: blocks, usage } });
const tool = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
const text = (t) => ({ type: 'text', text: t });

const transcript = () => [
  { type: 'custom-title', title: 'x' },
  owner(T(0), 'please   check\nthe queue'),
  asst(T(0, 5), 'm1', [text('Checking the queue now.\nMore detail'), tool('t1', 'Bash', { command: 'curl -s localhost/api/alert -d {}' })]),
  asst(T(0, 5), 'm1', [text('Checking the queue now.\nMore detail'), tool('t1', 'Bash', { command: 'curl -s localhost/api/alert -d {}' })]),   // same message written twice
  user(T(0, 6), [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
  asst(T(0, 9), 'm2', [text('Alert sent.'), tool('t2', 'Bash', { command: 'curl localhost/api/send/foo -d x' })]),
  notif(T(5), '<task-id>b1</task-id>\n<summary>Monitor event: stall</summary>\n<event>session foo asks something</event>'),
  asst(T(5, 3), 'm3', [text('Nothing to do.'), tool('t3', 'Bash', { command: 'echo "{}" >> ~/.local/state/ghosty/manager-actions.jsonl' })]),
  notif(T(10), '<task-id>b1</task-id>\n<summary>m</summary>\n<event>[Monitor expired after 30m with no events delivered.]</event>'),
  asst(T(10, 2), 'm4', [text('Re-arming.'), tool('t4', 'Monitor', {})]),
  user(T(60), 'Manager hourly sweep: look around', { isMeta: true, promptSource: 'scheduled' }),
  asst(T(60, 4), 'm5', [text('Sweep done, all quiet.')]),
  notif(T(65), '<task-id>a0123456789abcdef</task-id>\n<tool-use-id>tX</tool-use-id>\n<status>completed</status>\n<summary>worker finished</summary>'),
  asst(T(65, 2), 'm6', [text('Reviewing worker.'), tool('t5', 'Write', { file_path: '/x' })]),
  user(T(69), '', { origin: { kind: 'human' } }),   // empty prompt: no wake
  user(T(70), 'hello', { origin: { kind: 'peer', body: 'deploy is stuck' }, isMeta: true }),
  { type: 'future-record-type', timestamp: T(71), x: 1 },
  asst(T(71, 1), 'm7', [tool('t6', 'Agent', { prompt: 'p' }), tool('t7', 'Bash', { command: 'mcode exec "do it"' })]),
];

test('splits into wakes with trigger, summary, counts, decision and times', () => {
  const w = splitWakes(transcript(), { prices: PRICES });
  assert.deepEqual(w.map((x) => x.trigger), ['owner', 'monitor_event', 'monitor_expired', 'sweep', 'subagent_done', 'peer_message']);
  assert.equal(w[0].triggerSummary, 'please check the queue');
  assert.equal(w[0].start, T(0)); assert.equal(w[0].end, T(0, 9)); assert.equal(w[0].durationSec, 9);
  assert.equal(w[0].alertsSent, 1); assert.equal(w[0].sendsToSessions, 1); assert.equal(w[0].tools.Bash, 2);
  assert.equal(w[0].decision, 'Alert sent.');
  assert.equal(w[1].triggerSummary, 'session foo asks something');
  assert.equal(w[2].triggerSummary, '[Monitor expired after 30m with no events delivered.]');
  assert.equal(w[5].workersStarted, 2);   // Agent + mcode exec
  assert.equal(w[5].triggerSummary, 'deploy is stuck');
});

test('the agent action log does not count as a file write; real writes do', () => {
  const w = splitWakes(transcript(), { prices: PRICES });
  assert.equal(w[1].fileWrites, 0); assert.equal(w[1].nothing, true);
  assert.equal(w[3].nothing, true);
  assert.equal(w[4].fileWrites, 1); assert.equal(w[4].nothing, false);
});

test('pricing: tokens summed per message id (duplicate lines once), usd from the shared price table', () => {
  const w = splitWakes(transcript(), { prices: PRICES });
  assert.deepEqual(w[0].tokens, { input: 200, output: 20, cache_read: 2000, cache_write: 0 });   // m1 once + m2
  // 200*10 + 20*50 + 2000*1 = 2000+1000+2000 = 5000 per million
  assert.equal(w[0].usd, 0.005);
  const u = splitWakes([owner(T(0), 'x'), asst(T(0, 1), 'a', [text('y')], { input_tokens: 0, output_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 1000000, ephemeral_1h_input_tokens: 1000000 } })], { prices: PRICES });
  assert.equal(u[0].usd, 32.5);
  const unknown = splitWakes([owner(T(0), 'x'), { ...asst(T(0, 1), 'a', [text('y')]), message: { ...asst(T(0, 1), 'a', [text('y')]).message, model: 'mystery' } }], { prices: PRICES });
  assert.equal(unknown[0].usd, null);
});

test('bad lines, unknown records and tool results never start a wake', () => {
  const recs = parseJsonl('not json\n\n42\n' + JSON.stringify(owner(T(0), 'hi')) + '\n{"type":"user"}\n' + JSON.stringify(user(T(1), [{ type: 'tool_result', content: 'x' }])) + '\n');
  const w = splitWakes(recs, { prices: PRICES });
  assert.equal(w.length, 1);
  assert.equal(classifyTrigger(user(T(0), 'x', { isSidechain: true, origin: { kind: 'human' } })), null);
  assert.equal(classifyTrigger(user(T(0), 'meta', { isMeta: true })), null);
  assert.deepEqual(splitWakes([], {}), []);
  assert.deepEqual(splitWakes([null, 3, 'x', {}], {}), []);
});

test('summary: by trigger, usd, top 5, share that did nothing; day filter', () => {
  const w = splitWakes(transcript(), { prices: PRICES });
  const s = summarizeWakes(w);
  assert.equal(s.count, 6); assert.equal(s.byTrigger.owner, 1); assert.equal(s.nothing, 3);
  assert.equal(s.nothingShare, 0.5); assert.equal(s.top.length, 5); assert.equal(s.top[0].trigger, 'owner');
  assert.equal(wakesOfDay(w, '2026-01-01').length, 6); assert.equal(wakesOfDay(w, '2026-01-02').length, 0);
});

test('finds the transcript through the ledger label, writes the day file idempotently, serves the cached view', async () => {
  const root = tmp('ghosty-wakes-');
  const stateDir = join(root, 'state'), claudeDir = join(root, 'projects');
  const sid = '11111111-2222-3333-4444-555555555555', other = '99999999-2222-3333-4444-555555555555';
  mkdirSync(stateDir); mkdirSync(join(claudeDir, '-proj'), { recursive: true });
  writeFileSync(join(stateDir, 'usage-ledger.jsonl'),
    [{ agent: 'claude', session: sid, label: 'manager', subagent: false }, { agent: 'claude', session: other, label: 'builder', subagent: false }, { agent: 'claude', session: other, label: 'manager', subagent: true }]
      .map((r) => JSON.stringify(r)).join('\n') + '\nbad\n');
  writeFileSync(join(claudeDir, '-proj', `${sid}.jsonl`), transcript().map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(claudeDir, '-proj', `${other}.jsonl`), '');
  const pricesFile = join(root, 'prices.json'); writeFileSync(pricesFile, JSON.stringify(PRICES));
  assert.deepEqual((await findManagerTranscripts({ stateDir, claudeDir })).map((x) => x.session), [sid]);
  const { wakes } = await computeWakes({ stateDir, claudeDir, day: '2026-01-01', pricesFile });
  assert.equal(wakes.length, 6);
  const f = await writeWakesFile(stateDir, wakes); const a = readFileSync(f, 'utf8');
  await writeWakesFile(stateDir, wakes); assert.equal(readFileSync(f, 'utf8'), a);
  assert.equal(a.trim().split('\n').length, 6);
  let t = 0; const view = createWakesView({ stateDir, claudeDir, pricesFile, now: () => t });
  const v1 = await view('2026-01-01'); assert.equal(v1.summary.count, 6);
  writeFileSync(join(claudeDir, '-proj', `${sid}.jsonl`), '');
  t = 30000; assert.equal((await view('2026-01-01')).summary.count, 6);   // cached
  t = 61000; assert.equal((await view('2026-01-01')).summary.count, 0);
});

test('writeWakesFile with a day keeps other days; startWakesLogger refreshes today', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeWakesFile, startWakesLogger } = await import('../manager-wakes.js');
  const dir = tmp('ghosty-wk-');
  await writeWakesFile(dir, [{ start: '2026-10-04T10:00:00Z', n: 1 }]);
  await writeWakesFile(dir, [{ start: '2026-10-05T10:00:00Z', n: 2 }], '2026-10-05');
  await writeWakesFile(dir, [{ start: '2026-10-05T11:00:00Z', n: 3 }], '2026-10-05');
  const rows = readFileSync(join(dir, 'manager-wakes.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).n);
  assert.deepEqual(rows, [1, 3]);
  const lg = startWakesLogger({ stateDir: dir, claudeDir: join(dir, 'none'), intervalMs: 1e9, now: () => Date.parse('2026-10-06T12:00:00Z') });
  await lg.run(); lg.stop();
  assert.deepEqual(readFileSync(join(dir, 'manager-wakes.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).n), [1, 3]);
});

test('a manager relaunched in its own tmux session (manager-restart) is still the manager: its turns reach the wakes log', async () => {
  const root = tmp('ghosty-wakes-label-');
  const stateDir = join(root, 'state'), claudeDir = join(root, 'projects');
  const a = 'aaaaaaaa-2222-3333-4444-555555555555', b = 'bbbbbbbb-2222-3333-4444-555555555555', c = 'cccccccc-2222-3333-4444-555555555555', d = 'dddddddd-2222-3333-4444-555555555555', e = '4096f680-2222-3333-4444-555555555555';
  mkdirSync(stateDir); mkdirSync(join(claudeDir, '-proj'), { recursive: true });
  writeFileSync(join(stateDir, 'usage-ledger.jsonl'), [
    { agent: 'claude', session: a, label: 'manager-restart', subagent: false }, { agent: 'claude', session: b, label: 'manager-sonnet', subagent: false },
    { agent: 'claude', session: c, label: 'managerial', subagent: false }, { agent: 'claude', session: d, label: 'atlas-faq', subagent: false },
    { agent: 'claude', session: e, label: 'manager-thin-wake-review', subagent: false },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  for (const id of [a, b, c, d, e]) writeFileSync(join(claudeDir, '-proj', `${id}.jsonl`), '');
  const got = (await findManagerTranscripts({ stateDir, claudeDir })).map((x) => x.session).sort();
  assert.deepEqual(got, [a, b].sort(), 'manager-restart/-sonnet count; "managerial", other sessions and manager-<task> workers (manager-thin-wake-review) do not');
});

// The real hourly sweep prompt says "Hourly manager sweep ..." (the manager's own ScheduleWakeup payload); the old
// wording "Manager hourly sweep ..." was the only one the classifier knew, so every real sweep since 2026-12-01 was
// counted as an owner wake (239 wakes logged instead of 266 in the 48 h window of the 2026-12-03 audit).
test('the hourly sweep is a sweep in both wordings, not an owner wake', () => {
  assert.equal(classifyTrigger(user(T(0), 'Hourly manager sweep: run scripts/manager-status-scan.sh', { promptSource: 'system' })), 'sweep');
  assert.equal(classifyTrigger(user(T(0), 'Hourly manager sweep (TASK-44 §4): check leases', { promptSource: 'system' })), 'sweep');
  assert.equal(classifyTrigger(user(T(0), 'Manager hourly sweep per TASK-44-MANAGER.md §4', { promptSource: 'system' })), 'sweep');
  assert.equal(classifyTrigger(user(T(0), 'Manager hourly sweep: look around', { isMeta: true, promptSource: 'scheduled' })), 'sweep');
  // a real owner prompt is still an owner wake
  assert.equal(classifyTrigger(owner(T(0), 'please check the queue')), 'owner');
});

// The watchdog nudge (manager-watch.sh) and the harness check (stop-answer.js) are typed by the harness into the manager's
// box, so they arrive as human-kind prompts: counting them as 'owner' hid 30 of the 48 "owner" wakes of the 48 h window.
test('the watchdog nudge and the harness check are their own triggers, not owner prompts', () => {
  assert.equal(classifyTrigger(owner(T(0), 'Watchdog: no wake for 75 min, your loop is dead. Relaunch ...')), 'watchdog');
  assert.equal(classifyTrigger(owner(T(0), 'Harness check: 1 session stop(s) you were woken for have no message to the session')), 'harness_check');
  assert.equal(classifyTrigger(owner(T(0), 'Fresh start of the AI manager (nightly restart, short context on purpose)')), 'kick');
});

// A prompt pasted into the manager's box arrives wrapped in `<pasted_content id="...">`: the wrapper hid the start of the
// text from every pattern, so a pasted kick was counted as an owner prompt (2026-12-03 audit).
test('a pasted prompt is matched past its <pasted_content> wrapper', () => {
  assert.equal(classifyTrigger(owner(T(0), '<pasted_content id="cf29"> Fresh start of the AI manager (nightly restart, short context on purpose)')), 'kick');
  assert.equal(classifyTrigger(owner(T(0), '  <pasted_content id="344b"> Fresh start of the AI manager (Claude account switch to team2)')), 'kick');
  assert.equal(classifyTrigger(owner(T(0), '<pasted_content id="x1"> Watchdog: no wake for 75 min, your loop is dead.')), 'watchdog');
  assert.equal(classifyTrigger(owner(T(0), '<pasted_content id="x2"> Harness check: 1 session stop(s) you were woken for')), 'harness_check');
  // a pasted owner prompt is still an owner prompt
  assert.equal(classifyTrigger(owner(T(0), '<pasted_content id="x3"> please check the queue')), 'owner');
  const w = splitWakes([owner(T(0), '<pasted_content id="cf29"> Fresh start of the AI manager (nightly restart)'), asst(T(0, 2), 'm1', [text('Restarted.')])]);
  assert.equal(w[0].trigger, 'kick');
  assert.match(w[0].triggerSummary, /^Fresh start of the AI manager/);
});

// A manager session whose every turn was refused by a usage limit never billed, so it has no ledger row and the ledger-only
// discovery missed it: the live manager of 2026-12-03 was absent from the wakes log. The live session map finds it.
test('a manager session with no billable turn is found through the live tmux session map', async () => {
  const root = tmp('ghosty-wakes-live-');
  const stateDir = join(root, 'state'), claudeDir = join(root, 'projects'), sessionsDir = join(root, 'sessions');
  const billed = '11111111-2222-3333-4444-555555555555', live = '22222222-2222-3333-4444-555555555555', other = '33333333-2222-3333-4444-555555555555';
  mkdirSync(stateDir); mkdirSync(sessionsDir); mkdirSync(join(claudeDir, '-proj'), { recursive: true });
  writeFileSync(join(stateDir, 'usage-ledger.jsonl'), [{ agent: 'claude', session: billed, label: 'manager', subagent: false }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(sessionsDir, '42.json'), JSON.stringify({ pid: 42, sessionId: live, tmux: 'manager:@6.%6' }));
  writeFileSync(join(sessionsDir, '43.json'), JSON.stringify({ pid: 43, sessionId: other, tmux: 'builder:@7.%7' }));
  for (const id of [billed, live, other]) writeFileSync(join(claudeDir, '-proj', `${id}.jsonl`), '');
  const got = (await findManagerTranscripts({ stateDir, claudeDir, sessionsDir })).map((x) => x.session).sort();
  assert.deepEqual(got, [billed, live].sort(), 'the live manager session with no billable turn is found; another session is not');
});

test('a chained `<action>; manager-wait.sh` background command is a wait wake, even when the 160-char summary cut the tail', () => {
  const cmd = `curl -s -X POST http://127.0.0.1:7777/api/send/x -d '{"keys":"${'a'.repeat(300)}"}'; ~/ghosty-sessions/scripts/manager-wait.sh`;
  const ws = splitWakes([
    notif(T(0), `<task-id>b9</task-id>\n<tool-use-id>tq</tool-use-id>\n<status>completed</status>\n<summary>Background command "${cmd}" completed (exit code 0)</summary>`),
    asst(T(0, 3), 'm1', [text('Nothing.')]),
    notif(T(5), '<task-id>b8</task-id>\n<tool-use-id>tr</tool-use-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>'),
    asst(T(5, 3), 'm2', [text('Tests passed.')]),
  ]);
  assert.equal(ws[0].trigger, 'task_done');
  assert.equal(ws[0].waitChain, true);
  assert.match(ws[0].triggerSummary, /manager-wait\.sh$/);
  assert.equal(ws[1].waitChain, undefined);
});

test('a decision line about a session in manager-actions.jsonl is an answer (not an empty wake); a sweep line without a session is not', () => {
  const dec = `cd ~ && python3 - <<'P'\nr={"at":"x","kind":"decision","session":"foo","decision":"owner asks, left to the owner"}\nopen("/h/manager-actions.jsonl","a").write(str(r))\nP`.replace(/"([a-z]+)":/g, '"$1":');
  const w = splitWakes([
    notif(T(0), '<task-id>b</task-id>\n<summary>Background command "Re-arm manager event waiter" completed (exit code 0)</summary>'),
    asst(T(0, 3), 'a1', [text('Stop for the owner.'), tool('x1', 'Bash', { command: dec })]),
    notif(T(10), '<task-id>b</task-id>\n<summary>Background command "Re-arm manager event waiter" completed (exit code 0)</summary>'),
    asst(T(10, 3), 'a2', [text('Sweep ok.'), tool('x2', 'Bash', { command: `node scripts/manager-action-append.js '{"kind":"decision","decision":"sweep done"}'` })]),
  ], { prices: PRICES });
  assert.equal(w[0].decisionLines, 1); assert.equal(w[0].nothing, false);
  assert.equal(w[1].nothing, true);
});

test('summary counts the wakes that made more than 6 tool calls (the diagnosis cap, TASK-44 index)', () => {
  const s = summarizeWakes([{ trigger: 'lane', calls: 7 }, { trigger: 'lane', calls: 6 }, { trigger: 'owner', calls: 12 }, { trigger: 'sweep' }]);
  assert.equal(s.callsOverCap, 2);
});
