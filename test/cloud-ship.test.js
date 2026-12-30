// Cloud auto ship (cloud-ship.js): when a cloud session ends STATUS done, codebox files its lane request itself. Fakes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCloudShip, cloudShipModeOf, cloudLabelOf } from '../cloud-ship.js';

const HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40);
function fake({ branch = 'claude/fix-a', target = 'main', remote = 'origin', head = HEAD, ahead = 1, pushed = true, reqs = [], repo = 'mycodebox', clone = '/lane/clone', mode = 'live', label = null } = {}) {
  const calls = [], filed = [], journal = [];
  let reqList = reqs;
  const git = async (cwd, args) => {
    calls.push([cwd, ...args]);
    const a = args.join(' ');
    if (a.startsWith('fetch')) { if (!pushed) throw new Error('remote branch not found'); return ''; }
    if (a === `rev-parse --verify refs/remotes/${remote}/${branch}`) return `${head}\n`;
    if (a === `rev-list --count refs/remotes/${remote}/${target}..${head}`) return `${ahead}\n`;
    throw new Error(`unexpected git ${a}`);
  };
  const ship = createCloudShip({ git, repoForUrl: async () => repo, cloneOf: () => clone, targetOf: () => target, remoteOf: () => remote,
    requests: () => reqList, enqueue: (i) => { filed.push(i); return { id: 'int-9' }; }, record: (e) => journal.push(e),
    labelOf: () => label, mode: () => mode, now: () => 1000 });
  const ev = (over = {}) => ({ session: 'cloud:fix-a', id: 'cse_FAKE1', at: 5, repo: 'demo', sourceUrl: 'https://example.invalid/org/demo.git', branch, label: 'fix-a', ...over });
  return { ship, ev, calls, filed, journal, setReqs: (l) => { reqList = l; } };
}

test('a done cloud session on a pushed branch ahead of the target files one external lane request', async () => {
  const f = fake();
  assert.deepEqual(await f.ship.check(f.ev()), { filed: 'int-9' });
  assert.equal(f.filed.length, 1);
  assert.deepEqual(f.filed[0], { repo: 'mycodebox', branch: 'claude/fix-a', session: null, external: 'cloud-fix-a', sha: HEAD, by: 'cloud-ship',
    note: 'cloud auto ship: filed by codebox when cloud:fix-a ended STATUS done (cloud-fix-a, 1 commit ahead of main)' });
  assert.deepEqual(f.journal.at(-1), { type: 'cloud_ship', session: 'cloud:fix-a', id: 'cse_FAKE1', repo: 'mycodebox', branch: 'claude/fix-a', head: HEAD, label: 'fix-a', ahead: 1, integration: 'int-9' });
  assert.deepEqual(await f.ship.check(f.ev()), { skipped: 'already tried' });
  assert.equal(f.filed.length, 1);
  assert.ok(f.calls.every((c) => c[0] === '/lane/clone'), 'git runs in the lane clone');
});

test('skips: no branch, not claude/, no url, repo unknown or without clone, not pushed, nothing ahead', async () => {
  assert.equal((await fake().ship.check(fake().ev({ branch: 'main' }))).skipped, 'no cloud branch');
  assert.equal((await fake().ship.check(fake().ev({ branch: 'feat/x' }))).skipped, 'not a claude/ branch');
  assert.equal((await fake().ship.check(fake().ev({ branch: 'claude/../x' }))).skipped, 'not a claude/ branch');
  assert.equal((await fake().ship.check(fake().ev({ sourceUrl: null }))).skipped, 'no repo url');
  assert.equal((await fake({ repo: null }).ship.check(fake().ev())).skipped, 'repo not on the lane');
  assert.equal((await fake({ clone: null }).ship.check(fake().ev())).skipped, 'repo has no clone');
  assert.equal((await fake({ pushed: false }).ship.check(fake().ev())).skipped, 'branch not pushed');
  assert.equal((await fake({ ahead: 0 }).ship.check(fake().ev())).skipped, 'nothing ahead of the target');
  for (const f of [fake({ repo: null }), fake({ pushed: false }), fake({ ahead: 0 })]) assert.equal(f.filed.length, 0);
});

