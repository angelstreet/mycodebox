// Tests must not leave temp dirs behind: unchecked temp dir calls filled the system temp dir until codebox ran out
// of inodes, and makeTmp(..., homedir()) filled $HOME (the run only removes its TMPDIR). Static: the tracked prefixes
// may only be created through helpers-tmp.js, and no test plants a temp dir in $HOME. Dynamic: the tracker really
// removes its dirs when the test file ends (a child node --test run over every prefix).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { makeTmp } from '../scripts/tmp-mark.js';

const DIR = dirname(fileURLToPath(import.meta.url));
const TRACKER = join(DIR, 'helpers-tmp.js');
const PREFIXES = ['merge-pol-', 'lease-svc-', 'lane-', 'lane-state-', 'v2-loop-', 'ghosty-dep-', 'v2-grants-'];

test('no test file creates a tracked temp prefix with an untracked makeTmp', () => {
  const leaks = [];
  for (const f of readdirSync(DIR)) {
    if (!f.endsWith('.js') || f === 'helpers-tmp.js') continue;
    for (const [i, line] of readFileSync(join(DIR, f), 'utf8').split('\n').entries())
      if (/\bmakeTmp(Async)?\(/.test(line) && PREFIXES.some((p) => line.includes(`'${p}`))) leaks.push(`test/${f}:${i + 1}: ${line.trim()}`);
  }
  assert.deepEqual(leaks, [], `create dirs with tmp() from test/helpers-tmp.js:\n${leaks.join('\n')}`);
});

test('the tracker removes every dir it made when the importing test file ends', () => {
  const home = makeTmp('tmp-cleanup-');
  const report_ = join(home, 'made.json');
  const fixture = join(home, 'fixture.test.js');
  writeFileSync(fixture, `import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { tmp } from ${JSON.stringify(TRACKER)};
const PREFIXES = ${JSON.stringify(PREFIXES)};
test('makes one dir per tracked prefix', () => {
  const made = PREFIXES.map((p) => tmp(p));
  writeFileSync(${JSON.stringify(report_)}, JSON.stringify(made));
  assert.ok(made.every((d) => existsSync(d)), 'the dirs exist while the test runs');
});
`);
  try {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;   // the runner marks its own children: without this the child would run as one
    execFileSync(process.execPath, ['--test', '--test-force-exit', fixture], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const made = JSON.parse(readFileSync(report_, 'utf8'));
    assert.equal(made.length, PREFIXES.length, 'the fixture made one dir per prefix');
    assert.deepEqual(made.filter(existsSync), [], `left behind in the temp dir: ${made.filter(existsSync).join(', ')}`);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

function jsFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...jsFiles(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// A dir under $HOME escapes the run's TMPDIR. A real exception carries `home-tmp-ok: <why>` on the call's line and
// still has to remove the dir itself (after or finally).
test('no test creates a temp dir in the home directory', () => {
  const leaks = [];
  for (const file of jsFiles(DIR)) {
    const rel = file.slice(DIR.length + 1);
    const lines = readFileSync(file, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i], next = lines[i + 1] || '';
      if (/^\s*\/\//.test(line)) continue;
      if (!/\bmakeTmp(Async)?\(/.test(line)) continue;
      if (line.includes('home-tmp-ok:') || next.includes('home-tmp-ok:')) continue;
      if (/homedir\(\)|process\.env\.HOME\b/.test(line + next)) leaks.push(`test/${rel}:${i + 1}: ${line.trim()}`);
    }
  }
  assert.deepEqual(leaks, [], `temp dirs belong in the run's temp dir:\n${leaks.join('\n')}`);
});

test('the tracker removes its dirs when a test fails', () => {
  const home = makeTmp('tmp-cleanup-fail-');
  const report_ = join(home, 'made.json');
  const fixture = join(home, 'fixture.test.js');
  writeFileSync(fixture, `import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmp } from ${JSON.stringify(TRACKER)};
test('fails after making a dir', () => {
  const d = tmp('fail-');
  writeFileSync(${JSON.stringify(report_)}, JSON.stringify([d]));
  assert.equal(1, 2);
});
`);
  try {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    let failed = false;
    try { execFileSync(process.execPath, ['--test', '--test-force-exit', fixture], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { failed = true; }
    assert.equal(failed, true, 'the fixture test failed');
    const made = JSON.parse(readFileSync(report_, 'utf8'));
    assert.deepEqual(made.filter(existsSync), [], `left behind after a failure: ${made.filter(existsSync).join(', ')}`);
  } finally { rmSync(home, { recursive: true, force: true }); }
});