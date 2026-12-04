import test from 'node:test';
import assert from 'node:assert/strict';
import { sweep, format } from '../scripts/heavy-sweep.js';

const H = 3600e3, NOW = 1_800_000_000_000;
const row = (label, ts, cache_read, extra = {}) => ({ agent: 'claude', session: label, label, ts, usage: { cache_read }, ...extra });

test('sweep counts distinct sessions per line pair, skips manager and error rows', () => {
  const rows = [
    ...Array.from({ length: 600 }, (_, i) => row('vol', NOW - 2 * H - i * 1000, 400e3)),   // 240M in one window, no call over 500k
    row('ctx', NOW - 3 * H, 600e3),
    row('quiet', NOW - 3 * H, 100e3),
    { ...row('mgr', NOW - 3 * H, 900e6), agent: 'manager' },
    row('err', NOW - 3 * H, 900e6, { error: true }),
  ];
  const r = sweep(rows, NOW, { days: 1, stepH: 6, vols: [200e6, 400e6], ctxs: [500e3] });
  assert.equal(r.sessions, 3);
  assert.equal(r.table[200e6][500e3], 2, 'vol and ctx fire at 200M / 500k; quiet, manager and error do not');
  assert.equal(r.table[400e6][500e3], 1, 'only the 600k session at a 400M volume line');
  assert.equal(r.volOnly[200e6], 1);
  assert.equal(r.ctxOnly[500e3], 1);
  assert.match(format(r, { days: 1 }), /3 sessions in the ledger/);
});
