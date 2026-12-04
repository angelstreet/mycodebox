// Sessions the manager started never ask the owner (manager-owned.js, owner 2026-11-26): who counts, what they are told, what the dashboard and the app
// show, who may answer their suggestions, how an owner-only item reaches the owner, and the one "ready to close" claim. Owner-started: as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { isManagerStarted, childrenOf, createManagerOwned, forManagerSession, ownerAskRoute, MANAGER_RULE, starterCloses, routeOf, starterRule, forStarterSession, starterAskText } from '../manager-owned.js';
import { classifyStall, HANDOVER_STATUSES, statusLine } from '../stall.js';
import { toOwnerCase } from '../manager.js';
import { createSessionHistory, validateRecord, fold } from '../session-history.js';
import { reflectionQuestion, openSuggestionsMessage, missingReplyMessage, isReflectionAsk } from '../reflection.js';
import { createSuggestions } from '../suggestions.js';
import { leftoversMessage } from '../done-check.js';
import { displayState } from '../public/state.js';
import { isOwnersTurn, buildQueue, unattachedAsks } from '../public/ask-model.js';
import { stopItem } from '../voice.js';
import { fileAsk, readOpenAsks, resolveMovedOn } from '../owner-asks.js';
import { askSummary } from '../public/manager-ask.js';
import { createMockups, OBJECT_TEXT, MANAGER_OBJECT_TEXT } from '../mockups.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const facts = ({ meta = {}, inst = {}, children = new Map() } = {}) => ({ startedBy: (n) => meta[n] || null, instanceOf: (n) => inst[n] || null, children });

test('who is the manager\'s: started by the manager, the sessions those start, and manager-children.jsonl when no starter was recorded', () => {
  const f = facts({ meta: { w: 'manager', grandchild: 'w', mm: 'mm-manager', agent: 'manager-agent', mine: 'owner', mineChild: 'mine' },
    inst: { h: { started_by: 'manager', start: 5 }, p: { started_by: 'cbsession', parent: 'h', start: 6 }, dash: { started_by: 'dashboard', start: 1e12 }, reused: { started_by: 'unknown', start: Date.parse('2026-11-26T00:00:00Z') } },
    children: childrenOf('{"session":"listed","by":"manager"}\n{"name":"dash","started":"2026-11-01T00:00Z"}\n{"name":"reused","started":"2026-10-01T00:00Z"}\nnot json\n{"id":"byid","at":"2026-11-11T20:51:08Z"}') });
  for (const n of ['w', 'grandchild', 'mm', 'agent', 'h', 'p', 'listed', 'byid']) assert.equal(isManagerStarted(n, f), true, n);
  // owner-started (dashboard, terminal, their own children), the manager itself, and a reused name with an old children line: not the manager's
  for (const n of ['mine', 'mineChild', 'dash', 'reused', 'nobody', 'manager', 'mm-manager', '']) assert.equal(isManagerStarted(n, f), false, n);
  assert.equal(isManagerStarted('a', facts({ meta: { a: 'b', b: 'a' } })), false, 'a loop ends');
});

test('history keeps a starter that is a session name as parent, and the CLI cbsession calls answers from the state dir', async () => {
  assert.equal(validateRecord({ kind: 'session.started', name: 'c', started_by: 'cbsession', parent: 'w', ts: 1 }).parent, 'w');
  assert.equal(fold([{ kind: 'session.started', name: 'c', started_by: 'unknown', ts: 1 }, { kind: 'session.started', name: 'c', started_by: 'cbsession', parent: 'w', ts: 2 }])[0].parent, 'w');
  const dir = tmp('mowned-');
  const h = createSessionHistory({ file: join(dir, 'session-history.jsonl') });
  await h.append({ kind: 'session.started', name: 'w', started_by: 'manager' });
  await h.append({ kind: 'session.started', name: 'c', started_by: 'cbsession', parent: 'w' });
  const owned = createManagerOwned({ stateDir: dir });
  assert.equal(owned('c'), true);
  const cli = (starter) => spawnSync(process.execPath, [join(ROOT, 'manager-owned.js'), starter], { env: { ...process.env, GHOSTY_STATE_DIR: dir }, encoding: 'utf8' });
  for (const s of ['manager', 'manager-agent']) { const r = cli(s); assert.equal(r.status, 0, s); assert.equal(r.stdout.trim(), MANAGER_RULE); }
  // another agent session spawns it: it answers to that spawner, even under the manager (owner 2026-11-30)
  for (const s of ['w', 'c']) { const r = cli(s); assert.equal(r.status, 0, s); assert.equal(r.stdout.trim(), starterRule(s)); assert.match(r.stdout, /STATUS: needs-starter/); }
  for (const s of ['cbsession', 'dashboard', 'owner-shell']) { const r = cli(s); assert.equal(r.status, 1, s); assert.equal(r.stdout, ''); }
});

