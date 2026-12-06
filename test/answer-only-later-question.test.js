// A question asked later in a session that had a task (session firetvvega, owner 2026-12-06): the turn is judged by its own prompt.
// It owes no Verification rows for the earlier task's Done-when lines and no release note for code an earlier turn merged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createDoneCheck } from '../done-check.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const quiet = { error() {} };
const OLD_TASK = { goal: 'the HDMI output shows only the stream', parts: ['Write the prepare tool', 'Change the player', 'Change the unit', 'Run it on the Pi', 'Update the docs', 'Commit and push'] };
const merged = [{ id: 'int-1', repo: 'virtualpytest', branch: 'feat/x', files: ['backend/a.py'], subjects: ['feat: x'] }];
const QUESTION = 'how would we provision the streamer and player, what are the simple steps?';
const ANSWER = 'We flash and register each unit in the workshop; the customer scans one QR code.\n\nSTATUS: done — answer only';

function run(t, { prompt, text = ANSWER }) {
  const dir = makeTmp('answer-only-later-');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const sent = [];
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('no git'); }, listSessions: async () => [], now: () => Date.parse('2026-01-10T12:00:00Z'),
    lastMessageAt: () => null, mode: () => 'live', log: quiet, pressure: () => ({ loadPerCore: 0.2, ramAvailPct: 60 }), send: async (n, m) => { sent.push(m); },
    listDone: async () => [{ name: 'a', cwd: '/nowhere', text }], goalEntryOf: async () => OLD_TASK, integrationsOf: async () => merged, promptTextOf: async () => prompt });
  return { w, sent };
}

test('a later question in a session with an earlier task gets no Verification-row or release-note push', async (t) => {
  const { w, sent } = run(t, { prompt: QUESTION });
  await w.tick(); w.stop();
  assert.equal(sent.filter((m) => /Status check: your done line needs a `Verification:`|missing evidence/.test(m)).length, 0, sent.join('\n---\n'));
});

test('the same session working on its task still gets the Verification-row push', async (t) => {
  const { w, sent } = run(t, { prompt: 'continue the HDMI work and ship it', text: 'Shipped.\n\nSTATUS: done — x · closing review: leftovers none · unverified none' });
  await w.tick(); w.stop();
  assert.ok(sent.some((m) => /needs a `Verification:` block/.test(m)), sent.join('\n---\n'));
});
