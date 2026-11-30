// lane-detached-run.js: a run whose exit code and output are read from files, so it does not need the process that started it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startDetached, waitDetached } from '../lane-detached-run.js';
import { tmp } from './helpers-tmp.js';

const start = (cmd, timeoutMs = 10_000) => {
  const d = tmp('detached-');
  return startDetached(cmd, { cwd: d, env: process.env, out: path.join(d, 'out'), exit: path.join(d, 'exit'), timeoutMs });
};

test('output (both streams) and exit code come from files that only the owner can read', async () => {
  const job = start('echo one; echo two >&2; exit 3');
  const r = await waitDetached(job, { pollMs: 10 });
  assert.equal(r.code, 3); assert.equal(r.timedOut, false);
  assert.match(r.out, /one\ntwo\n/);
  assert.equal(fs.statSync(job.out).mode & 0o777, 0o600);
});

test('the time limit holds with nobody waiting', async () => {
  const job = start('sleep 30', 1000);
  const end = Date.now() + 8000;
  while (!fs.existsSync(job.exit) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  const r = await waitDetached(job, { pollMs: 10 });
  assert.equal(r.timedOut, true); assert.equal(r.code, 124);
});

test('a server that stops leaves the run going', async () => {
  const job = start('sleep 0.5; echo done');
  assert.deepEqual(await waitDetached(job, { stopped: () => true }), { cut: true });
  assert.match((await waitDetached(job, { pollMs: 10 })).out, /done/);
});
