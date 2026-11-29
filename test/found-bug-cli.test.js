test('--why-not-fixed fixing-now files without --tried and says how long it is held', async () => {
  const home = tmp('fb-home-'), s = await stub(tmp('fb-srv-'));
  try {
    const env = { HOME: home, GHOSTY_URL: s.url, GHOSTY_STATE_DIR: tmp('fb-state-'), MYCODEBOX_CONFIG_DIR: join(home, 'none'), FOUND_BUG_SESSION: 's' };
    const r = await run(['--title', 'spot fix', '--why-not-fixed', 'fixing-now', '--reason', 'fixing the card now', '--checked-main', 'abc1234', '--error', 'boom at x'], env);
    assert.equal(r.code, 0, r.stderr); assert.match(r.stdout, /^filed bug-[0-9a-f]{8} for the fix you are making now\..*still open after 4 h/);
    assert.equal((await s.bugs.list())[0].why, 'fixing-now');
    const no = await run(['--title', 'no reason', '--why-not-fixed', 'fixing-now', '--checked-main', 'abc1234', '--error', 'boom at x'], env);
    assert.equal(no.code, 2); assert.match(no.stderr, /--reason/);
  } finally { await s.close(); }
});

// scripts/found-bug (POSIX sh + curl) against a stub /api/bugs on the real store: GHOSTY_URL, bearer token, offline queue + flush; bugClient auth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { createFoundBugs } from '../found-bugs.js';
import { createIntegrationRoutes } from '../integration-routes.js';
import { hashToken } from '../lease-routes.js';
import { tmp } from './helpers-tmp.js';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const BIN = join(ROOT, 'scripts', 'found-bug');
const PF = ['--checked-main', 'abc1234', '--tried', 'read the handler and tried', '--error', 'boom at x'];
const TOKEN = 'bug-token-0123456789abcdef';

function run(args, env) {
  return new Promise((res) => execFile('sh', [BIN, ...args], { env: { PATH: process.env.PATH, HOME: env.HOME, ...env }, timeout: 30000 }, (e, stdout, stderr) => res({ code: e ? e.code : 0, stdout, stderr })));
}
async function stub(state, { requireToken = false } = {}) {
  const bugs = createFoundBugs({ stateDir: state }), seen = [];
  const srv = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '' });
    const send = (c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (requireToken && req.headers.authorization !== `Bearer ${TOKEN}`) return send(403, { ok: false, error: 'no' });
    if (req.method === 'POST' && req.url === '/api/bugs') { const r = await bugs.add(JSON.parse(body)); return send(r.ok ? 200 : 400, r); }
    const cm = /^\/api\/bugs\/([^/]+)\/claim$/.exec(req.url);   // same status mapping as server.js
    if (req.method === 'POST' && cm) { const b = JSON.parse(body); const r = await bugs.claim(cm[1], { session: b.session, release: !!b.release }); return send(r.ok ? 200 : r.claimedBy ? 409 : 400, r); }
    if (req.method === 'GET' && req.url.startsWith('/api/bugs')) { res.writeHead(200); return res.end((await bugs.list()).map((b) => `${b.id}  ${b.session}: ${b.title}\n`).join('')); }
    send(404, { ok: false });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, bugs, seen, close: () => new Promise((r) => srv.close(r)) };
}

test('found-bug files over GHOSTY_URL with the bearer token and escapes quotes/newlines', async () => {
  const state = tmp('fb-state-'), home = tmp('fb-home-'), cfg = join(home, 'cfg');
  mkdirSync(cfg); writeFileSync(join(cfg, 'token'), TOKEN, { mode: 0o600 });
  const s = await stub(tmp('fb-srv-'), { requireToken: true });
  try {
    const env = { HOME: home, GHOSTY_URL: s.url, GHOSTY_STATE_DIR: state, MYCODEBOX_CONFIG_DIR: cfg, FOUND_BUG_SESSION: 'mac-test' };
    const r = await run([...PF, '--why-not-fixed', 'other-area', '--reason', 'r', '--title', 'A "quoted" title', '--error', 'line1\nline2 \\ back', '--blocking', 'yes', '--test'], env);
    assert.equal(r.code, 0, r.stderr); assert.match(r.stdout, /^filed bug-[0-9a-f]{8} \(blocking\)/);
    const [b] = await s.bugs.list(); assert.equal(b.title, 'A "quoted" title'); assert.equal(b.error, 'line1\nline2 \\ back'); assert.equal(b.session, 'mac-test'); assert.equal(b.test, true);
    const d = await run([...PF, '--why-not-fixed', 'other-area', '--reason', 'r', '--title', 'A "quoted" title'], env); assert.match(d.stdout, /already filed/);
    assert.match((await run(['list'], env)).stdout, /mac-test: A "quoted" title/);
    assert.equal((await run(['--help'], env)).code, 0);
    assert.equal(existsSync(join(state, 'found-bug-queue.jsonl')), false);
  } finally { await s.close(); }
});

