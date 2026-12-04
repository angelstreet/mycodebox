// The lane's HTTP API (auth, routes, long-poll, kv format) and the scripts/integrate CLI against a real server on a real lane.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { createIntegrationLane } from '../integration-lane.js';
import { createIntegrationRoutes, describe } from '../integration-routes.js';
import { hashToken } from '../lease-routes.js';
import { isLoopback } from '../reporter.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const REPORTER = 'rep-token-0123456789abcdef', CLIENT = 'integ-token-0123456789abcdef', PLAIN = 'plain-token-0123456789abcdef', MGR = 'mgr-token-0123456789abcdef';

async function boot(w, { laneOpts = {}, cfg = {} } = {}) {
  const stateDir = tmp('lane-api-');
  mkdirSync(join(stateDir, 'leases'));
  const mk = (name, token, extra) => ({ name, sha256: hashToken(token), exemptAgents: [], ...extra });
  writeFileSync(join(stateDir, 'leases', 'clients.json'), JSON.stringify({ clients: [mk('mac', CLIENT, { integrate: true }), mk('plain', PLAIN, {}), mk('mgr', MGR, { integrate: true, manager: true })] }));
  const events = [];
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg(cfg) } }, notify: (r, e) => events.push({ ...e, id: r.id }), pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), ...laneOpts }).start();
  const routes = createIntegrationRoutes({ lane, stateDir, isLoopback, reporterOk: (t) => t === REPORTER, sessionCwd: async (n) => (n === 'sess-in-dev' ? w.dev : null), sessionKnown: async (n) => n !== 'mac-nobody', remoteResolve: (n, c) => (c === 'mac' && n === 'mac:known-abc123' ? n : null) });
  const server = http.createServer((req, res) => { routes.handle(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { body, headers = { 'x-ghosty-reporter-token': REPORTER } } = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* kv */ }
    return { status: r.status, json, text };
  };
  return { stateDir, lane, base, call, events, server, close: () => server.close() };
}
const P = '/api/integration';

test('auth: reporter token on loopback, or a bearer client flagged integrate; nothing else', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w);
  try {
    assert.equal((await b.call('GET', `${P}/requests`, { headers: {} })).status, 401);
    assert.equal((await b.call('GET', `${P}/requests`, { headers: { 'x-ghosty-reporter-token': 'wrong' } })).status, 401);
    assert.equal((await b.call('GET', `${P}/requests`, { headers: { authorization: 'Bearer nope-nope-nope-nope' } })).status, 401);
    assert.equal((await b.call('GET', `${P}/requests`, { headers: { authorization: `Bearer ${PLAIN}` } })).status, 403);   // a lease client without the flag
    assert.equal((await b.call('GET', `${P}/requests`, { headers: { authorization: `Bearer ${CLIENT}` } })).status, 200);
    assert.equal((await b.call('GET', `${P}/requests`)).status, 200);
    // a peer outside loopback / tailnet is refused before the token is looked at
    const req = Object.assign(new EventEmitter(), { url: `${P}/requests`, method: 'GET', headers: { 'x-ghosty-reporter-token': REPORTER, authorization: `Bearer ${CLIENT}` }, socket: { remoteAddress: '198.51.100.10' } });
    let code = 0; const res = { writeHead: (c) => { code = c; }, end: () => {} };
    const routes = createIntegrationRoutes({ lane: b.lane, stateDir: b.stateDir, isLoopback, reporterOk: () => true });
    await routes.handle(req, res); assert.equal(code, 403);
    const req2 = Object.assign(new EventEmitter(), { url: `${P}/requests`, method: 'GET', headers: { 'x-ghosty-reporter-token': REPORTER }, socket: { remoteAddress: '203.0.113.5' } });
    await routes.handle(req2, res); assert.equal(code, 403);   // the reporter token alone never works off loopback
    // other paths are not ours
    assert.equal(await routes.handle(Object.assign(new EventEmitter(), { url: '/api/other', method: 'GET', headers: {}, socket: {} }), res), false);
  } finally { b.close(); }
});

test('dashboard: same-origin list/get/cancel need no token, cross-origin is 403, creating a request stays token-gated', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w);
  try {
    const host = new URL(b.base).host;
    const same = { 'sec-fetch-site': 'same-origin' }, sameO = { origin: `http://${host}` }, cross = { origin: 'http://evil.example' };
    assert.equal((await b.call('GET', `${P}/requests`, { headers: same })).status, 200);
    assert.equal((await b.call('GET', `${P}/requests`, { headers: sameO })).status, 200);
    assert.equal((await b.call('GET', `${P}/requests`, { headers: cross })).status, 403);
    assert.equal((await b.call('GET', `${P}/requests`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    const q = await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'feat' } });
    const id = q.json.id;
    assert.equal((await b.call('GET', `${P}/requests/${id}`, { headers: same })).status, 200);
    assert.equal((await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'feat' }, headers: sameO })).status, 401);
    assert.equal((await b.call('POST', `${P}/requests/${id}/cancel`, { body: {}, headers: cross })).status, 403);
    const c = await b.call('POST', `${P}/requests/${id}/cancel`, { body: {}, headers: sameO });
    assert.ok([200, 409].includes(c.status), String(c.status));   // 409 when the worker already took it
  } finally { b.close(); }
});

