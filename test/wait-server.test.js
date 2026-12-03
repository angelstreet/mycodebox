// suggestion 15 (2026-12-03): waitServer fails at once when the spawned server crashed at start, instead of polling 60 s.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { waitServer, startError } from './helpers/wait-server.js';

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

test('waitServer: a server that crashes at start fails the wait in seconds, with its log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waitsrv-'));
  try {
    // an ES module importing a package that is not installed: the same crash as server.js in a worktree without node_modules
    fs.writeFileSync(path.join(dir, 'srv.mjs'), "import 'no-such-package-ghosty-test';\n");
    const child = spawn(process.execPath, ['srv.mjs'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    const t0 = Date.now();
    await assert.rejects(waitServer(`http://127.0.0.1:${await freePort()}`, () => log, { timeoutMs: 30000 }),
      (e) => /server crashed at start/.test(e.message) && /no-such-package-ghosty-test/.test(e.message));
    assert.ok(Date.now() - t0 < 10000, `waited ${Date.now() - t0} ms`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('waitServer: a missing node_modules gets the npm ci hint; a present one does not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waitsrv-'));
  try {
    const crash = "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'ws' imported from server.js\n\nNode.js v24.0.0\n";
    assert.match(startError(crash, 50, { root: dir }).message, /run `npm ci`/);
    fs.mkdirSync(path.join(dir, 'node_modules'));
    assert.doesNotMatch(startError(crash, 50, { root: dir }).message, /npm ci/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('waitServer: a slow server is still waited for (no crash line, no early failure)', async () => {
  await assert.rejects(waitServer(`http://127.0.0.1:${await freePort()}`, () => 'booting...\n', { timeoutMs: 400 }), /server did not start after \d+ ms \(limit 400 ms\)/);
});

// suggestion 17 (2026-12-03): with { child }, a server that exits with no crash line fails the wait at once
test('waitServer: a server that exits quietly (exit 3, no crash line) fails the wait in seconds with its code and log', async () => {
  const child = spawn(process.execPath, ['-e', "console.error('port taken'); process.exit(3)"], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const t0 = Date.now();
  await assert.rejects(waitServer(`http://127.0.0.1:${await freePort()}`, () => log, { timeoutMs: 30000, child }),
    (e) => /server exited \(code 3\) before it answered/.test(e.message) && /port taken/.test(e.message));
  assert.ok(Date.now() - t0 < 10000, `waited ${Date.now() - t0} ms`);
});

test('waitServer: a server killed by a signal names the signal', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] });
  setTimeout(() => child.kill('SIGKILL'), 200);
  await assert.rejects(waitServer(`http://127.0.0.1:${await freePort()}`, () => '', { timeoutMs: 30000, child }), /server exited \(signal SIGKILL\)/);
});
