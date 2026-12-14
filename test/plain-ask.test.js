// What reaches the owner is in plain words (owner 2026-11-30). The first text is the owner's own example of what could not be answered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkPlainAsk, jargonIn, plainAskText, rewriteMessage } from '../public/plain-ask.js';
import { checkAsk } from '../owner-asks.js';
import { askSummary, askLine } from '../public/manager-ask.js';
import { createOwnerStopTriage } from '../owner-stop-triage.js';
import { isOwnersTurn } from '../public/ask-model.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const OWNERS_EXAMPLE = 'needs-manager: the four checks pass; decide whether to accept the report on the added freeze bug and keep bug-1c1220ef open until a long freeze is recorded (recommended) · bugs: reported bug-1c1220ef (cause not proven; claim released)';
const PLAIN = `Summary:
What happened: the four checks passed, but we still do not know why the picture freezes.
You decide: is this report good enough for now?
Choice 1: accept it - the freeze problem stays open until a long freeze is recorded.
Choice 2: reject it - the session keeps looking for the cause now.
I recommend: choice 1, because there is nothing to study until a long freeze happens.
If you do nothing: the problem stays open and nothing else changes.
STATUS: needs-owner: accept the report?`;
const tick = () => new Promise((r) => setImmediate(r));

test('the owner example fails: no plain block, and the id it cannot look up is named', () => {
  const r = checkPlainAsk(`Summary:\n${OWNERS_EXAMPLE.replace('needs-manager: ', '')}\nSTATUS: ${OWNERS_EXAMPLE}`);
  assert.equal(r.ok, false);
  assert.match(r.gaps.join(' '), /ids or commands the owner cannot look up.*bug-1c1220ef/);
  assert.deepEqual(jargonIn(OWNERS_EXAMPLE), ['bug-1c1220ef', 'needs-manager', 'claim released']);
  assert.match(checkPlainAsk(OWNERS_EXAMPLE).gaps[0], /no `Summary:` line/, 'no Summary block at all');
});

test('the same decision in everyday words passes and is what the owner reads', () => {
  const r = checkPlainAsk(PLAIN);
  assert.deepEqual(r.gaps, []);
  const shown = plainAskText(r.ask);
  assert.match(shown, /^• What happened: the four checks passed/);
  assert.match(shown, /\n• Choice 1: accept it - the freeze problem stays open/);
  assert.match(shown, /\n• If you do nothing: the problem stays open and nothing else changes\.$/);
  assert.deepEqual(jargonIn(shown), []);
});

test('a wrapped pane line is joined; ids, commands and paths are refused; a page link is allowed', () => {
  for (const word of ['int-1a22d48077b382e21', 'T-261129-4ac407', 'TASK-276', 'accept_final', '`integrate request x`', '--approved-by manager', 'server.js', 'eb00c0b8']) {
    assert.equal(checkPlainAsk(PLAIN.replace('this report', word)).ok, false, word);
  }
  const wrapped = PLAIN.replace('but we still do not know', 'but we still\n    do not know');
  assert.match(checkPlainAsk(wrapped).ask.happened, /we still do not know/);
  assert.equal(checkPlainAsk(PLAIN.replace('this report', 'the report at https://example.com/p/x-1a2b3c4d/')).ok, true, 'a page link is allowed');
});

const triage = (o = {}) => {
  const sent = [];
  const t = createOwnerStopTriage({ stateDir: makeTmp('plain-ask-'), mode: () => 'live', ask: async () => ({ verdict: 'OWNER', why: 'x' }),
    askSecond: async () => ({ verdict: 'OWNER', why: 'x' }), toManager: () => {}, rewrite: async (name, text) => { sent.push({ name, text }); }, log: { error() {} }, ...o });
  return { t, sent };
};

test('an owner stop in technical words goes back to its session and is not shown; the plain rewrite is', async () => {
  const { t, sent } = triage();
  const question = 'accept the report?';
  t.check('w1', { question, context: `STATUS: needs-owner: ${OWNERS_EXAMPLE}` });
  for (let i = 0; i < 20 && !sent.length; i++) await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Plain-words check/);
  assert.equal(t.stateOf('w1'), 'rewrite');
  assert.equal(isOwnersTurn({ state: 'waiting', ownerStop: 'rewrite' }), false);
  let pushed = 0;
  assert.equal(t.takeAlert('w1', () => { pushed += 1; }), true, 'the push is held');
  t.check('w1', { question, context: PLAIN });
  assert.equal(t.stateOf('w1'), null);
  assert.equal(pushed, 1, 'the held push goes out');
  assert.match(t.plainOf('w1'), /What happened: the four checks passed/);
});

