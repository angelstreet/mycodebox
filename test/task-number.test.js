import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { duplicateTaskNumbers, nextTaskNumber, taskNumberOf, reserveNumber } from '../task-number.js';
import { createIntegrationLane } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const F = (n, s = 'x') => `docs/tasks/TASK-${n}-${s}.md`;

test('pure: a new file with a number the target holds is a duplicate; old doubles and same path are not', () => {
  assert.equal(taskNumberOf(F(285)), 285); assert.equal(taskNumberOf('docs/tasks/TASK-foundbug-gate.md'), null);
  const target = [F(280, 'a'), F(280, 'b'), F(285, 'speed')];
  assert.deepEqual(duplicateTaskNumbers({ added: [F(285, 'other')], targetFiles: target }).map((d) => d.number), [285]);
  assert.deepEqual(duplicateTaskNumbers({ added: [F(286, 'a'), F(286, 'b')], targetFiles: target }).map((d) => d.number), [286]);
  assert.deepEqual(duplicateTaskNumbers({ added: [F(287)], targetFiles: target }), []);
  assert.deepEqual(duplicateTaskNumbers({ added: [F(285, 'speed')], targetFiles: target }), []);
  assert.deepEqual(duplicateTaskNumbers({ added: ['README.md'], targetFiles: target }), []);
  assert.equal(nextTaskNumber(target), 286);
});

test('lane: a branch adding a second TASK-285 file is returned; a fresh number merges', async () => {
  const w = makeWorld({ base: { 'src.js': '1\n', 'VERSION.txt': '1\n', [F(285, 'speed')]: '# TASK-285\n' } });
  w.branch('dup', { [F(285, 'other')]: '# TASK-285\n' }); w.branch('ok', { [F(286, 'router')]: '# TASK-286\n' });
  const lane = createIntegrationLane({ stateDir: tmp('dup-'), config: { repos: { 'env-a': w.cfg() } }, settleQuietMs: 0, pollMs: 5, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  const bad = await lane.wait(lane.enqueue({ repo: 'env-a', branch: 'dup', session: 's1' }).id, 30000);
  assert.equal(bad.state, 'returned'); assert.match(bad.reason, /duplicate task number: TASK-285/);
  const good = await lane.wait(lane.enqueue({ repo: 'env-a', branch: 'ok', session: 's2' }).id, 30000);
  assert.equal(good.state, 'merged');
  lane.stop?.();
});

test('task new: reserves the next number, two in a row differ, the stub is written', () => {
  const root = tmp('tn-'), repo = join(root, 'r'), state = join(root, 's');
  mkdirSync(join(repo, 'docs/tasks'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, F(41, 'old')), '# TASK-41\n');
  const a = reserveNumber({ repo, slug: 'first-one', stateDir: state, fetch: false });
  const b = reserveNumber({ repo, slug: 'second-one', stateDir: state, fetch: false });
  assert.equal(a.number, 42); assert.equal(b.number, 43);
  assert.ok(existsSync(join(repo, F(42, 'first-one'))));
  assert.throws(() => reserveNumber({ repo, slug: 'Bad Slug', stateDir: state, fetch: false }), /slug/);
});