test('request -> id + position, status, long-poll wait, list filters, cancel only while queued', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' }); w.branch('feat2', { 'two.js': 'y\n' });
  let release; const gate = new Promise((r) => { release = r; });
  const b = await boot(w, { cfg: { test: 'fake' }, laneOpts: { run: async () => { await gate; return { code: 0, out: 'ok' }; } } });
  try {
    const bad = await b.call('POST', `${P}/requests`, { body: { branch: 'main' } });
    assert.equal(bad.status, 400); assert.match(bad.json.error, /is the target/);
    const a = await b.call('POST', `${P}/requests`, { body: { branch: 'feat', session: 's1', note: 'n' } });
    assert.equal(a.status, 200); assert.equal(a.json.position, 1); assert.equal(a.json.repo, 'env-a');   // the one configured repo
    const c = await b.call('POST', `${P}/requests`, { body: { branch: 'feat2', cwd: w.dev } });          // matched from the checkout's origin
    assert.equal(c.json.position, 2);
    const g = await b.call('GET', `${P}/requests/${c.json.id}`);
    assert.equal(g.json.request.state, 'queued'); assert.equal(g.json.request.position, 2);
    const pending = await b.call('GET', `${P}/requests/${a.json.id}/wait?timeout=0`);
    assert.equal(pending.json.final, false);
    assert.equal((await b.call('POST', `${P}/requests/${a.json.id}/cancel`, { body: {} })).status, 409);
    const waiting = b.call('GET', `${P}/requests/${a.json.id}/wait?timeout=30`);
    release();
    const done = (await waiting).json;
    assert.equal(done.final, true); assert.equal(done.state, 'merged'); assert.equal(done.exit, 0); assert.match(done.text, /merged feat into main at [0-9a-f]{12}/);
    const list = await b.call('GET', `${P}/requests?repo=env-a&state=merged,queued&limit=5`);
    assert.ok(list.json.requests.length >= 1);
    assert.equal((await b.call('GET', `${P}/requests?state=returned`)).json.requests.length, 0);
    assert.equal((await b.call('GET', `${P}/requests/int-nope`)).status, 404);
    assert.equal((await b.call('GET', `${P}/repos`)).json.repos[0].key, 'env-a');
  } finally { b.close(); }
});

test('cancel a queued request; repo from the session cwd; unknown repo is refused', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' }); w.branch('feat2', { 'two.js': 'y\n' });
  const b = await boot(w, { cfg: { test: 'fake' }, laneOpts: { run: () => new Promise(() => {}) } });
  try {
    await b.call('POST', `${P}/requests`, { body: { branch: 'feat' } });
    const q = await b.call('POST', `${P}/requests`, { body: { branch: 'feat2', session: 'sess-in-dev' } });
    const x = await b.call('POST', `${P}/requests/${q.json.id}/cancel`, { body: {} });
    assert.equal(x.status, 200); assert.equal(x.json.request.state, 'cancelled'); assert.equal(x.json.exit, 3);
    assert.equal((await b.call('POST', `${P}/requests`, { body: { branch: 'feat', repo: 'zzz' } })).status, 404);
    const viaClient = await b.call('POST', `${P}/requests`, { body: { branch: 'feat2', cwd: '/etc' }, headers: { authorization: `Bearer ${CLIENT}` } });
    assert.equal(viaClient.status, 200);   // a remote cwd is ignored; the single configured repo is used
    assert.equal(b.lane.get(viaClient.json.id).by, 'client:mac');
  } finally { b.close(); }
});

