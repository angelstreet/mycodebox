// A credentials ask that has the owner hand over a value must say where an existing copy was searched for (Q340, 2026-11-30).
// All names and strings here are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLOORS, checkAsk, asksOwnerForValue, looksLikeValue, fileAsk } from '../owner-asks.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASK = {
  session: 's1', floor: 'credentials', recommend: '1',
  question: 'Can you add the two test database secrets to the protected area on GitHub?',
  what: 'Open the repository settings and add FAKE_DATABASE_URL and FAKE_INGEST_TOKEN with the same values as today.',
  options: ['1 - I added them', '2 - Leave the old copies for now'],
  ifNothing: 'Nothing changes until you answer.',
  why: 'Until then unmerged code can read the test database login and upload token.',
};
const FOUND = {
  searched: 'FAKE_DATABASE_URL and FAKE_INGEST_TOKEN looked for in the server .env and the CI runner settings',
  whyNotReuse: 'neither place holds a copy of either name',
};

test('an ask for a value with no search is refused, and the refusal says what to do instead', () => {
  const r = checkAsk(ASK);
  assert.equal(r.ok, false);
  assert.match(r.why, /use it yourself, no question/);
  assert.match(r.why, /--searched/);
  assert.match(r.why, /--why-not-reuse/);
  assert.match(r.why, /never print a value/);
});

