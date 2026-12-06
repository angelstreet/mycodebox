// A delivery interrupted between its paste and its Enter (a restart, 2026-11-30) or left in the box by a swallowed Enter is submitted ONCE,
// and a box holding anything a person typed is never submitted.
import { checklistFields } from '../goal-check.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { tmp } from './helpers-tmp.js';
import { createSendJournal, otherPaste, boxContent, matchDraft, promptDraft, typedDraft, withoutCommandList, queueEventOf, tellUnsent } from '../send-journal.js';
import { createPendingWakes } from '../pending-wakes.js';
import { confirmDelivered, verifyDelivered } from '../send-verify.js';
import { createManagerEvents } from '../manager-events.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// pane shapes as captured from Claude Code 2.1.332 on a 90-column tmux pane
const RULE = '─'.repeat(90);
const pane = (rows, below = ['  Haiku 5.5', '  ⏵⏵ auto mode on (shift+tab to cycle)']) =>
  ['⏺ Done.', '', '✻ Cooked for 3s', '', RULE, ...rows.map((r, i) => (i ? `  ${r}` : `❯ ${r}`)), RULE, ...below].join('\n');
const wrap = (text, w = 80) => text.match(new RegExp(`.{1,${w}}`, 'g'));
const MSG = 'Example notice: the shared sample checkout has an uncommitted edit to docs/example.md (a note section). It blocks a clean checkout, so move it to a worktree first. superlongtoken_abcdefghijklmnopqrstuvwxyz_abcdefghijklmnopqrstuvwxyz end.';
const EMPTY = pane(['\x1b[2mTry "create a util logging.py"\x1b[0m']);

test('boxContent: every wrapped row of the box, also when it is taller than 14 lines; dim text and no box', () => {
  assert.equal(boxContent(pane(wrap(MSG)).split('\n')).replace(/\s+/g, ''), MSG.replace(/\s+/g, ''));
  const tall = Array.from({ length: 22 }, (_, i) => `row ${i}`);
  assert.equal(boxContent(pane(tall).split('\n')).split('\n').length, 22);
  assert.equal(boxContent(EMPTY.split('\n')), '');
  assert.equal(boxContent(['$ ls', 'a b c', '$ ']), null);
});

test('matchDraft: only the whole box counts as ours', () => {
  assert.equal(matchDraft(wrap(MSG).join('\n'), MSG), 'ours');
  assert.equal(matchDraft(`${MSG} and also this`, MSG), 'mixed', 'a person added words after our text');
  assert.equal(matchDraft(`wait, ${MSG}`, MSG), 'mixed');
  assert.equal(matchDraft('half a sentence the owner is typing', MSG), 'other');
  assert.notEqual(matchDraft(MSG.slice(0, 60), MSG), 'ours', 'part of our text is not proof');
  assert.equal(matchDraft('', MSG), 'other');
  const four = 'one\ntwo\n\nfour\nfive';
  assert.equal(matchDraft('[Pasted text #1 +4 lines]', four), 'ours');
  assert.equal(matchDraft('[Pasted text #3 +9 lines]', four), 'other', 'another paste');
  assert.equal(matchDraft('[Pasted text #1 +4 lines] my own words', four), 'mixed');
  assert.equal(matchDraft('[Pasted text #1 +4 lines]', four, { ageMs: 3600_000 }), 'other', 'an old placeholder could be anybody\'s');
  assert.equal(matchDraft('[Pasted text #1]', 'word '.repeat(240)), 'ours');
  // our placeholder was seen: only that exact one, for 10 minutes
  const seen = { paste: '[Pasted text #3 +4 lines]' };
  assert.equal(matchDraft('[Pasted text #3 +4 lines]', four, { ...seen, ageMs: 5 * 60_000 }), 'ours');
  assert.equal(matchDraft('[Pasted text #4 +4 lines]', four, { ...seen, ageMs: 1000 }), 'other', "a person's own paste of the same size");
  assert.equal(matchDraft('[Pasted text #3 +4 lines]', four, { ...seen, ageMs: 11 * 60_000 }), 'other');
  // never seen: the line count alone, for a minute
  assert.equal(matchDraft('[Pasted text #1 +4 lines]', four, { ageMs: 59_000 }), 'ours');
  assert.equal(matchDraft('[Pasted text #1 +4 lines]', four, { ageMs: 61_000 }), 'other');
  assert.equal(matchDraft('look at [Image #2] please', 'look at /home/u/.ghosty/uploads/1-a.png please'), 'ours');
});

// A fake pane: Enter empties the box (unless `swallow`); `box` is what the capture shows.
function rig({ screen = EMPTY, swallow = false, file, exists = true } = {}) {
  const r = { screen, enters: 0, t: 1_000_000, outcomes: [], logs: [] };
  r.journal = createSendJournal({ file, now: () => r.t, capture: async () => r.screen, exists: async () => exists, sleep: async (ms) => { r.t += ms; },
    pressEnter: async () => { r.enters++; if (!swallow) r.screen = EMPTY; }, onResolved: (rec, outcome) => r.outcomes.push([outcome, rec.queueId, rec.by]), log: (l) => r.logs.push(l) });
  return r;
}
const tmpFile = () => join(tmp('send-journal-'), 'send-journal.json');
// the first process types and dies before its Enter; the second one reads the journal back
function interrupted(opts, { pasted = true, text = MSG, queueId = 'q1' } = {}) {
  const file = tmpFile();
  const first = rig({ file });
  const id = first.journal.begin({ session: 's', text, by: 'manager-agent', queueId });
  if (pasted) first.journal.pasted(id);
  const next = rig({ ...opts, file });
  next.t = first.t + 3000;
  return next;
}