test('found-bug unreachable: saves the record, prints the fallback, exits 5; the next call posts it', async () => {
  const state = tmp('fb-state-'), home = tmp('fb-home-');
  const env = { HOME: home, GHOSTY_URL: 'http://127.0.0.1:1', GHOSTY_STATE_DIR: state, MYCODEBOX_CONFIG_DIR: join(home, 'none'), FOUND_BUG_SESSION: 'mac-q' };
  const r = await run([...PF, '--why-not-fixed', 'other-area', '--reason', 'r', '--title', 'offline bug', '--error', 'boom at x'], env);
  assert.equal(r.code, 5); assert.match(r.stderr, /SAVED in .*found-bug-queue\.jsonl/); assert.match(r.stderr, /curl -sS -X POST/);
  assert.match(readFileSync(join(state, 'found-bug-queue.jsonl'), 'utf8'), /offline bug/);
  const r2 = await run([...PF, '--why-not-fixed', 'other-area', '--reason', 'r', '--title', 'second offline'], env); assert.equal(r2.code, 5);
  assert.equal(readFileSync(join(state, 'found-bug-queue.jsonl'), 'utf8').trim().split('\n').length, 2);
  const s = await stub(tmp('fb-srv-'));
  try {
    const f = await run(['--flush'], { ...env, GHOSTY_URL: s.url });
    assert.equal(f.code, 0, f.stderr); assert.match(f.stdout, /flushed 2 queued/);
    assert.deepEqual((await s.bugs.list()).map((b) => b.title).sort(), ['offline bug', 'second offline']);
    assert.equal(existsSync(join(state, 'found-bug-queue.jsonl')), false);
  } finally { await s.close(); }
});

test('bugClient: only an integrate client bearer token passes', () => {
  const stateDir = tmp('fb-routes-'); mkdirSync(join(stateDir, 'leases'));
  const mk = (name, t, extra) => ({ name, sha256: hashToken(t), exemptAgents: [], ...extra });
  writeFileSync(join(stateDir, 'leases', 'clients.json'), JSON.stringify({ clients: [mk('mac', TOKEN, { integrate: true }), mk('plain', 'plain-token-0123456789abcdef', {})] }));
  const r = createIntegrationRoutes({ lane: {}, stateDir, isLoopback: () => false, reporterOk: () => false });
  const req = (auth, addr = '100.64.0.5') => ({ headers: { authorization: auth }, socket: { remoteAddress: addr } });
  assert.equal(r.bugClient(req(`Bearer ${TOKEN}`)), 'mac');
  assert.equal(r.bugClient(req('Bearer plain-token-0123456789abcdef')), null);
  assert.equal(r.bugClient(req('Bearer nope-nope-nope-nope')), null);
  assert.equal(r.bugClient(req(`Bearer ${TOKEN}`, '8.8.8.8')), null);
  assert.equal(r.bugClient({ headers: {}, socket: { remoteAddress: '100.64.0.5' } }), null);
});

test('found-bug without --why-not-fixed exits 2 with the fix-it-yourself message and files nothing; --reason is required too', async () => {
  const home = tmp('fb-home-'), env = { HOME: home, GHOSTY_URL: 'http://127.0.0.1:1', GHOSTY_STATE_DIR: tmp('fb-state-'), FOUND_BUG_SESSION: 's' };
  const a = await run(['--title', 'x'], env);
  assert.equal(a.code, 2); assert.match(a.stderr, /Only a bug unrelated to your goal or task is filed .*re-run with --why-not-fixed/);
  const b = await run(['--title', 'x', '--why-not-fixed', 'bogus', '--reason', 'r'], env); assert.equal(b.code, 2);
  const c = await run(['--title', 'x', '--why-not-fixed', 'other-area'], env); assert.equal(c.code, 2); assert.match(c.stderr, /--reason/);
  const h = await run(['--help'], env); assert.match(h.stdout, /ONLY for a bug unrelated to your goal or task/);
});

