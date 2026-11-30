// A step only the owner can do reads "needs you" and can be filed as an owner question (2026-11-30). All names are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FLOORS, checkAsk, asksOwnerForValue, fileAsk, appendRecord } from '../owner-asks.js';
import { ownerStepOf, personOnlyStep, asksBySource, createOwnerStep } from '../owner-step.js';
import { displayState, managerReasonOf } from '../public/state.js';
import { isOwnersTurn, buildQueue, unattachedAsks } from '../public/ask-model.js';
import { tmp } from './helpers-tmp.js';

// ---- the filing gate ----
// The manager's real command of 2026-11-30 13:48:34Z, text unchanged (only the session names are fakes). A trimmed copy stood here
// first and passed while the real one stayed refused (tester reopen): do not edit this wording to suit the gate.
const XCODE = {
  session: 'manager:w1', source: 'w1', floor: 'credentials',
  recommend: '1 - you already said yes to the simulator; only this step is left before the first build',
  question: 'Please install Xcode 26 on your Mac so we can build the Apple TV app in the free simulator, then reply: done, or later.',
  what: 'On your Mac, download Xcode 26 from developer.apple.com/download/all with your free Apple ID, put it in Applications, open it once, accept the terms, type your Mac password and select tvOS. About 20 minutes. Your Mac cannot run the newest Xcode without a macOS update; Xcode 26 runs as is.',
  options: ['1 Done, I installed it', '2 I will do it later'],   // was '2 Later': since the plain-words rule an option says what it does
  ifNothing: 'Nothing changes until you answer.',
  why: 'It needs your Apple ID sign-in and your Mac password; agents must not use either.',
};

test('the live Xcode question passes the gate with no --searched', () => {
  assert.deepEqual(checkAsk(XCODE), { ok: true });
  assert.deepEqual(checkAsk({ ...XCODE, floor: 'owner_fact', why: 'Only you can do this: it is your personal Mac.' }), { ok: true });
});

test('the owner typing their own password on their own device is not a value request, under every floor', () => {
  for (const t of [
    'Type your Mac password.', 'Open the installer, type your Mac password and select tvOS.', 'Enter your Apple ID password when Xcode asks.',
    'Enter your Apple ID and password when asked.', 'Type your iPhone passcode on your iPhone, then tap Trust.',
    'Enter your Google account password when the phone asks for it.', 'Type your Windows password yourself, then click Yes.',
    'Type your Mac password. | 1 - Done, I installed it | 2 - Later',
  ]) {
    assert.equal(asksOwnerForValue(t), false, t);
    assert.equal(asksOwnerForValue(t, { secretOnly: true }), false, t);
  }
});

test('the exemption lets no secret or value request through', () => {
  for (const t of [
    'Type your Mac password into the chat.', 'Type your Mac password here.', 'Type your Mac password in the box below.',
    'Type your Mac password, then send it to me.', 'Type your Mac password. Then reply with it.', 'Type your Mac password and tell us what it is, then paste it.',
    'Enter your Apple ID password in the .env file.', 'Open the repository secrets on GitHub. Enter your Apple ID password.',
    'Open the settings page. Enter your Google account password.', 'Type your Mac password so the session can use it.',
    'For the script, type your Mac password.', 'Send me a reply: type your Mac password.', 'Type your Mac password. Add the same to the config.',
    'Type your Mac password, then do the install. Put that into FAKE_FIELD.', 'Type your Mac password and select tvOS, then add FAKE_INGEST_TOKEN there.',
    'Type your Mac password. Also paste the Stripe key.', 'Type your Mac password when you reply.', 'Enter your password.', 'Type your router password.',
    'Type your Mac password; I need it.', 'Type your Mac password, which we will record.', 'Type your Mac password. We want it for later.',
    'Type your Mac password. The runner will use that.', 'Type your Mac password | 1 Done, here it is', 'Type your Mac password. Then text it over.',
    'Type your Mac password, then email it.', 'Type your Mac password. Also write the password below.', 'Enter your computer password, then the API key.',
    'Enter your Apple ID app token.', 'Give me your Mac password.', 'Paste your Mac password.', 'What is your Mac password?', 'We need your Mac password.',
  ]) {
    assert.equal(asksOwnerForValue(t), true, t);
    assert.equal(asksOwnerForValue(t, { secretOnly: true }), true, t);
  }
});

