// The reader's play button reads the reply, the full session or the summary (owner 2026-12-30); long texts go in parts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { speakable, speechParts, PART_MAX } from '../public/audio-source.js';

test('speakable drops code, tool lines and STATUS, and names the prompts', () => {
  const s = speakable('> fix it\n> please\n\n`Bash(ls)`\n## Done\n- see [the report](http://x)\n```\nrm x\n```\n| a | b |\n|---|---|\nSTATUS: done');
  assert.equal(s, 'Prompt: fix it. please. Done. see the report. a, b.');
  assert.equal(speakable(''), '');
});

test('speechParts keeps every word, in parts under the limit, cut at sentence ends', () => {
  const text = 'This is one sentence. '.repeat(400).trim();
  const parts = speechParts(text);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= PART_MAX && p.endsWith('.')));
  assert.equal(parts.join(' '), text);
  assert.deepEqual(speechParts('x'.repeat(25), 10).map((p) => p.length), [10, 10, 5]);
  assert.deepEqual(speechParts(''), []);
});