test('harness texts: a manager-started session is told needs-manager, never to write needs-owner; owner-started texts are unchanged', () => {
  assert.match(MANAGER_RULE, /never end `STATUS: needs-owner`/);
  for (const msg of [reflectionQuestion, missingReplyMessage]) {
    assert.match(msg({ manager: true }), /STATUS: needs-manager: improvement suggestions above/);
    assert.doesNotMatch(msg({ manager: true }), /STATUS: needs-owner|OWNER answers/);
    assert.match(msg(), /STATUS: needs-owner: improvement suggestions above/);
  }
  assert.match(reflectionQuestion({ manager: true }), /MANAGER answers yes or no/);
  const open = openSuggestionsMessage([{ n: 1, text: 'x' }], { manager: true });
  assert.match(open, /no yes or no from the manager/); assert.doesNotMatch(open, /needs-owner|Only the owner/);
  assert.match(openSuggestionsMessage([{ n: 1, text: 'x' }]), /Opus triages first.*only the owner answers/);
  assert.equal(isReflectionAsk('STATUS: needs-manager: improvement suggestions above, nothing built — should I do 1?'), true);
  // done-check and the rest go through one choke point
  const done = forManagerSession(leftoversMessage(['a']));
  assert.doesNotMatch(done, /STATUS: needs-owner/);
  assert.match(done, /STATUS: needs-manager.*read every "needs-owner" above as needs-manager/s);
  assert.equal(forManagerSession(done), done, 'applied once');
  assert.equal(forManagerSession('Continue.'), 'Continue.');
});

test('dashboard, app and voice: never the owner\'s turn for a manager-started session; the same row of an owner-started one still is', () => {
  const rows = {
    'needs-owner line': { state: 'done', stall: { id: 's1', case: 'owner_decision', status: 'needs-owner', question: 'May I publish it?', escalated: true }, triage: { state: 'done' } },
    'open suggestions': { state: 'done', suggestions: { state: 'open', open: 1, items: [{ n: 1, text: 'x' }] }, stall: { id: 's2', case: 'done', status: 'needs-manager', question: 'should I do 1?' } },
    'live prompt': { state: 'waiting', stall: { id: 's3', case: 'permission', question: 'Proceed?', escalated: true } },
  };
  for (const [what, row] of Object.entries(rows)) {
    const mine = { ...row, managerStarted: true };
    assert.equal(isOwnersTurn(row), what !== 'open suggestions', `owner-started: ${what}`);   // open suggestions are a quiet chip (2026-11-27)
    assert.equal(isOwnersTurn(mine), false, what);
    assert.equal(displayState(mine), 'manager', what);
    assert.deepEqual(buildQueue({ s: mine }, {}, [{ name: 's' }]), [], what);
    assert.equal(stopItem('s', mine), null, what);
  }
  assert.equal(displayState(rows['open suggestions']), 'waiting');
  assert.equal(displayState({ state: 'working', managerStarted: true }), 'working');
});

