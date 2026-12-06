// The live conversation of a pane (live-conversation.js): the id a resumed session keeps, so its token chip is not
// empty after a resume (owner 2026-12-06: "when i resume a session i should still see left panel the token").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createLiveConversation, codexIdFromArgs, codexConversationId, opencodeIdFromArgs, minimaxIdFromFile, rolloutConversationId } from '../live-conversation.js';
import { tmp } from './helpers-tmp.js';

const MINIMAX_ID = 'mvs_2e8124d7724242dc93b069aa5ccb0726';
const MINIMAX_FILE = `/home/u/.minimax/v2/sessions/2026/11/22/07-11-30-588-session_bXZzXzJlODEyNGQ3NzI0MjQyZGM5M2IwNjlhYTVjY2IwNzI2/messages.jsonl`;

test('codex names the conversation it resumes on the command line', () => {
  assert.equal(codexIdFromArgs('codex --dangerously-bypass-approvals-and-sandbox resume 01a23d23-d236-78d3-b826-05a49b95dd74'), '01a23d23-d236-78d3-b826-05a49b95dd74');
  assert.equal(codexIdFromArgs('codex resume zz-0000'), 'zz-0000');
  assert.equal(codexIdFromArgs('codex --model gpt-6.1-sol'), null);   // a fresh session names none
  assert.equal(codexIdFromArgs(''), null);
});

test('a minimax session file names the conversation it holds', () => {
  assert.equal(minimaxIdFromFile(MINIMAX_FILE), MINIMAX_ID);
  assert.equal(minimaxIdFromFile('/home/u/.minimax/v2/sessions/2026/11/22/plain-folder/messages.jsonl'), null);   // no session_ part
  assert.equal(minimaxIdFromFile(''), null);
  assert.equal(minimaxIdFromFile(null), null);
});

test('the live conversation of a pane is looked up once and kept while the pane lives', async () => {
  let calls = 0;
  const live = createLiveConversation({ codex: async () => { calls++; return 'zz-0000'; }, now: () => calls * 1000 });
  const pane = { pid: 42 };
  assert.equal(await live.liveConversationId('sess', { agent: 'codex', pane }), 'zz-0000');
  assert.equal(calls, 1);
  assert.equal(await live.liveConversationId('sess', { agent: 'codex', pane }), 'zz-0000');   // kept
  assert.equal(calls, 1);
  assert.equal(await live.liveConversationId('sess', { agent: 'claude', pane }), null);       // claude is not looked up here
  assert.equal(await live.liveConversationId('sess', { agent: 'codex', pane: { pid: 43 } }), 'zz-0000');   // another pane: looked up again
  assert.equal(calls, 2);
});

test('an unknown conversation is looked up again later, and a failing lookup never throws', async () => {
  let calls = 0;
  let clock = 0;
  const live = createLiveConversation({ opencode: async () => { calls++; if (calls === 1) throw new Error('no db'); return 'ses_abc'; }, now: () => clock });
  const pane = { pid: 7 };
  assert.equal(await live.liveConversationId('sess', { agent: 'opencode', pane }), null);   // the failure is not a crash
  clock += 1000;
  assert.equal(await live.liveConversationId('sess', { agent: 'opencode', pane }), null);   // still inside the retry window
  clock += 300000;
  assert.equal(await live.liveConversationId('sess', { agent: 'opencode', pane }), 'ses_abc');
  assert.equal(calls, 2);
});

test('a pane without a pid has no conversation', async () => {
  const live = createLiveConversation({ codex: async () => 'zz-0000' });
  assert.equal(await live.liveConversationId('sess', { agent: 'codex', pane: { pid: 0 } }), null);
  assert.equal(await live.liveConversationId('sess', { agent: 'codex' }), null);
});

test('the cache of the panes that are gone does not grow without end', async () => {
  let clock = 0, calls = 0;
  const live = createLiveConversation({ codex: async () => { calls++; return 'zz-0000'; }, now: () => clock, maxEntries: 4 });
  for (let i = 0; i < 40; i++) { await live.liveConversationId(`sess-${i}`, { agent: 'codex', pane: { pid: 100 + i } }); clock += 1000; }
  assert.equal(calls, 40);
  // the entries of the panes that are gone are dropped once the map grows: the old one is looked up again
  clock += 120_000;
  await live.liveConversationId('sess-0', { agent: 'codex', pane: { pid: 100 } });
  assert.equal(calls, 41, 'the entry of a gone pane was dropped');
});

