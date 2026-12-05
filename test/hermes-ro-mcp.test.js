// scripts/hermes/mcb_ro_mcp.py, fs mode: the bot is handed an attachment by its full host path, so an absolute path
// inside one of the connector's read-only roots must read; a path outside every root must not. Stdlib Python only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'hermes', 'mcb_ro_mcp.py');
const HAVE = spawnSync('python3', ['--version'], { encoding: 'utf8' }).status === 0;

function mcp(roots, calls) {
  const args = [SCRIPT, 'fs', ...roots.flatMap(([name, dir]) => ['--root', `${name}=${dir}`])];
  const r = spawnSync('python3', ['-B', ...args], {
    input: calls.map((c) => JSON.stringify(c)).join('\n') + '\n', encoding: 'utf8', timeout: 10000,
  });
  assert.equal(r.status, 0, r.stderr);
  const byId = new Map();
  for (const line of r.stdout.split('\n').filter(Boolean)) { const m = JSON.parse(line); byId.set(m.id, m); }
  return (id) => byId.get(id)?.result;
}

test('fs: an absolute path inside a root reads (an uploaded file); outside the roots it is refused', { skip: HAVE ? false : 'needs python3' }, () => {
  const dir = tmp('ro-mcp-');
  const house = path.join(dir, 'house'), uploads = path.join(dir, 'uploads');
  fs.mkdirSync(house); fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(house, 'rules.md'), 'House rules.\n');
  fs.writeFileSync(path.join(uploads, '1765000000000-a1b2c3-notes.md'), '# Notes\nkept.\n');
  const out = mcp([['house', house], ['uploads', uploads]], [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_file', arguments: { path: path.join(uploads, '1765000000000-a1b2c3-notes.md') } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'uploads/1765000000000-a1b2c3-notes.md' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_file', arguments: { path: '/etc/passwd' } } },
  ]);
  assert.equal(out(2).isError, false);
  assert.match(out(2).content[0].text, /kept\./);
  assert.equal(out(3).isError, false);
  assert.match(out(3).content[0].text, /kept\./);
  assert.equal(out(4).isError, true);
  assert.match(out(4).content[0].text, /outside the roots/);
});
