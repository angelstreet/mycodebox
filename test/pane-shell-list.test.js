// Claude Code's footer counts background work as a list (owner 2026-11-30: a running turn with "1 shell, 1 monitor" showed grey).
import test from 'node:test';
import assert from 'node:assert/strict';
import { paneShellOf } from '../api-extras.js';
import { endsOnLiveWork } from '../stall.js';

const pane = (footer) => ['● Demo work.', '  STATUS: running: job zz1 — then ship', '', '✻ Worked for 9m · done 2:54 PM', '─────', '❯ ', '─────', footer];

test('a shell listed with other background work is still a live shell', () => {
  for (const f of ['  ⏵⏵ bypass permissions on · 1 shell, 1 monitor · ↓ to manage', '✻ Sautéed for 9m 15s · done 2:54 PM · 1 shell, 1 monitor still running',
    '  ⏵⏵ bypass permissions on · 2 shells, 2 monitors · ↓ to manage', '  ⏵⏵ bypass permissions on · 1 shell, 1 local agent · ↓ to manage',
    '  ⏵⏵ bypass permissions on · 1 shell · ↓ to manage']) {
    assert.equal(paneShellOf(pane(f)), true, f);
    assert.equal(endsOnLiveWork(pane(f), paneShellOf(pane(f))), true, f);
  }
});

test('prose about a shell and a footer with no work are not live', () => {
  for (const f of ['  ⏵⏵ bypass permissions on', '  I opened 1 shell, then closed it.', '  the 2 shells, 1 monitor and the log were removed']) assert.equal(paneShellOf(pane(f)), false, f);
});