test('restart between paste and Enter: the next process presses Enter once and settles the queue entry', async () => {
  const r = interrupted({ screen: pane(wrap(MSG)) });
  assert.equal(r.journal.blocks('s'), true, 'the queue must not type on top of it');
  await r.journal.sweep();
  assert.equal(r.enters, 1);
  r.t += 3000; await r.journal.sweep(); await r.journal.sweep();
  assert.equal(r.enters, 1);
  assert.deepEqual(r.outcomes, [['resubmitted', 'q1', 'manager-agent']]);
  assert.equal(r.journal.blocks('s'), false);
  assert.deepEqual(r.journal.list(), []);
});

test('a multi-line notice collapsed to a paste placeholder is recovered too', async () => {
  const text = 'Integration int-1 returned: merge conflict in docs/x.md. Fix it.\nfound while queued\n\nCONFLICT docs/x.md\nlast';
  const r = interrupted({ screen: pane(['[Pasted text #1 +4 lines]']) }, { text });
  await r.journal.sweep();
  assert.equal(r.enters, 1);
});

test('one Enter only: a box that keeps the text is reported stuck, never pressed again', async () => {
  const r = interrupted({ screen: pane(wrap(MSG)), swallow: true });
  for (let i = 0; i < 5; i++) { await r.journal.sweep(); r.t += 3000; }
  assert.equal(r.enters, 1);
  assert.deepEqual(r.outcomes.map((o) => o[0]), ['stuck']);
});

test('never submits a draft a person typed', async () => {
  for (const [screen, outcome] of [
    [pane(['half a sentence the owner is typing']), 'gone'],
    [pane(wrap(`${MSG} plus what the owner added`)), 'edited'],
    [pane(['[Pasted text #7 +30 lines]']), 'gone'],
    [EMPTY, 'gone'],
  ]) {
    const r = interrupted({ screen });
    await r.journal.sweep();
    assert.equal(r.enters, 0, screen);
    assert.deepEqual(r.outcomes.map((o) => o[0]), [outcome]);
  }
});

test('a person typing while we look: the box changed between the two reads, no Enter', async () => {
  const file = tmpFile();
  const a = rig({ file }); a.journal.pasted(a.journal.begin({ session: 's', text: MSG }));
  let reads = 0, enters = 0, t = a.t + 3000;
  const j = createSendJournal({ file, now: () => t, sleep: async () => {}, pressEnter: async () => { enters++; },
    capture: async () => pane(wrap(reads++ ? `${MSG} x` : MSG)) });
  await j.sweep();
  assert.equal(enters, 0);
});

test('died before the paste: nothing to press, and the queue may deliver it again', async () => {
  const r = interrupted({ screen: EMPTY }, { pasted: false });
  await r.journal.sweep();
  assert.equal(r.enters, 0);
  assert.deepEqual(r.outcomes.map((o) => o[0]), ['not_typed']);
});

test('a short text, or one already given its Enter, is only ours for a moment', async () => {
  const short = interrupted({ screen: pane(['continue']) }, { text: 'continue' });
  short.t += 5 * 60_000; await short.journal.sweep();
  assert.equal(short.enters, 0);
  const r = rig({ screen: pane(wrap(MSG)) });
  const id = r.journal.begin({ session: 's', text: MSG }); r.journal.pasted(id); r.journal.entered(id); r.journal.release(id);
  r.t += 5 * 60_000; await r.journal.sweep();
  assert.equal(r.enters, 0, 'the same text minutes after our Enter is a person recalling it');
});

test('a swallowed Enter of a running process: the sweep leaves a live send alone, then presses once', async () => {
  const r = rig({ screen: pane(wrap(MSG)) });
  const id = r.journal.begin({ session: 's', text: MSG }); r.journal.pasted(id); r.journal.entered(id);
  r.t += 5000; await r.journal.sweep();
  assert.equal(r.enters, 0);
  r.journal.release(id); r.t += 2000; await r.journal.sweep(); r.t += 2000; await r.journal.sweep();
  assert.equal(r.enters, 1);
});

test('a normal delivery leaves nothing behind and no outcome', async () => {
  const r = rig();
  const id = r.journal.begin({ session: 's', text: MSG }); r.journal.pasted(id); r.journal.entered(id); r.journal.release(id);
  r.t += 2000; await r.journal.sweep();
  assert.deepEqual([r.enters, r.outcomes.length, r.journal.list().length], [0, 0, 0]);
});

