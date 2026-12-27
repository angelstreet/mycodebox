// public/dock-target.js: the one message bar for bots and sessions (TASK-280, owner 2026-12-06). Which bot the bar targets,
// what it greys for a bot, and what the play button of a bot reply reads. Pure: no DOM, no live state.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../public/dock-target.js';

const bots = [
  { id: 'ops', label: 'Ops', type: 'hermes', status: 'idle', toolsets: ['todo', 'memory', 'vision'] },
  { id: 'busy', label: 'Busy', type: 'hermes', status: 'working', toolsets: ['todo'], runningThreads: ['t1'], maxTurns: 1 },
  { id: 'oc', label: 'OpenClaw', type: 'remote-cli', status: 'idle', disabled: true },
];

test('target switch: the open card\'s bot, else the session (no card, Shared row, disabled or gone bot, multi-send)', () => {
  assert.equal(T.dockBot({ cardBot: 'ops', bots }).id, 'ops');
  assert.equal(T.dockBot({ cardBot: 'busy', bots }).id, 'busy');
  assert.equal(T.dockBot({ cardBot: null, bots }), null);            // card closed: back to the session target
  assert.equal(T.dockBot({ cardBot: 'shared', bots }), null);        // the Shared row is a setup, not a chat
  assert.equal(T.dockBot({ cardBot: 'oc', bots }), null);            // Native / Linked: not built
  assert.equal(T.dockBot({ cardBot: 'gone', bots }), null);
  assert.equal(T.dockBot({ cardBot: 'ops', bots, multi: true }), null);
  assert.equal(T.dockBot(), null);
});

test('bar for a bot: name, keys and multi greyed, attach only with Vision or Files, Send kept on while it answers (queued)', () => {
  assert.deepEqual(T.botBar(bots[0]), { name: 'Ops', send: true, running: false, attach: true, voice: true, keys: false, multi: false });
  const b = T.botBar(bots[1], 't1');
  assert.equal(b.send, true); assert.equal(b.running, true); assert.equal(b.attach, false); assert.equal(b.voice, true);
  const par = { label: 'P', runningThreads: ['t1'], maxTurns: 3 };
  assert.deepEqual(['t1', 't2', null].map((th) => T.botBar(par, th).running), [true, false, false]);
  assert.equal(T.botReadsFiles({ toolsets: ['file'] }), true);
  assert.equal(T.botReadsFiles({ toolsets: [] }), false);
  assert.equal(T.botReadsFiles({ type: 'webhook' }), true);   // a Grok Bot agent downloads the file
  assert.equal(T.botReadsFiles(null), false);
});

test('play: a bot reply reads its Summary lines when it has some, else the reply as plain text; too long = nothing', () => {
  assert.equal(T.botSpeech('Long answer.\n\nSummary:\n- disk is fine\n- nothing to do\n\nVerification: ok'), 'disk is fine. nothing to do.');
  assert.equal(T.botSpeech('# Disk\n**80 %** used on `/`, see [the report](http://x).\n- one\n```\nls\n```'), 'Disk 80 % used on /, see the report. one');
  assert.equal(T.botSpeech(''), '');
  assert.equal(T.botSpeech('x'.repeat(T.SPEAK_MAX + 1)), '');
});
