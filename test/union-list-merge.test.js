// Marked name lists: the pure merge, and the integration lane on real throwaway git repos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane } from '../integration-lane.js';
import { dedupeList, mergeUnionList, splitList } from '../union-list-merge.js';
import { readFileSync } from 'node:fs';
import { makeWorld } from './helpers-lane.js';
import { git } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const file = (names, { head = 'const a = 0;', tail = 'const z = 0;' } = {}) =>
  [head, 'const gap1 = 1;', 'const gap2 = 2;', 'const gap3 = 3;', '// lane:union-list', 'export const L = [', ...names.map((n) => `  '${n}',`), '];', '// lane:union-list-end', 'const gap4 = 4;', 'const gap5 = 5;', 'const gap6 = 6;', tail, ''].join('\n');
const clean = async (ours) => ours;   // the rest of the file is the target's

test('both sides are kept, repeats dropped, a removal on either side stays removed', async () => {
  const m = await mergeUnionList(file(['a-', 'b-', 'c-']), file(['a-', 'mine-main', 'same-', 'c-']), file(['a-', 'theirs-', 'same-', 'b-', 'c-']), clean);
  assert.equal(m, file(['a-', 'theirs-', 'mine-main', 'same-', 'c-']));
  assert.equal(dedupeList(file(['a-', 'b-', 'a-'])), file(['a-', 'b-']));
});

test('only a list of plain entry lines is merged', async () => {
  const ok = file(['a-']);
  for (const bad of [ok.replace("  'a-',", "  'a-', 'b-',"), ok.replace("  'a-',", '  run(),'), ok.replace("  'a-',", "  // note\n  'a-',"), ok.replace('// lane:union-list-end', ''), "const L = [\n  'a-',\n];\n"]) {
    assert.equal(splitList(bad), null, bad);
    assert.equal(await mergeUnionList(ok, ok, bad, clean), null);
    assert.equal(await mergeUnionList(bad, ok, ok, clean), null);
  }
  assert.equal(await mergeUnionList(ok, ok, ok, async () => null), null, 'a conflict outside the list');
});

test('TMP_PREFIXES carries the markers the lane needs and has no repeated name', () => {
  const text = readFileSync(new URL('../scripts/health-watch.js', import.meta.url), 'utf8');
  assert.ok(splitList(text), 'one well-formed lane:union-list block');
  assert.equal(dedupeList(text), text, 'remove the repeated name from TMP_PREFIXES');
});

const run = async (w, branch, o = {}) => {
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { 'env-a': w.cfg(o.cfg) } }, notify: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), ...o.lane });
  lane.start();
  return lane.wait(lane.enqueue({ repo: 'env-a', branch }).id, 30000);
};
const world = (theirs, ours, base = ['a-']) => {
  const w = makeWorld({ base: { 'list.js': file(base), 'VERSION.txt': '1\n' } });
  w.branch('feat', { 'list.js': theirs });
  w.moveMain({ 'list.js': ours });
  return w;
};

test('lane: additions at the same spot merge with both names, one copy each (floor and merge step)', async () => {
  const w = world(file(['theirs-', 'same-', 'a-']), file(['mine-', 'same-', 'a-']));
  const r = await run(w, 'feat');
  assert.equal(r.state, 'merged', JSON.stringify(r));
  const out = w.show('main', 'list.js');
  assert.deepEqual(splitList(out).block.map((l) => l.trim()).sort(), ["'a-',", "'mine-',", "'same-',", "'theirs-',"]);
  assert.equal(dedupeList(out), out);
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main'), /; resolved list\.js \(union list\)/);
});

test('lane: the same name added at different spots merges cleanly in git and is kept once', async () => {
  const base = ['a-', 'b-', 'c-', 'd-', 'e-'];
  const w = world(file(['a-', 'same-', 'b-', 'c-', 'd-', 'e-']), file(['a-', 'b-', 'c-', 'd-', 'same-', 'e-']), base);
  const r = await run(w, 'feat');
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', 'list.js').match(/'same-'/g).length, 1);
});

test('lane: any other conflict in that file is still returned, and the target stays', async () => {
  for (const [theirs, ours] of [
    [file(['theirs-', 'a-'], { head: 'const a = 1;' }), file(['mine-', 'a-'], { head: 'const a = 2;' })],
    [file(['a-']).replace("  'a-',", '  theirs(),'), file(['mine-', 'a-'])],
  ]) {
    const w = world(theirs, ours); const before = w.main();
    for (const mergeEval of [undefined, async () => ({ verdict: 'merge', reasons: [] })]) {
      const r = await run(w, 'feat', { lane: mergeEval ? { mergeEval } : {} });
      assert.equal(r.state, 'returned', JSON.stringify(r));
      assert.match(r.reason, /list\.js/);
      assert.equal(w.main(), before);
    }
  }
});

test('lane: the check while queued leaves a list-only conflict queued', async () => {
  const w = world(file(['theirs-', 'a-']), file(['mine-', 'a-']));
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { 'env-a': w.cfg({ settleMs: 3_600_000 }) } }, notify: () => {}, settleQuietMs: 0, pollMs: 1 });
  lane.start();
  const id = lane.enqueue({ repo: 'env-a', branch: 'feat' }).id;
  await lane.idle();
  assert.equal(lane.get(id).state, 'queued', JSON.stringify(lane.get(id)));
  await lane.stop?.();
});
