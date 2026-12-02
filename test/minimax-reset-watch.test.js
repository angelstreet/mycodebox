// scripts/minimax-reset-watch.sh: one nudge per real reset, none on a stale mirror, none while still exhausted (2026-12-02).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SCRIPT = path.resolve('scripts/minimax-reset-watch.sh');
const NOW = 1796200000;   // epoch s

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-reset-'));
  const mirror = (used, resets, atS = NOW) => fs.writeFileSync(path.join(dir, 'minimax-rate-limits.json'),
    JSON.stringify({ at: atS * 1000, rate_limits: { five_hour: { used_percentage: used, resets_at: resets } } }));
  const tick = () => execFileSync(SCRIPT, [], { env: { ...process.env, GHOSTY_STATE_DIR: dir, MM_WATCH_NOW: String(NOW) } }).toString();
  const events = () => { try { return fs.readFileSync(path.join(dir, 'manager-events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
  return { dir, mirror, tick, events };
}

test('exhausted then back: one quota event, not repeated', () => {
  const s = setup();
  s.mirror(100, NOW + 600); s.tick();
  s.tick();                                  // still exhausted: nothing
  assert.equal(s.events().length, 0);
  s.mirror(3, NOW + 18600); s.tick();
  s.tick();
  const ev = s.events();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].kind, 'quota');
  assert.equal(ev[0].key, `minimax-reset:${NOW + 600}`);
});

test('a window that was never exhausted does not nudge', () => {
  const s = setup();
  s.mirror(40, NOW + 600); s.tick();
  s.mirror(5, NOW + 18600); s.tick();
  assert.equal(s.events().length, 0);
});

test('a stale mirror changes nothing and a missing one does not fail', () => {
  const s = setup();
  s.mirror(100, NOW + 600); s.tick();
  s.mirror(3, NOW + 18600, NOW - 3600);      // an hour old
  s.tick();
  assert.equal(s.events().length, 0);
  fs.rmSync(path.join(s.dir, 'minimax-rate-limits.json'));
  s.tick();                                  // exits 0
});
