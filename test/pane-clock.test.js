import test from 'node:test';
import assert from 'node:assert/strict';
import { paneClockMs } from '../pane-clock.js';

test('a Paris pane clock read on a UTC server is the same instant, not an hour ahead or a day back', () => {
  const now = Date.parse('2026-11-30T17:40:00Z');                   // 18:40 in Paris
  assert.equal(new Date(paneClockMs(17, 58, now, 'Europe/Paris')).toISOString(), '2026-11-30T16:58:00.000Z');
  assert.equal(new Date(paneClockMs(18, 39, now, 'Europe/Paris')).toISOString(), '2026-11-30T17:39:00.000Z');
});

test('a stamp later than now on the pane clock is yesterday; UTC zone keeps the old reading', () => {
  const now = Date.parse('2026-11-30T00:10:00Z');                   // 01:10 in Paris
  assert.equal(new Date(paneClockMs(23, 50, now, 'Europe/Paris')).toISOString(), '2026-11-29T22:50:00.000Z');
  assert.equal(new Date(paneClockMs(17, 58, Date.parse('2026-11-30T17:40:00Z'), 'UTC')).toISOString(), '2026-11-29T17:58:00.000Z');
});

test('the zone is the TZ of the Claude settings file, overridden by GHOSTY_PANE_TZ, else the server TZ or UTC', async () => {
  const { paneZone } = await import('../pane-clock.js');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'pane-tz-')), file = join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify({ env: { TZ: 'Asia/Tokyo' } }));
  assert.equal(paneZone({ env: {}, file }), 'Asia/Tokyo');
  assert.equal(paneZone({ env: { GHOSTY_PANE_TZ: 'Europe/Paris' }, file }), 'Europe/Paris');
  assert.equal(paneZone({ env: { TZ: 'America/New_York' }, file: join(dir, 'none.json') }), 'America/New_York');
  assert.equal(paneZone({ env: {}, file: join(dir, 'none.json') }), 'UTC');
});