test('no box to read: kept for a while, then forgotten; a gone session is forgotten at once', async () => {
  const r = interrupted({ screen: '$ \n' });
  await r.journal.sweep();
  assert.equal(r.journal.list().length, 1);
  r.t += 11 * 60_000; await r.journal.sweep();
  assert.deepEqual([r.enters, r.journal.list().length], [0, 0]);
  const gone = interrupted({ screen: pane(wrap(MSG)), exists: false });
  await gone.journal.sweep();
  assert.deepEqual([gone.enters, gone.journal.list().length], [0, 0]);
});

test('idle(): shutdown waits for a send between its paste and its Enter, bounded', async () => {
  let waited = 0, id;
  const j = createSendJournal({ capture: async () => EMPTY, pressEnter: async () => {}, sleep: async (ms) => { waited += ms; if (waited >= 500) j.done(id); } });
  id = j.begin({ session: 's', text: MSG });
  assert.equal(await j.idle(), true);
  assert.equal(waited, 500);
  j.begin({ session: 's', text: MSG });
  assert.equal(await j.idle({ timeoutMs: 1000 }), false);
});

test('pending wakes: a wake whose text the journal finished is never typed again', async () => {
  const sent = [];
  const w = createPendingWakes({ canSend: () => true, send: async (s, t) => sent.push(t), setTimer: () => null, clearTimer: () => {} });
  w.add({ session: 's', key: 'k1', text: 'result one' });
  w.delivered('s', 'result one');
  await w.onStop('s');
  assert.deepEqual(sent, []);
  assert.deepEqual(w.add({ session: 's', key: 'k1', text: 'result one' }), { dup: true });
});

test('restart just after the Enter: nothing is pressed, and the queue entry is still settled (no second delivery)', async () => {
  const file = tmpFile();
  const a = rig({ file });
  const id = a.journal.begin({ session: 's', text: MSG, queueId: 'q9' }); a.journal.pasted(id); a.journal.entered(id);
  const b = rig({ file }); b.t = a.t + 3000;
  await b.journal.sweep();
  assert.equal(b.enters, 0);
  assert.deepEqual(b.outcomes.map((o) => [o[0], o[1]]), [['gone', 'q9']]);
});

test('a screen with no input box does not hold the queue after our own Enter', async () => {
  const r = rig({ screen: '› some other agent screen\n' });
  const id = r.journal.begin({ session: 's', text: MSG }); r.journal.pasted(id); r.journal.entered(id); r.journal.release(id);
  r.t += 2000; await r.journal.sweep();
  assert.equal(r.journal.blocks('s'), false);
});

test('the immediate Enter retry also leaves a box a person added to', async () => {
  for (const run of [confirmDelivered, verifyDelivered]) {
    let enters = 0;
    const out = await run({ text: MSG, draftNow: async () => `${MSG} and my own words`, pressEnter: async () => { enters++; }, sleep: async () => {} });
    assert.equal(enters, 0);
    if (run === confirmDelivered) assert.equal(out.submitted, false);
  }
});

test('promptDraft: an emptied box reads as submitted, not as unreadable', async () => {
  assert.equal(promptDraft(EMPTY), '');
  assert.equal(promptDraft('$ ls\n'), null);
  const r = await confirmDelivered({ text: MSG, draftNow: async () => promptDraft(EMPTY), pressEnter: async () => {}, sleep: async () => {} });
  assert.equal(r.submitted, true);
});

test('the placeholder seen before the Enter is kept across a restart: only that one is submitted', async () => {
  const text = 'one\ntwo\nthree\nfour\nfive';
  for (const [after, enters] of [['[Pasted text #2 +4 lines]', 1], ['[Pasted text #3 +4 lines]', 0]]) {
    const file = tmpFile();
    const a = rig({ file });
    const id = a.journal.begin({ session: 's', text }); a.journal.pasted(id);
    a.journal.shown(id, EMPTY);   // not rendered yet: nothing learned
    a.journal.shown(id, pane(['[Pasted text #2 +4 lines]']));
    a.journal.shown(id, EMPTY);
    const b = rig({ file, screen: pane([after]) }); b.t = a.t + 3000;
    await b.journal.sweep();
    assert.equal(b.enters, enters, after);
  }
});

test('shown(): a placeholder that turns out not to be alone, or of another size, is not ours', () => {
  const j = rig().journal;
  const id = j.begin({ session: 's', text: 'one\ntwo\nthree' });
  j.shown(id, pane(['[Pasted text #1 +9 lines]']));
  assert.equal(j.list()[0].paste ?? null, null);
  j.shown(id, pane(['[Pasted text #1 +2 lines]']));
  assert.equal(j.list()[0].paste, '[Pasted text #1 +2 lines]');
  j.shown(id, pane(['[Pasted text #1 +2 lines] [Pasted text #2 +2 lines]']));
  assert.equal(j.list()[0].paste, null);
});

