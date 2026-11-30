// A settings save keeps what the config file got since the server read it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepDiskKeys } from '../config-write.js';

test('a later settings save does not undo a hand edit made since the server read the file', () => {
  const memory = { autoSend: true, delayMs: 5, switchKey: { on: true }, handKey: 1 };   // as read at start
  const disk = { autoSend: true, switchKey: { on: false }, testerWorker: { on: true } };   // edited since
  assert.deepEqual(keepDiskKeys({ before: memory, after: { ...memory, delayMs: 9 }, disk }),
    { autoSend: true, delayMs: 9, switchKey: { on: false }, testerWorker: { on: true }, handKey: 1 });
  assert.deepEqual(keepDiskKeys({ before: memory, after: memory, disk: null }), memory);
});
