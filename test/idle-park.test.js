// Auto-park of done, idle sessions (owner 2026-12-30): what is parked, and what never is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idleParkConfig, idleParkRows, idleParkPass, keepReason } from '../idle-park.js';

const now = 10_000_000;
const row = (over = {}) => ({ name: 's', state: 'done', statusKind: 'done', idleSince: now - 46 * 60_000, starter: 'bot:kozy', ...over });

test('45 minutes by default, configurable, can be off', () => {
  assert.deepEqual(idleParkConfig(undefined), { idleMin: 45 });
  assert.deepEqual(idleParkConfig({ idleMin: 90 }), { idleMin: 90 });
  assert.deepEqual(idleParkConfig({ idleMin: 90 }, { GHOSTY_AUTO_PARK_IDLE_MIN: '5' }), { idleMin: 5 });
  assert.equal(idleParkConfig('off'), null);
});

test('a done session idle long enough is parked; owner, waiting, working and young ones are never', async () => {
  const rows = [
    row({ name: 'go' }),
    row({ name: 'owner', ownerStarted: true }),
    row({ name: 'asks', waitingInput: true }),
    row({ name: 'needs', statusKind: 'needs-owner' }),
    row({ name: 'busy', working: true }),
    row({ name: 'young', idleSince: now - 44 * 60_000 }),
    row({ name: 'mgr', manager: true }),
    row({ name: 'raw', starter: 'host' }),
    row({ name: 'lane', pendingLane: true }),
    row({ name: 'idle', state: 'idle' }),
  ];
  const parked = [];
  const out = await idleParkPass({ rows, now, cfg: idleParkConfig(), park: async (n) => parked.push(n) });
  assert.deepEqual(out, ['go']);
  assert.deepEqual(parked, ['go']);
  assert.equal(keepReason(rows[1], { idleMin: 45, now }), 'owner session');
  assert.equal(keepReason(rows[2], { idleMin: 45, now }), 'waiting on input');
});

test('a refused park is logged once and tried again later', async () => {
  const logs = [], seen = new Map();
  const pass = () => idleParkPass({ rows: [row()], now, cfg: { idleMin: 45 }, seen, log: (m) => logs.push(m), park: async () => { throw new Error('holds a lease'); } });
  await pass(); await pass();
  assert.equal(logs.length, 1);
});

test('rows: only local done sessions; the idle clock starts no earlier than a resume; a draft or open lane request shows', () => {
  const status = { a: { state: 'done', doneAt: 100, changeAt: 200 }, d: { state: 'done', stall: { draft: true } }, w: { state: 'working' }, 'mac:x': { state: 'done' } };
  const rows = idleParkRows(status, { pendingLane: ['d'], starterOf: () => 'bot:kozy', ownerStarted: () => false, startOf: (n) => (n === 'a' ? 500 : 0),
    waiting: () => false, working: () => false, statusKind: () => 'done' });
  assert.deepEqual(rows.map((r) => r.name), ['a', 'd']);
  assert.equal(rows[0].idleSince, 500);
  assert.equal(rows[1].waitingInput, true);
  assert.equal(rows[1].pendingLane, true);
});