test('server wiring: the captures between the paste and the Enter are shown to the journal', () => {
  const s = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(s, /sendJournal\.shown\(entry, p\)/);
  assert.match(s, /waitSettled\(\{ capture: look,/);
});

test('a queue entry whose text stayed in the box is not logged as delivered', () => {
  assert.deepEqual(['resubmitted', 'gone', 'edited', 'stuck'].map(queueEventOf), ['send-queued-delivered', 'send-queued-delivered', 'send-queued-unsent', 'send-queued-unsent']);
});

// the notice's three routes as fakes; `sessions` are the live tmux sessions
function routes({ sessions = ['builder', 'target'], fail = null } = {}) {
  const got = { feed: [], event: [], wake: [], logs: [] };
  const take = (name) => (x) => { if (fail === name) throw new Error(`${name} down`); got[name].push(x); };
  return { got, deps: { managers: ['manager-agent', 'mm-manager'], exists: async (s) => sessions.includes(s), feed: take('feed'), event: take('event'), wake: take('wake'), log: (l) => got.logs.push(l) } };
}
const dropped = (by, extra) => ({ session: 'target', by, queueId: 'q-1', keys: 'please merge\nthe sample branch', ...extra });

test('unsent notice: a session sender gets a kept wake naming the target and the message; the feed records it', async () => {
  const { got, deps } = routes();
  assert.deepEqual(await tellUnsent(dropped('builder'), 'edited', deps), ['feed', 'session']);
  assert.equal(got.wake.length, 1);
  assert.deepEqual([got.wake[0].session, got.wake[0].key, got.wake[0].by], ['builder', 'send-unsent:q-1', 'harness']);
  assert.match(got.wake[0].text, /to target was NOT sent.*"please merge the sample branch"/);
  assert.doesNotMatch(got.wake[0].text, /\n/);
  assert.match(got.feed[0].title, /not sent: target/);
  assert.match(got.feed[0].body, /From builder: "please merge the sample branch"/);
  assert.equal(got.event.length, 0);
});

test('unsent notice: a manager sender gets one manager event that is written and passes the wake filter', async () => {
  for (const by of ['manager-agent', 'mm-manager']) {
    const { got, deps } = routes({ sessions: ['mm-manager', 'target'] });
    assert.deepEqual(await tellUnsent(dropped(by), 'edited', deps), ['feed', 'manager']);
    assert.equal(got.wake.length, 0);
    const dir = tmp('unsent-events-');
    const events = createManagerEvents({ stateDir: dir, managerSessions: () => ['mm-manager'] });
    assert.equal(await events.record(got.event[0]), true);
    const line = readFileSync(join(dir, 'manager-events.jsonl'), 'utf8');
    const out = execFileSync('bash', [fileURLToPath(new URL('../scripts/manager-event-filter.sh', import.meta.url))], { input: line, encoding: 'utf8', env: { ...process.env, GHOSTY_STATE_DIR: dir } });
    const passed = JSON.parse(out.trim());
    assert.equal(passed.d, false, 'a wake of its own');
    assert.match(passed.l.title, /^target: your queued message was not sent$/);
    assert.match(passed.l.body, /q-1 to target not sent.*please merge the sample branch/);
  }
});

test('unsent notice: the owner, an automatic sender, a gone or mac: session and a send to itself get the feed only', async () => {
  for (const by of ['owner', null, 'harness', 'gone-session', 'mac:laptop', 'target']) {
    const { got, deps } = routes();
    assert.deepEqual(await tellUnsent(dropped(by), 'edited', deps), ['feed'], String(by));
    assert.deepEqual([got.feed.length, got.event.length, got.wake.length], [1, 0, 0], String(by));
  }
});

test('unsent notice: a failing route does not stop the others, and a long message is cut', async () => {
  const { got, deps } = routes({ fail: 'feed' });
  assert.deepEqual(await tellUnsent(dropped('builder', { keys: 'x'.repeat(2000) }), 'edited', deps), ['session']);
  assert.ok(got.wake[0].text.length < 500);
  assert.ok(got.logs.some((l) => l.type === 'send-unsent-notice-failed' && l.route === 'feed'));
});

test('unsent notice: the kept wake reaches an idle sender once, and the server sends it for every queued message left unsubmitted', async () => {
  const sent = [];
  const wakes = createPendingWakes({ canSend: () => true, send: async (s, text) => { sent.push([s, text]); } });
  const { deps } = routes();
  await tellUnsent(dropped('builder'), 'edited', { ...deps, wake: (w) => wakes.add(w) });
  await wakes.sweep(); await wakes.sweep();
  wakes.stop();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'builder');
  // settleDelivery lives in server.js (it listens on import): run its source with fakes
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('function settleDelivery('), src.indexOf('\n}\n', src.indexOf('function settleDelivery(')) + 3);
  for (const outcome of ['resubmitted', 'gone', 'not_typed', 'stuck', 'edited']) {
    for (const [queueId, queued] of [['q-1', true], ['q-1', false], [null, false]]) {
      const told = [];
      const settle = new Function('logEvent', 'promptSenders', 'pendingWakes', 'sendQueue', 'queueEventOf', 'tellUnsent', 'MANAGER_ACTOR', 'loadManagerSessions', 'sessionExists', 'push', 'managerEvents', `${body}\nreturn settleDelivery;`)(
        () => {}, { note() {} }, { delivered() {}, add() {} }, { cancel: () => queued }, queueEventOf, async (r, why) => { told.push(why); }, 'manager-agent', () => [], async () => true, {}, {});
      settle(dropped('builder', { queueId }), outcome);
      // queued=false with a queueId is the no-restart case: the queue removed the entry when it typed it
      assert.deepEqual(told, (outcome === 'edited' || outcome === 'stuck') && queueId ? [outcome] : [], `${outcome} ${queueId} ${queued}`);
    }
  }
});

