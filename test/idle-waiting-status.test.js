// 2026-11-30: a short turn ending "STATUS: waiting" read idle (no working state seen after the last send), so manager.js forgot its
// parked wake. A recent pane that ends on any closing STATUS, waiting / running included, is a finished turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { endsOnStatus, endsHandedOver } from '../stall.js';

const pane = (closing, after = []) => ['● Checked the deploy.', '', closing, ...after, '', '✻ Crunched for 3s · done 2:04 PM · 1 monitor still running', '─'.repeat(40), '❯ ', '─'.repeat(40)];

test('endsOnStatus: waiting and running count as a closing STATUS, unlike endsHandedOver', () => {
  const w = pane('STATUS: waiting: monitor b1 for a deploy pair; integration int-aaaaaa1 (host restart)');
  assert.equal(endsOnStatus(w), true);
  assert.equal(endsHandedOver(w), false);
  assert.equal(endsOnStatus(pane('STATUS: running: job 4 — rest')), true);
  assert.equal(endsOnStatus(pane('STATUS: done — shipped')), true);
  assert.equal(endsOnStatus(pane('Plain words, no verdict.')), false);
  assert.equal(endsOnStatus(pane('STATUS: waiting: integration int-aaaaaa1', ['❯ the second one', '● On it.'])), false);
});

test('server.js promotes a recent idle pane ending on a waiting STATUS to done (old ones stay idle)', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  // the codex slice came later: endsOnStatus() reads the pane before the last line for a codex pane
  assert.match(src, /else if \(recent && hasTurnMarker\(plain, end\) && endsOnStatus\(.*\) \{ state = 'done';/);
});
