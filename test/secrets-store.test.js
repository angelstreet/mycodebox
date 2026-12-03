// secrets-store.js (Boards, Bots and Pages Phase 0, criteria A4/A5): 0700/0600, refusal on wider modes, redaction.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createSecretsStore, redactWith } from '../secrets-store.js';

const mode = (p) => fs.statSync(p).mode & 0o777;
const FAKE_GH = 'ghp_' + 'A'.repeat(36);   // shape only, not a real token

test('write creates the folder 0700 and files 0600; read round-trips', () => {
  const st = tmp('sec-'); const s = createSecretsStore(st);
  s.write('webhooks', { boss: { url: 'https://hooks.example.com/r/abc', key: 'k-0123456789abcdef' } });
  s.writeRaw('owner-token', 'tok-0123456789abcdef\n');
  assert.equal(mode(s.dir), 0o700);
  assert.equal(mode(path.join(s.dir, 'webhooks')), 0o600);
  assert.equal(mode(path.join(s.dir, 'owner-token')), 0o600);
  assert.equal(s.read('webhooks').boss.key, 'k-0123456789abcdef');
  assert.equal(s.read('missing'), null);
  assert.equal(s.has('webhooks'), true);
  s.remove('webhooks'); assert.equal(s.has('webhooks'), false);
  assert.deepEqual(fs.readdirSync(s.dir), ['owner-token']);   // no temp file left behind
});

test('A4: a wider folder or file disables the store with a reason naming the fix', () => {
  const st = tmp('sec-'); const s = createSecretsStore(st);
  s.writeRaw('owner-token', 'x'.repeat(20));
  fs.chmodSync(s.dir, 0o755);
  let c = s.check(); assert.equal(c.ok, false); assert.match(c.reason, /0755, must be 0700/);
  assert.throws(() => s.read('owner-token'), (e) => e.status === 503 && e.reason === 'secrets_permissions');
  fs.chmodSync(s.dir, 0o700); fs.chmodSync(path.join(s.dir, 'owner-token'), 0o644);
  c = s.check(); assert.equal(c.ok, false); assert.match(c.reason, /owner-token is 0644, must be 0600/);
  fs.chmodSync(path.join(s.dir, 'owner-token'), 0o600);
  assert.equal(s.check().ok, true);
  fs.symlinkSync('/etc/hostname', path.join(s.dir, 'link'));
  assert.match(s.check().reason, /symlink/);
});

test('A5: redact removes stored values and token shapes, longest value first', () => {
  const st = tmp('sec-'); const s = createSecretsStore(st);
  s.write('webhooks', { boss: { url: 'https://hooks.example.com/r/abc123', key: 'secretkey-123456' } });
  const out = s.redact(`POST https://hooks.example.com/r/abc123 failed with secretkey-123456; gh said ${FAKE_GH}; Authorization: Bearer abcdefgh12345678`);
  assert.doesNotMatch(out, /abc123|secretkey|ghp_|abcdefgh1234/);
  assert.match(out, /Bearer \[redacted\]/);
  assert.equal(redactWith('short ok', ['ok']), 'short [redacted]');   // pure form redacts what it is given
  assert.equal(s.redact('nothing here'), 'nothing here');
  assert.equal(redactWith('github_pat_' + 'B'.repeat(30)), '[redacted]');
});
