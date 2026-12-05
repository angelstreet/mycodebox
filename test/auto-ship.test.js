// Auto ship (owner 2026-12-05): a low-risk change has no integration step for the agent; the harness files the lane request on STATUS done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lowRiskOf, serverImportsOf, createAutoShip, autoShipModeOf } from '../auto-ship.js';

test('public/, docs and tests are low risk', () => {
  assert.deepEqual(lowRiskOf(['public/style.css', 'public/ask-popup.js', 'test/reader-actions-pill.test.js', 'docs/X.md']), { low: true });
});

test('server code, agent rules, lane control and server-loaded public files are not', () => {
  assert.equal(lowRiskOf(['public/style.css', 'server.js']).low, false);
  assert.match(lowRiskOf(['AGENTS.md']).why, /agent rules/);
  assert.match(lowRiskOf(['merge-policy.js']).why, /lane-control/);
  assert.match(lowRiskOf(['public/reader-summary.js'], { serverImports: ['public/reader-summary.js'] }).why, /loaded by the server/);
  assert.match(lowRiskOf(['public/.env']).why, /secret/);
  assert.equal(lowRiskOf([]).low, false);
});

test('serverImportsOf reads public/ imports from git grep output', () => {
  assert.deepEqual(serverImportsOf(`import { summaryOf } from './public/reader-summary.js';\nconst x = await import("./public/a.js");`), ['public/reader-summary.js', 'public/a.js']);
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
    if (a.startsWith('grep')) return "import { summaryOf } from './public/reader-summary.js';";
    throw new Error(`unexpected git ${a}`);
  };
}
const make = (o = {}, extra = {}) => {
  const filed = [], journal = [];
  const s = createAutoShip({ git: fakeGit(o), repoForCwd: async () => 'mycodebox', enqueue: (i) => { filed.push(i); return { id: 'int-1' }; }, record: (e) => journal.push(e), ...extra });
  return { s, filed, journal };
};

test('a pushed low-risk branch is filed once, for the session', async () => {
  const { s, filed } = make();
  assert.deepEqual(await s.check({ name: 'sess', cwd: '/w' }), { filed: 'int-1' });
  assert.equal(filed[0].repo, 'mycodebox'); assert.equal(filed[0].branch, 'feat/x'); assert.equal(filed[0].session, 'sess'); assert.equal(filed[0].sha, 'abc123');
  assert.deepEqual(await s.check({ name: 'sess', cwd: '/w' }), { skipped: 'already tried' });
  assert.equal(filed.length, 1);
});

test('nothing is filed for a risky, unpushed, dirty, merged or already-queued branch', async () => {
  assert.match((await make({ files: ['public/style.css', 'integration-lane.js'] }).s.check({ name: 's', cwd: '/w' })).skipped, /^risky: integration-lane.js/);
  assert.match((await make({ files: ['public/reader-summary.js'] }).s.check({ name: 's', cwd: '/w' })).skipped, /loaded by the server/);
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
  const other = make({}, { repoForCwd: async () => 'virtualpytest' });
  assert.match((await other.s.check({ name: 's', cwd: '/w' })).skipped, /not on auto ship/);
  const dry = make({}, { mode: () => 'dry' });
  assert.equal((await dry.s.check({ name: 's', cwd: '/w' })).skipped, 'dry');
  assert.equal(dry.journal[0].type, 'auto_ship_dry');
  assert.equal((await make({}, { mode: () => 'off' }).s.check({ name: 's', cwd: '/w' })).skipped, 'off');
  assert.equal(other.filed.length + dry.filed.length, 0);
});