test('client:* requests keep a session only when it is a registered mac: one; a bare local name is dropped', async () => {
  const w = makeWorld(); w.branch('f1', { 'a.js': 'x\n' }); w.branch('f2', { 'b.js': 'x\n' }); w.branch('f3', { 'c.js': 'x\n' });
  const b = await boot(w, { cfg: { test: 'fake' }, laneOpts: { run: () => new Promise(() => {}) } });
  const hdr = { authorization: `Bearer ${CLIENT}` };
  try {
    const sess = async (branch, session) => b.lane.get((await b.call('POST', `${P}/requests`, { body: { branch, session }, headers: hdr })).json.id).session;
    assert.equal(await sess('f1', 'sess-in-dev'), null);            // a Mac tmux name must not hit a local codebox session
    assert.equal(await sess('f2', 'mac:unknown'), null);           // not registered
    assert.equal(await sess('f3', 'mac:known-abc123'), 'mac:known-abc123');
    // and a local caller keeps its session as before
    const l = await b.call('POST', `${P}/requests`, { body: { branch: 'f1', session: 'local-s', deploy: undefined } });
    assert.equal(b.lane.get(l.json.id).session, 'local-s');
  } finally { b.close(); }
});

test('describe: the one-line texts', () => {
  const r = { id: 'int-1', branch: 'feat', target: 'main', sha: 'abcdef0123456789', state: 'merged' };
  assert.equal(describe(r), 'Integration int-1: merged feat into main at abcdef012345.');
  assert.match(describe({ ...r, state: 'deployed', deployed: { version: 'v3', env: 'env-a' } }), /deployed v3 to env-a\.$/);
  assert.equal(describe({ ...r, state: 'returned', reason: 'tests red (exit 1)' }), 'Integration int-1 (feat) returned: tests red (exit 1). Fix it on your branch and run integrate request again.');
});

test('describe: a branch already on the target says "nothing new", never "merged <branch> at <someone else\'s sha>" (stb3 review 2026-11-13)', () => {
  const r = { id: 'int-2', branch: 'feat', target: 'main', sha: 'aaaaaaaaaaaaaaaa', branchSha: 'bbbbbbbbbbbbbbbb', alreadyMerged: true, state: 'merged' };
  assert.match(describe(r), /^Integration int-2: nothing new: feat at bbbbbbbbbbbb is already in main, no commit of yours was merged/);
  assert.doesNotMatch(describe(r), /merged feat into main/);
  const d = describe({ ...r, state: 'deployed', deployScope: 'frontend', deployed: { version: 'v9', env: 'env-a', scope: 'frontend' } });
  assert.match(d, /nothing new: .*; redeployed main as v9 to env-a \(scope frontend\), with no new code of yours\.$/);
  // a revert is a merge of its own, not "nothing new"
  assert.match(describe({ ...r, revertOf: 'cccccccccccc' }), /merged feat into main/);
});

// ---- the CLI ----
const cli = (args, { cwd, env }) => new Promise((res) => {
  execFile('sh', [join(ROOT, 'scripts/integrate'), ...args], { cwd, env: { PATH: process.env.PATH, HOME: env.HOME, ...env }, timeout: 60000 }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr }));
});
async function cliWorld(w, boot_) {
  const cfgDir = tmp('lane-cli-');
  const b = boot_;
  writeFileSync(join(cfgDir, 'config'), `url = ${b.base}\n`);
  writeFileSync(join(cfgDir, 'token'), `${CLIENT}\n`); chmodSync(join(cfgDir, 'token'), 0o600);
  // the caller must be identifiable: the CLI refuses a request with no session (scripts/integrate, owner 2026-12-03)
  return { env: { HOME: cfgDir, MYCODEBOX_CONFIG_DIR: cfgDir, MYCODEBOX_SESSION: 'mac:known-abc123' }, cwd: w.dev };
}

test('CLI: request --wait -> merged exits 0; status and cancel work', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w);
  try {
    const c = await cliWorld(w, b);
    const r = await cli(['request', 'feat', '--wait', '--note', 'with "quotes"'], c);
    assert.equal(r.code, 0, r.stdout + r.stderr); assert.match(r.stdout, /Integration int-\w+ queued for env-a \(position 1\)/); assert.match(r.stdout, /merged feat into main at/);
    const id = /Integration (int-\w+) queued/.exec(r.stdout)[1];
    assert.equal(b.lane.get(id).note, 'with "quotes"');
    assert.equal(b.lane.get(id).by, 'client:mac');
    const s = await cli(['status', id], c); assert.equal(s.code, 0); assert.match(s.stdout, /merged feat/);
    const all = await cli(['status'], c); assert.match(all.stdout, new RegExp(`${id} merged env-a feat`));
    const wt = await cli(['wait', id], c); assert.equal(wt.code, 0);
    assert.notEqual((await cli(['cancel', id], c)).code, 0);
    assert.match((await cli(['cancel', id], c)).stderr, /only a queued/);
  } finally { b.close(); }
});