test('hand-over wordings no list foresaw stay refused: the exemption knows only its own steps (tester, 2026-11-30)', () => {
  for (const t of [
    'Type your Mac password. Then DM it over.', 'Type your Mac password. Then WhatsApp it over.', 'Type your Mac password. Pass it on.',
    'Type your Mac password. Leave it in the notes.', 'Enter your Google account password. Submit it.',
    'On the signup page of the build service, enter your Apple ID password.', 'Type your Mac password. Mail a copy over.',
    'Type your Mac password. The password goes in the box.', 'Type your Mac password and press Send.', 'Type your Mac password. Do the same for Claude.',
    'Reply with your iPhone passcode.', 'Reply with your iPhone PIN.', 'Type your Mac password. Zorb it across.', 'Type your Mac password, then reply.',
    'Type your Mac password and select tvOS and shout it.', 'Open the build service. Type your Mac password.', 'Type your Mac password when the form asks.',
    'Type your Mac password. | 1 - Done | 2 - DM it', 'Please install Xcode on your Mac so we can read the password. Type your Mac password.',
  ]) {
    assert.equal(asksOwnerForValue(t), true, t);
    assert.equal(asksOwnerForValue(t, { secretOnly: true }), true, t);
    const r = checkAsk({ ...XCODE, what: t });
    assert.equal(r.ok, false, t);
  }
});

test('telling us a secret is a handover too, without any of the usual verbs (bug-f4395afe)', () => {
  for (const t of [
    'Text me your Mac password. About 5 minutes.', 'Message me your password.', 'DM me your PIN.', 'Email me the passcode.', 'Show me your recovery code.',
    'Dictate your Mac password.', 'Read out your iPhone passcode.', 'Read your PIN out to me.', 'Whisper your password.', 'WhatsApp us the API token.',
  ]) {
    assert.equal(asksOwnerForValue(t), true, t);
    assert.equal(asksOwnerForValue(t, { secretOnly: true }), true, t);
  }
  for (const t of ['Show me the token policy.', 'Text me when the install is finished.', 'The page can show the password field.', 'Read the password rules page.']) {
    assert.equal(asksOwnerForValue(t), false, t);
  }
});

test('the same ask in another word order, or with the secret named first, is a handover too', () => {
  for (const t of [
    'Text your Mac password to me.', 'Read your passcode out to me.', 'Forward your API token to us.', 'Your Mac password: text it to me.',
    'Your phone PIN, dictate it to us.', 'It needs your Mac password; text me it.', 'Read it out: your iPhone passcode.',
    'Dictate to me your Mac password.', 'Forward me your password.', 'Hand over your passcode.', 'Slack me the API token.',
  ]) assert.equal(asksOwnerForValue(t, { secretOnly: true }), true, t);
  for (const t of ['Text it to me when the install is finished.', 'Forward the token policy to me.', 'Type your Mac password when asked.']) {
    assert.equal(asksOwnerForValue(t, { secretOnly: true }), false, t);
  }
});

test('real secret asks stay refused through the whole gate, also next to a sign-in step', () => {
  for (const floor of FLOORS.filter((f) => f === 'credentials' || f === 'owner_fact')) {
    const why = floor === 'credentials' ? XCODE.why : 'Only you know this: it is your personal preference.';
    for (const what of [
      `${XCODE.what} Then paste FAKE_UPLOAD_TOKEN into the GitHub secrets.`,
      'On your Mac, type your Mac password. Then send it to me.',
      'Open the settings and add FAKE_INGEST_TOKEN there.',
    ]) {
      const r = checkAsk({ ...XCODE, floor, why, what });
      assert.equal(r.ok, false, what);
      assert.match(r.why, /--searched/);
    }
  }
});