test('it fails toward the owner: no send, no answer in time, or two send-backs already', async () => {
  const noSend = triage({ rewrite: async () => { throw new Error('pane gone'); } });
  noSend.t.check('w1', { question: 'q', context: 'x', direct: true });
  await tick(); await tick();
  assert.equal(noSend.t.stateOf('w1'), null);
  const slow = triage({ rewriteMs: 5 });
  slow.t.check('w1', { question: 'q', context: 'x', direct: true });
  let pushed = 0;
  slow.t.takeAlert('w1', () => { pushed += 1; });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([slow.t.stateOf('w1'), pushed], [null, 1]);
  const stubborn = triage();
  for (const q of ['q1', 'q2', 'q3']) stubborn.t.check('w1', { question: q, context: 'x', direct: true });
  await tick();
  assert.equal(stubborn.sent.length, 2);
  assert.equal(stubborn.t.stateOf('w1'), null, 'the third is shown as written');
  const mac = triage();
  mac.t.check('mac:laptop', { question: 'q', context: 'x', direct: true });
  assert.equal(mac.t.stateOf('mac:laptop'), null, 'no pane to send to');
});

test('an answered suggestion line is not the owner turn any more', () => {
  const st = { state: 'done', stall: { kind: 'human-attention', status: 'needs-owner' } };
  assert.equal(isOwnersTurn(st), true);
  assert.equal(isOwnersTurn({ ...st, ownerStop: 'answered' }), false);
});

test('the manager questions follow the same rule', () => {
  const ask = { question: 'Pay the hosting invoice or let it lapse?', what: 'The hosting invoice is overdue.', options: ['1 pay the invoice now', '2 let the account lapse'], recommend: '1', floor: 'money', why: 'It spends the owner money.' };
  assert.match(checkAsk(ask).why, /--if-nothing is empty/);
  const full = { ...ask, ifNothing: 'The account is suspended in three days.' };
  assert.deepEqual(checkAsk(full), { ok: true });
  assert.match(checkAsk({ ...full, options: ['1 pay', '2 let the account lapse'] }).why, /option 1 does not say what it does/);
  assert.match(checkAsk({ ...full, what: 'The invoice blocks the deploy.' }).why, /technical words.*deploy/);
});

test('the answer buttons of a plain stop are its own choices, never "Yes, continue", and no AI pick of the technical line', async () => {
  const { deriveButtons } = await import('../public/buttons.js');
  const ownerAsk = 'What happened: x\nYou decide: y\nChoice 1: Keep it open - we close it later\nChoice 2: Close it now - we stop watching\nI recommend: choice 2, because it is quiet\nIf you do nothing: it stays open';
  const d = deriveButtons({ state: 'done', stall: { status: 'needs-owner', question: 'decide whether to keep it' }, triage: null, ownerAsk });
  assert.deepEqual(d.buttons.map((b) => b.id), ['o1', 'o2', 'reply']);
  assert.equal(d.buttons[0].text, 'Choice 1: Keep it open - we close it later');
  assert.equal(d.buttons[1].rec, true);
  assert.ok(!d.buttons[0].rec);
  assert.ok(deriveButtons({ state: 'done', stall: { question: 'x?', forbidden: 'money' }, triage: null, ownerAsk }).buttons[0].confirm, 'a money question still needs the second tap');
});

test('a session that must not be messaged (accepted final) is never sent back to rewrite', async () => {
  const { t, sent } = triage({ canRewrite: () => false });
  t.check('zz-closed', { question: 'accept bug-0000000a?', context: 'STATUS: needs-owner: accept bug-0000000a?', direct: true });
  await tick();
  assert.deepEqual(sent, []);
  assert.equal(t.stateOf('zz-closed'), null);
});

test('the owner turns plain words off (manager.json plainWords off, owner 2026-12-06): nothing is sent back, the stop is shown as written', async () => {
  const { t, sent } = triage({ plainWordsMode: () => 'off' });
  t.check('w-off', { question: 'accept bug-0000000b?', context: 'STATUS: needs-owner: accept bug-0000000b?', direct: true });
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(sent, []);
  assert.notEqual(t.stateOf('w-off'), 'rewrite');
});

