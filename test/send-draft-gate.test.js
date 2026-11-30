// Nothing automatic types into a box that holds a person's draft, also when status.stall (built after a finished turn only) is null.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSendQueue, planSend } from '../send-queue.js';
import { tmp } from './helpers-tmp.js';

const fresh = { state: 'idle', stall: null };

test('when:idle queues while the live pane shows a draft, and delivers once it is gone', async () => {
  assert.equal(planSend({ when: 'idle', ctx: { status: fresh, draft: true } }).mode, 'queue');
  assert.equal(planSend({ when: 'idle', ctx: { status: fresh, draft: false } }).mode, 'send');
  const q = createSendQueue({ file: join(tmp('send-draft-gate-'), 'q.json') });
  q.enqueue({ session: 's', keys: 'example message', by: 'tester' });
  let typed = true; const sent = [];
  const tick = () => q.tick({ status: () => fresh, hasDraft: async () => typed, deliver: async (s, e) => sent.push(e.keys) });
  await tick();
  assert.deepEqual([sent.length, q.pending('s')], [0, 1]);
  typed = false; await tick();
  assert.deepEqual([sent, q.pending('s')], [['example message'], 0]);
});

test('server.js gates every automatic send on the live pane', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  // the send queue waits on a draft and, since suggestion 4, on a permission prompt too
  assert.match(src, /hasDraft: async \(s\) => \(await liveDraft\(s\)\) \|\| !!permissionPrompt\(/);
  assert.match(src, /draft: !!when && await liveDraft\(session\)/);
  assert.match(src, /canForce: async [^\n]*await liveDraft\(session\)/);
  assert.equal(src.match(/canSend: [^\n]*canNote\(/g).length, 3);
  assert.doesNotMatch(src, /if \(!noteAllowed\(/);
});
