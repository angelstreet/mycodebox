// Worktree cleanup when a session is closed (close-cleanup.js). Real throwaway git repos; fake sessions and processes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanupOnClose, afterClose, sessionWorktrees, namedByUnit } from '../close-cleanup.js';
import { createDefaultGit } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { git, commit } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const dg = createDefaultGit();
function world({ merge = true, name = 'feat' } = {}) {
  const w = makeWorld();
  const wt = fs.realpathSync(tmp('ghosty-close-wt-')) + `/${name}-wt`;
  git(w.dev, 'checkout', '-q', '-B', name, 'origin/main');
  commit(w.dev, { [`${name}.js`]: '1\n' }, 'work');
  git(w.dev, 'push', '-q', '-f', 'origin', name);
  git(w.dev, 'checkout', '-q', 'main');
  git(w.dev, 'worktree', 'add', '-q', wt, name);
  if (merge) { git(w.dev, 'merge', '-q', '--ff-only', name); git(w.dev, 'push', '-q', 'origin', 'main'); }
  const stateDir = tmp('ghosty-close-state-');
  const opts = { session: 's1', cwd: wt, stateDir, git: dg, policy: {}, unitDir: tmp('ghosty-close-units-'), refs: { worktrees: new Set(), branches: new Set() }, processCwds: () => new Set() };
  return { w, wt, stateDir, opts };
}
const journal = (dir) => fs.readFileSync(path.join(dir, 'integration', 'worktree-cleanup.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const ledger = (dir, rows) => { fs.mkdirSync(path.join(dir, 'integration'), { recursive: true }); fs.writeFileSync(path.join(dir, 'integration', 'requests.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); };

test('close: a merged, clean worktree the session sat in (any subdirectory) is removed and journaled', async () => {
  const { wt, stateDir, opts } = world();
  fs.mkdirSync(path.join(wt, '.cache'));
  const [r] = await cleanupOnClose({ ...opts, cwd: path.join(wt, '.cache') });
  assert.equal(r.removed, true, r.reason);
  assert.equal(fs.existsSync(wt), false);
  const [j] = journal(stateDir);
  assert.equal(j.on, 'close'); assert.equal(j.session, 's1'); assert.equal(j.removed, true);
});

test('close: a linked worktree of the live checkout goes, the live checkout itself never does', async () => {
  const { w, wt, opts } = world();
  const [live] = await cleanupOnClose({ ...opts, cwd: w.dev, liveCheckouts: [w.dev] });
  assert.equal(live.removed, false); assert.match(live.reason, /live checkout/); assert.ok(fs.existsSync(w.dev));
  const [r] = await cleanupOnClose({ ...opts, liveCheckouts: [w.dev] });
  assert.equal(r.removed, true, r.reason); assert.equal(fs.existsSync(wt), false);
});

test('close: unmerged or unsaved work stays', async () => {
  const a = world({ merge: false });
  const [r] = await cleanupOnClose(a.opts);
  assert.equal(r.removed, false); assert.match(r.reason, /unmerged/); assert.ok(fs.existsSync(a.wt));
  const b = world();
  fs.writeFileSync(path.join(b.wt, 'wip.txt'), 'x');
  const [s] = await cleanupOnClose(b.opts);
  assert.equal(s.removed, false); assert.match(s.reason, /dirty/); assert.ok(fs.existsSync(path.join(b.wt, 'wip.txt')));
});

test('close: anything else using it keeps it (process, pane, lease, open request, unit, parked)', async () => {
  const { wt, stateDir, opts } = world();
  const kept = async (extra, re) => { const [r] = await cleanupOnClose({ ...opts, ...extra }); assert.equal(r.removed, false); assert.match(r.reason, re); assert.ok(fs.existsSync(wt)); };
  await kept({ processCwds: () => new Set([path.join(wt, 'sub')]) }, /process or pane/);
  await kept({ liveCwds: async () => [wt] }, /live tmux session/);
  await kept({ leaseHeld: async () => true }, /lease/);
  await kept({ refs: { worktrees: new Set([wt]), branches: new Set() } }, /open integration request/);
  await kept({ refs: { worktrees: new Set(), branches: new Set(['feat']) } }, /open integration request/);
  const units = tmp('ghosty-close-units-'); fs.writeFileSync(path.join(units, 'job.service'), `[Service]\nExecStart=/usr/bin/node ${wt}/job.js\n`);
  await kept({ unitDir: units }, /user unit job\.service/);
  fs.writeFileSync(path.join(stateDir, 'parked.md'), `keep ${wt}\n`);
  await kept({ policy: { parkedFiles: ['parked.md'] } }, /parked/);
});

test('close: a unit naming a longer sibling path does not count', () => {
  const units = tmp('ghosty-close-units-'); fs.writeFileSync(path.join(units, 'a.service'), 'WorkingDirectory=/home/x/wt-a-old\n');
  assert.equal(namedByUnit('/home/x/wt-a', units), null);
  assert.equal(namedByUnit('/home/x/wt-a-old', units), 'a.service');
});

test('close: worktrees the session sent to the lane count, only from its own life and not taken over by another', () => {
  const stateDir = tmp('ghosty-close-state-');
  const dirs = ['mine', 'older', 'taken', 'other'].map(() => tmp('ghosty-close-wt-'));
  const [mine, older, taken, other] = dirs;
  const row = (id, session, worktree, createdAt) => ({ id, session, worktree, createdAt, state: 'merged' });
  ledger(stateDir, [
    row('1', 's1', mine, '2026-11-30T12:00:00Z'), row('2', 's1', older, '2026-11-01T12:00:00Z'),
    row('3', 's1', taken, '2026-11-30T12:00:00Z'), row('4', 's2', taken, '2026-11-30T13:00:00Z'), row('5', 's2', other, '2026-11-30T12:00:00Z'),
  ]);
  assert.deepEqual(sessionWorktrees({ session: 's1', startedAt: Date.parse('2026-11-30T00:00:00Z'), stateDir }), [mine]);
  assert.deepEqual(sessionWorktrees({ session: 's1', stateDir }), [], 'start time unknown: only the cwd');
});

test('close: origin/main merged elsewhere is fetched before giving up', async () => {
  const { w, wt, opts } = world({ merge: false });
  git(w.lane, 'fetch', '-q', 'origin');
  git(w.lane, 'checkout', '-q', '-B', 'main', 'origin/main'); git(w.lane, 'merge', '-q', '--ff-only', 'origin/feat'); git(w.lane, 'push', '-q', 'origin', 'main');
  git(w.dev, 'update-ref', 'refs/remotes/origin/main', git(w.dev, 'rev-parse', 'feat~1').trim());
  const [r] = await cleanupOnClose(opts);
  assert.equal(r.removed, true, r.reason); assert.equal(fs.existsSync(wt), false);
});

test('afterClose: retries once when the closed agent has not left yet', async () => {
  const { wt, opts } = world();
  let calls = 0;
  const out = await afterClose({ ...opts, processCwds: () => new Set(++calls === 1 ? [wt] : []) }, { sleep: async () => {} });
  assert.equal(out[0].removed, true, out[0].reason); assert.equal(calls, 2);
});