test('skips a branch already queued or running, or a head already sent; a newer push on a returned one is filed again', async () => {
  const queued = fake({ reqs: [{ repo: 'mycodebox', branch: 'claude/fix-a', state: 'queued' }] });
  assert.equal((await queued.ship.check(queued.ev())).skipped, 'in the lane');
  const running = fake({ reqs: [{ repo: 'mycodebox', branch: 'claude/fix-a', state: 'running' }] });
  assert.equal((await running.ship.check(running.ev())).skipped, 'in the lane');
  const sent = fake({ reqs: [{ repo: 'mycodebox', branch: 'claude/fix-a', state: 'returned', branchSha: HEAD }] });
  assert.equal((await sent.ship.check(sent.ev())).skipped, 'this head was already sent');
  assert.equal(sent.filed.length, 0);
  const again = fake({ reqs: [{ repo: 'mycodebox', branch: 'claude/fix-a', state: 'returned', branchSha: OLD }] });
  assert.deepEqual(await again.ship.check(again.ev()), { filed: 'int-9' });
  const other = fake({ reqs: [{ repo: 'virtualpytest', branch: 'claude/fix-a', state: 'queued' }] });
  assert.deepEqual(await other.ship.check(other.ev()), { filed: 'int-9' }, 'another repo does not block it');
});

test('the mode switch defaults to live; dry journals only; off does nothing', async () => {
  assert.equal(cloudShipModeOf(undefined), 'live');
  assert.equal(cloudShipModeOf('dry'), 'dry');
  assert.equal(cloudShipModeOf('off'), 'off');
  const dry = fake({ mode: 'dry' });
  assert.deepEqual(await dry.ship.check(dry.ev()), { skipped: 'dry' });
  assert.equal(dry.filed.length, 0);
  assert.equal(dry.journal[0].type, 'cloud_ship_dry');
  const off = fake({ mode: 'off' });
  assert.deepEqual(await off.ship.check(off.ev()), { skipped: 'off' });
  assert.equal(off.calls.length, 0);
});

test('label: the logged one, else the branch word; safe for the lane external label', async () => {
  assert.equal(cloudLabelOf('fix-a'), 'fix-a');
  assert.equal(cloudLabelOf(null, 'claude/fix-b'), 'fix-b');
  assert.equal(cloudLabelOf('a/b c', 'claude/x'), 'a-b-c');
  assert.equal(cloudLabelOf('x'.repeat(80)), 'x'.repeat(50));
  const f = fake({ label: 'fix-a' });
  await f.ship.check(f.ev({ label: null }));
  assert.equal(f.filed[0].external, 'cloud-fix-a');
  const viaBranch = fake();
  await viaBranch.ship.check(viaBranch.ev({ label: null }));
  assert.equal(viaBranch.filed[0].external, 'cloud-fix-a');
});

test('wiring: server hands a cloud card done to cloudShip, switched by manager.json cloudAutoShip', () => {
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /import \{ createCloudShip, cloudShipModeOf \} from '\.\/cloud-ship\.js';/);
  assert.match(server, /onDone: \(e\) => cloudShip\.check\(e\)/);
  assert.match(server, /cloudShipModeOf\(readManagerConfig\(\)\.cloudAutoShip\)/);
});

// 2026-12-30, c-20261230-103221: the API named the VM's local branch, never pushed; the work was on the branch cloud-start assigned.
test('the assigned branch is filed when the VM reports another name; the reported one is the fallback', async () => {
  const f = fake();
  assert.deepEqual(await f.ship.check(f.ev({ pushBranch: 'claude/fix-a', branch: 'claude/compact-list-ufynvh' })), { filed: 'int-9' });
  assert.equal(f.filed[0].branch, 'claude/fix-a');
  const g = fake();   // rev-parse knows claude/fix-a only: the assigned name is "not pushed"
  assert.deepEqual(await g.ship.check(g.ev({ pushBranch: 'claude/other', branch: 'claude/fix-a' })), { filed: 'int-9' });
  assert.equal(g.filed[0].branch, 'claude/fix-a');
  const sent = fake({ reqs: [{ repo: 'mycodebox', branch: 'claude/fix-a', state: 'returned', branchSha: HEAD }] });
  await sent.ship.check(sent.ev({ pushBranch: 'claude/fix-a', branch: 'claude/zzz' }));
  assert.ok(!sent.calls.some((c) => c.join(' ').includes('claude/zzz')), 'already sent: the other name is not tried');
});

test('a skip is journalled with its reason and the names tried', async () => {
  const f = fake({ pushed: false });
  await f.ship.check(f.ev({ pushBranch: 'claude/fix-a', branch: 'claude/zzz' }));
  assert.deepEqual(f.journal, [{ type: 'cloud_ship_skip', session: 'cloud:fix-a', id: 'cse_FAKE1', branches: ['claude/fix-a', 'claude/zzz'], reason: 'branch not pushed' }]);
});

test('wiring: the cloud list is read on a timer with no page open', () => {
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /if \(cloudCards\) setInterval\(/);
});
