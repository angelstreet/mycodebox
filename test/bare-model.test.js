import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelUsedOf } from '../conversation.js';

const fileWith = async (...models) => {
  const f = join(await mkdtemp(join(tmpdir(), 'bare-model-')), 's.jsonl');
  await writeFile(f, models.map((model) => JSON.stringify({ message: { model } })).join('\n'));
  return f;
};

test('modelUsedOf names the last real model the way the footer does', async () => {
  assert.equal(await modelUsedOf(await fileWith('claude-sonnet-5-5', 'claude-opus-5-5', '<synthetic>')), 'Opus 5.5');
  assert.equal(await modelUsedOf(await fileWith('claude-haiku-5-20260101')), 'Haiku 5');
  assert.equal(await modelUsedOf(await fileWith('MiniMax-M3[1m]')), 'MiniMax-M3[1m]');
  assert.equal(await modelUsedOf('/nonexistent'), null);
});
