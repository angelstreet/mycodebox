import test from 'node:test';
import assert from 'node:assert/strict';
import { nextVersion, bumpManifests } from '../release-version.js';

test('nextVersion bumps the patch by default and resets lower parts for minor/major', () => {
  assert.equal(nextVersion('0.1.0'), '0.1.1');
  assert.equal(nextVersion('0.1.9'), '0.1.10');
  assert.equal(nextVersion('1.2.3', 'minor'), '1.3.0');
  assert.equal(nextVersion('1.2.3', 'major'), '2.0.0');
  assert.equal(nextVersion(''), null);
  assert.equal(nextVersion('v1.2.3'), null);
  assert.equal(nextVersion('1.2'), null);
});

test('bumpManifests moves package.json and package-lock.json to the next version, leaving the rest alone', () => {
  const pkg = JSON.stringify({ name: 'x', version: '0.1.0', type: 'module' }, null, 2) + '\n';
  const lock = JSON.stringify({ name: 'x', version: '0.1.0', lockfileVersion: 3, packages: { '': { name: 'x', version: '0.1.0' }, 'node_modules/ws': { version: '8.22.0' } } }, null, 2) + '\n';
  const b = bumpManifests(pkg, lock);
  assert.equal(b.version, '0.1.1');
  const p = JSON.parse(b.files['package.json']), l = JSON.parse(b.files['package-lock.json']);
  assert.equal(p.version, '0.1.1'); assert.equal(p.name, 'x'); assert.equal(p.type, 'module');
  assert.equal(l.version, '0.1.1'); assert.equal(l.packages[''].version, '0.1.1');
  assert.equal(l.packages['node_modules/ws'].version, '8.22.0');
  assert.equal(b.files['package-lock.json'], lock.replaceAll('"version": "0.1.0"', '"version": "0.1.1"'));
});

test('bumpManifests skips a package.json without an x.y.z version and survives a missing or broken lockfile', () => {
  assert.equal(bumpManifests('{"type":"module"}\n'), null);
  assert.equal(bumpManifests('not json'), null);
  const pkg = JSON.stringify({ name: 'x', version: '2.0.5' }) + '\n';
  const b = bumpManifests(pkg, '{broken');
  assert.deepEqual(Object.keys(b.files), ['package.json']);
  assert.equal(b.files['package.json'].match(/"version": "2.0.6"/)[0], '"version": "2.0.6"');
});
