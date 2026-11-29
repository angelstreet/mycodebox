// Docs side lane and doc-read absorb (manager 2026-11-29). A doc reader is a test that really opens the file at run time
// (scripts/doc-reads.py, inotify). A code turn whose push is beaten by docs its test never opened re-merges without testing
// again; a .md-only request merges beside a running code turn, in its own clone. Real throwaway git repos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createIntegrationLane, defaultDocReads } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const HAVE = !!defaultDocReads();
const skip = HAVE ? false : 'needs Linux and python3 (doc-reads.py)';
const tick = () => new Promise((r) => setTimeout(r, 1));
const sq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const base = { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'docs/READ.md': 'read\n', 'docs/OTHER.md': 'other\n', 'notes/X.md': 'x\n' };
const lane = (w, cfg) => {
  const l = createIntegrationLane({ stateDir: tmp('lane-side-'), config: { repos: { r: w.cfg(cfg) } }, notify: () => {}, pollMs: 1, sleep: tick });
  l.start(); return l;
};
const count = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).length : 0);
// Shell that moves main once (the first test run): someone else's commit lands while the turn tests.
const moveOnce = (w, mark, change) => `if [ ! -f ${sq(mark)} ]; then touch ${sq(mark)}; cd ${sq(w.dev)} && git checkout -q main && git pull -q origin main && ${change} && git add -A && git -c user.name=t -c user.email=t@example.invalid commit -qm moved && git push -q origin main; fi`;

test('doc-reads.py records the docs a command opens and the doc directories it lists, and keeps its exit code', { skip }, () => {
  const d = tmp('docreads-');
  mkdirSync(join(d, 'docs', 'sub'), { recursive: true });
  writeFileSync(join(d, 'docs', 'a.md'), 'a'); writeFileSync(join(d, 'docs', 'sub', 'b.md'), 'b'); writeFileSync(join(d, 'README.md'), 'r');
  const out = join(d, 'out.json');
  const x = spawnSync('python3', [join(import.meta.dirname, '..', 'scripts', 'doc-reads.py'), d, out, '--', 'sh', '-c', 'cat docs/a.md >/dev/null; ls docs/sub >/dev/null; test -f README.md; exit 3']);
  assert.equal(x.status, 3);
  const o = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(o, { exit: 3, files: ['docs/a.md'], dirs: ['docs/sub'], complete: true });
});

for (const [name, change, runs] of [
  ['a doc the test never opens: re-merged and pushed without a second test run', 'echo more >> docs/OTHER.md', 1],
  ['a doc the test opens: tested again', 'echo more >> docs/READ.md', 2],
  ['a code file: tested again', 'echo "export const b = 1;" > b.js', 2],
  ['a new doc in a directory the test lists: tested again', 'echo n > notes/NEW.md', 2],
  ['a new doc in a directory the test never lists: not tested again', 'echo n > docs/NEW.md', 1],
  ['a deleted doc the test never opens: tested again', 'git rm -q docs/OTHER.md', 2],
  ['a renamed doc the test never opens: tested again', 'git mv docs/OTHER.md docs/MOVED.md', 2],
]) {
  test(`main moves under a passed test by ${name}`, { skip }, async () => {
    const w = makeWorld({ base }); w.branch('feat', { 'feat.js': 'x\n' });
    const runs_ = join(w.root, 'runs'), mark = join(w.root, 'moved');
    const cmd = `echo run >> ${sq(runs_)}; cat docs/READ.md >/dev/null; ls notes >/dev/null; ${moveOnce(w, mark, change)}`;
    const l = lane(w, { test: cmd });
    const r = await l.wait(l.enqueue({ repo: 'r', branch: 'feat' }).id, 60000);
    assert.equal(r.state, 'merged', JSON.stringify(r.reason || r.steps?.map((s) => [s.name, s.ok, s.tail?.slice(-200)])));
    assert.equal(count(runs_), runs, 'test runs');
    const tests = r.steps.filter((s) => s.name === 'test');
    if (runs === 1) assert.match(tests.at(-1).tail, /moved by docs no test opens/);
    assert.equal(w.main(), r.sha, 'the merge is on the target');
    l.stop(); await l.idle?.();
  });
}

test('a .md-only request merges beside a running code turn; the code turn then pushes without testing again', { skip, timeout: 180000 }, async () => {
  const w = makeWorld({ base });
  w.branch('feat', { 'code.js': 'x\n' });
  w.branch('docs/y', { 'docs/NEW.md': 'n\n' });
  const runs_ = join(w.root, 'runs');
  // the code turn's test waits (up to 60 s: a loaded box) until the docs file is on the remote main: only a docs request that does not wait
  // behind the turn can put it there
  const onMain = `git --git-dir=${sq(w.remote)} cat-file -e main:docs/NEW.md 2>/dev/null`;
  const cmd = `if [ -f code.js ]; then echo code >> ${sq(runs_)}; i=0; until ${onMain} || [ $i -ge 1200 ]; do sleep 0.05; i=$((i+1)); done; fi; `
    + `if [ -f docs/NEW.md ] && [ ! -f code.js ]; then echo docs >> ${sq(runs_)}; fi`;
  const l = lane(w, { test: cmd });
  const a = l.enqueue({ repo: 'r', branch: 'feat' });
  const b = l.enqueue({ repo: 'r', branch: 'docs/y' });
  const [ra, rb] = await Promise.all([l.wait(a.id, 150000), l.wait(b.id, 150000)]);
  assert.equal(rb.state, 'merged', JSON.stringify(rb.reason)); assert.ok(rb.side, 'the docs request ran on the side lane');
  assert.equal(ra.state, 'merged', JSON.stringify(ra.reason || ra.steps?.map((s) => [s.name, s.ok, s.tail?.slice(-200)])));
  // the docs merge landed first, under the code turn's merge: it did not wait for it
  assert.equal(spawnSync('git', ['-C', w.remote, 'merge-base', '--is-ancestor', rb.sha, ra.sha]).status, 0, `docs merged before the code turn pushed (docs ${rb.startedAt}..${rb.endedAt}, code ${ra.startedAt}..${ra.endedAt})`);
  assert.deepEqual(readFileSync(runs_, 'utf8').trim().split('\n'), ['code', 'docs'], 'the code test ran once');
  assert.match(ra.steps.filter((s) => s.name === 'test').at(-1).tail, /moved by docs no test opens/);
  assert.equal(w.show('main', 'docs/NEW.md'), 'n\n'); assert.equal(w.show('main', 'code.js'), 'x\n');
  l.stop(); await l.idle?.();
});

test('docsSide: false keeps the docs request in the normal queue', { skip }, async () => {
  const w = makeWorld({ base });
  w.branch('feat', { 'code.js': 'x\n' });
  w.branch('docs/y', { 'docs/NEW.md': 'n\n' });
  const cmd = 'if [ -f code.js ]; then sleep 1; fi';
  const l = lane(w, { test: cmd, docsSide: false });
  const a = l.enqueue({ repo: 'r', branch: 'feat' });
  const b = l.enqueue({ repo: 'r', branch: 'docs/y' });
  const [ra, rb] = await Promise.all([l.wait(a.id, 60000), l.wait(b.id, 60000)]);
  assert.equal(ra.state, 'merged'); assert.equal(rb.state, 'merged'); assert.ok(!rb.side);
  assert.ok(Date.parse(rb.startedAt) >= Date.parse(ra.endedAt), 'the docs request waited its turn');
  l.stop(); await l.idle?.();
});