// Approved suggestion 11 (2026-12-06): two rules remain, the same question in plain words and no ids or commands. Harness and
// technology words are ordinary English to the owner, so they pass.
test('ids, commands and file paths are refused; harness words and technology names pass', () => {
  for (const [line, word] of [
    ['the freeze is bug-1c1220ef', 'bug-1c1220ef'],
    ['run `integrate request feat/x` first', '`integrate request feat/x`'],
    ['pass --deploy server next time', '--deploy'],
    ['the setting owner_stop_triage is off', 'owner_stop_triage'],
    ['look at /var/log/mycodebox/server.log', '/var/log/mycodebox/server.log'],
    ['open server.js and read the top', 'server.js'],
  ]) {
    const r = checkPlainAsk(PLAIN.replace(/What happened: .*/, `What happened: ${line}.`));
    assert.ok(!r.ok && r.gaps.join(' ').includes(word), `${line} -> ${r.gaps.join('; ') || 'passed'}`);
  }
  for (const fine of ['the done check and the harness sent it back to the lane', 'The API key for your own account ran out', 'Your iPhone and the Apple TV on macOS or tvOS show it on YouTube']) {
    assert.deepEqual(checkPlainAsk(PLAIN.replace(/What happened: .*/, `What happened: ${fine}.`)).gaps, [], fine);
  }
});