test('found-bug --claim: the first session claims, a second is refused with exit 3 (bug-e1c49ec8), release frees it (Mac path: token + GHOSTY_URL)', async () => {
  const home = tmp('fb-home-'), cfg = join(home, 'cfg');
  mkdirSync(cfg); writeFileSync(join(cfg, 'token'), TOKEN, { mode: 0o600 });
  const s = await stub(tmp('fb-srv-'), { requireToken: true });
  try {
    const { bug } = await s.bugs.add({ title: 'flaky lane test', session: 'filer', why: 'large', reason: 'r' });
    const env = (who) => ({ HOME: home, GHOSTY_URL: s.url, GHOSTY_STATE_DIR: tmp('fb-state-'), MYCODEBOX_CONFIG_DIR: cfg, FOUND_BUG_SESSION: who });
    const a = await run(['--claim', bug.id], env('mac-laptop'));
    assert.equal(a.code, 0, a.stderr); assert.match(a.stdout, new RegExp(`^claimed ${bug.id} for mac-laptop until 20\\d\\d-`));
    const b = await run(['--claim', bug.id], env('bug-drain-2'));
    assert.equal(b.code, 3); assert.match(b.stderr, /claimed by mac-laptop until .*do not fix it in parallel/);
    assert.equal((await run(['--claim', bug.id, '--release'], env('bug-drain-2'))).code, 1, 'only the holder releases');
    assert.equal((await run(['--claim', bug.id, '--release'], env('mac-laptop'))).code, 0);
    assert.equal((await run(['--claim', bug.id], env('bug-drain-2'))).code, 0);
  } finally { await s.close(); }
});

test('found-bug refuses a filing without proof (exit 2 + the rule) and accepts one with it', async () => {
  const state = tmp('fb-state-'), home = tmp('fb-home-');
  const env = { HOME: home, GHOSTY_URL: 'http://127.0.0.1:1', GHOSTY_STATE_DIR: state, MYCODEBOX_CONFIG_DIR: join(home, 'none'), FOUND_BUG_SESSION: 'mac-p' };
  const base = ['--why-not-fixed', 'other-area', '--reason', 'r', '--title', 'no proof'];
  for (const [extra, re] of [[[], /--checked-main/], [['--checked-main', 'nothex'], /--checked-main/], [['--checked-main', 'abc1234'], /--error/], [['--checked-main', 'abc1234', '--error', 'HTTP 500 x'], /--tried/]]) {
    const r = await run([...base, ...extra], env); assert.equal(r.code, 2, r.stderr); assert.match(r.stderr, re); assert.match(r.stderr, /current main/);
  }
  assert.equal(existsSync(join(state, 'found-bug-queue.jsonl')), false, 'a refused filing is not queued');
  assert.equal((await run(['--title', 'idea: a timer', '--why-not-fixed', 'other-area', '--reason', 'r'], env)).code, 5, 'ideas need no proof (manager unreachable here)');
  assert.equal((await run([...base, ...PF], env)).code, 5, 'with proof it goes on to the manager (unreachable here: queued)');
});

test('found-bug sends the repo: --repo, else the cwd repo (a virtualpytest checkout)', async () => {
  const home = tmp('fb-home-'), vpt = join(tmp('fb-vpt-'), 'virtualpytest');
  mkdirSync(vpt, { recursive: true });
  const { execFileSync } = await import('node:child_process'); execFileSync('git', ['init', '-q', vpt]);
  const s = await stub(tmp('fb-srv-'));
  try {
    const env = { HOME: home, GHOSTY_URL: s.url, GHOSTY_STATE_DIR: tmp('fb-state-'), MYCODEBOX_CONFIG_DIR: join(home, 'none'), FOUND_BUG_SESSION: 'w' };
    const go = (args, cwd) => new Promise((res) => execFile('sh', [BIN, ...args], { cwd, env: { PATH: process.env.PATH, ...env }, timeout: 30000 }, (e, stdout, stderr) => res({ code: e ? e.code : 0, stdout, stderr })));
    const a = ['--why-not-fixed', 'other-area', '--reason', 'r', ...PF];
    assert.equal((await go([...a, '--title', 'from vpt cwd'], vpt)).code, 0);
    assert.equal((await go([...a, '--title', 'explicit repo', '--repo', 'mycodebox'], vpt)).code, 0);
    const rows = await s.bugs.list(), by = (t) => rows.find((b) => b.title === t);
    assert.equal(by('from vpt cwd').repo, 'virtualpytest'); assert.equal(by('explicit repo').repo, 'mycodebox');
  } finally { await s.close(); }
});

test('found-bug refuses an in-task reason: only a bug unrelated to the task is filed (owner 2026-11-25)', async () => {
  for (const why of ['large', 'host-or-device', 'credentials', 'owner-floor']) {
    const r = await run(['--title', 'x', '--why-not-fixed', why, '--reason', 'r'], {});
    assert.equal(r.code, 2, why); assert.match(r.stderr, /unrelated to your goal or task/);
  }
});
