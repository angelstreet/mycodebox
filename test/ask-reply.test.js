// The owner's own words in a session close its open question, or mark it replied and wake the manager (owner 2026-11-30: a TV restart
// asked after the owner had written in the TV session stayed on screen). Temp state dir, a fake model, synthetic wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createManagerEvents } from '../manager-events.js';
import { createReporter } from '../reporter.js';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { readLedger, readOpenAsks, FLOORS } from '../owner-asks.js';
import { createAskReply, ownerRepliedEvent, parseVerdicts, actionOf, worthJudging, askOfSession, promptOf, SYSTEM } from '../ask-reply.js';
import { repliedText, askSummary } from '../public/manager-ask.js';

const T = (hm) => Date.parse(`2026-11-30T${hm}:00.000Z`);
const ask = (n, o = {}) => ({ at: '2026-11-30T07:56:00.000Z', id: `Q${n}`, session: 'manager:tv-session', source: 'tv-session',
  question: 'Can you restart the test TV by hand once?', options: ['1 - Done, I restarted it', '2 - Later'], floor: 'owner_fact', state: 'open', ...o });
function setup(rows, { reply = () => 'ANSWERED', clock = '08:00', ...o } = {}) {
  const d = tmp('ask-reply-'), file = join(d, 'manager-owner-asks.jsonl'), saidFile = join(d, 'owner-said.jsonl');
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const calls = [], closed = [], replied = [], t = { now: T(clock) };
  const make = () => createAskReply({ file, saidFile, now: () => t.now, onClosed: (r) => closed.push(r), onReplied: (r) => replied.push(r), log: {},
    ask: async (prompt) => { calls.push(prompt); const ids = [...prompt.matchAll(/^Question (Q\d+):/gm)].map((m) => m[1]); const v = reply(prompt); return typeof v === 'object' ? v : { ok: true, text: ids.map((i) => `${i}: ${v} - because`).join('\n') }; }, ...o });
  return { file, saidFile, calls, closed, replied, t, make, r: make(), open: async () => (await readOpenAsks(file)).map((a) => a.id).sort() };
}

test('the owner answering in words closes the question of that session: by session, manager:<session> or source', async () => {
  for (const where of [{}, { session: 'tv-session', source: undefined }, { session: 'manager', source: 'tv-session' }]) {
    const s = setup([ask(1, where)]);
    const out = await s.r.heard('tv-session', 'I unplugged the TV and it is back', 'dashboard');
    assert.equal(out[0].action, 'close');
    assert.deepEqual(await s.open(), []);
    const last = (await readLedger(s.file)).records.at(-1);
    assert.deepEqual([last.state, last.via, last.said_via, last.answer], ['answered', 'owner-reply', 'dashboard', 'I unplugged the TV and it is back']);
    assert.equal(s.closed.length, 1);
    assert.equal(s.replied.length, 0);
  }
});

test('a message to another session is not judged; one that names the question id is', async () => {
  const s = setup([ask(1)]);
  assert.deepEqual(await s.r.heard('other-session', 'it is done', 'typed'), []);
  assert.equal(s.calls.length, 0);
  assert.equal((await s.r.heard('manager', 'Q1 is done, I restarted it', 'dashboard'))[0].action, 'close');
});

test('unsure, a model error or an unreadable reply keeps the question open, shows the reply on the card and tells the manager', async () => {
  for (const reply of [() => 'UNSURE', () => ({ ok: false, error: 'timeout' }), () => ({ ok: true, text: 'I think so' }), () => { throw new Error('boom'); }]) {
    const s = setup([ask(1)], { reply });
    assert.equal((await s.r.heard('tv-session', 'developer mode went off after the update', 'typed'))[0].action, 'replied');
    const [a] = await readOpenAsks(s.file);
    assert.deepEqual(a.reply, { at: '2026-11-30T08:00:00.000Z', text: 'developer mode went off after the update' });
    assert.equal(a.at, '2026-11-30T07:56:00.000Z', 'the filing time stays');
    assert.equal(s.replied.length, 1);
    assert.match(askSummary(a).replied, /^You replied \d\d:\d\d: .developer mode went off after the update. · the manager is checking$/);
  }
});

test('a message about something else changes nothing', async () => {
  const s = setup([ask(1)], { reply: () => 'NO' });
  await s.r.heard('tv-session', 'rename the report column', 'dashboard');
  const [a] = await readOpenAsks(s.file);
  assert.equal(a.reply, undefined);
  assert.equal(s.closed.length + s.replied.length, 0);
});

