import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmp } from './helpers-tmp.js';
import { redact, normalize, createFoundBugs, unreportedBugOf } from '../found-bugs.js';
import { createLeftovers, IDLE_MS } from '../done-leftovers.js';
import { createManagerEvents } from '../manager-events.js';

const REVISE = "I could not list the virtual scripts through the REST endpoint (the call returned an error), so my evidence is that the dispatcher's own lookup succeeds.\n\nSTATUS: done — ft-revise merged";
const CLEAN = 'All merged and deployed, tests green.\n\nSTATUS: done — branch x merged and deployed';

test('redact: tokens, keys, passwords and URL credentials never reach the store', () => {
  const t = redact('curl -H "x-ghosty-reporter-token: abcd1234efgh5678" token=ghp_abcdefghijklmnop1234 password: hunter22 https://u:pw@host/x ' + 'A'.repeat(48));
  assert.doesNotMatch(t, /abcd1234efgh|ghp_abc|hunter22|u:pw|AAAAAAAA/);
  assert.match(t, /redacted/);
  assert.equal(redact('plain text about /api/x'), 'plain text about /api/x');
});

test('normalize: title required, blocking parsed, fields clipped', () => {
  assert.equal(normalize({}).invalid, 'title required');
  const r = normalize({ title: 'x', blocking: 'yes', session: 's 1!', repro: 'r '.repeat(2500) });
  assert.equal(r.blocking, true); assert.equal(r.session, 's1'); assert.ok(r.repro.length <= 1200);
  assert.equal(normalize({ title: 'x', blocking: 'no' }).blocking, false);
});

test('store: add appends, dedupes same title + session within 24 h, then allows again; counts; remove only test reports', async () => {
  const dir = tmp('ghosty-fb-'); let t = 1e12; const seen = [];
  const fb = createFoundBugs({ stateDir: dir, now: () => t, onNew: async (b) => { seen.push(b.id); } });
  const a = await fb.add({ title: 'REST list errors', session: 'ft', blocking: 'yes', error: 'token=supersecret99' });
  assert.equal(a.ok, true); assert.equal(a.duplicate, false);
  assert.doesNotMatch(readFileSync(fb.file, 'utf8'), /supersecret99/);
  t += 3600e3;
  assert.equal((await fb.add({ title: 'rest LIST errors', session: 'ft' })).duplicate, true);
  assert.equal((await fb.add({ title: 'REST list errors', session: 'other' })).duplicate, false);
  t += 24 * 3600e3;
  assert.equal((await fb.add({ title: 'REST list errors', session: 'ft' })).duplicate, false);
  assert.equal(seen.length, 3);
  assert.deepEqual(await fb.counts(), { total: 3, blocking: 1, last24h: 2 });
  assert.equal((await fb.remove(a.bug.id)).ok, false);
  const tb = await fb.add({ title: 'probe', session: 'ft', test: true });
  assert.equal((await fb.remove(tb.bug.id)).ok, true);
  assert.equal((await fb.list()).some((b) => b.id === tb.bug.id), false);
  assert.equal(await fb.recentBy('ft'), true);
});

test('unreportedBugOf: the real ft-revise sentence is caught, a clean closing text and one that filed a bug are not', () => {
  assert.match(unreportedBugOf(REVISE).sentence, /could not list the virtual scripts/);
  assert.equal(unreportedBugOf(CLEAN), null);
  assert.equal(unreportedBugOf(REVISE + '\nFiled with found-bug (bug-1a2b3c4d).'), null);
  assert.equal(unreportedBugOf(''), null);
  assert.ok(unreportedBugOf('The failing test is pre-existing and unrelated to my change.\nSTATUS: done'));
});

test('watcher: bug-unreported fires once for an idle done session; a recent found-bug record silences it', async () => {
  const events = []; const recent = new Set();
  const w = createLeftovers({ listIdle: async () => [{ name: 'ft-revise', text: REVISE, idleMs: IDLE_MS + 1 }], record: async (e) => { events.push(e); }, log: { error() {} },
    classify: (text, name) => { const ub = unreportedBugOf(text); return ub && !recent.has(name) ? { kind: 'bug-unreported', items: [ub.sentence], title: 'bug mentioned, not reported' } : null; } });
  await w.tick(); await w.tick();
  assert.equal(events.length, 1);
  assert.equal(events[0].key, 'ft-revise:bug-unreported');
  assert.match(events[0].items[0], /returned an error/);
  recent.add('ft-revise');
  const w2 = createLeftovers({ listIdle: async () => [{ name: 'ft-revise', text: REVISE, idleMs: IDLE_MS + 1 }], record: async (e) => { events.push(e); }, log: { error() {} },
    classify: (text, name) => { const ub = unreportedBugOf(text); return ub && !recent.has(name) ? { kind: 'x', items: ['x'] } : null; } });
  await w2.tick();
  assert.equal(events.length, 1);
});

