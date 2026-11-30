// usage/ingest.js parseClaudeLine counts assistant lines only. Claude Code also writes request snapshots (`api-request-blob`,
// `api-request`) that repeat earlier messages; on 2026-11-30 they were dropped only because they carry no timestamp (0 of 1,802
// kept on real transcripts). These pin the drop on the line type, so a format that adds a timestamp or a usage block to them
// does not double the cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeLine } from '../usage/ingest.js';

const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 };
const assistant = { type: 'assistant', sessionId: 's1', cwd: '/w', timestamp: '2026-11-30T10:00:00.000Z',
  message: { id: 'msg_1', model: 'claude-opus-5-5', role: 'assistant', usage, content: [] } };

test('an assistant line with usage is a record', () => {
  const r = parseClaudeLine(assistant);
  assert.equal(r.id, 'claude:msg_1');
  assert.deepEqual(r.usage, { input: 10, output: 20, cache_read: 300, cache_write_5m: 40, cache_write_1h: 0 });
});

test('a request snapshot is never a record, even with a timestamp and a usage block', () => {
  // the shape seen today: { hash, message: { content, role }, sessionId, type }
  assert.equal(parseClaudeLine({ type: 'api-request-blob', hash: 'h', sessionId: 's1', message: { role: 'assistant', content: [] } }), null);
  for (const type of ['api-request-blob', 'api-request', 'user', 'attachment', 'data-flow-records'])
    assert.equal(parseClaudeLine({ ...assistant, type, hash: 'h' }), null, type);
});