// Fail closed through the real route and CLI (manager review 2026-11-29): the --sha pin must reach the lane as approveSha, or a
// re-approval after a push is refused forever, including with the --sha the refusal names.
// The vehicle is a cloud branch (owner 2026-12-04): an agent's request merges without a manager, and the gate that still holds a
// request for a manager's read is the cloud one (untrusted code the lane runs on this box).
test('CLI: returned for approval -> push -> an unpinned approval is refused; --sha <new tip> is accepted and binds it', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const b = await boot(w, { laneOpts: { managerItem: () => {}, journal: () => {} } });   // the route's manager-client gate is the one under test
  try {
    const c = await cliWorld(w, b);
    const first = await cli(['request', 'infra', '--wait', '--mac', 'cloud-fix-foo'], c);
    assert.equal(first.code, 3, first.stdout + first.stderr); assert.match(first.stdout, /needs manager approval/);
    w.branch('infra', { 'scripts/update_core.sh': 'echo pushed after the return\n' });
    const tip = execFileSync('git', ['-C', w.remote, 'rev-parse', 'refs/heads/infra'], { encoding: 'utf8' }).trim();
    writeFileSync(join(c.env.HOME, 'token'), `${MGR}\n`);
    const m = { ...c, env: { ...c.env, MYCODEBOX_SESSION: 'mac:known-abc123' } };
    const unpinned = await cli(['request', 'infra', '--approved-by', 'manager'], m);
    assert.notEqual(unpinned.code, 0, unpinned.stdout);
    assert.match(unpinned.stdout + unpinned.stderr, new RegExp(`approval refused: infra on origin is ${tip.slice(0, 12)}.*--sha ${tip.slice(0, 12)}`));
    assert.equal(b.lane.list({}).filter((x) => x.state === 'queued').length, 0, 'nothing queued');
    const pinned = await cli(['request', 'infra', '--approved-by', 'manager', '--sha', tip.slice(0, 12)], m);
    assert.equal(pinned.code, 0, pinned.stdout + pinned.stderr);
    const id = /Integration (int-\w+) queued/.exec(pinned.stdout)[1];
    assert.equal(b.lane.get(id).approvedSha, tip, 'the pin reached the lane');
    const r = await b.lane.wait(id, 30000);
    assert.equal(r.state, 'merged', JSON.stringify(r)); assert.equal(r.branchSha, tip);
  } finally { b.close(); }
});

test('CLI: a branch with unpushed commits, or not on origin, is refused before it is queued; --no-push-check skips (stb3 review 2026-11-13)', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w);
  try {
    const c = await cliWorld(w, b);
    const g = (...a) => execFileSync('git', a, { cwd: w.dev, stdio: 'pipe' }).toString();
    g('checkout', '-q', 'feat'); writeFileSync(join(w.dev, 'later.js'), 'y\n'); g('add', 'later.js'); g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'not pushed');
    const r = await cli(['request', 'feat'], c);
    assert.equal(r.code, 1, r.stdout + r.stderr); assert.match(r.stderr, /1 commit\(s\) on feat are not pushed/); assert.match(r.stderr, /git push origin feat/);
    assert.equal(b.lane.list().length, 0, 'nothing was queued');
    g('checkout', '-q', '-b', 'local-only');
    const n = await cli(['request', 'local-only'], c);
    assert.equal(n.code, 1); assert.match(n.stderr, /local-only is not on origin: git push -u origin local-only/);
    const skip = await cli(['request', 'feat', '--no-push-check'], c);
    assert.equal(skip.code, 0, skip.stdout + skip.stderr); assert.match(skip.stdout, /queued/);
    g('push', '-q', 'origin', 'feat');
    writeFileSync(join(w.dev, 'later.js'), 'dirty\n');
    g('checkout', '-q', 'feat');
    const ok = await cli(['request', 'feat'], c);
    assert.equal(ok.code, 0, ok.stdout + ok.stderr); assert.match(ok.stderr, /uncommitted changes in this worktree are not part of the request/);
  } finally { b.close(); }
});