test('a draft is seen on the live pane, whatever the session status knows (bug-959ac0b2)', () => {
  const rule = '─'.repeat(40);
  const pane = (...box) => ['Welcome', rule, ...box, rule, '  ? for shortcuts'].join('\n');
  assert.equal(typedDraft(pane('❯\u00a0words a person typed')), 'words a person typed');
  assert.equal(typedDraft(pane('❯\u00a0', '  second row only')), 'second row only');
  assert.ok(typedDraft(pane('❯\u00a0first row', ...Array(20).fill('  more'))));   // taller than stall.js looks
  assert.equal(typedDraft(pane('❯\u00a0')), null);
  assert.equal(typedDraft(pane('❯\u00a0\x1b[2mTry "fix the tests"\x1b[0m')), null);
  assert.equal(typedDraft(pane('❯\u00a0Try "fix the tests"')), null);
});

test('Claude shell mode: the box is read and held, also when empty; our own !command still reads as ours', () => {
  // the row as Claude 2.1.332 draws it: '!' and a no-break space between pink rules
  const rule = `\x1b[38;5;211m${'─'.repeat(40)}`;
  const shell = (row, older = []) => [...older, rule, `!\u00a0\x1b[39m${row}`, rule, '\x1b[39m  \x1b[38;5;211m! for shell mode'].join('\n');
  assert.equal(typedDraft(shell('echo PERSON-UNSENT')), '!echo PERSON-UNSENT');
  // an older prompt row above the box is not read in its place
  assert.equal(typedDraft(shell('rm -r build', ['─'.repeat(40), '❯\u00a0'])), '!rm -r build');
  // empty: whatever is typed there runs as a shell command
  assert.equal(typedDraft(shell('\x1b[2m\x1b[39mTry\x1b[0m \x1b[2m"create a util"\x1b[0m')), '!');
  assert.equal(promptDraft(shell('echo hi')), '!echo hi');
  assert.equal(matchDraft(boxContent(shell('echo hi').split('\n')), '!echo hi'), 'ours');
  // output starting with '!' that is no box
  assert.equal(typedDraft(['! warning: low disk', '$ '].join('\n')), null);
});

test('words typed in a Claude box are a draft even when they look like a placeholder; the dim placeholder is not', () => {
  const rule = `\x1b[38;5;244m${'─'.repeat(40)}`;
  const box = (row, glyph = '❯\u00a0') => [rule, `\x1b[39m${glyph}${row}`, rule].join('\n');
  for (const words of ['Try "fix the tests"', 'Message the team that the build is red', 'Implement {feature}']) assert.equal(typedDraft(box(words)), words, words);
  assert.equal(typedDraft(box('\x1b[2mTry "create a util logging.py"\x1b[0m')), null);
  // other agents' placeholders are not drawn dim by every version: still read as placeholders
  assert.equal(typedDraft(box('Ask Mcode anything', '> ')), null);
  // the usage-limit stop leaves this placeholder in the box: it is not a person's text (a seat switch was refused over it)
  assert.equal(typedDraft(box('Resend your message to try again', '> ')), null);
  // as drawn live: the cursor reverses the first letter, the rest is dim set with a combined reset ('0;2')
  assert.equal(typedDraft(box('\x1b[7mR\x1b[0;2m\x1b[39m\x1b[49mesend your message to try again\x1b[0m')), null);
  assert.equal(typedDraft(box('hello\x1b[7m \x1b[0m')), 'hello');
});

test('Codex box (no rules): typed words are a draft in every shape; the dim placeholder, a menu and old output are not', () => {
  // rows as Codex 0.172.0 draws them
  const glyph = '\x1b[1m›\x1b[0m\x1b[39m\x1b[49m ', shellGlyph = '\x1b[1m\x1b[38;5;9m!\x1b[0m\x1b[39m\x1b[49m ';
  const footer = ['', '  \x1b[38;5;223mGPT-6.1-Sol high\x1b[39m · \x1b[38;5;151m~/work', '  ← for agents · ? for shortcuts'];
  const codex = (...box) => ['  >_ OpenAI Codex (v0.172.0)', '', ...box, ...footer].join('\n');
  assert.equal(typedDraft(codex(`${glyph}my own words`)), 'my own words');
  assert.equal(typedDraft(codex(`${glyph}Try "this"`)), 'Try "this"');
  assert.equal(typedDraft(codex(`${glyph}first line`, '  second line')), 'first line\nsecond line');
  assert.equal(typedDraft(codex(glyph.trimEnd(), '  only on row two')), 'only on row two');
  assert.equal(typedDraft(codex(`${shellGlyph}echo unsent`)), '!echo unsent');
  assert.equal(typedDraft(codex(shellGlyph.trimEnd())), '!');
  assert.equal(typedDraft(codex(`${glyph}\x1b[2mAsk Codex to do anything\x1b[0m`)), null);
  // a tall draft scrolls inside the box and hides the footer
  assert.equal(typedDraft([`${glyph}row26`, '  row27', '  row28', '', ''].join('\n')), 'row26\nrow27\nrow28');
  // an older message above output that starts in column 0 is not the box
  assert.equal(typedDraft([`${glyph}an older message`, '', '• Done.', '  details', ...footer].join('\n')), null);
  // a numbered draft is a draft, alone or below numbered output (it was read as a menu's cursor and submitted, 2026-11-30)
  assert.equal(typedDraft(codex(`${glyph}1. buy milk`, '  2. call Bob')), '1. buy milk\n2. call Bob');
  assert.equal(typedDraft(codex('• Options:', '  1. one', '  2. two', '', `${glyph}1. my answer`)), '1. my answer');
  // a real menu's cursor row: one style over the mark and the words
  assert.equal(typedDraft(['  Select Model and Effort', '', '  1. GPT-6.2-Sol  \x1b[2mFast\x1b[0m\x1b[39m\x1b[49m', '\x1b[1;7m› 2. GPT-6.1-Sol  \x1b[0;7m\x1b[39m\x1b[49mPrevious', '', '  \x1b[1menter\x1b[0;2m select · esc back'].join('\n')), null);
});