test('suggestions: the manager\'s answer is recorded as the manager\'s; ready to close is claimed once, after an accepted done with nothing open', () => {
  const dir = tmp('mowned-s-'), seen = [];
  const s = createSuggestions({ stateDir: dir, onResolved: (n, how, info) => seen.push([n, how, info.done]) });
  s.observe('w', 'Suggestions:\n1. add a retry\n\nSTATUS: done — x');
  assert.equal(s.claimReadyToClose('w'), false, 'open');
  s.asked('w', 'STATUS: done — x');
  assert.equal(s.claimReadyToClose('w'), false, 'still open');
  assert.equal(s.ownerMessage('w', 'no all', { via: 'send', by: 'manager' }).open, 0);
  assert.equal(s.get('w').items[0].by, 'manager');
  assert.match(readFileSync(join(dir, 'suggestions.jsonl'), 'utf8'), /"by":"manager"/);
  assert.deepEqual(seen, [['w', 'answered', true]]);
  assert.equal(s.claimReadyToClose('w'), true);
  assert.equal(s.claimReadyToClose('w'), false, 'once');
  assert.equal(createSuggestions({ stateDir: dir }).claimReadyToClose('w'), false, 'once across a restart');
  // `no suggestions` after the question: ready; a list nobody asked about (no accepted done): not ready
  s.asked('q', 'STATUS: done — y');
  s.observe('q', 'no suggestions\n\nSTATUS: done — y, again', { at: Date.now() + 1000 });
  assert.equal(s.claimReadyToClose('q'), true);
  s.observe('r', 'Suggestions:\n1. z\n\nSTATUS: needs-manager: improvement suggestions above, nothing built — should I do 1?');
  s.ownerMessage('r', 'no all', { by: 'manager' });
  assert.equal(s.claimReadyToClose('r'), false, 'its done was never accepted');
  assert.equal(createSuggestions({ stateDir: tmp('mowned-o-') }).answer('none', {}).answered.length, 0);
});

const ASK = { question: 'Publish the package to the public registry now?', what: 'The session built the package. Option 1 publishes it. Option 2 leaves it unpublished.',
  options: ['1 publish it now', '2 leave it unpublished'], ifNothing: 'Nothing changes until you answer.', recommend: '1', floor: 'history_rewrite', why: 'A publish cannot be taken back: the package would be public.' };

test('an owner-only item: the manager files it naming the source session, it stays open when that session moves on, and the session itself is refused', async () => {
  const owned = (n) => n === 'w';
  assert.deepEqual(ownerAskRoute(owned, { session: 'manager', source: 'w' }), { session: 'manager:w', source: 'w' });
  assert.deepEqual(ownerAskRoute(owned, { session: 'w' }), { session: 'manager:w', source: 'w' });
  assert.deepEqual(ownerAskRoute(owned, { session: 'mine', caller: 'mine' }), { session: 'mine', source: '' });
  assert.match(ownerAskRoute(owned, { session: 'x', caller: 'w' }).refuse, /needs-manager/);
  const dir = tmp('mowned-a-'), ledger = join(dir, 'manager-owner-asks.jsonl');
  const filed = await fileAsk(ledger, { ...ASK, ...ownerAskRoute(owned, { source: 'w' }), recommendation: '1' });
  assert.equal(filed.ok, true, filed.why);
  const [a] = await readOpenAsks(ledger);
  assert.deepEqual([a.session, a.source], ['manager:w', 'w']);
  assert.equal(askSummary(a).from, 'w');
  assert.deepEqual(await resolveMovedOn(ledger, 'w', { status: 'done', now: new Date(Date.now() + 60_000) }), []);
  assert.equal(unattachedAsks([a], { w: { state: 'done', managerStarted: true } }, [{ name: 'w' }]).length, 1);
  // the real CLI, from a state dir where the manager started `w`
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify({ w: { startedBy: 'manager' } }));
  const args = ['--session', 'w', '--question', 'Delete the old backup table?', '--what', 'An old backup table of the session.', '--options', '1 delete it now|2 keep it as backup', '--if-nothing', 'Nothing changes until you answer.', '--recommend', '1', '--floor', 'deleting_data', '--why', 'The table rows would be deleted for good.'];
  const run = (env) => spawnSync(process.execPath, [join(ROOT, 'scripts', 'owner-ask.js'), 'ask', ...args], { env: { PATH: process.env.PATH, GHOSTY_STATE_DIR: dir, ...env }, encoding: 'utf8' });
  const own = run({ CBSESSION_PARENT: 'w' });
  assert.equal(own.status, 2); assert.match(own.stderr, /never ask the owner/);
  const mgr = run({});
  assert.equal(mgr.status, 0, mgr.stderr);
  assert.ok((await readOpenAsks(ledger)).some((x) => x.id === mgr.stdout.trim() && x.source === 'w' && x.session === 'manager:w'));
  assert.ok(existsSync(ledger));
});

