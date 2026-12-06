import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectName, sessionProject, PROJECT_ALIAS } from '../public/project-names.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('a project is named by its repo, and an alias names it the friendly way', () => {
  assert.equal(projectName('mycodebox'), 'mycodebox');
  assert.equal(projectName('virtualpytest-internal'), 'virtualpytest');
  assert.equal(projectName(''), '');
  assert.equal(projectName(undefined), '');
  assert.equal(Object.keys(PROJECT_ALIAS).length, 1, 'one alias, one home');
});

test('the project of a session is the one the map knows it by', () => {
  assert.equal(sessionProject({ project: 'virtualpytest' }), 'virtualpytest');
  assert.equal(sessionProject({ repo: 'virtualpytest-internal' }), 'virtualpytest', 'the alias, through `repo`');
  assert.equal(sessionProject({ project: 'virtualpytest-internal', repo: 'other' }), 'virtualpytest', '`project` wins over `repo`');
  assert.equal(sessionProject({}), '');
  assert.equal(sessionProject(undefined), '');
});

test('the map keys its cache, its warm-up and its live layer by sessionProject (an aliased session reaches the map)', () => {
  const src = readFileSync(join(ROOT, 'server.js'), 'utf8');
  assert.ok(src.includes("import { projectName, sessionProject } from './public/project-names.js'"), 'the server imports the helper');
  assert.ok(src.includes('.filter(([, st]) => sessionProject(st) === name)'), 'the live layer asks the same way as the cache');
  assert.ok(!src.includes('(st.project || st.repo) === name'), 'no raw comparison is left');
  assert.equal((src.match(/const project = sessionProject\(st\);/g) || []).length, 2, 'the roots and the warm-up read it from one place');
});