test('CLI: returned exits 3 with the reason and the tail; CI red exits 4; unreachable exits 5; bad token exits 1', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w, { cfg: { test: 'echo RED-OUTPUT; exit 1' } });
  try {
    const c = await cliWorld(w, b);
    const r = await cli(['request', 'feat', '--wait'], c);
    assert.equal(r.code, 3, r.stdout + r.stderr); assert.match(r.stdout, /returned: tests red \(exit 1\)/); assert.match(r.stdout, /RED-OUTPUT/); assert.match(r.stdout, /run integrate request again/);
    const noBranch = await cli(['request', 'nope', '--wait'], c); assert.equal(noBranch.code, 3); assert.match(noBranch.stdout, /does not exist/);
    const bad = await cli(['request', 'feat', '--repo', 'zzz'], c); assert.equal(bad.code, 1); assert.match(bad.stderr, /not configured/);
    writeFileSync(join(c.env.MYCODEBOX_CONFIG_DIR, 'token'), 'wrong-token-0123456789\n');
    const unauth = await cli(['status'], c); assert.equal(unauth.code, 1); assert.match(unauth.stderr, /invalid bearer/);
  } finally { b.close(); }
  const w2 = makeWorld(); w2.branch('feat', { 'new.js': 'x\n' });
  const b2 = await boot(w2, { cfg: { ci: 'github' }, laneOpts: { ci: { status: async () => 'failure' } } });
  try {
    const c = await cliWorld(w2, b2);
    const r = await cli(['request', 'feat', '--wait'], c);
    assert.equal(r.code, 4, r.stdout + r.stderr); assert.match(r.stdout, /CI red/); assert.match(r.stdout, /manager decides/);
    b2.close();
    const gone = await cli(['status'], { ...c, env: { ...c.env } });
    assert.equal(gone.code, 5); assert.match(gone.stderr, /unreachable/);
  } finally { b2.close(); }
});

test('CLI: wait retries an unreachable service (a self-deploy restart) until the timeout, then exits 5', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w);
  const c = await cliWorld(w, b);
  const q = await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'feat' } });
  const id = q.json.id;
  await b.lane.wait(id, 30000);
  const port = Number(new URL(b.base).port);
  await new Promise((r) => b.server.close(r));
  // down at first, back on the same port a moment later: the wait reports the outcome instead of quitting
  const pending = cli(['wait', id, '--timeout', '1'], { ...c, env: { ...c.env, INTEGRATE_RETRY_SEC: '1' } });
  await new Promise((r) => setTimeout(r, 1500));
  const routes = createIntegrationRoutes({ lane: b.lane, stateDir: b.stateDir, isLoopback, reporterOk: (t) => t === REPORTER, sessionCwd: async () => null, remoteResolve: () => null });
  const again = http.createServer((req, res) => { routes.handle(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }); });
  await new Promise((r) => again.listen(port, '127.0.0.1', r));
  try {
    const r = await pending;
    assert.equal(r.code, 0, r.stdout + r.stderr); assert.match(r.stderr, /unreachable .*retrying/); assert.match(r.stdout, /merged feat/);
  } finally { await new Promise((r) => again.close(r)); }
  const gone = await cli(['wait', id, '--timeout', '0'], c);
  assert.equal(gone.code, 5); assert.match(gone.stderr, /unreachable/);
});

test('CLI on the codebox: no config, loopback url + the reporter token file', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w);
  try {
    const home = tmp('lane-home-');
    const state = join(home, 'state'); mkdirSync(state); writeFileSync(join(state, 'reporter.token'), `${REPORTER}\n`);
    const r = await cli(['request', 'feat', '--wait'], { cwd: w.dev, env: { HOME: home, MYCODEBOX_URL: b.base, GHOSTY_STATE_DIR: state, MYCODEBOX_SESSION: 'my-session' } });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const id = /Integration (int-\w+)/.exec(r.stdout)[1];
    assert.equal(b.lane.get(id).session, 'my-session'); assert.equal(b.lane.get(id).by, 'loopback');
    const none = await cli(['status'], { cwd: w.dev, env: { HOME: home, MYCODEBOX_URL: b.base, GHOSTY_STATE_DIR: join(home, 'empty') } });
    assert.equal(none.code, 1); assert.match(none.stderr, /no token/);
  } finally { b.close(); }
});

test('--approved-by: the loopback reporter token or a manager client; an integrate client gets 403', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/deploy.sh': 'echo\n' });
  const b = await boot(w, { laneOpts: { mergeEval: undefined } });
  try {
    const mgr = 'mgr-token-0123456789abcdef';
    const { writeFileSync: wf } = await import('node:fs');
    const mk = (name, token, extra) => ({ name, sha256: hashToken(token), exemptAgents: [], ...extra });
    wf(join(b.stateDir, 'leases', 'clients.json'), JSON.stringify({ clients: [mk('mac', CLIENT, { integrate: true }), mk('boss', mgr, { integrate: true, manager: true })] }));
    const body = { repo: 'env-a', branch: 'infra', approvedBy: 'manager' };
    assert.equal((await b.call('POST', `${P}/requests`, { body, headers: { authorization: `Bearer ${CLIENT}` } })).status, 403);
    const ok = await b.call('POST', `${P}/requests`, { body: { ...body, branch: 'infra' }, headers: { authorization: `Bearer ${mgr}` } });
    assert.equal(ok.status, 200);
    const lp = await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'infra', approvedBy: 'manager', note: 'again' } });
    assert.equal(lp.status, 200);
    assert.equal(b.lane.get(lp.json.id).approvedBy, 'manager');
    assert.match(b.lane.get(ok.json.id).approvedBy, /^manager \(client:boss\)$/);
    // without approvedBy an integrate client still works
    assert.equal((await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'infra' }, headers: { authorization: `Bearer ${CLIENT}` } })).status, 200);
  } finally { b.close(); }
});