test('a mockup of a manager-started session goes to the manager, who can object; an owner-started one is posted to the owner as before', async () => {
  const feed = [], told = [], typed = [];
  const m = createMockups({ file: join(tmp('mowned-m-'), 'mockups.jsonl'), push: { record: (x) => { feed.push(x); return { id: 7 }; } }, tokenOk: () => true, lintMode: () => 'off',
    managerStarted: (s) => s === 'w', toManager: async (r, win) => told.push([r.session, r.id, win]), send: async (s, text, by) => typed.push([s, text, by]) });
  const post = (session) => m.post({ remoteAddress: '127.0.0.1', body: { session, title: 'New layout', url: '/files/x.html' } });
  const mine = await post('w');
  assert.deepEqual([mine.status, mine.body.to, mine.body.feedId, feed.length], [200, 'manager', null, 0]);
  assert.deepEqual(told, [['w', mine.body.id, 10]]);
  assert.equal((await m.object(mine.body.id, { by: 'manager-agent' })).body.text, MANAGER_OBJECT_TEXT);
  const own = await post('owners');
  assert.deepEqual([own.body.feedId, own.body.to, feed.length, told.length], [7, undefined, 1, 1]);
  assert.equal((await m.object(own.body.id)).body.text, OBJECT_TEXT);
  assert.deepEqual(typed.map((t) => t[1]), [MANAGER_OBJECT_TEXT, OBJECT_TEXT]);
});

test('the requester closes (owner 2026-11-29): the manager closes what it started on its own, never what the owner asked for', () => {
  assert.equal(starterCloses({ owned: true }), true);
  assert.equal(starterCloses({ owned: true, requestedBy: null }), true);
  assert.equal(starterCloses({ owned: true, requestedBy: 'owner' }), false);
  assert.equal(starterCloses({ owned: false }), false);
});

// Owner 2026-11-30: "it should not go to me nor the manager but the agent that spawned the session"; "3 states: needs-owner (me), needs-manager, or
// needs the parent of the session". The IMMEDIATE live spawner answers; a gone spawner hands over to the next live one up; then the manager or the owner.
test('who a session answers to: its live immediate spawner, else the next live one up, else the manager for its spawns, else the owner', () => {
  const meta = { a: 'manager', b: 'a', c: 'b', mine: 'owner', kid: 'mine', grandkid: 'kid', loop1: 'loop2', loop2: 'loop1' };
  const at = (live) => ({ ...facts({ meta }), live: (n) => live.includes(n) });
  // b was spawned by a (which the manager spawned): a answers b, not the manager
  assert.deepEqual(routeOf('b', at(['a', 'b', 'c'])), { to: 'starter', starter: 'a' });
  assert.deepEqual(routeOf('c', at(['a', 'b', 'c'])), { to: 'starter', starter: 'b' });
  assert.equal(isManagerStarted('b', at(['a'])), false, 'not the manager while its spawner runs');
  // the manager answers what it spawned itself
  assert.deepEqual(routeOf('a', at(['a', 'b'])), { to: 'manager' });
  // spawner gone: the next live one up; all gone: the manager (its chain) or the owner (an owner chain) -- today's route
  assert.deepEqual(routeOf('c', at(['a'])), { to: 'starter', starter: 'a' });
  assert.deepEqual(routeOf('c', at([])), { to: 'manager' });
  assert.equal(isManagerStarted('c', at([])), true);
  assert.deepEqual(routeOf('grandkid', at(['kid'])), { to: 'starter', starter: 'kid' });
  assert.deepEqual(routeOf('grandkid', at(['mine'])), { to: 'starter', starter: 'mine' }, 'an owner-started agent session answers its own spawns too');
  assert.deepEqual(routeOf('grandkid', at([])), { to: 'owner' });
  assert.deepEqual(routeOf('mine', at(['mine'])), { to: 'owner' });
  assert.deepEqual(routeOf('loop1', at([])), { to: 'owner' }, 'a loop ends');
  // the server object: starterOf reads the live predicate
  const dir = tmp('mowned-route-');
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify({ b: { startedBy: 'a' }, a: { startedBy: 'manager' } }));
  let up = ['a'];
  const owned = createManagerOwned({ stateDir: dir, live: (n) => up.includes(n) });
  assert.equal(owned.starterOf('b'), 'a'); assert.equal(owned('b'), false);
  up = [];
  assert.equal(owned.starterOf('b'), null); assert.equal(owned('b'), true, 'spawner gone: back to the manager');
  assert.equal(owned.starterOf('manager'), null);
});