// ---- the card ----
const T = Date.parse('2026-11-30T10:00:00.000Z');
const needsOwner = (question) => ({ case: 'owner_decision', status: 'needs-owner', no_status: false, question, at: new Date(T).toISOString() });
const needsManager = (ask) => ({ case: 'needs_manager', status: 'needs-manager', no_status: false, question: ask, managerAsk: ask, at: new Date(T).toISOString() });
const LIVE = 'please download Xcode 26 (developer.apple.com/download/all, free Apple ID), open it once and tick tvOS, then tell me [1 done / 2 later]';
const row = (stall, extra = {}, asks = []) => { const step = ownerStepOf({ name: 'w1', stall, asks }); return { state: 'done', managerStarted: true, stall, ...(step ? { ownerStep: step } : {}), ...extra }; };
const listOf = (st, asks = []) => buildQueue({ w1: st }, {}, [{ name: 'w1' }], asks).map((i) => i.name);
const ask = (id, dt, open = true, source = 'w1') => ({ id, source, at: T + dt, open });

test('which needs-owner lines only a person can do', () => {
  assert.equal(row(needsOwner(LIVE)).ownerStep, 'line');
  for (const t of [LIVE, 'sign in with your Apple ID on the TV', 'please log in to your own Google account once', 'install the app on your iPhone',
    'unplug the TV for 30 seconds', 'restart the box by hand once', 'hold the power button on the TV remote', 'send the SMS code for the login', 'scan the QR code with the phone']) {
    assert.equal(personOnlyStep(t), true, t);
  }
  for (const t of ['which of the two layouts should I keep?', 'should the test sign in with the lab account or a fake?', 'may I retry the Apple ID lookup?',
    'approve the merge of the retry fix', 'should I edit the file by hand or by script?', 'install the package on the lab Mac?', 'the QR code test fails, retry?']) {
    assert.equal(personOnlyStep(t), false, t);
  }
});

test('a person-only needs-owner stop reads needs you, a technical one still reads needs manager', () => {
  const person = row(needsOwner(LIVE));
  assert.equal(displayState(person), 'waiting');
  assert.equal(managerReasonOf(person), '');
  assert.equal(isOwnersTurn(person), true);
  assert.deepEqual(listOf(person), ['w1'], 'in the needs-you list');
  for (const st of [row(needsOwner('which retry count should I use?')), row(needsManager(LIVE))]) assert.deepEqual([isOwnersTurn(st), listOf(st)], [false, []]);
  assert.equal(displayState(row(needsOwner('which retry count should I use?'))), 'manager');
  assert.equal(displayState(row(needsManager('record your acceptance of the partial result'))), 'manager');
  assert.equal(displayState(row(needsManager(LIVE))), 'manager', 'needs-manager with no question filed: the manager still has to file it');
});

test('an open owner question that covers the stop reads needs you; answered, it is the manager\'s again', () => {
  for (const stall of [needsOwner('which retry count should I use?'), needsManager('the owner must restart the TV')]) {
    assert.equal(displayState(row(stall, {}, [ask('Q9', 60000)])), 'waiting');
    assert.equal(displayState(row(stall, {}, [ask('Q9', 60000, false)])), 'manager');
    assert.equal(displayState(row(stall, {}, [ask('Q9', -60000)])), 'manager', 'an older question about something else');
    assert.equal(displayState(row(stall, {}, [ask('Q9', 60000, true, 'other')])), 'manager', 'another session\'s question');
  }
  assert.equal(displayState(row(needsManager('still waiting for the TV restart (Q9)'), {}, [ask('Q9', -60000)])), 'waiting', 'the stop names the older question');
  assert.equal(displayState(row(needsOwner(LIVE), {}, [ask('Q9', 60000, false)])), 'manager', 'answered: the manager acts on it');
  assert.equal(displayState(row(needsManager('see Q90'), {}, [ask('Q9', -60000)])), 'manager', 'a longer id is another question');
});