test('callerOf (V2 writes): same-origin dashboard and manager clients decide; a reporter-token session may not; nothing else', async () => {
  const w = makeWorld();
  const b = await boot(w);
  try {
    const mgr = 'mgr-token-0123456789abcdef';
    const { writeFileSync: wf } = await import('node:fs');
    wf(join(b.stateDir, 'leases', 'clients.json'), JSON.stringify({ clients: [{ name: 'boss', sha256: hashToken(mgr), exemptAgents: [], integrate: true, manager: true }, { name: 'mac', sha256: hashToken(CLIENT), exemptAgents: [], integrate: true }] }));
    const routes = createIntegrationRoutes({ lane: b.lane, stateDir: b.stateDir, isLoopback, reporterOk: (t) => t === REPORTER });
    const req = (headers, remoteAddress = '127.0.0.1') => ({ headers: { host: 'dash.local', ...headers }, socket: { remoteAddress } });
    assert.deepEqual(await routes.callerOf(req({ origin: 'http://dash.local' })), { actor: 'owner', mayDecide: true });
    assert.deepEqual(await routes.callerOf(req({ 'sec-fetch-site': 'same-origin' })), { actor: 'owner', mayDecide: true });
    assert.equal(await routes.callerOf(req({})), null, 'no browser signal, no token: a bare curl from a worker');
    assert.equal(await routes.callerOf(req({ origin: 'http://evil.example' })), null);
    assert.deepEqual(await routes.callerOf(req({ 'x-ghosty-reporter-token': REPORTER, origin: 'http://dash.local' })), { actor: 'loopback', mayDecide: false }, 'the token wins over a same-origin header');
    assert.equal(await routes.callerOf(req({ 'x-ghosty-reporter-token': 'wrong' })), null);
    assert.deepEqual(await routes.callerOf(req({ authorization: `Bearer ${mgr}` })), { actor: 'manager:boss', mayDecide: true });
    assert.equal(await routes.callerOf(req({ authorization: `Bearer ${CLIENT}` })), null, 'an integrate client is not a manager');
    // a credential-less same-origin request from a process inside a tmux pane is that session, never the dashboard
    const inPane = createIntegrationRoutes({ lane: b.lane, stateDir: b.stateDir, isLoopback, reporterOk: (t) => t === REPORTER, peerSession: async () => 'agent-1' });
    assert.deepEqual(await inPane.callerOf(req({ origin: 'http://dash.local' })), { actor: 'agent-1', mayDecide: false });
    assert.deepEqual(await inPane.callerOf(req({ 'sec-fetch-site': 'same-origin' })), { actor: 'agent-1', mayDecide: false });
    assert.equal(await inPane.callerOf(req({})), null, 'still nothing without a browser signal');
    const noPane = createIntegrationRoutes({ lane: b.lane, stateDir: b.stateDir, isLoopback, reporterOk: (t) => t === REPORTER, peerSession: async () => null });
    assert.deepEqual(await noPane.callerOf(req({ origin: 'http://dash.local' })), { actor: 'owner', mayDecide: true }, 'a peer outside any pane is the dashboard');
    const broken = createIntegrationRoutes({ lane: b.lane, stateDir: b.stateDir, isLoopback, reporterOk: (t) => t === REPORTER, peerSession: async () => { throw new Error('ss missing'); } });
    assert.deepEqual(await broken.callerOf(req({ origin: 'http://dash.local' })), { actor: 'owner', mayDecide: true }, 'an unreadable peer keeps the dashboard working');
  } finally { b.close(); }
});

test('INTEGRATION_MANAGER_CLIENT_ONLY=1: the shared reporter token no longer passes --approved-by', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/deploy.sh': 'echo\n' });
  const b = await boot(w);
  process.env.INTEGRATION_MANAGER_CLIENT_ONLY = '1';
  try {
    const r = await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'infra', approvedBy: 'manager' } });
    assert.equal(r.status, 403);
    assert.equal((await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'infra' } })).status, 200, 'a plain request still works');
  } finally { delete process.env.INTEGRATION_MANAGER_CLIENT_ONLY; b.close(); }
});