test('feed: kind bug carries the bug object; bug-unreported carries items; both pass the manager event filter', async () => {
  const dir = tmp('ghosty-fb-feed-');
  const me = createManagerEvents({ stateDir: dir });
  await me.record({ key: 'ft:bug', title: 'ft: bug found: x', body: 'b', bug: { id: 'bug-1', title: 'x', blocking: true } });
  await me.record({ key: 'ft:bug-unreported', title: 't', body: 'b', items: ['could not do it'] });
  const rows = await me.tail();
  assert.equal(rows[0].kind, 'bug'); assert.equal(rows[0].bug.blocking, true);
  assert.equal(rows[1].kind, 'bug-unreported'); assert.deepEqual(rows[1].items, ['could not do it']);
  const SH = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'manager-event-filter.sh');
  const r = spawnSync('bash', [SH], { env: { ...process.env, GHOSTY_STATE_DIR: dir }, input: rows.map((x) => JSON.stringify(x)).join('\n') + '\n', encoding: 'utf8', timeout: 20000 });
  assert.deepEqual(r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l).l.kind), ['bug', 'bug-unreported']);
  assert.ok(existsSync(SH));
});

test('store: filing with every field set still works after a test report was removed (tombstone has no title)', async () => {
  const fb = createFoundBugs({ stateDir: tmp('ghosty-fb-tomb-') });
  const t = await fb.add({ title: 'probe', session: 's', test: true });
  assert.equal((await fb.remove(t.bug.id)).ok, true);
  const full = { title: 'All Fields', endpoint: 'GET /api/x', repro: 'steps', error: 'exact text', workaround: 'w', blocking: 'yes', session: 's' };
  const a = await fb.add(full);
  assert.equal(a.ok, true); assert.equal(a.bug.blocking, true);
  assert.equal((await fb.add({ ...full, title: 'all fields' })).duplicate, true);
  // a removed test report does not dedupe a new filing of the same title
  const again = await fb.add({ title: 'probe', session: 's', test: true });
  assert.equal(again.duplicate, false);
});

test('store: fixed marks a report, keeps it listed with fixed: true and leaves the open counts; unknown ids fail', async () => {
  const fb = createFoundBugs({ stateDir: tmp('ghosty-fb-fixed-') });
  const a = await fb.add({ title: 'detector false positive', session: 'manager', blocking: 'yes' });
  assert.deepEqual(await fb.counts(), { total: 1, blocking: 1, last24h: 1 });
  assert.equal((await fb.fixed(a.bug.id, 'guards in owner-push.js token=sekret123')).ok, true);
  const l = (await fb.list())[0];
  assert.equal(l.fixed, true); assert.doesNotMatch(l.fixedNote, /sekret123/);
  assert.deepEqual(await fb.counts(), { total: 0, blocking: 0, last24h: 0 });
  assert.equal((await fb.fixed('bug-00000000')).ok, false);
  assert.equal((await fb.add({ title: 'next one', session: 'manager' })).ok, true);
});

test('store: resolve records state, commit, who and when; unresolved filter and counts drop it; bad state / missing commit fail', async () => {
  const fb = createFoundBugs({ stateDir: tmp('ghosty-fb-resolve-') });
  const a = (await fb.add({ title: 'one', session: 's' })).bug, b = (await fb.add({ title: 'two', session: 's' })).bug;
  assert.equal((await fb.resolve(a.id, { state: 'fixed' })).ok, false);
  assert.equal((await fb.resolve(a.id, { state: 'nope', commit: 'abc1234' })).ok, false);
  assert.equal((await fb.resolve('bug-00000000', { state: 'wontfix' })).ok, false);
  assert.equal((await fb.resolve(a.id, { state: 'fixed', commit: 'abc1234', note: 'token=sekret123 done', by: 'sweep' })).ok, true);
  assert.equal((await fb.resolve(b.id, { state: 'doc-only', note: 'rule in docs', by: 'sweep' })).ok, true);
  const l = await fb.list();
  assert.equal(l[0].state, 'fixed'); assert.equal(l[0].fixed, true); assert.equal(l[0].commit, 'abc1234'); assert.equal(l[0].resolvedBy, 'sweep'); assert.doesNotMatch(l[0].resolvedNote, /sekret123/);
  assert.equal(l[1].state, 'doc-only'); assert.notEqual(l[1].fixed, true);
  assert.equal((await fb.list({ unresolved: true })).length, 0);
  assert.deepEqual(await fb.counts(), { total: 0, blocking: 0, last24h: 0 });
});

