// suggestion 16 (2026-12-03): `npm test` in a checkout without its packages stops before any test, with "run npm ci".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { missingPackages } from '../scripts/test-run.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = (deps) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-'));
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ type: 'module', dependencies: deps }));
  return d;
};
const install = (d, name) => { fs.mkdirSync(path.join(d, 'node_modules', name), { recursive: true }); fs.writeFileSync(path.join(d, 'node_modules', name, 'package.json'), '{}'); };

test('missingPackages: names each dependency without node_modules/<name>/package.json, a dangling link included', () => {
  const d = repo({ ws: '^8', other: '^1' });
  try {
    assert.deepEqual(missingPackages(d), ['ws', 'other']);
    install(d, 'ws');
    assert.deepEqual(missingPackages(d), ['other']);
    fs.symlinkSync(path.join(d, 'gone'), path.join(d, 'node_modules', 'other'));
    assert.deepEqual(missingPackages(d), ['other']);
    fs.rmSync(path.join(d, 'node_modules', 'other')); install(d, 'other');
    assert.deepEqual(missingPackages(d), []);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('npm test without the packages stops before any test with the npm ci line and exit 1', () => {
  const d = repo({ 'no-such-pkg-preflight': '^1' });
  try {
    fs.mkdirSync(path.join(d, 'scripts')); fs.mkdirSync(path.join(d, 'test'));
    for (const f of ['test-run.js', 'tmp-mark.js']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(d, 'scripts', f));
    fs.writeFileSync(path.join(d, 'test', 'a.test.js'), "import test from 'node:test'; test('ran', () => { console.log('A-TEST-RAN'); });\n");
    const r = spawnSync(process.execPath, ['scripts/test-run.js', 'test/a.test.js'], { cwd: d, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /packages not installed in .* \(no-such-pkg-preflight\): run `npm ci` there first/);
    assert.doesNotMatch(r.stdout, /A-TEST-RAN/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