test('client:* requests are always external: --mac label, else the session name, else the client name', async () => {
  const w = makeWorld(); w.branch('c1', { 'a.js': 'x\n' }); w.branch('c2', { 'b.js': 'x\n' }); w.branch('c3', { 'c.js': 'x\n' });
  const b = await boot(w, { cfg: { test: 'fake' }, laneOpts: { run: () => new Promise(() => {}) } });
  const hdr = { authorization: `Bearer ${CLIENT}` };
  try {
    const lab = async (body) => { const r = b.lane.get((await b.call('POST', `${P}/requests`, { body, headers: hdr })).json.id); return [r.origin, r.externalLabel]; };
    assert.deepEqual(await lab({ branch: 'c1', mac: 'mac tetris' }), ['external', 'mac tetris']);
    assert.deepEqual(await lab({ branch: 'c2', session: 'mac:sess-x' }), ['external', 'mac:sess-x']);
    assert.deepEqual(await lab({ branch: 'c3' }), ['external', 'mac']);
  } finally { b.close(); }
});

test('external origin: --mac label or an unknown --for marks the request; ack is manager-only and needs a result', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' }); w.branch('feat2', { 'n2.js': 'x\n' }); w.branch('feat3', { 'n3.js': 'x\n' });
  const b = await boot(w);
  try {
    const a = await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'feat', mac: 'mac tetris' } });
    assert.equal(b.lane.get(a.json.id).origin, 'external'); assert.equal(b.lane.get(a.json.id).externalLabel, 'mac tetris');
    const c = await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'feat2', forSession: 'mac-nobody' } });
    assert.equal(b.lane.get(c.json.id).origin, 'external');
    const d = await b.call('POST', `${P}/requests`, { body: { repo: 'env-a', branch: 'feat3' } });
    assert.equal(b.lane.get(d.json.id).origin, undefined, 'a plain request is not external');
    // no externalResult wired in this boot: a manager-less / unknown id is a 404 or 403, never a 200
    const ack = await b.call('POST', `${P}/external-results/${a.json.id}/ack`, { body: {}, headers: { authorization: `Bearer ${CLIENT}` } });
    assert.equal(ack.status, 403);
  } finally { b.close(); }
});

// A Mac session ended "waiting: integration <id>, then I will re-request with the second commit" (2026-11-29): the output says to request at
// once, and an external request is never told that the lane wakes it.
const FOLLOWUP = /New commit on the same branch: push it and run integrate request again at once, do not wait for this one \(a queued request is updated; behind a running one the new request queues\)\./;
const WAKES = /[Tt]he lane wakes you/;

test('CLI: a local request says a follow-up commit is requested at once, and the lane wakes the session', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w, { cfg: { test: 'fake' }, laneOpts: { run: () => new Promise(() => {}) } });
  try {
    const home = tmp('lane-cli-local-');
    mkdirSync(join(home, 'st'), { recursive: true }); writeFileSync(join(home, 'st', 'reporter.token'), `${REPORTER}\n`);
    const c = { cwd: w.dev, env: { HOME: home, MYCODEBOX_URL: b.base, GHOSTY_STATE_DIR: join(home, 'st'), MYCODEBOX_SESSION: 'local-s' } };
    const r = await cli(['request', 'feat'], c);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, FOLLOWUP); assert.match(r.stdout, WAKES); assert.doesNotMatch(r.stdout, /External request/);
    const id = /Integration (int-\w+) queued/.exec(r.stdout)[1];
    const s = await cli(['status', id], c);
    assert.match(s.stdout, FOLLOWUP); assert.match(s.stdout, WAKES);
    // the follow-up the text promises: behind a running request it is a second entry
    for (let i = 0; i < 100 && b.lane.get(id).state !== 'running'; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(b.lane.get(id).state, 'running');
    const next = await cli(['request', 'feat'], c);
    assert.notEqual(/Integration (int-\w+) queued/.exec(next.stdout)[1], id, next.stdout);
    const again = await cli(['request', 'feat'], c);
    assert.match(again.stdout, /coalesced with the queued request/); assert.match(again.stdout, FOLLOWUP);
  } finally { b.close(); }
});

test('CLI: a --mac / external request says nobody wakes that session and where the result is read', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const b = await boot(w, { cfg: { test: 'fake' }, laneOpts: { run: () => new Promise(() => {}) } });
  try {
    const c = await cliWorld(w, b);
    // with --mac, then a client request without it (external all the same, labelled by the caller's session)
    for (const [args, label] of [[['request', 'feat', '--mac', 'mac-label'], 'mac-label'], [['request', 'feat'], 'mac:known-abc123']]) {
      const r = await cli(args, c);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const id = /Integration (int-\w+) (?:queued|updated)/.exec(r.stdout)[1];
      assert.match(r.stdout, FOLLOWUP);
      assert.match(r.stdout, new RegExp(`External request \\(${label}\\): the lane wakes no Mac or cloud session by itself\\.`));
      assert.ok(r.stdout.includes(`<state>/integration/external-results/${id}.txt`), r.stdout);
      assert.ok(r.stdout.includes(`integrate status ${id}`) && r.stdout.includes(`integrate wait ${id}`), r.stdout);
      assert.doesNotMatch(r.stdout, WAKES); assert.doesNotMatch(r.stdout, /STATUS: waiting/);
      const s = await cli(['status', id], c);
      assert.match(s.stdout, new RegExp(`External request \\(${label}\\)`)); assert.match(s.stdout, FOLLOWUP);
      assert.doesNotMatch(s.stdout, WAKES); assert.doesNotMatch(s.stdout, /STATUS: waiting/);
    }
  } finally { b.close(); }
});

