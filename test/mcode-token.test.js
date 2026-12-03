// scripts/mcode-token.js: prints mcode's MiniMax login token for Claude Code's apiKeyHelper, refreshing through mcode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readToken, usable } from '../scripts/mcode-token.js';
import { tmp } from './helpers-tmp.js';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'mcode-token.js');
const store = (token, expiresAtMs) => JSON.stringify({ schemaVersion: 1, records: { 'com.minimax.mcode.oauth.prod.en fake': { accessToken: token, expiresAtMs, tokenType: 'Bearer' } } });

function setup(token, expiresAtMs) {
  const dir = tmp('mcode-token-');
  const auth = join(dir, 'auth.json');
  writeFileSync(auth, store(token, expiresAtMs), { mode: 0o600 });
  // A fake mcode that "refreshes" by rewriting the store, and records that it ran.
  const fake = join(dir, 'mcode');
  writeFileSync(fake, `#!/bin/sh\ntouch ${JSON.stringify(join(dir, 'ran'))}\nprintf '%s' '${store('fresh-token', Date.now() + 3600_000)}' > ${JSON.stringify(auth)}\n`, { mode: 0o700 });
  return { dir, auth, fake };
}
const run = ({ auth, fake }) => spawnSync(process.execPath, [SCRIPT], { env: { ...process.env, MCODE_AUTH_FILE: auth, MCODE_BIN: fake }, encoding: 'utf8' });

test('readToken picks the region record; usable needs the minimum validity', () => {
  const { auth } = setup('t1', 2000);
  assert.deepEqual(readToken(auth, 'en'), { token: 't1', expiresAtMs: 2000 });
  assert.equal(readToken(auth, 'cn'), null);
  assert.equal(readToken(join(tmpdir(), 'missing-mcode-auth.json')), null);
  assert.equal(usable({ token: 'x', expiresAtMs: 1000 }, 0, 500), true);
  assert.equal(usable({ token: 'x', expiresAtMs: 1000 }, 600, 500), false);
});

test('a valid token is printed without running mcode', () => {
  const s = setup('valid-token', Date.now() + 3600_000);
  const r = run(s);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'valid-token');
  assert.equal(existsSync(join(s.dir, 'ran')), false);
});

test('an expired token makes mcode refresh it, then the new token is printed', () => {
  const s = setup('old-token', Date.now() - 1000);
  const r = run(s);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'fresh-token');
  assert.equal(existsSync(join(s.dir, 'ran')), true);
});

test('no usable login exits 1 and never prints a token', () => {
  const s = setup('old-token', Date.now() - 1000);
  writeFileSync(s.fake, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const r = run(s);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.doesNotMatch(r.stderr, /old-token/);
  assert.match(r.stderr, /mcode login/);
  assert.match(readFileSync(s.auth, 'utf8'), /old-token/, 'the script never writes mcode\'s store');
});