test('store: duplicate state needs no commit; list pages by state, limit and offset (bug-6829b74a)', async () => {
  const fb = createFoundBugs({ stateDir: tmp('ghosty-fb-page-') });
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await fb.add({ title: `bug ${i}`, session: 's' })).bug.id);
  assert.equal((await fb.resolve(ids[1], { state: 'duplicate', note: `same as ${ids[0]}` })).ok, true);
  assert.deepEqual((await fb.list({ state: 'duplicate' })).map((b) => b.id), [ids[1]]);
  assert.deepEqual((await fb.list({ state: 'open' })).map((b) => b.id), [ids[0], ids[2], ids[3], ids[4]]);
  assert.deepEqual((await fb.list({ limit: 2 })).map((b) => b.id), [ids[3], ids[4]]);
  assert.deepEqual((await fb.list({ limit: 2, offset: 2 })).map((b) => b.id), [ids[1], ids[2]]);
  assert.deepEqual((await fb.list({ limit: 2, offset: 9 })), []);
});

// Regression (task176-tree-naming reported "Cannot read properties of undefined (reading 'toLowerCase')" with every flag set):
// the real CLI with the full flag set against a store that already holds tombstone, fixed and resolve marker lines (no title).
test('CLI: every flag set files cleanly against a store with marker lines', async () => {
  const { createServer } = await import('node:http');
  const { createFoundBugs } = await import('../found-bugs.js');
  const fb = createFoundBugs({ stateDir: tmp('ghosty-fb-cli-') });
  const old = (await fb.add({ title: 'old', session: 's' })).bug, t = (await fb.add({ title: 'probe', session: 's', test: true })).bug;
  await fb.remove(t.id); await fb.fixed(old.id, 'n'); await fb.resolve(old.id, { state: 'fixed', commit: 'abc1234' });
  const srv = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const r = await fb.add(JSON.parse(body));
    res.writeHead(r.ok ? 200 : 400, { 'content-type': 'application/json' }).end(JSON.stringify(r));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    const { promisify } = await import('node:util');
    const { execFile } = await import('node:child_process');
    const env = { ...process.env, PORT: String(srv.address().port), MYCODEBOX_CONFIG_DIR: '/nonexistent', GHOSTY_URL: '', MYCODEBOX_URL: '' };
    const flags = ['--checked-main', 'abc1234', '--tried', 'read the handler and tried', '--why-not-fixed', 'other-area', '--reason', 'r', '--title', 'host unreachable (No route to host)', '--endpoint', 'ssh host:227', '--repro', 'ssh from codebox', '--error', 'ssh: No route to host', '--workaround', 'none', '--blocking', 'no', '--session', 'cli-test'];
    const out = await promisify(execFile)('sh', ['scripts/found-bug', ...flags], { env });
    assert.match(out.stdout, /^filed bug-[0-9a-f]{8}/);
    const again = await promisify(execFile)('sh', ['scripts/found-bug', ...flags], { env });
    assert.match(again.stdout, /already filed/);
    const rows = (await fb.list()).filter((b) => b.session === 'cli-test');
    assert.equal(rows.length, 1); assert.equal(rows[0].blocking, false); assert.equal(rows[0].workaround, 'none');
  } finally { srv.close(); }
});

