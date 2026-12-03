// Owner 2026-12-03: a needs-manager that asks for a reversible, non-floor step the session can do itself is bounced once; a hard floor never is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { fixableNeedsManagerOf, fixableNeedsManagerMessage, blockedOrUnknownStatus } from '../status-honesty.js';
import { createDoneCheck } from '../done-check.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const nm = (t) => `text\n\nSTATUS: needs-manager: ${t}`;

test('reversible asks are fixable: restore, reattach, retry, re-request, cancel own superseded request, delete own branch', () => {
  for (const t of ['please restore the live checkout with git checkout main', 'reattach the detached HEAD', 'the lane returned my merge, please retry the deploy',
    're-request int-123 for me', 'cancel my superseded integration request', 'delete its own branch feat/x after the merge']) {
    const f = fixableNeedsManagerOf(nm(t)); assert.ok(f, t); assert.ok(f.asks.length);
    assert.equal(blockedOrUnknownStatus(nm(t)), true);
  }
  assert.match(fixableNeedsManagerMessage(fixableNeedsManagerOf(nm('retry the deploy'))), /do it now and do not wait for the manager/);
});

test('hard floors are never bounced, whatever the verb: money, credentials, customers, publishing, deleting data, physical, approval policy', () => {
  for (const t of ['retry the payment of the invoice', 'restore the password / credentials in .env', 'a customer asks to re-run the report', 'publish it, then retry',
    'delete the database table and re-run', 'power-cycle the device and retry', 'change the deploy approval policy and retry', 'only the owner can restore this']) {
    assert.equal(fixableNeedsManagerOf(nm(t)), null, t);
  }
});

test('a real decision, a failed fix, an accept_final request and other STATUS words are not bounced', () => {
  assert.equal(fixableNeedsManagerOf(nm('which of the two designs do you prefer?')), null);
  assert.equal(fixableNeedsManagerOf(nm('I tried git checkout main: it failed with an error')), null);
  assert.equal(fixableNeedsManagerOf(nm('record the accepted final result (accept_final) for retry')), null);
  assert.equal(fixableNeedsManagerOf('STATUS: waiting: retry later'), null);
  assert.equal(fixableNeedsManagerOf('STATUS: done — retry works'), null);
});

async function run(t, text, mode = 'live') {
  const dir = makeTmp('fixable-nm-'); t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const sent = [];
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('no git'); }, listDone: async () => [], listSessions: async () => [], liveNames: async () => ['a'], mode: () => 'live',
    log: { error() {} }, pressure: () => ({ loadPerCore: 0.2, ramAvailPct: 60 }), send: async (n, m) => { sent.push([n, m]); },
    listBlocked: async () => [{ name: 'a', text }], blockedMode: () => mode });
  await w.tick(); await w.tick(); await w.tick(); w.stop();
  return sent;
}

test('done-check sends a reversible needs-manager back to the session exactly once; a floor one is left to the manager; dry only journals', async (t) => {
  const sent = await run(t, nm('the live checkout is detached, please restore it with git checkout main'));
  assert.equal(sent.length, 1); assert.equal(sent[0][0], 'a'); assert.match(sent[0][1], /can do yourself/);
  assert.equal((await run(t, nm('restore the credentials in .env'))).length, 0);
  assert.equal((await run(t, nm('please restore the checkout'), 'dry')).length, 0);
});