test('a manager question: no code in a choice or in why you, and "if you do nothing" reaches the screen, the push and the voice', () => {
  const ask = { question: 'Should we pay the open invoice?', what: 'The hosting invoice is unpaid.\nPaying keeps the site online.',
    options: ['1 pay the invoice now', '2 let the account lapse'], recommend: '1', floor: 'money', why: 'it spends your money', ifNothing: 'the site goes offline next week' };
  const tester = { ...ask, options: ['1 pay invoice int-1a22d48077b382e21 for bug-1c1220ef now', '2 let TASK-276 and T-261130-0cdab9 lapse'] };
  const bad = checkAsk(tester);
  assert.equal(bad.ok, false);
  for (const id of ['int-1a22d48077b382e21', 'bug-1c1220ef', 'TASK-276', 'T-261130-0cdab9']) assert.ok(bad.why.includes(id), `${id}: ${bad.why}`);
  assert.match(checkAsk({ ...ask, why: 'it spends your money for bug-1c1220ef' }).why, /bug-1c1220ef/);
  // the stored record keeps it on the second line of `what`, which the card does not show
  for (const rec of [{ ...ask, id: 'Q1', ifNothing: ask.ifNothing }, { ...ask, id: 'Q1', ifNothing: undefined, what: `${ask.what}\nIf you do nothing: ${ask.ifNothing}` }]) {
    assert.equal(askSummary(rec).nothing, 'the site goes offline next week');
    assert.match(askLine(rec), /you decide: Should we pay the open invoice\? .*if you do nothing: the site goes offline next week/);
  }
  assert.equal(askSummary({ question: 'Pay it?' }).decide, '', 'a record with no "what" shows its question once');
  for (const f of ['app.js', 'ask-popup.js']) for (const re of [/If you do nothing: \$\{(?:escapeHtml\(|esc\()?s\.nothing/, /You decide: \$\{(?:escapeHtml\(|esc\()?s\.decide/]) assert.match(readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'), re, f);
});

test('technology names and short forms are technical words; everyday short forms are not', () => {
  // the three suggestions that passed the check (2026-11-30), shortened
  for (const t of ["Set up the profile in the Mac's command-line tools too, so signing doesn't depend on codebox alone.",
    'Convert frames to NV12 on the GPU instead of the CPU. It removes the copy.',
    'Check that all redroid hosts use the file-pipe ("FIFO") screen capture, not the PNG loop.']) assert.ok(jargonIn(t).length, t);
  for (const w of ['GPUs', 'CPUs', 'PNGs', 'FIFOs', 'SDKs', 'ffmpeg', 'ADB', 'adb', 'H264', 'H.264', 'h265']) assert.deepEqual(jargonIn(`The film player would use ${w} less.`), [w], w);
  assert.deepEqual(jargonIn('Add a badge to the address book, adapt the HD picture on floor H of building 264, and keep the feedback short.'), []);
  assert.deepEqual(jargonIn('Save the film as an MP4 for your TV, your PS5 and your Mac. See https://example.com/PNG'), []);
});

test('labels joined into a bullet on the pane are still found (int-wordy 2026-12-05)', () => {
  // the pane shows a labelled line written right under a bullet as the wrapped tail of that bullet
  const pane = ['● Summary:',
    '  - Small changes to pages, notes or tests now go live on their own. It worked 3 times today.',
    '  - Long agent closing text still shows in full in the reader. What happened: the long',
    '    closing text is still shown in full. You decide: should the reader show only the summary and status, and fold the rest?',
    '    Choice 1: yes, fold it - you see the short part and tap to open the rest. Choice 2: no, keep it all - I make',
    '    agents write shorter closings instead. I recommend: choice 1, because you read on your phone. If you do nothing: the',
    '    closing text stays long, and nothing else changes.',
    '', '  Verification:', '  STATUS: needs-owner: fold the rest?'].join('\n');
  const r = checkPlainAsk(pane);
  assert.deepEqual(r.gaps, []);
  assert.equal(r.ask.choices.length, 2);
  assert.match(r.ask.decide, /^should the reader show only the summary/);
  // a sentence that only uses the words, with no colon, is not split
  const prose = checkPlainAsk('Summary:\nWhat happened: it broke and whatever you decide we keep it.\nYou decide: keep?\nChoice 1: yes keep it now\nChoice 2: no drop it now\nI recommend: choice 1, because x\nIf you do nothing: it stays\n\nSTATUS: needs-owner: keep?');
  assert.match(prose.ask.happened, /whatever you decide we keep it\.$/);
});

test('a bulleted Summary is accepted as written, not forced into labelled lines (owner 2026-12-06)', () => {
  const BULLETS = `Summary:
• The Pi is off the network: no answer and no Raspberry Pi on a full scan.
• So it cannot run the player, and nothing can appear on the screen.
• Please check the Pi: power light, power cable, network light, then power it on.
STATUS: needs-owner: check the Pi?`;
  const r = checkPlainAsk(BULLETS);
  assert.deepEqual(r.gaps, []);
  assert.equal(r.ask.sum.bulleted, true);
  assert.match(plainAskText(r.ask), /^• The Pi is off the network/);
  // what is still checked: a word the owner cannot look up, and the length cap
  assert.match(checkPlainAsk(BULLETS.replace('The Pi is off the network', 'The Pi is on bug-1c1220ef')).gaps.join(' '), /ids or commands/);
  const long = checkPlainAsk(BULLETS.replace('• So it', `• ${'x'.repeat(420)}\n• So it`));
  assert.match(long.gaps.join(' '), /the block is too long/);
  assert.match(rewriteMessage(long.gaps), /same question under `Summary:`/);
});

test('the send-back asks for the same question in plain words, under the limit', () => {
  const m = rewriteMessage(['x']);
  assert.match(m, /the same question under `Summary:`/);
  assert.match(m, /each under 400 characters/);
  assert.match(m, /no ids, codes or commands/);
});

test('owner 2026-12-05: a bare `Summary` header with every label on one row passes; a too-long block names the line', () => {
  const pane = ['Summary',
    'What happened: You made a new environment, but this machine cannot see it yet. You decide: Should I wait and then try a small task? Choice 1: Wait and test - I check again soon and run a tiny task. Choice 2: Look into it together - I check the account and you tell me what the site shows. I recommend: choice 1, because a new one takes a few minutes. If you do nothing: it stays unused.',
    '', 'STATUS: needs-owner: confirm the environment'].join('\n');
  const r = checkPlainAsk(pane);
  assert.deepEqual(r.gaps, []);
  assert.equal(r.ask.lines.length, 6);
  const long = checkPlainAsk(pane.replace('cannot see it yet.', `cannot see it yet ${'and more '.repeat(45)}.`));
  assert.match(long.gaps.join(' '), /the block is too long: line 1 \("What happened: [^"]*…"\) is \d+ characters, the most is 400/);
  assert.match(checkPlainAsk('no block\nSTATUS: needs-owner: x').gaps[0], /no `Summary:` line \(write `Summary:` alone on its own row/);
});

test('owner 2026-12-14: five clear bullets of up to 365 characters are not sent back; a wall of text still is', () => {
  const row = (n) => `• ${'Web lookup questions need a live web search and the first model cannot search. '.repeat(5).slice(0, n)}`;
  const ok = checkPlainAsk(['Summary:', row(365), row(232), row(245), row(150), row(225), 'STATUS: needs-owner: add credit?'].join('\n'));
  assert.deepEqual(ok.gaps, []);
  const wall = checkPlainAsk(['Summary:', row(380), row(380), row(380), row(380), row(380), 'STATUS: needs-owner: add credit?'].join('\n'));
  assert.match(wall.gaps.join(' '), /the block is too long: it has \d+ characters, the most is 1600/);
});