import { sendBackOf, sendBackText, sweepGroups } from '../found-bugs.js';
test('why/reason are stored; a record without why is marked missing; send-back heuristic', async () => {
  const b = createFoundBugs({ stateDir: tmp('fb-why-') });
  const a = (await b.add({ title: 'a', session: 's1', why: 'large', reason: 'big', repro: 'x' })).bug;
  assert.equal(a.why, 'large'); assert.equal(a.reason, 'big');
  const o = (await b.add({ title: 'old client', session: 's1', repro: 'x' })).bug;
  assert.equal(o.why, 'missing');
  assert.equal(sendBackOf(o), false, 'cut 13 (2026-12-06): a small or unexplained filing is not sent back');
  assert.equal(sendBackOf({ ...o, blocking: true }), false);
  assert.equal(sendBackOf({ ...o, repro: '' }), false);
  assert.equal(sendBackOf({ ...o, why: 'credentials' }), false);
  assert.equal(sendBackOf({ ...o, title: 'token leaks in log' }), false);
  assert.equal(sendBackOf({ ...o, test: true }), false);
  assert.match(sendBackText(o), /You filed bug-[0-9a-f]{8}\. If it is small, claim it \(found-bug --claim bug-[0-9a-f]{8}\), fix it now in your own worktree and resolve it/);
});
test('week(): filed vs fixed by finder vs by a worker', async () => {
  const b = createFoundBugs({ stateDir: tmp('fb-wk-') });
  const x = (await b.add({ title: 'x', session: 's1', why: 'large' })).bug, y = (await b.add({ title: 'y', session: 's1', why: 'large' })).bug;
  await b.add({ title: 'z', session: 's2' });
  await b.resolve(x.id, { state: 'fixed', commit: 'abc', by: 's1' }); await b.resolve(y.id, { state: 'fixed', commit: 'def', by: 'worker-1' });
  assert.deepEqual(await b.week(7), { days: 7, daily: [{ day: new Date().toISOString().slice(0, 10), filed: 3, fixedByFinderPct: 33, staleClosedPct: 0 }], staleClosed: 0, filed: 3, fixed: 2, fixedByFinder: 1, fixedByWorker: 1, open: 1, whyMissing: 1 });
});

test('claim: one holder at a time, renewable by the holder, expires after 2 h, dropped by a resolve; list shows it', async () => {
  const { createFoundBugs, CLAIM_MS } = await import('../found-bugs.js');
  let t = Date.UTC(2026, 10, 11, 12, 0);
  const b = createFoundBugs({ stateDir: tmp('fb-claim-'), now: () => t });
  const { bug } = await b.add({ title: 'x', session: 'filer', why: 'large', reason: 'r' });
  assert.equal((await b.claim(bug.id, {})).ok, false, 'a session is required');
  assert.equal((await b.claim('bug-00000000', { session: 'a' })).error, 'no such bug');
  assert.equal((await b.claim(bug.id, { session: 'mac-a' })).ok, true);
  const r = await b.claim(bug.id, { session: 'worker-b' });
  assert.equal(r.ok, false); assert.equal(r.claimedBy, 'mac-a');
  assert.equal((await b.claim(bug.id, { session: 'mac-a' })).renewed, true);
  assert.equal((await b.list()).find((x) => x.id === bug.id).claim.by, 'mac-a');
  t += CLAIM_MS + 1;
  assert.equal((await b.list()).find((x) => x.id === bug.id).claim, undefined, 'expired');
  assert.equal((await b.claim(bug.id, { session: 'worker-b' })).ok, true);
  await b.resolve(bug.id, { state: 'fixed', commit: 'abc123', by: 'worker-b' });
  assert.match((await b.claim(bug.id, { session: 'mac-a' })).error, /already resolved \(fixed in abc123\)/);
});

test('sweepGroups: one message per live filer, only small-looking open reports', () => {
  const mk = (id, session, over = {}) => ({ id, session, title: 't ' + id, repro: 'r', why: 'missing', blocking: false, ...over });
  const g = sweepGroups([mk('bug-1', 'a'), mk('bug-2', 'a'), mk('bug-3', 'b', { blocking: true }), mk('bug-4', 'c'), mk('bug-5', 'a', { resolved: true })], ['a', 'b']);
  assert.equal(g.length, 0, 'cut 13: a small filing is no longer swept back to its finder');
  const f = sweepGroups([mk('bug-1', 'a', { why: 'fixing-now' }), mk('bug-2', 'a', { why: 'fixing-now' })], ['a']);
  assert.equal(f.length, 1); assert.equal(f[0].count, 2); assert.match(f[0].text, /bug-1.*bug-2/);
});