test('needs-starter is a STATUS word: its own case, not an owner turn while a spawner answers, the owner fallback without one', () => {
  assert.ok(HANDOVER_STATUSES.has('needs-starter'));
  assert.equal(statusLine(['STATUS: needs-starter: keep layout A or B?']).kind, 'needs-starter');
  const st = classifyStall({ state: 'done', plain: ['● Turn over.', '', '  STATUS: needs-starter: keep layout A or B?', '', '✻ Crunched for 3s'] });
  assert.equal(st.case, 'needs_starter'); assert.equal(st.status, 'needs-starter'); assert.equal(st.starterAsk, 'keep layout A or B?');
  assert.equal(toOwnerCase(st), true, 'with no live spawner it falls back like needs-owner');
  const row = { state: 'done', stall: { id: 'x', case: 'needs_starter', status: 'needs-starter', question: 'keep layout A or B?', starterAsk: 'keep layout A or B?' }, triage: { state: 'done' } };
  assert.equal(isOwnersTurn(row), true, 'fallback: the owner');
  assert.equal(isOwnersTurn({ ...row, starter: 'lead' }), false);
  assert.equal(displayState({ ...row, starter: 'lead' }), 'starter');
  for (const status of ['needs-owner', 'needs-manager']) assert.equal(displayState({ ...row, stall: { ...row.stall, case: status === 'needs-owner' ? 'owner_decision' : 'needs_manager', status }, starter: 'lead' }), 'starter', status);
  assert.equal(displayState({ ...row, starter: 'lead', state: 'working' }), 'working');
  // what the spawned session is told, and what its spawner reads
  assert.match(starterRule('lead'), /lead started your session.*STATUS: needs-starter/);
  const t = forStarterSession('Answer, then end `STATUS: needs-owner: improvement suggestions above`.', 'lead');
  assert.match(t, /STATUS: needs-starter: improvement suggestions above/); assert.doesNotMatch(t, /STATUS: needs-owner/);
  assert.equal(forStarterSession(t, 'lead'), t, 'once');
  const ask = starterAskText('kid', 'lead', 'keep layout A or B?');
  assert.match(ask, /kid \(you started it\) needs you: keep layout A or B\?.*POST \/api\/send\/kid .*"by":"lead"/);
  assert.ok(ask.length <= 800);
});

test('a starter never answers a person-only confirm or a hard-floor item for the session it started: both texts say so', () => {
  const floor = /never answers? a person-only confirm \(user_ok\) or a hard-floor item \(money, customers, publishing, credentials, data deletion, a physical action\)/i;
  assert.match(starterRule('lead'), floor); assert.match(starterRule('lead'), /raises it to the owner from its own session/);
  assert.match(starterRule('lead'), /does not answer within 30 min/);
  for (const ask of [starterAskText('kid', 'lead', 'which card shall I pay with?'), starterAskText('kid', 'lead', '1. a | 2. b', { suggestions: 2 }), starterAskText('kid', 'lead', 'x'.repeat(2000))]) {
    assert.match(ask, floor); assert.match(ask, /scripts\/manager-ask\.js --source kid/); assert.match(ask, /your own needs-owner line/);
    assert.match(ask, /within 30 min it goes on without you/); assert.ok(ask.length <= 800, String(ask.length));
  }
  assert.match(starterAskText('kid', 'lead', 'which card shall I pay with?'), /needs you: which card shall I pay with\?/, 'the question itself is kept');
});
