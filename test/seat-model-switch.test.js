import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMove, moveOptions } from '../unified-seats.js';
import { closeLocalDialog } from '../parking.js';
import { createMoveTransaction } from '../move-transaction.js';

const models = ['MiniMax-M4', 'MiniMax-M3[1m]'];
const seat = { id: 'minimax:main', provider: 'minimax', mode: 'gateway', executor: 'anthropic-compatible-login', billing: 'subscription', models, features: { effort: [] }, featureEnabled: true, configuredEnabled: true, available: true, label: 'MiniMax' };
const registry = { featureEnabled: true, seats: [seat] };

test('the same MiniMax seat with another model is a move, the same model is not', () => {
  const v = validateMove(registry, { from: seat.id, to: seat.id, model: 'MiniMax-M3[1m]', currentModel: 'MiniMax-M4' });
  assert.equal(v.transition, 'stop-and-resume');
  assert.equal(v.selected.model, 'MiniMax-M3[1m]');
  assert.equal(validateMove(registry, { from: seat.id, to: seat.id, model: 'MiniMax-M4', currentModel: 'MiniMax-M4' }).noop, true);
  const [row] = moveOptions(registry, { currentSeat: seat.id, currentModel: 'MiniMax-M4' });
  assert.deepEqual([row.current, row.models, row.defaultModel], [true, models, 'MiniMax-M4']);
});

test('the move transaction runs a same-seat model change', async () => {
  const calls = [];
  let pid = 1;
  const tx = createMoveTransaction({ effects: {
    identity: async () => ({ processId: pid }), isBusy: async () => null, collectRecovery: async () => ({}),
    stop: async () => { calls.push('stop'); pid = null; }, snapshot: async () => ({ processes: pid ? [{ processId: pid }] : [] }),
    start: async (n, t) => { calls.push(`start ${t.model}`); pid = 2; }, verify: async () => ({ ok: true, processId: 2 }), restore: async () => {},
  } });
  const out = await tx.request({ session: 's', from: seat.id, to: seat.id, model: 'MiniMax-M3[1m]', idempotencyKey: 'k', expectedRevision: 0, plan: { target: { model: 'MiniMax-M3[1m]' } } });
  assert.equal(out.state, 'committed');
  assert.deepEqual(calls, ['stop', 'start MiniMax-M3[1m]']);
});

test('an open /model menu is closed before the stop; a permission prompt is not touched', async () => {
  let escapes = 0;
  const facts = (status, waitingFor, state) => ({ claude: { info: { status, waitingFor } }, state });
  const opts = { escape: async () => { escapes += 1; }, reread: async () => facts('idle', undefined, 'waiting'), waitMs: 1 };
  assert.equal((await closeLocalDialog(facts('waiting', 'dialog open', 'waiting'), opts)).state, 'idle');
  assert.equal(escapes, 1);
  const lagging = { ...opts, reread: async () => facts('idle', undefined, 'working') };
  assert.equal((await closeLocalDialog(facts('waiting', 'dialog open', 'working'), lagging)).state, 'idle');   // seen live 2026-12-06
  escapes = 1;
  const prompt = facts('waiting', 'permission prompt', 'waiting');
  assert.equal(await closeLocalDialog(prompt, opts), prompt);
  assert.equal(escapes, 1);
});