test('with the search and the reason it passes, and both are kept in the ledger', async () => {
  assert.deepEqual(checkAsk({ ...ASK, ...FOUND }), { ok: true });
  const dir = await mkdtemp(join(tmpdir(), 'owner-ask-'));
  try {
    const file = join(dir, 'asks.jsonl');
    assert.equal((await fileAsk(file, { ...ASK, ...FOUND })).ok, true);
    const rec = JSON.parse((await readFile(file, 'utf8')).trim());
    assert.equal(rec.searched, FOUND.searched);
    assert.equal(rec.whyNotReuse, FOUND.whyNotReuse);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('each half is needed: a setting name, a place, and a reason', () => {
  for (const [bad, re] of [
    [{ whyNotReuse: FOUND.whyNotReuse }, /--searched is empty/],
    [{ ...FOUND, searched: 'we looked in the server .env' }, /names no setting/],
    [{ ...FOUND, searched: 'FAKE_INGEST_TOKEN, we looked around' }, /names no place/],
    [{ searched: FOUND.searched }, /--why-not-reuse does not say/],
    [{ ...FOUND, whyNotReuse: 'cannot' }, /--why-not-reuse does not say/],
  ]) {
    const r = checkAsk({ ...ASK, ...bad });
    assert.equal(r.ok, false);
    assert.match(r.why, re);
  }
});

test('a value in either line is refused and never repeated', () => {
  const fake = 'Fake0Value1Fake2Value3Fake4Value5';
  for (const bad of [{ searched: `FAKE_INGEST_TOKEN=${fake} in .env` }, { whyNotReuse: `the copy ${fake} is too old to use` }]) {
    const r = checkAsk({ ...ASK, ...FOUND, ...bad });
    assert.equal(r.ok, false);
    assert.match(r.why, /looks like a value/);
    assert.ok(!r.why.includes(fake));
  }
  assert.equal(looksLikeValue('postgres://user:fakepass@db.example/x'), true);
  assert.equal(looksLikeValue(FOUND.searched), false);
  assert.equal(looksLikeValue('FAKE_INGEST_TOKEN: server ~/app/.env has none'), false);
});

test('which wordings ask the owner for a value', () => {
  for (const t of [
    'Open the settings and add FAKE_INGEST_TOKEN there.',
    '1 You put an admin key and the date in the settings',
    '2 I provide a valid login, one agent tries once',
    'Enter the new password on the page.',
    'The certificate is needed: I create the certificate and put it on the server',
    'We need your API key to turn the chip on.',
    'You would need to re-enter the two secret values.',
    'Give the session the web login.',
  ]) assert.equal(asksOwnerForValue(t), true, t);
  for (const t of [
    'May I copy the lab login onto the two browser hosts?',
    'The session would create a view-only user with a random password.',
    'The one sign-in with that login (typed through adb) was refused.',
    'Should the old test token be replaced with a new one?',
    'May the old database password be changed?',
    'Send the SMS code for the login when it arrives.',
    'Do not paste any password in chat.',
    'Sign in to the tool once on this box.',
    'I add the firewall rule. The token stays as it is.',
  ]) assert.equal(asksOwnerForValue(t), false, t);
});

test('the tester\'s Q340 rewordings are refused too (copy, upload, save, update, store, a direct question)', () => {
  for (const verb of ['copy', 'upload', 'save']) {
    const r = checkAsk({ ...ASK, question: `Can you ${verb} the two test database secrets into the protected area on GitHub?`,
      what: `Open the repository settings and ${verb} FAKE_DATABASE_URL and FAKE_INGEST_TOKEN with the same values as today.`,
      options: ['1 - I have done it', '2 - Leave the old copies for now'] });
    assert.equal(r.ok, false, verb);
    assert.match(r.why, /--searched/);
  }
  for (const t of ['Please update the password in target.env.', 'Can you store the API key in the settings?', 'What is the web password?']) {
    assert.equal(asksOwnerForValue(t), true, t);
  }
});

test('a reply, a note, a drop or a question about the secret asks for it, under every floor', () => {
  for (const t of ['Reply with the password.', 'What is your password for the router?', 'Write down the token.',
    'Drop the token in the .env file.', 'Respond with your API key.', 'Write out FAKE_INGEST_TOKEN here.']) {
    assert.equal(asksOwnerForValue(t), true, t);
    assert.equal(asksOwnerForValue(t, { secretOnly: true }), true, t);
  }
  for (const t of ['Reply with yes if the old token may be revoked.', 'Reply with 1 or 2.', 'What is the token for?',
    'What is the password policy for guests?', 'Drop the old token.', 'Drop the token column in the database.',
    'Write down the steps for token rotation.', 'May I write down the token name in the doc?', 'I will drop the token into the .env file.',
    'Do not reply with the password.', 'The script writes the token into the settings file.']) {
    assert.equal(asksOwnerForValue(t), false, t);
    assert.equal(asksOwnerForValue(t, { secretOnly: true }), false, t);
  }
});

test('asking leave to do it ourselves stays free', () => {
  for (const t of [
    'May I copy the lab login onto the two browser hosts? | 1 Yes, copy the lab login to both hosts | 2 No, leave it',
    'May a session back up the file and update the token on the lab box?',
    'Option 1: I copy the key already in the server .env into that file.',
    'What is the safest way to store it?',
  ]) assert.equal(asksOwnerForValue(t), false, t);
});

test('a short value after a setting name is refused, ordinary wording is not', () => {
  for (const searched of ['FAKE_PASSWORD is fakepass99 in .env', 'FAKE_TOKEN: Hunt3rFake! in .env', '`fake_pin` set to ab#cd in settings']) {
    for (const base of [ASK, { ...ASK, question: 'May the old test token be replaced?', what: 'A session replaces it on the lab.', options: ['1 yes, replace the old one', '2 no, keep the old one'] }]) {
      const r = checkAsk({ ...base, ...FOUND, searched });
      assert.equal(r.ok, false, searched);
      assert.match(r.why, /looks like a value/);
      assert.ok(!r.why.includes('fakepass99') && !r.why.includes('Hunt3rFake'));
    }
  }
  for (const t of ['FAKE_TOKEN: server ~/app/.env has none', 'FAKE_KEY is missing from vpt-pi4 settings', 'FAKE_LOGIN: vpt-pi4 and stb3 .env', 'FAKE_A_KEY is FAKE_B_KEY there']) {
    assert.equal(looksLikeValue(t), false, t);
  }
});

test('another floor is no way around it when the ask is for a secret', () => {
  const owner = { ...ASK, floor: 'owner_fact', why: 'Only you know this: it is your personal preference.' };
  const r = checkAsk(owner);
  assert.equal(r.ok, false);
  assert.match(r.why, /use it yourself, no question/);
  assert.deepEqual(checkAsk({ ...owner, ...FOUND }), { ok: true });
  for (const t of ['Add the two remote keys to the controller.', 'Please set the price values in the list.', 'You type the 6 digits, and the session finishes the login.']) {
    assert.equal(asksOwnerForValue(t, { secretOnly: true }), false, t);
  }
});

test('no kind of key or secret URL gets through under another floor', () => {
  const things = ['the Stripe key', 'the OpenAI key', 'the signing key', 'the encryption key', 'the MiniMax keys', 'the two keys', 'the SSH key',
    'the FAKE_DATABASE_URL setting value', 'FAKE_REDIS_URL', 'DATABASE_URL', 'the FAKE_SLACK_WEBHOOK_URL value', 'the database URL', 'the connection string',
    'the webhook URL', 'FAKE_GITHUB_PAT', 'the recovery codes', 'the cert', 'the service account file'];
  for (const floor of FLOORS) for (const x of things) assert.equal(asksOwnerForValue(`Can you paste ${x} into the GitHub settings?`, { secretOnly: floor !== 'credentials' }), true, `${floor}: ${x}`);
  const r = checkAsk({ ...ASK, floor: 'owner_fact', question: 'Can you paste the Stripe key into the GitHub settings?', what: 'The runs need it there.', why: 'Only you know this: it is your personal preference.' });
  assert.equal(r.ok, false);
  assert.match(r.why, /--searched/);
  assert.equal(asksOwnerForValue('The controller now sends keys through the blaster.', { secretOnly: true }), false);
  for (const x of ['the remote keys', 'the IR key codes', 'the keyboard shortcut', 'the primary key', 'the key findings', 'FAKE_SERVER_URL', 'the page URL']) {
    assert.equal(asksOwnerForValue(`Can you add ${x} to the list?`, { secretOnly: true }), false, x);
  }
});

test('other credentials asks and other floors need no search', () => {
  assert.equal(checkAsk({ ...ASK, question: 'May the old test token be replaced?', what: 'A session replaces the token on the lab.', options: ['1 yes, replace the old one', '2 no, accept the risk'] }).ok, true);
  assert.equal(checkAsk({ ...ASK, floor: 'owner_fact', question: 'Which room should the test box live in?', what: 'The box moves to the room you name.', options: ['1 put it in the office', '2 put it in the lab'], why: 'Only you know this: it is your personal preference.' }).ok, true);
});

test('both commands take the two flags', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'owner-ask-'));
  const flags = ['ask', '--session', 's1', '--question', ASK.question, '--what', ASK.what, '--options', ASK.options.join('|'), '--recommend', '1', '--floor', 'credentials', '--why', ASK.why, '--if-nothing', ASK.ifNothing];
  const run = (extra) => new Promise((done) => execFile(process.execPath, [join(ROOT, 'scripts', 'owner-ask.js'), ...flags, ...extra],
    { env: { ...process.env, GHOSTY_STATE_DIR: dir, CBSESSION_PARENT: '' } }, (err, stdout, stderr) => done({ code: err ? err.code : 0, stdout, stderr })));
  try {
    const no = await run([]);
    assert.equal(no.code, 2);
    assert.match(no.stderr, /use it yourself, no question/);
    const yes = await run(['--searched', FOUND.searched, '--why-not-reuse', FOUND.whyNotReuse]);
    assert.equal(yes.code, 0, yes.stderr);
    assert.match(yes.stdout, /^Q1/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