test('manager block shows the weekly bugs row only when the scorecard carries bugs', async () => {
  const { managerBlockHtml } = await import('../public/usage.js');
  const b = { tokens: { input: 1, output: 1, cache_read: 0, cache_write: 0 }, calls: 1 };
  const score = { score: 50, components: {}, cost: { session: b, subagents: b, workers: b, jev: b, reviewer: b, judge: b, total: b }, budget: {}, jev: {}, perf: {} };
  const html = managerBlockHtml(score, [], { bugs: { days: 7, filed: 9, fixed: 4, fixedByFinder: 3, fixedByWorker: 1, open: 5, whyMissing: 2 } });
  assert.match(html, /Bugs \(7 d\).*9 filed/s); assert.match(html, /3 fixed by the finder.*1 by a worker.*5 open.*2 filed without a reason/s);
  assert.doesNotMatch(managerBlockHtml(score, [], {}), /Bugs \(/);
});

test('a report stored before the why field existed counts as missing (send-back, sweep, weekly number)', async () => {
  assert.equal(sendBackOf({ id: 'bug-1', session: 'a', title: 't', repro: 'r' }), false);
  const dir = tmp('fb-legacy-'); const fs = await import('node:fs');
  fs.writeFileSync(join(dir, 'found-bugs.jsonl'), JSON.stringify({ id: 'bug-aaaaaaaa', session: 'a', title: 'old', at: new Date().toISOString(), repro: 'r', blocking: false }) + '\n');
  assert.equal((await createFoundBugs({ stateDir: dir }).week(7)).whyMissing, 1);
});

import { liveTuningOf, liveTuningRule } from '../found-bugs.js';
test('a large/host-or-device filing whose reason is only live tuning on a device is sent back with the lease rule', async () => {
  const b = createFoundBugs({ stateDir: tmp('fb-live-') });
  for (const reason of ['needs live tuning on device50', 'Needs live tuning on the device', 'needs a device run to tune thresholds', 'tuning on the real device required']) {
    const r = await b.add({ title: 't ' + reason, session: 's1', why: 'host-or-device', reason, repro: 'x' });
    assert.equal(r.ok, false, reason); assert.equal(r.error, liveTuningRule); assert.match(r.error, /vpt-lease claim .* --any <group> --wait/);
  }
  assert.equal((await b.add({ title: 'big', session: 's1', why: 'large', reason: 'needs live tuning on device50' })).ok, false);
  assert.equal((await b.list()).length, 0);
  // a real blocker, another why, or unrelated reasons still file
  assert.equal((await b.add({ title: 'a', session: 's1', why: 'host-or-device', reason: 'needs live tuning on device50 but the host is unreachable' })).ok, true);
  assert.equal((await b.add({ title: 'b', session: 's1', why: 'credentials', reason: 'needs live tuning on device50' })).ok, true);
  assert.equal((await b.add({ title: 'c', session: 's1', why: 'large', reason: 'touches 12 modules' })).ok, true);
  assert.equal(liveTuningOf({ why: 'large', reason: '' }), false);
});

// Proof gate, effort / equivalent send-back, possibly-fixed marks, per-day stats (owner 2026-11-16)
import { proofMissing, effortOf, equivalentFreeOf, possiblyFixedOf } from '../found-bugs.js';
const PROOF = { checkedMain: 'abc1234', error: 'HTTP 500 Internal', tried: 'read the handler, could not find it' };
test('proof gate: refuses a filing with no checked-main / error / tried, accepts one with proof on a recent main sha', async () => {
  const dir = tmp('fb-proof-');
  const b = createFoundBugs({ stateDir: dir, proof: async (sha) => (sha === 'abc1234' ? '' : `--checked-main ${sha} is not on origin/main`) });
  const base = { title: 'GET /api/x 500', session: 's1', why: 'large', reason: 'touches 12 modules', repro: 'curl it' };
  for (const [patch, re] of [[{}, /checked-main/], [{ checkedMain: 'zz' }, /checked-main/], [{ checkedMain: 'abc1234', error: 'x', tried: PROOF.tried }, /--error/], [{ checkedMain: 'abc1234', error: PROOF.error }, /--tried/], [{ ...PROOF, checkedMain: 'def5678' }, /not on origin\/main/]]) {
    const r = await b.add({ ...base, ...patch }); assert.equal(r.ok, false); assert.match(r.error, re);
  }
  assert.equal((await b.add({ ...base, ...PROOF })).ok, true);
  assert.equal((await b.add({ title: 'idea: a timer', session: 's1' })).ok, true, 'ideas are not bugs');
  assert.equal((await b.add({ title: 'probe', session: 's1', test: true })).ok, true);
  assert.match(proofMissing({ title: 't', checkedMain: '', error: '', tried: '' }), /checked-main/);
});
test('send-back: effort wording and a claimable equivalent device go back to a live filer', () => {
  const b = (o) => ({ id: 'bug-1', title: 't', why: 'large', reason: '', repro: '', blocking: false, ...o });
  assert.equal(effortOf(b({ reason: 'too big for this session' })), true);
  assert.equal(effortOf(b({ reason: 'touches 12 modules' })), false);
  assert.equal(effortOf(b({ reason: 'too long but the host is unreachable' })), false);
  assert.equal(sendBackOf(b({ why: 'host-or-device', reason: 'would take hours', blocking: true })), true);
  const inv = 'stb3: vpt-pi1/device5 (free)  vpt-mf1/device2 (free)  vpt-pi3/device1 (UNHEALTHY: host down)\n';
  const dev = b({ why: 'host-or-device', reason: 'device5 shows it', title: 'zap fails on vpt-pi1/device5', repro: 'r' });
  assert.equal(equivalentFreeOf(dev, inv, ''), 'vpt-mf1/device2');
  assert.equal(equivalentFreeOf(dev, inv, 'node1/vpt-mf1/device2 agent=x'), '', 'held members are not claimable');
  assert.equal(sendBackOf(dev, { equivalent: 'vpt-mf1/device2' }), true);
  assert.equal(sendBackOf(dev), false, 'a host-or-device report with no free equivalent stays filed');
  assert.match(sendBackText(dev, { equivalent: 'vpt-mf1/device2' }), /vpt-mf1\/device2/);
});
test('possibly fixed: a commit on main after the report that names its id or most of its title; checked clears it; per-day stats', async () => {
  const bug = { id: 'bug-aaaa1111', title: 'lease queue claim ignores holder pid on restart', at: '2026-11-10T10:00:00Z' };
  const c = (at, subject) => ({ sha: 'f'.repeat(40), at, subject });
  assert.ok(possiblyFixedOf(bug, [c('2026-11-11T00:00:00Z', 'lease: claim keeps holder pid on queue restart')]));
  assert.ok(possiblyFixedOf(bug, [c('2026-11-11T00:00:00Z', 'fix bug-aaaa1111')]));
  assert.equal(possiblyFixedOf(bug, [c('2026-11-09T00:00:00Z', 'fix bug-aaaa1111')]), null, 'older than the report');
  assert.equal(possiblyFixedOf(bug, [c('2026-11-11T00:00:00Z', 'docs: manager manual')]), null);
  assert.equal(possiblyFixedOf({ ...bug, title: 'idea: ' + bug.title }, [c('2026-11-11T00:00:00Z', 'fix bug-aaaa1111')]), null);
  const dir = tmp('fb-pf-'), t = Date.now();
  const fb = createFoundBugs({ stateDir: dir, now: () => t, commits: async () => [{ sha: 'a'.repeat(40), at: new Date(t + 1000).toISOString(), subject: 'lease queue claim holder pid restart fixed' }] });
  const x = (await fb.add({ title: 'lease queue claim ignores holder pid on restart', session: 's', why: 'large', reason: 'r' })).bug;
  assert.equal((await fb.list({ unresolved: true }))[0].possiblyFixed.sha, 'a'.repeat(40));
  assert.equal((await fb.checked(x.id, 'drain')).ok, true);
  assert.equal((await fb.list({ unresolved: true }))[0].possiblyFixed, undefined);
  const y = (await fb.add({ title: 'other stale one', session: 's', why: 'large', reason: 'r' })).bug;
  await fb.resolve(y.id, { state: 'wontfix', note: 'already fixed on main', by: 'bugdrain-1' });
  const w = await fb.week(7); assert.equal(w.daily.length, 1); assert.equal(w.daily[0].filed, 2); assert.equal(w.daily[0].staleClosedPct, 50); assert.equal(w.staleClosed, 1);
});

// Repo of a bug (owner 2026-11-16): the proof and the possibly-fixed marks use that repo's origin/main
test('repo: explicit > endpoint > cwd repo > mycodebox; proof and possibly-fixed use the bug repo', async () => {
  const { repoOf } = await import('../found-bugs.js');
  assert.equal(repoOf({}), 'mycodebox');
  assert.equal(repoOf({ cwdRepo: 'virtualpytest' }), 'virtualpytest');
  assert.equal(repoOf({ repo: 'mycodebox', cwdRepo: 'virtualpytest' }), 'mycodebox');
  assert.equal(repoOf({ endpoint: 'GET ~/virtualpytest/x', cwdRepo: 'mycodebox' }), 'virtualpytest');
  const shas = { mycodebox: 'abc1234', virtualpytest: 'def5678' }, seen = [];
  const b = createFoundBugs({ stateDir: tmp('fb-repo-'), proof: async (sha, repo) => { seen.push(repo); return sha === shas[repo] ? '' : `${sha} not on ${repo}`; } });
  const base = { why: 'large', reason: 'touches 12 modules', error: 'run-now takes no lease', tried: 'read the handler, could not find it' };
  const vpt = await b.add({ ...base, title: 'run-now of a nightly takes no lease', session: 's', cwdRepo: 'virtualpytest', checkedMain: 'def5678' });
  assert.equal(vpt.ok, true); assert.equal(vpt.bug.repo, 'virtualpytest');
  const dash = await b.add({ ...base, title: 'dashboard proof missing', session: 's', cwdRepo: 'mycodebox' });
  assert.equal(dash.ok, false); assert.match(dash.error, /checked-main/);
  assert.equal((await b.add({ ...base, title: 'wrong repo sha', session: 's', cwdRepo: 'mycodebox', checkedMain: 'def5678' })).ok, false, 'a vpt sha does not prove a dashboard bug');
  assert.deepEqual(seen, ['virtualpytest', 'mycodebox']);
  const t = Date.now();
  const fb = createFoundBugs({ stateDir: tmp('fb-repo2-'), now: () => t, commits: async (repo) => (repo === 'mycodebox' ? [{ sha: 'a'.repeat(40), at: new Date(t + 1000).toISOString(), subject: 'lease queue claim holder pid restart fixed' }] : []) });
  await fb.add({ title: 'lease queue claim ignores holder pid on restart', session: 's', why: 'large', reason: 'r', repo: 'virtualpytest' });
  await fb.add({ title: 'lease queue claim ignores holder pid on restart', session: 't', why: 'large', reason: 'r' });
  const l = await fb.list({ unresolved: true });
  assert.equal(l.find((x) => x.repo === 'virtualpytest').possiblyFixed, undefined, 'a dashboard commit does not mark a vpt bug');
  assert.ok(l.find((x) => x.repo === 'mycodebox').possiblyFixed);
});

test('possibly-fixed marks follow a commit whose subject or date changes, although each commit is only worked out once', () => {
  const bug = { id: 'bug-memo0001', at: '2026-11-01T00:00:00Z', title: 'Dashboard freezes while listing reported problems' };
  const commit = { sha: 'abc1234', at: '2026-11-02T00:00:00Z', subject: 'unrelated change' };
  assert.equal(possiblyFixedOf(bug, [commit]), null);
  commit.subject = 'dashboard freezes listing reported problems no more';
  assert.equal(possiblyFixedOf(bug, [commit]).sha, 'abc1234');
  assert.equal(possiblyFixedOf(bug, [commit]).sha, 'abc1234');
  commit.at = '2026-10-31T00:00:00Z';
  assert.equal(possiblyFixedOf(bug, [commit]), null);
});

test('possiblyFixedOf gives the same answer when its texts were processed before', () => {
  const c = (subject) => ({ sha: 'abc1234', at: '2026-11-11T00:00:00Z', subject });
  const bug = (id, title) => ({ id, title, at: '2026-11-10T00:00:00Z' });
  const commits = [c('Lease: claim keeps HOLDER pid on queue restart, closes BUG-AAAA1111')];
  for (let i = 0; i < 2; i++) {
    assert.ok(possiblyFixedOf(bug('bug-aaaa1111', 'x'), commits), 'id match ignores case');
    assert.ok(possiblyFixedOf(bug('bug-bbbb2222', 'lease claim loses holder after queue restart'), commits));
    assert.equal(possiblyFixedOf(bug('bug-cccc3333', 'dashboard card shows a stale title'), commits), null);
  }
});
