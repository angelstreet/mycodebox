// Auto ship (owner 2026-12-05; every mycodebox change, owner 2026-12-06, session codebox-integration-gate): the harness files the lane
// request on STATUS done. Every change goes out; the lane's own gates (merge-policy.js) still hold the gated ones for review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cosmeticOf, gatesOf, docsOnlyOf, createAutoShip, autoShipModeOf } from '../auto-ship.js';

test('public/, docs and tests only is a cosmetic change (owes no bug record)', () => {
  assert.equal(cosmeticOf(['public/style.css', 'public/ask-popup.js', 'test/reader-actions-pill.test.js', 'docs/X.md']), true);
});

test('server code, agent rules, lane control and secrets are not cosmetic', () => {
  assert.equal(cosmeticOf(['public/style.css', 'server.js']), false);
  assert.equal(cosmeticOf(['AGENTS.md']), false);
  assert.equal(cosmeticOf(['merge-policy.js']), false);
  assert.equal(cosmeticOf(['public/.env']), false);
  assert.equal(cosmeticOf([]), false);
});

test('gatesOf names the lane floors a change touches', () => {
  assert.deepEqual(gatesOf(['public/style.css', 'server.js']), []);
  assert.deepEqual(gatesOf(['public/.env']), [{ kind: 'secret', file: 'public/.env' }]);
  assert.deepEqual(gatesOf(['auto-ship.js']), [{ kind: 'lane-control', file: 'auto-ship.js' }]);
});

test('mode switch defaults to live', () => {
  assert.equal(autoShipModeOf(undefined), 'live');
  assert.equal(autoShipModeOf('dry'), 'dry');
  assert.equal(autoShipModeOf('off'), 'off');
});

// a fake git: a pushed branch one commit ahead of main, with the given changed files
function fakeGit({ branch = 'feat/x', head = 'abc123', remote = 'abc123', ahead = '1', files = ['public/style.css'], dirty = '' } = {}) {
  return async (_cwd, args) => {
    const a = args.join(' ');
    if (a === 'rev-parse --abbrev-ref HEAD') return `${branch}\n`;
    if (a.startsWith('status')) return dirty;
    if (a.startsWith('fetch')) return '';
    if (a === 'rev-parse HEAD') return `${head}\n`;
    if (a === `rev-parse origin/${branch}`) return `${remote}\n`;
    if (a.startsWith('rev-list --count')) return `${ahead}\n`;
    if (a.startsWith('diff --name-only')) return files.join('\n');
    throw new Error(`unexpected git ${a}`);
  };
}
const make = (o = {}, extra = {}) => {
  const filed = [], journal = [];
  const s = createAutoShip({ git: fakeGit(o), repoForCwd: async () => 'mycodebox', enqueue: (i) => { filed.push(i); return { id: 'int-1' }; }, record: (e) => journal.push(e), ...extra });
  return { s, filed, journal };
};

test('a pushed branch is filed once, for the session', async () => {
  const { s, filed } = make();
  assert.deepEqual(await s.check({ name: 'sess', cwd: '/w' }), { filed: 'int-1' });
  assert.equal(filed[0].repo, 'mycodebox'); assert.equal(filed[0].branch, 'feat/x'); assert.equal(filed[0].session, 'sess'); assert.equal(filed[0].sha, 'abc123');
  assert.equal(filed[0].by, 'auto-ship');
  assert.deepEqual(await s.check({ name: 'sess', cwd: '/w' }), { skipped: 'already tried' });
  assert.equal(filed.length, 1);
});

test('a server-code change is filed too (owner 2026-12-06: every mycodebox change goes out through auto ship)', async () => {
  const { s, filed, journal } = make({ files: ['server.js'] });
  assert.deepEqual(await s.check({ name: 's', cwd: '/w' }), { filed: 'int-1' });
  assert.equal(filed.length, 1);
  assert.deepEqual(journal[0].gates, []);
  assert.match(filed[0].note, /no gate/);
});

test('a gated change is filed with the gate named (the lane holds it for review)', async () => {
  const { s, filed, journal } = make({ files: ['auto-ship.js'] });
  assert.deepEqual(await s.check({ name: 's', cwd: '/w' }), { filed: 'int-1' });
  assert.deepEqual(journal[0].gates, [{ kind: 'lane-control', file: 'auto-ship.js' }]);
  assert.match(filed[0].note, /lane-control:auto-ship\.js/);
});

test('nothing is filed for an unpushed, dirty, merged or already-queued branch', async () => {
  assert.equal((await make({ remote: 'old' }).s.check({ name: 's', cwd: '/w' })).skipped, 'not pushed');
  assert.equal((await make({ dirty: ' M public/a.js' }).s.check({ name: 's', cwd: '/w' })).skipped, 'uncommitted tracked files');
  assert.equal((await make({ ahead: '0' }).s.check({ name: 's', cwd: '/w' })).skipped, 'already on main');
  assert.equal((await make({ branch: 'main' }).s.check({ name: 's', cwd: '/w' })).skipped, 'branch main');
  const queued = make({}, { requests: () => [{ repo: 'mycodebox', branch: 'feat/x', state: 'queued' }] });
  assert.equal((await queued.s.check({ name: 's', cwd: '/w' })).skipped, 'in the lane');
  const returned = make({}, { requests: () => [{ repo: 'mycodebox', branch: 'feat/x', state: 'returned', branchSha: 'abc123' }] });
  assert.equal((await returned.s.check({ name: 's', cwd: '/w' })).skipped, 'this head was already sent');
  assert.equal(queued.filed.length + returned.filed.length, 0);
});

test('other repos, dry and off file nothing', async () => {
  const other = make({}, { repoForCwd: async () => 'evolai' });
  assert.match((await other.s.check({ name: 's', cwd: '/w' })).skipped, /not on auto ship/);
  const dry = make({}, { mode: () => 'dry' });
  assert.equal((await dry.s.check({ name: 's', cwd: '/w' })).skipped, 'dry');
  assert.equal(dry.journal[0].type, 'auto_ship_dry');
  assert.equal((await make({}, { mode: () => 'off' }).s.check({ name: 's', cwd: '/w' })).skipped, 'off');
  assert.equal(other.filed.length + dry.filed.length, 0);
});

test('a docs-only repo: a task document is filed by the harness, a change with code is not (owner 2026-12-14)', async () => {
  assert.equal(docsOnlyOf(['docs/tasks/TASK-327-x.md', 'README.md']), true);
  assert.equal(docsOnlyOf(['docs/tasks/TASK-327-x.md', 'backend_server/app.py']), false);
  assert.equal(docsOnlyOf(['AGENTS.md']), false, 'an agent rule is not a plain doc');
  assert.equal(docsOnlyOf([]), false);
  const vpt = { repoForCwd: async () => 'virtualpytest' };
  const docs = make({ files: ['docs/tasks/TASK-327-x.md'] }, vpt);
  assert.deepEqual(await docs.s.check({ name: 's', cwd: '/w' }), { filed: 'int-1' });
  assert.equal(docs.filed[0].repo, 'virtualpytest');
  assert.match(docs.filed[0].note, /docs only/);
  const code = make({ files: ['docs/tasks/TASK-327-x.md', 'backend_server/app.py'] }, vpt);
  assert.deepEqual(await code.s.check({ name: 's', cwd: '/w' }), { skipped: 'not docs only' });
  assert.equal(code.filed.length, 0);
  const off = make({ files: ['docs/a.md'] }, { ...vpt, docsRepos: () => [] });
  assert.match((await off.s.check({ name: 's', cwd: '/w' })).skipped, /not on auto ship/);
});
