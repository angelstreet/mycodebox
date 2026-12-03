// Every automatic sender, not only /api/send, keeps off what only a person answers (draft-hold.js personOnly, suggestion 4 of T-261130-560255):
// at a permission prompt a picking key is refused and text waits in the queue; a send that answers a person-only confirm is refused; the owner is untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createDraftHold } from '../draft-hold.js';
import { createSendQueue } from '../send-queue.js';
import { tmp } from './helpers-tmp.js';

const setup = (state) => {
  const queue = createSendQueue({ file: join(tmp('draft-hold-po-'), 'send-queue.json') });
  const events = [];
  const hold = createDraftHold({ hasDraft: async () => false, queue, log: (e) => events.push(e), personOnly: async () => state.only });
  return { queue, events, hold };
};

test('at a permission prompt: harness text waits in the queue, every key is refused, the owner passes', async () => {
  const state = { only: 'a permission prompt' };
  const { queue, events, hold } = setup(state);
  const out = await hold.text('s', { by: 'harness', keys: 'integration merged' });
  assert.equal(out.queued, true); assert.equal(out.held, 'permission');
  assert.equal(queue.list('s')[0].keys, 'integration merged');
  assert.equal(events.at(-1).why, 'permission');
  const auto = await hold.text('s', { keys: 'continue' });   // no `by`: automatic
  assert.equal(auto.held, 'permission');
  for (const key of ['Enter', '1', '2', 'y', 'Space', 'Escape', 'Up', 'Down', 'Left', 'Right', 'C-c']) {
    await assert.rejects(hold.key('s', key, 'manager'), (e) => e.status === 409 && e.reason === 'a permission prompt' && /only the owner answers/.test(e.message), key);
  }
  await assert.rejects(hold.key('s', 'Enter'), /permission prompt/);   // quota-resume and other automatic keys
  state.only = null;
  for (const key of ['Escape', 'Up', 'Down', 'C-c']) await hold.key('s', key, 'manager');   // a draft, not a menu: these do not submit it
  state.only = 'a permission prompt';
  await assert.rejects(hold.text('s', { by: 'manager', keys: '' }), /permission prompt/, 'a bare Enter');
  await assert.rejects(hold.text('s', { by: 'manager', keys: 'x', queueId: 'q1' }), (e) => e.reason === 'a permission prompt', 'the queue keeps its entry');
  assert.equal(await hold.text('s', { by: 'owner', keys: '1' }), null);
  await hold.key('s', '1', 'owner');
  state.only = null;
  assert.equal(await hold.text('s', { by: 'harness', keys: 'later note' }), null, 'prompt gone: typed now');
});

test('a person-only confirm: the answer is refused, never queued', async () => {
  const { queue, events, hold } = setup({ only: 'a person-only confirm' });
  await assert.rejects(hold.text('s', { by: 'manager-agent', keys: 'yes' }), (e) => e.status === 409 && e.reason === 'a person-only confirm');
  await assert.rejects(hold.key('s', '1', 'manager'), /person-only confirm/);
  assert.equal(queue.list('s').length, 0);
  assert.equal(events[0].type, 'send-refused');
  assert.equal(await hold.text('s', { by: 'owner', keys: 'yes' }), null);
});
