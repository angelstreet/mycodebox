// A health report must never hold a secret of a process command line (2026-12-01: a login token of a grid script,
// `node /tmp/grid_all.mjs {"app": "...", "token": "..."}`, reached the report through the process list).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { processReport, writeReport, buildEvent } from '../scripts/health-watch.js';
import { maskKeys, maskedJson } from '../mask-keys.js';
import { makeTmp } from '../scripts/tmp-mark.js';

// Obvious fakes, built at run time so no secret-shaped literal sits in the repo.
const FAKE = {
  json: 'FAKEjsonTOKEN0123456789abcdef',
  flag: 'FAKEflagVALUE0123456789abcd',
  env: 'FAKEenvVALUE0123456789abcdef',
};
const SECRETS = Object.values(FAKE);

// A fake process list: the three forms a secret takes on a command line.
const procs = [
  { pid: 101, ppid: 1, etimes: 3600, rssKB: 1024 * 1024, mine: true, pcpu: 6.7, stat: 'S', args: `node /tmp/grid_all.mjs {"app": "https://example.invalid", "token": "${FAKE.json}"}` },
  { pid: 102, ppid: 1, etimes: 3600, rssKB: 1024 * 1024, mine: true, pcpu: 5.1, stat: 'S', args: `node /tmp/app.js --api-key=${FAKE.flag}` },
  { pid: 103, ppid: 1, etimes: 3600, rssKB: 1024 * 1024, mine: true, pcpu: 4.2, stat: 'S', args: `env TOKEN=${FAKE.env} node /tmp/app.js` },
];
const owners = () => ({ tmux: 'rtsp-nightly' });

test('the rendered report of a fake process list holds none of the tokens of its command lines', () => {
  const report = processReport(procs, owners);
  for (const secret of SECRETS) assert.ok(!report.includes(secret), `the report holds ${secret}`);
  assert.ok(report.includes('***'), 'the masked form is shown');
  assert.ok(report.includes('grid_all.mjs') && report.includes('node /tmp/app.js'), 'the command stays readable');
});

test('the report file written from that list holds none of the tokens', () => {
  const dir = makeTmp('health-mask-');
  try {
    const path = join(dir, 'health-reports', '2026-12-01T06-36-08-922Z.md');
    writeReport(path, ['# Codebox health report', '', processReport(procs, owners), '', '## Manager wake', '', '- disk: wrote']);
    const saved = readFileSync(path, 'utf8');
    for (const secret of SECRETS) assert.ok(!saved.includes(secret), `the report file holds ${secret}`);
    assert.ok(saved.includes('***'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a secret cut in half by the 90 char cut is still masked', () => {
  // The cut happens after the masking, so the token is gone before it is cut. Here the token straddles char 90: the
  // cut alone would leave its first characters in the report (that is what the 2026-12-01 report held).
  const args = `node /tmp/app.js ${'p'.repeat(50)} --api-key=${FAKE.flag}`;
  assert.ok(args.length > 90, 'the token really is cut by the 90 char cut');
  const report = processReport([{ ...procs[1], args }], owners);
  assert.ok(!report.includes(FAKE.flag.slice(0, 8)), 'the report holds the start of the token');
  assert.ok(report.includes('--api-key=***'), report);
});

test('the manager alert of a health issue holds no token either', () => {
  const ev = buildEvent({ key: 'runaway:none:node', title: 'runaway node', what: `Runaway node pid 1: node /tmp/app.js --api-key=${FAKE.flag}` }, 'Auto-freed 1 MB.', '/tmp/report.md', Date.now());
  assert.ok(!JSON.stringify(ev).includes(FAKE.flag), JSON.stringify(ev));
  assert.ok(ev.body.includes('***'));
});

test('maskKeys: a secret told by its name is masked in the three forms', () => {
  assert.equal(maskKeys(`{"token": "${FAKE.json}"}`), '{"token": "***"}');
  assert.equal(maskKeys(`node app.js --api-key=${FAKE.flag}`), 'node app.js --api-key=***');
  assert.equal(maskKeys(`env TOKEN=${FAKE.env} node app.js`), 'env TOKEN=*** node app.js');
  assert.equal(maskKeys(`GITHUB_TOKEN=${FAKE.env}`), 'GITHUB_TOKEN=***');
  assert.equal(maskKeys(`curl -H "Authorization: Bearer ${FAKE.env}"`), 'curl -H "Authorization: Bearer ***"');
});

test('maskKeys: ids, hashes, paths and prose stay readable', () => {
  const t = 'task-engine-run-0123456789abcdef int-1a22922d4130b4913 /home/user/worktrees/wt-1 node /tmp/app.js --port=8080';
  assert.equal(maskKeys(t), t);
});

test('maskedJson: a field named like a secret is masked and the line stays valid JSON', () => {
  const line = maskedJson({ type: 'stall', token: FAKE.json, event_key: 'health:disk', session: 's', n: 3 });
  assert.ok(!line.includes(FAKE.json), line);
  assert.deepEqual(JSON.parse(line), { type: 'stall', token: '***', event_key: 'health:disk', session: 's', n: 3 });
});