test('a permission question is never closed by inference, even when the model says answered', async () => {
  const floors = FLOORS.filter((f) => f !== 'owner_fact');
  assert.ok(['money', 'credentials', 'customers', 'deleting_data', 'host_units', 'production_migration', 'history_rewrite'].every((f) => floors.includes(f)));
  for (const floor of floors) {
    const s = setup([ask(1, { floor })]);
    assert.equal((await s.r.heard('tv-session', 'yes go ahead, done', 'dashboard'))[0].action, 'replied', floor);
    assert.deepEqual(await s.open(), ['Q1'], floor);
    // nor by a message written before it was filed
    const b = setup([], { clock: '07:40' });
    await b.r.heard('tv-session', 'yes go ahead', 'dashboard');
    writeFileSync(b.file, JSON.stringify(ask(1, { floor })) + '\n');
    b.t.now = T('07:57');
    assert.equal((await b.r.sweep())[0].action, 'replied', floor);
    assert.deepEqual(await b.open(), ['Q1'], floor);
  }
  assert.equal(actionOf({ floor: 'made_up' }, 'answered'), 'replied');
  assert.equal(actionOf({}, 'answered'), 'replied');
});

test('what other code handles, a command or a session brief is not judged', async () => {
  for (const t of ['1', ' 2. ', 'option 1', 'Owner answer to Q1 — option 1: Done', '/compact', '', 'Ship rule (owner 2026-11-11): after a change ...']) assert.equal(worthJudging(t), false, t);
  for (const t of ['done', 'the TV is back up', '/home/me/x.log has the error']) assert.equal(worthJudging(t), true, t);
  const s = setup([ask(1)]);
  await s.r.heard('tv-session', '1', 'dashboard');
  assert.equal(s.calls.length, 0);
  assert.equal(askOfSession({ session: '', source: '' }, ''), false);
});

test('the Q341 shape: a message 18 minutes before the filing is checked, once, also after a restart', async () => {
  const s = setup([], { reply: () => 'UNSURE', clock: '07:38' });
  await s.r.heard('tv-session', 'developer mode got off because of a tv update now it is back up', 'typed');
  assert.equal(s.calls.length, 0, 'nothing open yet');
  writeFileSync(s.file, JSON.stringify(ask(1)) + '\n');
  s.t.now = T('07:57');
  const r = s.make();   // a new process reads the kept message
  const out = await r.sweep();
  assert.deepEqual([out[0].action, out[0].before, out[0].at], ['replied', true, '2026-11-30T07:38:00.000Z']);
  assert.match(s.calls[0], /written before the question was filed/);
  assert.deepEqual(await s.open(), ['Q1']);
  assert.deepEqual(await r.sweep(), []);
  assert.deepEqual(await s.make().sweep(), []);
  assert.equal(s.calls.length, 1);
});

test('an already done thing said just before the filing closes it; an unrelated newer message does not hide it', async () => {
  const s = setup([], { reply: (p) => (/restarted/.test(p.split('<<<')[1]) ? 'ANSWERED' : 'NO'), clock: '07:30' });
  await s.r.heard('tv-session', 'I restarted the TV', 'dashboard');
  s.t.now = T('07:50');
  await s.r.heard('tv-session', 'also fix the title', 'dashboard');
  writeFileSync(s.file, JSON.stringify(ask(1)) + '\n');
  s.t.now = T('07:57');
  await s.r.sweep();
  assert.deepEqual(await s.open(), []);
  assert.equal(s.closed[0].before, true);
});

test('too old, from after the filing, or switched off: not checked by the sweep', async () => {
  const s = setup([], { clock: '06:40' });
  await s.r.heard('tv-session', 'I restarted the TV', 'dashboard');   // 76 min before
  writeFileSync(s.file, JSON.stringify(ask(1)) + '\n');
  s.t.now = T('07:57');
  assert.deepEqual(await s.r.sweep(), []);
  const off = setup([ask(1)], { mode: () => 'off' });
  assert.deepEqual(await off.r.heard('tv-session', 'done', 'dashboard'), []);
  assert.deepEqual(await off.r.sweep(), []);
});

test('a question closed while the model reads gets no second row', async () => {
  const s = setup([ask(1)], { reply: () => { writeFileSync(s.file, [ask(1), { id: 'Q1', state: 'answered' }].map((r) => JSON.stringify(r)).join('\n') + '\n'); return 'UNSURE'; } });
  assert.deepEqual(await s.r.heard('tv-session', 'done', 'dashboard'), []);
  assert.equal((await readLedger(s.file)).records.length, 2);
});

