import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { roundTripsOf, callsOfRecord, createRoundTripScanner } from '../usage/tool-round-trips.js';

const NOW = Date.now();   // the scanner compares file times with the clock
const turn = (calls, at = NOW - 60e3) => ({ at, calls });

test('pure: the tool calls of an assistant message are counted', () => {
  assert.equal(callsOfRecord({ message: { role: 'assistant', content: [{ type: 'text' }, { type: 'toolCall', name: 'bash' }] } }), 1);
  assert.equal(callsOfRecord({ message: { role: 'assistant', content: [{ type: 'toolCall' }, { type: 'toolCall' }, { type: 'toolCall' }] } }), 3);
  assert.equal(callsOfRecord({ message: { role: 'assistant', content: [{ type: 'text' }] } }), 0);
  assert.equal(callsOfRecord({ message: { role: 'user', content: [{ type: 'toolCall' }] } }), 0);
  assert.equal(callsOfRecord({}), 0);
});

test('pure: a session that issues one call per turn is a finding', () => {
  const turns = Array.from({ length: 30 }, () => turn(1));
  const f = roundTripsOf(turns);
  assert.ok(f, 'the session is reported');
  assert.equal(f.kind, 'single-call-turns');
  assert.equal(f.turns, 30);
  assert.equal(f.calls, 30);
  assert.equal(f.single, 30);
  assert.equal(f.savedCalls, 0, 'nothing to save: every turn is one call');
  assert.match(f.detail, /30 of 30 turns issued one call/);
});

test('pure: a session that batches is not a finding', () => {
  const turns = Array.from({ length: 30 }, (_, i) => turn(i % 3 === 0 ? 1 : 3));
  assert.equal(roundTripsOf(turns), null, 'the share of single-call turns is under the line');
});

test('pure: a small session is not judged', () => {
  assert.equal(roundTripsOf(Array.from({ length: 5 }, () => turn(1))), null, 'too few turns');
  assert.equal(roundTripsOf([]), null);
});

test('pure: the finding counts the calls a batched turn would have saved', () => {
  const turns = [...Array.from({ length: 30 }, () => turn(1)), ...Array.from({ length: 10 }, () => turn(4))];
  const f = roundTripsOf(turns);
  assert.ok(f, 'three turns of four are single-call turns: over the line');
  assert.equal(f.turns, 40);
  assert.equal(f.calls, 70);
  assert.equal(f.single, 30);
  assert.equal(f.maxCalls, 4);
  assert.equal(f.savedCalls, 30, 'one turn would have carried them all');
});

test('the scanner reads the MiniMax session files and names the session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mmrt-'));
  const dir = join(root, '2026', '12', '03', '20-00-00-000-session_bXZzXzUyZTIwNjIzNzM1ZDRi');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ sessionId: 'mvs_52e20623735d4bc88a615169a0e0dc04' }));
  const lines = [];
  for (let i = 0; i < 25; i++) {
    lines.push(JSON.stringify({ message: { role: 'assistant', content: [{ type: 'toolCall', name: 'bash' }] }, timestamp: NOW - 60e3 }));
  }
  lines.push(JSON.stringify({ message: { role: 'assistant', content: [{ type: 'toolCall' }, { type: 'toolCall' }] }, timestamp: NOW - 60e3 }));
  lines.push(JSON.stringify({ message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }, timestamp: NOW - 60e3 }));
  writeFileSync(join(dir, 'messages.jsonl'), lines.join('\n') + '\n');

  const s = await createRoundTripScanner({ root, now: () => NOW })();
  assert.equal(s.length, 1);
  assert.equal(s[0].session, 'mvs_52e20623735d4bc88a615169a0e0dc04');
  assert.equal(s[0].turns, 26);
  assert.equal(s[0].calls, 27);
  assert.ok(s[0].share > 0.9);
});