test('CLI: an earlier task of the session is refused with the way out, and --follow-up reaches the lane', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const OLD = 'T-261129-aaaaaa', NOW = 'T-261130-bbbbbb';
  const b = await boot(w, { cfg: { test: 'fake' }, laneOpts: { run: () => new Promise(() => {}), taskOf: () => NOW, staleTask: () => NOW } });
  try {
    const c = await cliWorld(w, b);
    const no = await cli(['request', 'feat', '--task', OLD], { ...c, env: { ...c.env } });
    // a client token is external: the id it names is taken as named
    assert.equal(no.code, 0, no.stdout + no.stderr);
    const home = tmp('lane-cli-stale-');
    mkdirSync(join(home, 'st'), { recursive: true }); writeFileSync(join(home, 'st', 'reporter.token'), `${REPORTER}\n`);
    const local = { cwd: w.dev, env: { HOME: home, MYCODEBOX_URL: b.base, GHOSTY_STATE_DIR: join(home, 'st'), MYCODEBOX_SESSION: 'local-s' } };
    w.branch('two', { 'two.js': 'x\n' });
    const r = await cli(['request', 'two', '--task', OLD], local);
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /earlier task of this session.*--follow-up/s);
    const yes = await cli(['request', 'two', '--task', OLD, '--follow-up'], local);
    assert.equal(yes.code, 0, yes.stdout + yes.stderr);
    assert.match(yes.stdout, new RegExp(`Task ${OLD} `));
  } finally { b.close(); }
});

// suggestion 2: a passed test after the deploy left no line in integrate status; the reader had to open requests.jsonl
for (const [name, command, result, state] of [['passed', 'true', 'passed', 'deployed'], ['failed', 'exit 1', 'failed', 'returned_after_deploy']]) {
  test(`CLI: status shows a ${name} test after the deploy, for one request and in the list`, async () => {
    const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
    let n = 0;
    const gate = join(tmp('lane-after-gate-'), 'go');
    const b = await boot(w, { cfg: { test: null, testAfter: `i=0; while [ ! -e ${gate} ] && [ $i -lt 600 ]; do sleep 0.05; i=$((i+1)); done; ${command}`, deploy: { env: 'env-a', defaultScope: 'server' } },
      laneOpts: { testAfterDelayMs: 1, deploys: { request: async () => ({ id: `d${++n}` }), wait: async () => ({ ok: true, version: 'v' }) } } });
    const until = async (fn) => { for (let i = 0; i < 4000 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(fn(), 'condition not met in time'); };
    try {
      const c = await cliWorld(w, b);
      const { id } = b.lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1', deploy: 'server' });
      await until(() => b.lane.afterRuns()[0]?.running);
      assert.match((await cli(['status', id], c)).stdout, /Test after the deploy \(env-a\): running since /);
      assert.match((await cli(['status'], c)).stdout, new RegExp(`${id} deployed .*· test after the deploy: pending`));
      writeFileSync(gate, '');
      await until(() => b.lane.get(id).testAfterResult);
      const one = (await cli(['status', id], c)).stdout;
      assert.match(one, new RegExp(`Test after the deploy: ${result} at \\d{4}-.*tested [0-9a-f]{12}, in a run covering 1 merge`));
      assert.equal(/; output: \S+\.log/.test(one), result === 'failed');
      assert.match((await cli(['status'], c)).stdout, new RegExp(`${id} ${state} .*· test after the deploy: ${result}\n`));
      if (result === 'failed') {   // a later green run clears it: the stored result stays failed, the line says it landed
        const list = b.lane.list.bind(b.lane);
        b.lane.list = (q) => list(q).map((r) => ({ ...r, clearedBy: { headId: 'int-later' } }));
        assert.match((await cli(['status'], c)).stdout, /· test after the deploy: failed, later marked landed\n/);
      }
    } finally { writeFileSync(gate, ''); b.lane.stop(); await b.lane.idle(); b.close(); }
  });
}
