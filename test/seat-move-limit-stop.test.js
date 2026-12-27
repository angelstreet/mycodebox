// A seat switch from a session on the usage-limit screen was refused "board state is waiting" (owner 2026-12-27).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the seat move parks a limit-stopped session like the account swap does', () => {
  const stop = server.slice(server.indexOf('const unifiedMoves = createMoveTransaction('), server.indexOf('start: unifiedStart'));
  assert.match(stop, /const limitStop = onLimitStop\(name\);\s+if \(limitStop\) await dismissLimitMenu\(name\);\s+await parkSession\(name, \{ limitStop,/);
});

test('a move that only waits (202) is not announced as done', () => {
  const sheet = app.slice(app.indexOf('async function openMoveSheet('));
  assert.ok(sheet.indexOf('r.status === 202') < sheet.indexOf('else if (r.ok)'));
});