test('with a filed question the list holds that question once, not the session too', () => {
  const st = row(needsManager('the owner must restart the TV'), {}, [ask('Q9', 60000)]);
  const filed = [{ id: 'Q9', session: 'manager:w1', source: 'w1', question: 'Please restart the TV.' }];
  assert.equal(st.ownerStep, 'ask');
  assert.equal(displayState(st), 'waiting');
  assert.equal(isOwnersTurn(st), false);
  assert.equal(unattachedAsks(filed, { w1: st }, [{ name: 'w1' }]).length, 1);
  assert.deepEqual(listOf(st, filed), ['ask:Q9']);
});

test('a line the needs-owner check judged technical, or is still reading, stays with the manager', () => {
  for (const ownerStop of ['manager', 'pending', 'proceed']) {
    const st = row(needsOwner(LIVE), { ownerStop });
    assert.deepEqual([displayState(st), isOwnersTurn(st)], ['manager', false], ownerStop);
  }
  assert.equal(displayState(row(needsOwner('which retry count?'), { ownerStop: 'manager' }, [ask('Q9', 60000)])), 'waiting', 'a filed question wins');
});

test('after a server restart the stop has no start time: only an open question on a stop about the owner counts', () => {
  const undated = (stall) => ({ ...stall, at: null });
  assert.equal(displayState(row(undated(needsManager('the owner must restart the TV')), {}, [ask('Q9', 60000)])), 'waiting');
  assert.equal(displayState(row(undated(needsOwner('which retry count should I use?')), {}, [ask('Q9', 60000)])), 'waiting');
  assert.equal(displayState(row(undated(needsManager('record your acceptance of the partial result')), {}, [ask('Q9', 60000)])), 'manager');
  assert.equal(displayState(row(undated(needsManager('the owner must restart the TV')), {}, [ask('Q9', 60000, false)])), 'manager');
  assert.equal(displayState(row(undated(needsOwner(LIVE)), {}, [ask('Q8', -60000, false)])), 'waiting', 'an old closed question does not take over');
});

test('what the manager still has to do keeps reading needs manager; a working or accepted session is unchanged', () => {
  const stall = needsOwner(LIVE);
  for (const extra of [{ state: 'waiting' }, { suggestions: { state: 'open' } }, { state: 'working' }, { acceptedFinal: { by: 'manager-agent' } }]) assert.equal(isOwnersTurn(row(stall, extra)), false, JSON.stringify(extra));
  assert.equal(displayState(row(stall, { state: 'waiting' })), 'manager', 'a live prompt');
  assert.equal(displayState(row(stall, { suggestions: { state: 'open' } })), 'manager');
  assert.equal(displayState(row(stall, { state: 'working' })), 'working');
  assert.equal(displayState(row(stall, { state: 'offline' })), 'offline');
  assert.equal(displayState(row(stall, { acceptedFinal: { by: 'manager-agent' } })), 'done');
  assert.equal(ownerStepOf({ name: 'w1', stall: { case: 'done', status: 'done', question: LIVE }, asks: [ask('Q9', 60000)] }), false, 'no hand-over stop');
});

test('the ledger reader: a filed question covers, its answer ends it, a missing file is no question', async () => {
  const dir = tmp('owner-step-');
  {
    const file = join(dir, 'asks.jsonl'), step = createOwnerStep({ file }), stall = needsManager('the owner must install Xcode');
    assert.equal(step('w1', stall), false);
    const filed = await fileAsk(file, XCODE, { now: new Date(T + 60000) });
    assert.equal(filed.ok, true, filed.why);
    assert.equal(step('w1', stall), 'ask');
    assert.equal(step('w2', stall), false);
    await appendRecord(file, { at: new Date(T + 120000).toISOString(), id: filed.id, state: 'answered', answer: 'done' });
    assert.equal(step('w1', stall), false);
    assert.deepEqual(asksBySource([{ id: 'Q1', state: 'answered' }]), []);
  }
});
