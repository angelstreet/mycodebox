import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSeat, seatByModel, lastTranscriptModel, seatResumeCommand } from '../resume-seat.js';
import { buildRegistry } from '../unified-seats.js';

const config = { enabled: true, seats: {
  'minimax:main': { enabled: true, mode: 'gateway', executor: 'claude-code-proxy', provider: 'minimax', billing: 'subscription', baseUrl: 'http://127.0.0.1:18765', models: ['MiniMax-M3'], credentialRef: 'env:PROXY' },
  'codex:main': { enabled: true, mode: 'gateway', executor: 'claude-code-proxy', provider: 'codex', billing: 'subscription', baseUrl: 'http://127.0.0.1:18765', models: ['gpt-6-sol'], credentialRef: 'env:PROXY' },
} };
const seats = buildRegistry({ config, credentialPresent: () => true, proxyHealthy: true }).seats;
const SID = '5c2fc4c7-902a-43fd-b76b-5799405a6109';

test('seatByModel: a seat model maps to its seat, a native or unknown model to none', () => {
  assert.equal(seatByModel(seats, 'MiniMax-M3'), 'minimax:main');
  assert.equal(seatByModel(seats, 'minimax/MiniMax-M3'), 'minimax:main');
  assert.equal(seatByModel(seats, 'sonnet'), null);
  assert.equal(seatByModel(seats, 'claude-sonnet-4-6'), null);
  assert.equal(seatByModel(seats, null), null);
});

test('detectSeat: history seat, then committed move, then start model, then conversation model', () => {
  assert.deepEqual(detectSeat({ name: 'a', seats, events: [{ name: 'a', kind: 'session.started', seat: 'codex:main', model: 'gpt-6-sol' }, { name: 'a', kind: 'session.started', model: null }] }).seat, 'codex:main');
  const moves = { sessions: { b: { state: 'committed', request: { to: 'minimax:main', model: 'MiniMax-M3' } }, c: { state: 'failed', request: { to: 'minimax:main' } } } };
  assert.equal(detectSeat({ name: 'b', seats, moves }).via, 'committed move');
  assert.equal(detectSeat({ name: 'c', seats, moves }), null, 'a failed move is not a seat');
  // speed-volume 2026-12-04: started on MiniMax-M3 (no seat field), later plain-resumed with model null
  const ev = [{ name: 'sv', kind: 'session.started', model: 'MiniMax-M3' }, { name: 'sv', kind: 'session.ended', reason: 'vanished' }, { name: 'sv', kind: 'session.started', model: null }];
  assert.equal(detectSeat({ name: 'sv', seats, events: ev }).seat, 'minimax:main');
  assert.equal(detectSeat({ name: 'z', seats, events: [], transcriptModel: 'MiniMax-M3' }).via, 'conversation model');
  assert.equal(detectSeat({ name: 'n', seats, events: [{ name: 'n', kind: 'session.started', model: 'sonnet' }], transcriptModel: 'claude-sonnet-4-6' }), null, 'a native session stays plain');
});

test('lastTranscriptModel reads the last assistant model', () => {
  const t = '{"message":{"model":"claude-x"}}\n{"message":{"model":"MiniMax-M3"}}\n{"message":{"model":"<synthetic>"}}\n';
  assert.equal(lastTranscriptModel(t), 'MiniMax-M3');
});

test('seatResumeCommand: unified launch with the seat tag, model and a spaced --resume', () => {
  const cmd = seatResumeCommand({ seat: seats.find((s) => s.id === 'minimax:main'), name: 'speed-volume', model: 'MiniMax-M3', sessionId: SID, claude: '/h/.local/bin/claude --dangerously-skip-permissions -n speed-volume', stateDir: '/tmp/x' });
  assert.match(cmd, /GHOSTY_UNIFIED_SEAT='minimax:main'/);
  assert.match(cmd, / --model 'MiniMax-M3' --resume 5c2fc4c7-902a-43fd-b76b-5799405a6109$/);
  assert.match(cmd, /-u ANTHROPIC_API_KEY/);
  assert.throws(() => seatResumeCommand({ seat: seats[0], name: 'x', sessionId: 'bad', claude: 'c', stateDir: '/tmp' }));
});