test('MiniMax box: words that look like a placeholder, and a draft below an empty first row, are drafts', () => {
  const rule = `  \x1b[38;2;102;102;102m${'─'.repeat(40)}`;
  const glyph = '\x1b[39m  \x1b[1m\x1b[38;2;104;192;255m› \x1b[0m\x1b[39m\x1b[49m ', cursor = '\x1b[7m \x1b[0m';
  const mcode = (...box) => [rule, ...box, rule, '\x1b[39m  work │ Full access │ ✦ M3'].join('\n');
  for (const words of ['Message the team the build is red', 'Try "this"', 'Ask Mcode why', 'Implement {feature}']) assert.equal(typedDraft(mcode(`${glyph}${words}${cursor}`)), words, words);
  // the cursor moved onto the first typed letter: still the default colour
  assert.equal(typedDraft(mcode(`${glyph}\x1b[7mT\x1b[0mry "this"`)), 'Try "this"');
  // its own placeholder: the cursor on the first letter, all of it grey
  assert.equal(typedDraft(mcode(`${glyph}\x1b[7m\x1b[38;2;173;173;173mA\x1b[0m\x1b[38;2;173;173;173m\x1b[49msk Mcode to do anything\x1b[39m`)), null);
  assert.equal(typedDraft(mcode(`${glyph}${cursor}`, '\x1b[39m     only on row two')), 'only on row two');
  assert.equal(typedDraft(`${mcode(`${glyph}Message Bob`)}${'\n'.repeat(40)}`), 'Message Bob');   // box near the top of a tall pane
  // numbered drafts, with numbered rows in earlier output too
  assert.equal(typedDraft(mcode(`${glyph}1. buy milk`, `\x1b[39m     2. call Bob${cursor}`)), '1. buy milk\n2. call Bob');
  assert.equal(typedDraft(`  1. earlier\n  2. output\n\n${mcode(`${glyph}1. only${cursor}`)}`), '1. only');
  // a long draft scrolls, and its top rule keeps three strokes before the count; a rule inside the draft does not cut it
  const scrolled = [`  ${'─'.repeat(3)} ↑ 12 more ${'─'.repeat(30)}`, `${glyph}13. item`, '\x1b[39m     14. item', rule].join('\n');
  assert.equal(typedDraft(scrolled), '13. item\n14. item');
  assert.equal(typedDraft(mcode(`${glyph}before`, `\x1b[39m     ${'─'.repeat(12)}`, '\x1b[39m     after')), `before\n${'─'.repeat(12)}\nafter`);
});

test('the immediate retry presses Enter only for this send\'s own pasted block', async () => {
  const text = 'one\ntwo\nthree\nfour\nfive', ours = '[Pasted text #2 +4 lines]';
  for (const [draft, paste, press] of [
    [ours, ours, true],
    ['[Pasted text #3 +4 lines]', ours, false],             // a person's paste of the same size
    ['[Pasted text #9 +30 lines]', ours, false],
    [`${ours} and my words`, ours, false],
    ['[Pasted text #5 +4 lines]', null, true],              // never seen: the line count decides
    ['[Pasted text #5 +9 lines]', null, false],
  ]) {
    const foreign = (d) => otherPaste(d, text, paste);
    for (const run of [confirmDelivered, verifyDelivered]) {
      let enters = 0;
      const out = await run({ text, foreign, draftNow: async () => draft, pressEnter: async () => { enters++; }, sleep: async () => {} });
      assert.equal(enters > 0, press, `${run.name} ${draft} ${paste}`);
      // not ours: neither "submitted" nor "still in the box" is known
      if (run === confirmDelivered && !press) assert.equal(out.submitted, null, draft);
    }
  }
});

test('otherPaste: a draft without a placeholder is left to the other checks; text that names one is still ours', () => {
  assert.equal(otherPaste(MSG.slice(0, 80), MSG), false);
  assert.equal(otherPaste('look at [Image #1]', 'look at /home/u/uploads/a.png'), false);
  assert.equal(otherPaste('why does it show [Pasted text #1] here', 'why does it show [Pasted text #1] here'), false);
});