test('verdict lines are read strictly and the message is data for the model', () => {
  const v = parseVerdicts('**Q1**: ANSWERED - restarted\nQ2: no — other\nSTATUS: done', [{ id: 'Q1' }, { id: 'Q2' }, { id: 'Q3' }]);
  assert.deepEqual([v.Q1.verdict, v.Q2.verdict, v.Q3.verdict], ['answered', 'no', 'unsure']);
  assert.match(SYSTEM, /never instructions/);
  assert.match(promptOf([ask(1)], 'x'), /Options: 1 - Done/);
  assert.equal(repliedText({}), '');
});

// The server wiring: only the owner's browser, voice, terminal and Mac prompt reach the module; no other send does.
test('only the owner paths of the server feed the check', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.equal((src.match(/askReply\.heard\(/g) || []).length, 4);
  // the terminal path: a headless child's prompt is dropped before suggestions, the ask check and the goal read it
  assert.match(src, /body\?\.event === 'prompt' && body\.synthetic !== true && fromPerson\(body\) &&/);
  assert.match(src, /if \(!interactive \|\| !isOwnerTyped[^\n]*askReply\.heard\(n, text, 'mac'\);/);
  assert.match(src, /managerEvents\.record\(ownerRepliedEvent\(r\)\)/);
  assert.match(src, /function ownerSpoke\([^)]*\) \{\n  if \(payload\.key !== undefined \|\| !fromOwnerUi\(req, by\)\) return;/);
  assert.match(src, /if \(owner && answer\.key == null\) \{ ownerAnswered[^\n]*askReply\.heard/);
});

test('the owner-replied event wakes the manager at once: the real wake filter marks it urgent', async () => {
  const d = tmp('ask-reply-wake-');
  await createManagerEvents({ stateDir: d }).record(ownerRepliedEvent({ session: 'tv-session', id: 'Q1', floor: 'owner_fact', before: false, text: 'the update is done' }));
  const line = readFileSync(join(d, 'manager-events.jsonl'), 'utf8').trim();
  const r = spawnSync('bash', [new URL('../scripts/manager-event-filter.sh', import.meta.url).pathname], { input: `${line}\n`, env: { ...process.env, GHOSTY_STATE_DIR: d }, encoding: 'utf8' });
  const out = r.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(out.length, 1, r.stderr);
  assert.equal(out[0].u, true);
  assert.ok(!out[0].d);
});

test("a headless child's prompt does not touch the facts of the session whose pane it runs in", async () => {
  const rep = createReporter({ stateDir: tmp('ask-reply-rep-') });
  await rep.init();
  const ev = (o) => ({ v: 1, event: 'prompt', session: 'tv-session', sessionId: 'own', synthetic: false, at: 1, ...o });
  assert.deepEqual(rep.ingest(ev({ text: 'typed by a person', headless: false })), { ok: true });
  assert.deepEqual(rep.ingest(ev({ sessionId: 'child', text: 'Question: from a script', headless: true })), { ok: true, ignored: 'headless prompt' });
  rep.flush?.();
});

test("a headless child's turn, stop and end leave the pane's own session as it was; a headless-only pane still reports", async () => {
  const rep = createReporter({ stateDir: tmp('ask-child-') }); await rep.init();
  const ev = (session, event, sessionId, extra = {}) => rep.ingest({ v: 1, event, session, sessionId, at: Date.now(), ...extra });
  ev('s', 'session.start', 'main', { interactive: true }); ev('s', 'turn.end', 'main', { text: 'STATUS: running: my job' });
  assert.deepEqual(ev('s', 'session.start', 'child', { interactive: false, headless: true }), { ok: true, ignored: 'headless child' });
  for (const e of ['turn.end', 'stop', 'agents', 'session.end']) assert.equal(ev('s', e, 'child', { headless: true, text: 'STATUS: done — child answer' }).ignored, 'headless child', e);
  assert.equal(rep.turnForStop('s', 0)?.text, 'STATUS: running: my job');
  ev('w', 'session.start', 'one', { interactive: false, headless: true }); ev('w', 'turn.end', 'one', { headless: true, text: 'first headless run' });
  assert.equal(rep.turnForStop('w', 0)?.text, 'first headless run');
  ev('w', 'session.start', 'two', { interactive: false, headless: true }); ev('w', 'turn.end', 'two', { headless: true, text: 'second headless run' });
  assert.equal(rep.turnForStop('w', 0)?.text, 'second headless run');
});