test('opencode names the session it runs on the command line', () => {
  assert.equal(opencodeIdFromArgs('opencode --model claude-sonnet-4-6 -s ses_7f3a91c2b4'), 'ses_7f3a91c2b4');
  assert.equal(opencodeIdFromArgs('opencode --session=ses_00ff11'), 'ses_00ff11');
  assert.equal(opencodeIdFromArgs('opencode --model claude-sonnet-4-6'), null);   // a fresh session names none
  assert.equal(opencodeIdFromArgs(''), null);
});

test('a codex rollout names its conversation the way the tailer reads it', () => {
  const meta = (p) => JSON.stringify({ timestamp: '2026-12-06T10:00:00.000Z', ordinal: 0, type: 'session_meta', payload: p });
  // a plain rollout: session_id and id are the same conversation
  assert.equal(codexConversationId(`${meta({ session_id: 'aaa', id: 'aaa', cwd: '/w' })}\n{"type":"token_usage_record"}`), 'aaa');
  // a forked rollout: session_id is the conversation it came from, id is the fork. The tailer names the trace after
  // the conversation, so the chip follows the same id.
  assert.equal(codexConversationId([
    meta({ session_id: 'orig', id: 'fork', forked_from_id: 'orig', source: { subagent: {} } }),
    meta({ session_id: 'orig', id: 'orig', source: 'vscode' }),
  ].join('\n')), 'orig');
  // the last session_meta wins (the tailer reads the file from its start and keeps the last one)
  assert.equal(codexConversationId([meta({ session_id: 'first' }), meta({ session_id: 'last' })].join('\n')), 'last');
  assert.equal(codexConversationId('not json'), null);
  assert.equal(codexConversationId(''), null);
});

test('the conversation of a codex rollout is read from the file', async () => {
  const dir = tmp('live-conversation');
  const file = join(dir, 'rollout.jsonl');
  const meta = (p) => JSON.stringify({ type: 'session_meta', payload: p });
  writeFileSync(file, `${meta({ session_id: 'conv-1', id: 'conv-1' })}\n${'x'.repeat(100)}\n`);
  assert.equal(await rolloutConversationId(file), 'conv-1');
  // a rollout whose meta was written again at its end (a fork writes the conversation's own meta after its own)
  writeFileSync(file, `${meta({ session_id: 'conv-1', id: 'fork-1' })}\n${'x'.repeat(600 * 1024)}\n${meta({ session_id: 'conv-1', id: 'conv-1' })}\n`);
  assert.equal(await rolloutConversationId(file), 'conv-1');
  assert.equal(await rolloutConversationId(join(dir, 'nope.jsonl')), null);
  assert.equal(await rolloutConversationId(null), null);
});

test('the conversation a pane runs is read from the cache, without reading a file', async () => {
  let calls = 0;
  const live = createLiveConversation({ codex: async () => { calls++; return 'conv-1'; } });
  const pane = { pid: 42 };
  assert.equal(live.cached('sess', { agent: 'codex', pane }), null);   // not known yet
  assert.equal(await live.liveConversationId('sess', { agent: 'codex', pane }), 'conv-1');
  assert.equal(live.cached('sess', { agent: 'codex', pane }), 'conv-1');
  assert.equal(calls, 1);
  // another pane, another conversation
  assert.equal(live.cached('sess', { agent: 'codex', pane: { pid: 43 } }), null);
  assert.equal(live.cached('other', { agent: 'codex', pane }), null);
});

test('a lookup that is still running is not started twice', async () => {
  let calls = 0;
  let release = null;
  const live = createLiveConversation({ codex: async () => { calls++; await new Promise((r) => { release = r; }); return 'conv-1'; } });
  const pane = { pid: 11 };
  const running = live.liveConversationId('sess', { agent: 'codex', pane });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(await live.liveConversationId('sess', { agent: 'codex', pane }), null);   // the first one is still running
  assert.equal(calls, 1);
  release();
  assert.equal(await running, 'conv-1');
  assert.equal(live.cached('sess', { agent: 'codex', pane }), 'conv-1');
  assert.equal(calls, 1);
});
