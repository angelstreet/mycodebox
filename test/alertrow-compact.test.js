import test from 'node:test';
import assert from 'node:assert/strict';
import { shortRef } from '../public/platforms.js';

const L = (resource, env = 'node1-vpt') => ({ env, resource });

test('shortRef cuts a commit id to 7 characters and leaves branch names alone', () => {
  assert.equal(shortRef('f38c64b4333f3c1ac80356e96fbc87dbca078d3b'), 'f38c64b');
  assert.equal(shortRef('ABCDEF0123456'), 'ABCDEF0');
  assert.equal(shortRef('main'), 'main');
  assert.equal(shortRef('feat/deadbeefcafe'), 'feat/deadbeefcafe');
  assert.equal(shortRef(undefined), '');
});

