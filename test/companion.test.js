// Companion mode: the three lists (companion.js) and the page's decisions (public/companion-view.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion, needCard, resultLines, cardText, lookLink, runRow, doneRecord, isDone, isRunning, taskName, orderProjects, byProject } from '../companion.js';
import { ensureBrainstormFolder } from '../brainstorm-folder.js';
import { matchChoice, cardSpeech, sendPlan, ageText, askPrefix, keyboardShown, logTail, LOG_LINES, LOG_LINE_MAX, swipeDir, swipeTarget, projectGroups, MODELS, modelOf } from '../public/companion-view.js';
import { CLAUDE_MODELS } from '../new-session.js';
import { parseCommand, understand, matchName, listSpeech } from '../public/voice-commands.js';
import { speedOf, nextSpeed, stepSpeed } from '../public/voice-speed.js';

const dir = mkdtempSync(join(tmpdir(), 'companion-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

const CLOSING = 'Summary:\n- Header is fixed.\n- Checked on a phone.\n\nSTATUS: done: header fixed';
const doneSt = (at = 1000) => ({ state: 'done', doneAt: at, stall: { id: 's1', case: 'done', status: 'done' }, lastTurn: { status: 'done' } });
const stopItem = (over = {}) => ({ id: 'stop:alpha-web:s2:0000abcd', kind: 'stop', session: 'alpha-web', question: 'Ship the new header?', questionKind: 'question', at: 5, options: [{ n: 1, label: 'Yes', recommended: true }, { n: 2, label: 'No' }], ...over });

test('resultLines: the summary, else the status headline, else the first line', () => {
  assert.deepEqual(resultLines(CLOSING), ['Header is fixed.', 'Checked on a phone.']);
  assert.match(resultLines('All good.\n\nSTATUS: done: header fixed')[0], /header fixed/);
  assert.deepEqual(resultLines('Just a sentence.'), ['Just a sentence.']);
  assert.deepEqual(resultLines(''), []);
});

test('needCard: one sentence, the context, the choices; a live menu takes no free text', () => {
  const c = needCard(stopItem(), { state: 'waiting' }, '');
  assert.equal(c.name, 'alpha web'); assert.equal(c.say, 'Ship the new header?'); assert.equal(c.hint, '', 'the highlighted choice needs no Advice label');
  assert.equal(needCard(stopItem(), { state: 'waiting' }, 'Summary:\n- Checked on a phone.').hint, 'Checked on a phone.');
  assert.equal(c.options.length, 2); assert.equal(c.menu, true, 'a prompt on screen takes no free text'); assert.equal(c.link, null);
  assert.equal(needCard(stopItem(), { state: 'done' }, '').menu, undefined);
  assert.equal(needCard({ id: 'ask:A-1', kind: 'ask', session: 'boss', question: 'Which?' }, { state: 'waiting' }, '').menu, true);
  assert.doesNotMatch(needCard(stopItem({ question: 'Ship it? STATUS: needs-owner: ship' }), null, '').say, /STATUS/);
});

test('lookLink: a published page gets an Open button', () => {
  assert.equal(lookLink('The mockup is ready: /p/pricing/'), '/p/pricing/');
  assert.equal(lookLink('See /p/pricing/ for the numbers'), '/p/pricing/', 'a /p/ address is a page');
  assert.equal(lookLink('Ship it?'), null);
  assert.equal(lookLink('edit src/p/thing.js'), null);
});

test('rows are grouped per project, in the order of each first row; no project comes last', async () => {
  const sorted = byProject([{ id: 1 }, { id: 2, project: 'b' }, { id: 3, project: 'a' }, { id: 4, project: 'b' }]);
  assert.deepEqual(sorted.map((r) => r.id), [2, 4, 3, 1]);
  assert.deepEqual(projectGroups(sorted).map((g) => [g.project, g.rows.length]), [['b', 2], ['a', 1], ['Other', 1]]);
  const status = { x: { state: 'working', repo: 'kozy' }, y: { state: 'working', project: 'mycodebox' }, z: { state: 'working', repo: 'kozy' }, d: { ...doneSt(), repo: 'kozy' } };
  const w = world({ status, now: () => 2000 });
  const v = await w.c.view();
  assert.deepEqual(v.run.map((r) => [r.session, r.project]), [['x', 'kozy'], ['z', 'kozy'], ['y', 'mycodebox']]);
  delete status.d;
  assert.deepEqual((await w.c.view()).done.map((r) => [r.project, r.closed]), [['kozy', true]], 'a closed session keeps its project');
});

test('running and done rows', () => {
  assert.equal(isRunning({ state: 'working' }), true);
  assert.equal(isRunning({ state: 'done', stall: { case: 'background_wait' } }), true);
  assert.equal(isDone(doneSt()), true);
  assert.equal(isDone({ state: 'working', doneAt: 1 }), false);
  assert.equal(runRow('beta', { state: 'working', workingSinceMs: 0 + 1 }, 'Rewrite the page', 14 * 60000 + 1).more, '14 min in.');
  const r = doneRecord('beta', { ...doneSt(), lastTurn: { status: 'failed' } }, CLOSING);
  assert.equal(r.id, 'done:beta:1000'); assert.equal(r.say, 'Failed: Header is fixed.'); assert.equal(r.failed, true);
});

function world({ status, items = [], reply = CLOSING, file = join(dir, `${Math.random()}.json`), now } = {}) {
  const started = [];
  const c = createCompanion({
    file, now: now || (() => 10_000), status: async () => status, queue: async () => items, managerSessions: () => ['boss'],
    goalOf: () => '', replyText: async () => reply, projects: async () => ({ projects: ['demo'], favProjects: 0, topProjects: 1 }),
    startTask: async (project, text, { model }) => { started.push([project, text, model]); return 'new-one'; },
  });
  const post = (path, body, owner = true) => c.route({ method: 'POST', path, readBody: async () => body, owner });
  return { c, post, started, file };
}

test('lists: need, running and done; the manager is left out; Clear and Later stick across a restart', async () => {
  const status = { 'alpha-web': { state: 'waiting' }, beta: { state: 'working' }, gamma: doneSt(), boss: doneSt() };
  const w = world({ status, items: [stopItem()] });
  let v = await w.c.view();
  assert.deepEqual([v.need.length, v.run.map((r) => r.session), v.done.map((r) => r.session)], [1, ['beta'], ['gamma']]);
  assert.equal(v.done[0].more, 'Checked on a phone.');
  await w.post('/api/companion/clear', { id: v.done[0].id });
  await w.post('/api/companion/later', { id: v.need[0].id });
  v = await world({ status, items: [stopItem()], file: w.file }).c.view();
  assert.deepEqual([v.need.length, v.later.length, v.done.length], [0, 1, 0]);
  await w.post('/api/companion/unlater', { id: v.later[0].id });
  assert.equal((await world({ status, items: [stopItem()], file: w.file }).c.view()).need.length, 1);
});

test('a finished result stays in Done after its session is closed, and hides while it works again', async () => {
  const status = { gamma: doneSt() };
  const w = world({ status });
  assert.equal((await w.c.view()).done.length, 1);
  status.gamma = { state: 'working', doneAt: 1000 };
  assert.equal((await w.c.view()).done.length, 0);
  delete status.gamma;
  const v = await w.c.view();
  assert.equal(v.done[0].closed, true);
});

test('cardText: what the title cut and the rest of the reply, without the STATUS line', () => {
  assert.equal(cardText(CLOSING, 'Header is fixed.'), 'Checked on a phone.');
  assert.equal(cardText('One idea.\n\nOne doubt.\n\nSTATUS: needs-owner: which first?', 'which first?'), 'One idea.\nOne doubt.');
  assert.equal(cardText('', 'Long…', 'Long question in full?'), 'Long question in full?');
  assert.ok(cardText('x '.repeat(3000), '').length <= 2001);
});

test('brainstorm folder: a local git repository with its rules, never pushed, never overwritten', async () => {
  const at = join(dir, 'brainstorm'), env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
  const git = async (args, cwd) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
  await ensureBrainstormFolder(at, git);
  assert.equal((await git(['log', '--format=%s'], at)).trim(), 'Set up the brainstorm folder');
  assert.equal((await git(['remote'], at)).trim(), '');
  writeFileSync(join(at, 'INDEX.md'), 'mine');
  await ensureBrainstormFolder(at, git);
  assert.equal(readFileSync(join(at, 'INDEX.md'), 'utf8'), 'mine');
  assert.equal((await git(['rev-list', '--count', 'HEAD'], at)).trim(), '1');
  const bare = join(dir, 'bare.git'); await git(['init', '-q', '--bare', bare], dir);
  await assert.rejects(git(['push', bare, 'main'], at), /local only/);
});

test('writes need the dashboard; an old result does not come back', async () => {
  const w = world({ status: { gamma: doneSt(1000) }, now: () => 1000 + 25 * 3600 * 1000 });
  for (const p of ['clear', 'later', 'task']) assert.equal((await w.post(`/api/companion/${p}`, { id: 'x', turns: [] }, false)).status, 403, p);
  assert.equal((await w.c.view()).done.length, 0);
});

test('new task: from the dashboard, with a project and a text', async () => {
  const w = world({ status: {} });
  assert.equal((await w.post('/api/companion/task', { project: 'demo', text: 'fix it' }, false)).status, 403, 'not from a dashboard');
  assert.equal((await w.post('/api/companion/task', { project: 'demo' })).status, 400);
  assert.equal((await w.post('/api/companion/task', { project: 'demo', text: 'fix it' })).body.name, 'new-one');
  assert.equal((await w.post('/api/companion/task', { project: 'demo', text: 'plan it', model: 'opus' })).status, 200);
  assert.equal((await w.post('/api/companion/task', { project: 'demo', text: 'x', model: 'gpt' })).status, 400);
  assert.deepEqual(w.started, [['demo', 'fix it', 'sonnet'], ['demo', 'plan it', 'opus']], 'Sonnet unless Settings name another');
  assert.deepEqual(MODELS.map(([id]) => id).sort(), [...CLAUDE_MODELS].sort());
  assert.equal(modelOf(null), 'sonnet'); assert.equal(modelOf('opus'), 'opus'); assert.equal(modelOf('gone'), 'sonnet');
  assert.equal(taskName('Please fix the header on the page', new Set(['fix-header-page'])), 'fix-header-page-2');
});

test('page: only an exact phrase is a command, anything else is an answer', () => {
  assert.equal(parseCommand('Skip.').do, 'next'); assert.equal(parseCommand('yes send it').do, 'yes'); assert.equal(parseCommand('Stop').do, 'stop');
  assert.equal(parseCommand('stop the deploy and check the logs'), null);
  const o = [{ n: 1, label: 'Yes, install it' }, { n: 2, label: 'No' }];
  assert.equal(matchChoice(o, 'yes').n, 1); assert.equal(matchChoice(o, 'No thanks').n, 2); assert.equal(matchChoice(o, 'option two').n, 2);
  assert.equal(matchChoice(o, 'maybe tomorrow'), null);
});

test('page: a card that reads itself starts with the project, a tapped one is content only', () => {
  const card = { name: 'alpha web', say: 'Ship the header?', hint: 'Checked on a phone.' };
  assert.equal(cardSpeech(card, { auto: true }), 'alpha web. Ship the header? Checked on a phone.');
  assert.equal(cardSpeech(card), 'Ship the header? Checked on a phone.');
});

test('page: free text never goes into a live menu, a draft or a closed session', () => {
  assert.ok(sendPlan({ menu: true }, 'need').refuse);
  assert.ok(sendPlan({}, 'need', 'waiting').refuse);
  assert.ok(sendPlan({ draft: true }, 'need').refuse);
  assert.ok(sendPlan({ closed: true }, 'done').refuse);
  assert.ok(sendPlan({}, 'run', 'waiting').refuse);
  assert.deepEqual(sendPlan({}, 'need', 'done').body, { when: 'idle' });
  assert.deepEqual(sendPlan({}, 'done').body, { when: 'idle' });
  assert.equal(askPrefix({ id: 'ask:A-3' }), 'About A-3: ');
  assert.equal(ageText(0 + 60000, 13 * 60000), '12 min');
});

test('card log: the last lines only, More when the session holds more', () => {
  assert.deepEqual(logTail('> hi\n\n```\ndone\n```\n'), { lines: ['> hi', 'done'], more: false });
  const long = Array.from({ length: LOG_LINES + 3 }, (_, i) => `l${i}`).join('\n');
  assert.equal(logTail(long).lines.length, LOG_LINES);
  assert.equal(logTail(long).lines.at(-1), `l${LOG_LINES + 2}`);
  assert.equal(logTail(long).more, true);
  assert.equal(logTail('a', true).more, true, 'the server sent only the end');
  assert.equal(logTail('x'.repeat(LOG_LINE_MAX + 1)).more, true, 'a clipped line');
  assert.deepEqual(logTail(''), { lines: [], more: false });
});

test('soft keyboard: the Speak / keyboard row hides while it is up', () => {
  assert.equal(keyboardShown({ focused: true, base: 800, height: 480 }), true);
  assert.equal(keyboardShown({ focused: true, base: 800, height: 740 }), false, 'URL bar hiding is not a keyboard');
  assert.equal(keyboardShown({ focused: false, base: 800, height: 480 }), false, 'no focus, no keyboard');
  assert.equal(keyboardShown({ focused: true, base: 0, height: 480 }), false, 'no baseline yet');
  const rd = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.match(rd('public/companion.css'), /\.cm\.kb \.cm-foot\{display:none\}/);
  assert.match(rd('public/companion-view.js'), /root\.classList\.toggle\('kb', shown\)/);
});

test('wiring: the More menu, ?companion=1, the service worker and the server routes', () => {
  const rd = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.match(rd('public/index.html'), /id="companionBtn"/);
  assert.match(rd('public/app.js'), /get\('companion'\)\) openCompanionMode\(\)/);
  for (const f of ['companion-view.js', 'companion.css', 'speech-io.js', 'voice-speed.js', 'voice-commands.js', 'speed-button.js']) assert.ok(rd('public/sw.js').includes(`'/${f}'`), f);
  assert.match(rd('server.js'), /companion\.route\(/);
  assert.doesNotMatch(rd('public/companion-view.js'), /\p{Extended_Pictographic}|<svg|Walk mode/u);
});

test('swipe left/right: the next/previous card, wrapping around; a vertical scroll is no swipe', () => {
  assert.equal(swipeDir(-80, 10), 1); assert.equal(swipeDir(80, -10), -1);
  assert.equal(swipeDir(20, 0), 0); assert.equal(swipeDir(80, 100), 0);
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.equal(swipeTarget(list, 'b', 1), 'c'); assert.equal(swipeTarget(list, 'c', 1), 'a');
  assert.equal(swipeTarget(list, 'a', -1), 'c'); assert.equal(swipeTarget(list, 'b', -1), 'a');
  assert.equal(swipeTarget(list.slice(0, 1), 'a', 1), null, 'one card: nothing to swipe to');
  assert.equal(swipeTarget(list, 'gone', 1), null);
  const rd = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.match(rd('public/companion.css'), /\.cm-main,\.cm-main \*\{touch-action:pan-y/);
  assert.match(rd('public/companion-view.js'), /addEventListener\('pointerup'/);
});

test('new task projects: favorites, then the last 5 used, 10 at most', () => {
  const roots = new Map('abcdefghijklmnop'.split('').map((n) => [n, `/h/${n}`]));
  roots.set('a-web', '/h/a-web');
  const sessions = ['b', 'c', 'd', 'e', 'f', 'g', 'h'].map((n, i) => ({ cwd: `/h/${n}`, start: i }));
  sessions.push({ cwd: '/h/a-web-fix/src', start: 99 }, { cwd: '/elsewhere', start: 100 });
  const r = orderProjects({ roots, favDirs: ['/h/p', '/h/h', '/gone'], sessions });
  assert.deepEqual(r.projects.slice(0, 7), ['p', 'h', 'a-web', 'g', 'f', 'e', 'd']);
  assert.equal(r.favProjects, 2); assert.equal(r.topProjects, 7); assert.equal(r.projects.length, 17);
  assert.equal(orderProjects({ roots, favDirs: [...roots.values()].slice(0, 12) }).topProjects, 10);
  assert.equal(orderProjects({ roots }).topProjects, 10);
});

test('voice speed: 1, 1.2, 1.5, 2 and back to 1; anything else is 1', () => {
  assert.deepEqual([1, 1.2, 1.5, 2].map(nextSpeed), [1.2, 1.5, 2, 1]);
  assert.equal(speedOf(undefined), 1); assert.equal(speedOf(9), 1);
  assert.equal(speedOf(1.25), 1.25, 'a spoken speed'); assert.equal(nextSpeed(1.25), 1.5);
  assert.equal(stepSpeed(1.25, -1), 1.2); assert.equal(stepSpeed(1, -1), 1); assert.equal(stepSpeed(2, 1), 2);
});

test('voice commands: lists, items, speed, new task', () => {
  const is = (heard, want, opts) => assert.deepEqual(parseCommand(heard, opts), want, heard);
  is('Read needs you.', { do: 'read', list: 'need' }); is('Running', { do: 'read', list: 'run' });
  is('List running', { do: 'list', list: 'run' }); is('List me needs you', { do: 'list', list: 'need' }); is('List done.', { do: 'list', list: 'done' }); is('list', { do: 'list' });
  is('Last done', { do: 'item', list: 'done', n: 1 }); is('read the second running', { do: 'item', list: 'run', n: 2 }); is('read done 3', { do: 'item', list: 'done', n: 3 });
  for (const h of ['Read 1', 'select the first item', 'First item.', 'open number one', 'item 1']) is(h, { do: 'item', n: 1 });
  is('two', null); is('two', { do: 'item', n: 2 }, { bare: true });
  for (const h of ['Replay', 'Re-read.', 'reread it', 'read again', 'Read']) is(h, { do: 'again' });
  is('Next', { do: 'next' }); is('Previous one', { do: 'previous' });
  is('Speed up', { do: 'faster' }); is('speed down', { do: 'slower' }); is('Speed 1', { do: 'speed', value: 1 });
  for (const h of ['Speed 1.25', 'speed 1,25', 'Speed one point two five.', 'speed one point twenty five']) is(h, { do: 'speed', value: 1.25 });
  is('Reed needs you.', { do: 'read', list: 'need' }); is('We read.', { do: 'again' }); is('Flair!', { do: 'clear' }); is('Reblast done...', { do: 'item', list: 'done', n: 1 }); is('Speed won.', { do: 'speed', value: 1 }); is('select to', { do: 'item', n: 2 });
  is('we read the logs', null); is('speed of the build is bad', null);
  is('Create new for project demo with prompt Fix the Header, then test.', { do: 'create', project: 'demo', text: 'Fix the Header, then test', sure: true });
  is('New task for demo.', { do: 'create', project: 'demo', text: '', sure: false }); is('new task', { do: 'create', project: '', text: '', sure: true });
  for (const h of ['create new tests for the header', 'fix the header and read the logs', 'done with that, move on', 'list the files you changed']) is(h, null);
});

test('voice commands: names of sessions and projects', () => {
  const data = { need: [{ id: 'n', name: 'alpha web' }], run: [{ id: 'r', name: 'deploy fix' }], done: [], projects: ['virtualpytest', 'demo', 'demo-web'] };
  assert.equal(understand('select session deploy', data).row.id, 'r'); assert.equal(understand('read deploy', data).list, 'run');
  assert.equal(understand('open session alfa web', data).row.id, 'n', 'one letter misheard');
  assert.equal(understand('read the logs', data), null, 'no such session: words for the card');
  assert.equal(understand('session nowhere', data).row, undefined);
  assert.equal(understand('create new for project virtual pie test with prompt hello', data).project, 'virtualpytest');
  assert.equal(understand('create new for project zebra with prompt hello', data).project, null);
  assert.equal(understand('new task for the header cleanup', data), null);
  assert.equal(matchName(data.projects, 'demo web'), 2); assert.equal(matchName(data.projects, 'demo'), 1); assert.equal(matchName([], 'x'), -1);
});

test('list speech: numbered names; a reading adds the line and stops at five', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ name: `s${i + 1}`, say: 'Ok' }));
  assert.equal(listSpeech(rows.slice(0, 2)), '1, s1. 2, s2.');
  assert.match(listSpeech(rows, true), /^1, s1\. Ok\. .*5, s5\. Ok\. 2 more\.$/); assert.equal(listSpeech([]), 'Nothing.');
});