test('pasteOf() gives the recorded placeholder; server wiring: both retries get the exact-paste rule', () => {
  const j = rig().journal;
  const id = j.begin({ session: 's', text: 'one\ntwo\nthree' });
  assert.equal(j.pasteOf(id), null);
  j.shown(id, pane(['[Pasted text #4 +2 lines]']));
  assert.equal(j.pasteOf(id), '[Pasted text #4 +2 lines]');
  const s = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(s, /otherPaste\(d, pasteTextOf\(text\), sendJournal\.pasteOf\(entry\)\)/);
  assert.match(s, /confirmDelivered\(\{ text, seen, foreign,/);
  assert.match(s, /verifyDelivered\(\{ text, foreign,/);
});

test('unsent notice: a stuck message says Enter did not submit it and to check the box before sending it again', async () => {
  const { got, deps } = routes();
  assert.deepEqual(await tellUnsent(dropped('builder'), 'stuck', deps), ['feed', 'session']);
  for (const text of [got.wake[0].text, got.feed[0].body]) {
    assert.match(text, /pressing Enter did not submit it/);
    assert.doesNotMatch(text, /someone added/);
  }
  assert.match(got.wake[0].text, /to target was NOT sent.*"please merge the sample branch".*before sending it again: the text may still be in its box/);
  await tellUnsent(dropped('manager-agent'), 'stuck', deps);
  assert.match(got.event[0].body, /q-1 to target not sent, Enter did not submit it: "please merge the sample branch"/);
});

test('unsent notice: a real stuck recovery of a queued send reaches its sender', async () => {
  const { got, deps } = routes();
  const r = rig({ screen: pane(wrap(MSG)), swallow: true });
  const outcomes = [];
  const journal = createSendJournal({ now: () => r.t, capture: async () => r.screen, exists: async () => true, sleep: async (ms) => { r.t += ms; }, pressEnter: async () => { r.enters++; },
    onResolved: (rec, outcome) => { outcomes.push(outcome); return tellUnsent(rec, outcome, deps); } });
  const id = journal.begin({ session: 'target', text: MSG, by: 'builder', queueId: 'q-7' });
  journal.pasted(id); journal.release(id);
  for (let i = 0; i < 3; i++) { r.t += 10_000; await journal.sweep(); }
  assert.deepEqual(outcomes, ['stuck']);
  assert.equal(r.enters, 1);
  assert.deepEqual(got.wake.map((w) => [w.session, w.key]), [['builder', 'send-unsent:q-7']]);
});

test("a command list under Claude's box does not hide the draft, however many rows it takes (T-261130-85569a)", () => {
  const rule = `\x1b[38;5;244m${'─'.repeat(60)}`;
  const popup = (n) => ['  \x1b[38;5;153m❯ /sample-0   Example command', ...Array.from({ length: n - 2 }, (_, i) => `    \x1b[38;5;246m/sample-${i + 1}   Example command`), '    ↓ 84 more'];
  const box = (row, below, glyph = '❯ ') => ['⏺ Done.', '', rule, `\x1b[39m${glyph}${row}`, rule, ...below, '', ''].join('\n');
  for (const n of [7, 14, 15, 20, 22, 60, 150]) {
    for (const words of ['/', '/c', '/co', '/m', '/mod', '/re']) {
      assert.equal(typedDraft(box(words, popup(n))), words, `${words} over ${n} rows`);
      assert.equal(promptDraft(box(words, popup(n))), words);
    }
  }
  assert.equal(typedDraft(box('rm -r build', popup(30), '! ')), '!rm -r build');
  assert.equal(typedDraft(box('\x1b[2mTry "fix the tests"\x1b[0m', popup(30))), null);
  // far up, only Claude's own live box counts: not an echoed message, nor a box that column-0 output or a shell has followed
  assert.equal(boxContent(box('an older message', popup(30), '❯ ').split('\n')), null);
  for (const after of ['⏺ Later output.', 'user@box:~$ ']) assert.equal(boxContent(box('stale', [...popup(30), after]).split('\n')), null, after);
});

// the server's own reporting functions and its queue wiring, run with fakes against a real journal
function queuedRig(opts = {}) {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const from = src.indexOf('function reportQueuedSent('), to = src.indexOf('\n}\n', src.indexOf('function settleDelivery(')) + 3;
  const events = [], feed = [], told = [], waiting = new Set(['q-1']);
  const server = new Function('logEvent', 'promptSenders', 'pendingWakes', 'sendQueue', 'queueEventOf', 'tellUnsent', 'MANAGER_ACTOR', 'loadManagerSessions', 'sessionExists', 'push', 'managerEvents', 'oneLine', 'checklistFields',
    `${src.slice(from, to)}\nreturn { settleDelivery, queuedRecordEnded, reportQueuedSent };`)(
    (e) => events.push(e.type), { note() {} }, { delivered() {}, add() {} }, { cancel: (id) => waiting.delete(id) }, queueEventOf, async (r, why) => { told.push(why); }, 'manager-agent', () => [], async () => true,
    { record: (i) => feed.push(i.title) }, {}, (t) => t, checklistFields);
  assert.ok(src.includes('onDelivered: (e) => { if (!sendJournal.awaitResult(e.id)) reportQueuedSent(e); },'));
  assert.ok(src.includes('onEnded: (r, how) => queuedRecordEnded(r, how),'));
  const r = rig(opts);
  const make = () => createSendJournal({ file: opts.file, now: () => r.t, capture: async () => r.screen, exists: async () => opts.exists !== false, sleep: async (ms) => { r.t += ms; },
    pressEnter: async () => { r.enters++; if (!opts.swallow) r.screen = EMPTY; }, onResolved: server.settleDelivery, onEnded: server.queuedRecordEnded });
  r.journal = make();
  // type a queued message; `confirmed`: the send itself saw it leave the box; then the queue drops its entry
  r.deliver = (confirmed) => {
    const id = r.journal.begin({ session: 'target', text: MSG, by: 'builder', queueId: 'q-1' });
    r.journal.pasted(id); r.journal.entered(id);
    if (confirmed) r.journal.done(id); else r.journal.release(id);
    waiting.delete('q-1');
    if (!r.journal.awaitResult('q-1')) server.reportQueuedSent({ session: 'target', by: 'builder', id: 'q-1', keys: MSG });
  };
  r.sweeps = async (n = 3) => { for (let i = 0; i < n; i++) { r.t += 10_000; await r.journal.sweep(); } };
  r.restart = () => { r.journal = make(); };
  return Object.assign(r, { events, feed, told });
}
const SENT = 'Queued message sent: target';
const UNCONFIRMED = 'Queued message not confirmed: target';

test('queued report: a confirmed submit is called sent at once, and only once', async () => {
  const r = queuedRig();
  r.deliver(true);
  await r.sweeps();
  assert.deepEqual([r.feed, r.events], [[SENT], ['send-queued-delivered']]);
});

test('queued report: an unconfirmed send is not called sent until the text has left the box', async () => {
  const r = queuedRig();
  r.deliver(false);
  assert.deepEqual([r.feed, r.events], [[], []]);
  await r.sweeps();
  assert.deepEqual([r.feed, r.events, r.enters], [[SENT], ['send-queued-delivered'], 0]);
});

test('queued report: still in the box gets one Enter, then one report with the real result', async () => {
  for (const swallow of [false, true]) {
    const r = queuedRig({ screen: pane(wrap(MSG)), swallow });
    r.deliver(false);
    await r.sweeps(5);
    assert.equal(r.enters, 1);
    assert.deepEqual(r.feed, swallow ? [] : [SENT]);
    assert.deepEqual(r.told, swallow ? ['stuck'] : []);
    assert.deepEqual(r.events, ['send-recovery', swallow ? 'send-queued-unsent' : 'send-queued-delivered']);
  }
});

test('queued report: a restart keeps the held report; a record given up on is called not confirmed, never sent', async () => {
  const file = join(tmp('send-journal-'), 'send-journal.json');
  const r = queuedRig({ file });
  r.deliver(false); r.restart();
  await r.sweeps();
  assert.deepEqual([r.feed, r.events], [[SENT], ['send-recovery', 'send-queued-delivered']]);
  const old = queuedRig({ screen: pane(wrap(MSG)) });
  old.deliver(false); old.t += 3 * 60_000;
  await old.sweeps();
  assert.deepEqual([old.feed, old.events, old.enters], [[UNCONFIRMED], ['send-queued-unconfirmed'], 0]);
});

test('queued report: a gone session or an unreadable box gives one not-confirmed notice', async () => {
  const gone = queuedRig({ screen: pane(wrap(MSG)), exists: false });
  gone.deliver(false);
  await gone.sweeps();
  const blind = queuedRig({ screen: '$ a shell' });
  const id = blind.journal.begin({ session: 'target', text: MSG, by: 'builder', queueId: 'q-1' });
  blind.journal.pasted(id); blind.journal.release(id); blind.journal.awaitResult('q-1');
  blind.t += 11 * 60_000;
  await blind.sweeps();
  for (const r of [gone, blind]) assert.deepEqual([r.feed, r.events, r.enters], [[UNCONFIRMED], ['send-queued-unconfirmed'], 0]);
});

test('a tall command list is cut for the dashboard readers: same closing text and turn line as with the list closed', async () => {
  const { closingLines } = await import('../stall.js');
  const rule = '─'.repeat(40);
  const turn = ['⏺ Phase 1 is done. Shall I continue?', '✻ Baked for 20s · done 3:59 PM', rule, '❯ /co', rule];
  const list = Array.from({ length: 22 }, (_, i) => `  /cmd-${i}      what it does`);
  const open = [...turn, ...list, '    ↓ 75 more', ''].join('\n');
  assert.notDeepEqual(closingLines(open.split('\n')), closingLines(turn), 'the 14-line readers alone read the list as the closing text');
  assert.equal(withoutCommandList(open), turn.join('\n'));
  const short = [...turn, ...list.slice(0, 7)].join('\n');
  assert.equal(withoutCommandList(short), short, 'a list the readers already cope with is left alone');
  const shellAfter = [...turn, ...list, 'user@box:~$ ls'].join('\n');
  assert.equal(withoutCommandList(shellAfter), shellAfter, 'a left-behind box with output under it is not cut at');
});
