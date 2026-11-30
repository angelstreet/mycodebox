// A stop logged before a dashboard restart is not logged again after it: the first sight reads the reporter's turn, as the logging did
// (2026-11-30: from the pane the same stop read differently, so 7 stops already routed were routed again).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { tmp } from './helpers-tmp.js';

const dir = tmp('ghosty-restart-dedupe-');
Object.assign(process.env, { GHOSTY_STATE_DIR: dir, STALL_SETTLE_MS: '1000' });
delete process.env.JEV_URL;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RULE = '─'.repeat(40);
const TURN = { at: 0, text: 'The fix is merged and waiting for the restart.\n\nSTATUS: waiting: deploy int-x' };
const pane = (body) => [...body.split('\n'), '✻ Baked for 1m', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on'];

test('a stop logged before a restart, first seen again after it with its reporter turn, is not logged twice', async () => {
  let m = await import('../manager.js?run=1');
  await m.initManager({});
  const t0 = Date.now();
  TURN.at = t0;
  const rep = { turnForStop: (since) => (TURN.at >= since - 20000 ? TURN : null), promptSince: () => null, turnStart: () => null };
  const tick = (mod, plain, now, extra = {}) => mod.observe({ name: 'kid', state: 'done', agent: 'claude', plain, raw: plain, changed: true, project: 'p', now, rep, ...extra });
  {
    m.observe({ name: 'kid', state: 'working', agent: 'claude', plain: ['busy'], raw: ['busy'], changed: true, project: 'p', now: t0 - 5000, realWork: true, rep });
    for (const dt of [0, 1500, 3000]) tick(m, pane('some scrollback before the end'), t0 + dt);
  }
  await sleep(400);
  const stalls = () => (existsSync(m.LOG_FILE) ? readFileSync(m.LOG_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.type === 'stall' && r.session === 'kid') : []);
  assert.equal(stalls().length, 1, 'logged once before the restart');
  // the restart: a fresh manager on the same state dir; the pane now shows other scrollback, the reporter still holds the turn
  m = await import('../manager.js?run=2');
  await m.initManager({});
  const t1 = t0 + 90_000;
  for (const dt of [0, 1500, 3000]) tick(m, pane('other scrollback after the restart'), t1 + dt, { idleSec: 90 });
  await sleep(400);
  assert.equal(stalls().length, 1, 'the same stop is not logged again after the restart');
});
