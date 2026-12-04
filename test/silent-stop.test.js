// A token ask is silent (owner 2026-12-04): the needs-you dialogue must not pop up when the session has no token
// (a credential only the owner holds, or no tokens left). No phone push, no answer popup, no voice reading.
// Temp state dir and synthetic wording only.
import test from 'node:test';
import assert from 'node:assert/strict';

import { credentialAsk, noTokensLeft, silentStop } from '../silent-stop.js';
import { createPush, createAlerts, TIER_DEFAULTS } from '../push.js';
import { buildQueue } from '../public/ask-model.js';
import { tmp as mkTmp } from './helpers-tmp.js';

const quiet = { error() {} };
const tmp = () => mkTmp('silent-stop-');

test('an ask that names nothing but a credential is silent', () => {
  assert.equal(credentialAsk('Grok test details and GitHub token for Boards'), true);
  assert.equal(silentStop('Grok test details and GitHub token for Boards'), true);
  assert.equal(credentialAsk('I need the OpenAI API key to continue'), true);
  assert.equal(credentialAsk('the .env file is missing'), true);
});

test('a mixed ask or a plain decision is not silent', () => {
  assert.equal(credentialAsk('Should I deploy the app and give me the GitHub token?'), false, 'a deploy ask stays loud');
  assert.equal(credentialAsk('Should I merge the branch?'), false);
  assert.equal(silentStop('Should I merge the branch?'), false);
  assert.equal(credentialAsk(''), false);
});

test('a session with no tokens left is silent, a money ask is not', () => {
  assert.equal(noTokensLeft("You've hit your usage limit"), true);
  assert.equal(noTokensLeft('API Error: rate limit reached'), true);
  assert.equal(noTokensLeft('Credit balance is too low'), true);
  assert.equal(noTokensLeft('add credit for the API'), false, 'money is the owner decision');
  assert.equal(noTokensLeft('the deploy needs the production secret'), false);
  assert.equal(silentStop("You've hit your usage limit"), true);
});

test('every wording Claude Code prints for a limit stop is silent (the harness reads them itself)', () => {
  assert.equal(noTokensLeft('Claude usage limit reached. Your limit will reset at 5pm'), true);
  assert.equal(noTokensLeft('5-hour limit reached · resets 3pm'), true);
  assert.equal(noTokensLeft('Weekly limit reached'), true);
  assert.equal(noTokensLeft("You've hit your weekly limit · resets Nov 21, 2pm (UTC)"), true);
  assert.equal(noTokensLeft("You're out of extra usage credits"), true);
  assert.equal(silentStop('Claude usage limit reached'), true);
  assert.equal(noTokensLeft('the deploy needs a rebuild'), false, 'a rebuild is not a token');
});

test('another provider says it the same way', () => {
  assert.equal(noTokensLeft('API Error: 429 insufficient_quota'), true);
  assert.equal(noTokensLeft("You've exceeded your current quota"), true);
  assert.equal(noTokensLeft('your quota is exhausted'), true);
  assert.equal(noTokensLeft('add 10 credits to the OpenAI account'), false, 'buying tokens is the owner decision');
});

test('a silent alert is recorded, never sent, never digested, and the manager event still fires', async () => {
  const push = createPush({ stateDir: tmp(), log: quiet, hidden: (item) => !!item?.silent });
  const fired = [];
  let ntfy = 0;
  const { alert, pendingDigest } = createAlerts({
    push, ntfyTopic: 'topic', ntfyUrl: 'http://ntfy.test', fetchImpl: async () => { ntfy++; return { ok: true }; }, log: quiet,
    tiering: { config: () => TIER_DEFAULTS, managerSessions: () => [] }, onFired: (e) => fired.push(e.key),
  });
  assert.equal(alert('s1:asks', { title: 's1 asks you', body: 'Grok test details and GitHub token for Boards', silent: true }), true);
  assert.deepEqual(fired, ['s1:asks'], 'the manager still gets the event');
  assert.equal(pendingDigest().length, 0, 'no digest slot');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ntfy, 0, 'nothing reaches ntfy');
  assert.equal(push.feedSince(0).length, 0, 'the phone feed never serves it');
  // a loud notice of the same kind still goes out (here: into the digest, as any plain ask does)
  assert.equal(alert('s2:asks', { title: 's2 asks you', body: 'pick one of the two' }), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pendingDigest().length, 1, 'the loud one waits for the digest');
  assert.deepEqual(pendingDigest().map((p) => p.key), ['s2:asks']);
});

test('the answer popup queue skips a silent stop', () => {
  const statuses = {
    s1: { state: 'done', stall: { id: 'a1', case: 'owner_decision', status: 'needs-owner' }, triage: { id: 't1', state: 'done' } },
    s2: { state: 'done', stall: { id: 'a2', case: 'owner_decision', status: 'needs-owner' }, triage: { id: 't2', state: 'done' }, silent: true },
  };
  const sessions = [{ name: 's1' }, { name: 's2' }];
  assert.deepEqual(buildQueue(statuses, {}, sessions, []).map((i) => i.name), ['s1'], 'the silent stop never enters the popup queue');
});
