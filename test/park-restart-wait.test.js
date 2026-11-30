import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createParking } from '../parking.js';
import { tmp } from './helpers-tmp.js';

const facts = () => ({ claude: { pid: 1, info: { status: 'idle', sessionId: 'fake-id', cwd: '/tmp' }, args: 'claude' }, state: 'done', busy: [], leases: [] });

test('idle() waits for a running archive to send Enter and close the pane, so a restart cannot cut it', async () => {
  const log = [];
  let alive = true;
  const parking = createParking({ file: join(tmp('park-restart-'), 'parked.json'), pollMs: 5, sleep: () => new Promise((r) => setTimeout(r, 20)),
    tmux: { exists: async () => true, sendText: async () => log.push('text'), sendEnter: async () => { log.push('enter'); alive = false; }, kill: async () => log.push('closed') } });
  assert.equal(await parking.idle(10), true);
  const parked = parking.park('zz-a', facts(), { claudeAlive: () => alive });
  assert.equal(await parking.idle(1000), true);
  assert.deepEqual(log, ['text', 'enter', 'closed']);
  await parked;
});

test('idle() gives up after its limit, and a refused archive does not hold it', async () => {
  const parking = createParking({ file: join(tmp('park-restart-'), 'parked.json'), pollMs: 5,
    tmux: { exists: async () => true, sendText: async () => {}, sendEnter: async () => {}, kill: async () => {} }, exitWaitMs: 300 });
  await assert.rejects(parking.park('zz-b', { ...facts(), attached: true }, { claudeAlive: () => true }), /not parked/);
  assert.equal(await parking.idle(10), true);
  const stuck = assert.rejects(parking.park('zz-c', facts(), { claudeAlive: () => true }), /did not exit/);
  assert.equal(await parking.idle(20), false);
  await stuck;
  assert.equal(await parking.idle(10), true);
});

test('the shutdown handler waits for archives before it exits', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const handler = src.slice(src.indexOf("for (const s of ['SIGINT', 'SIGTERM'])"));
  assert.ok(handler.indexOf('await parking.idle()') > 0 && handler.indexOf('await parking.idle()') < handler.indexOf('process.exit(0)'));
});
