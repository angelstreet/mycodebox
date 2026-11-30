// Read-only token scope (TASK-276): `scope: "read"` in clients.json may call only READ_ONLY_ROUTES; every other route is 403.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createLeaseService } from '../lease-service.js';
import { createLeaseRoutes, hashToken, readClients, PREFIX, READ_ONLY_ROUTES } from '../lease-routes.js';

const RO = 'tok-ro-0123456789abcdef';   // leak-scan: allow (fake test token)
const RW = 'tok-rw-0123456789abcdef';   // leak-scan: allow (fake test token)
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// The routes a read-only token may call, spelled out here too: adding a route to READ_ONLY_ROUTES must change this list on purpose.
const EXPECTED_READ = ['GET /check', 'GET /list', 'GET /status', 'GET /inventory', 'GET /leases/([^/]+)', 'GET /events', 'GET /deploy/list', 'GET /deploy/last'].sort();

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-ro-'));
  fs.writeFileSync(path.join(dir, 'clients.json'), JSON.stringify({ clients: [{ name: 'ro', sha256: hashToken(RO), scope: 'read' }, { name: 'rw', sha256: hashToken(RW) }] }));
  const service = createLeaseService({ dir, config: { envs: ['env-a'] } });
  const routes = createLeaseRoutes({ service, dir });
  const server = http.createServer((req, res) => { routes.handle(req, res).then((h) => { if (!h) { res.writeHead(404); res.end(); } }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`;
  const call = async (method, p, token, body) => {
    const r = await fetch(base + p, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { dir, service, routes, call, close: () => new Promise((r) => server.close(r)) };
}
const sample = (p) => p.replace(/\(\[\^\/\]\+\)/g, 'x');

test('read-only token: check, list, status, inventory, events, deploy list/last, a lease get all answer', async () => {
  const c = await boot();
  try {
    for (const p of ['/check?env=env-a&resources=host-1', '/list?env=env-a', '/status', '/inventory?env=env-a', '/events', '/deploy/list?env=env-a', '/deploy/last?env=env-a']) {
      const r = await c.call('GET', p, RO);
      assert.notEqual(r.status, 403, `${p} must not be refused`);
      assert.notEqual(r.status, 401, p);
    }
    assert.equal((await c.call('GET', '/check?env=env-a&resources=host-1', RO)).status, 200);
    assert.equal((await c.call('GET', '/leases/nope', RO)).status, 404, 'allowed through to the service (unknown id), not refused');
  } finally { await c.close(); }
});

test('the read set is exactly the expected list, and every other route in the table is refused 403 to a read-only token', async () => {
  const c = await boot();
  try {
    const table = c.routes.routeTable();
    assert.ok(table.length >= 30, 'the route table is exposed and not empty');
    assert.deepEqual(table.filter((r) => r.read).map((r) => `${r.method} ${r.path}`).sort(), EXPECTED_READ);
    assert.deepEqual([...READ_ONLY_ROUTES].sort(), EXPECTED_READ);
    for (const r of table.filter((x) => !x.read)) {
      const res = await c.call(r.method, sample(r.path), RO, r.method === 'POST' ? { env: 'env-a', resources: ['host-1'], agent: 'a', id: 'x' } : undefined);
      assert.equal(res.status, 403, `${r.method} ${r.path} must refuse a read-only token`);
      assert.equal(res.body.code, 'E_AUTH');
    }
    // the mutating routes named in the task are in the table (a rename cannot silently drop coverage)
    const names = table.map((r) => `${r.method} ${r.path}`);
    for (const n of ['POST /claim', 'POST /release', 'POST /renew', 'POST /heartbeat', 'POST /narrow', 'POST /mode', 'POST /owner/release', 'POST /owner/mode', 'POST /import', 'POST /deploy/start', 'POST /deploy/finish', 'POST /deploy/request', 'POST /deploy/approve', 'GET /tickets/([^/]+)', 'DELETE /tickets/([^/]+)']) assert.ok(names.includes(n), n);
    // a refused call changed nothing
    assert.deepEqual((await c.call('GET', '/list?env=env-a', RW)).body.leases ?? [], []);
  } finally { await c.close(); }
});

test('a read-only token is refused before the body is read, and a spoofed body cannot lift the scope', async () => {
  const c = await boot();
  try {
    const r = await c.call('POST', '/claim', RO, { env: 'env-a', resources: ['host-1'], agent: 'a', scope: 'write', client: 'rw', owner: true });
    assert.equal(r.status, 403);
    const l = await c.call('GET', '/list?env=env-a', RW);
    assert.equal((l.body.leases || []).length, 0);
  } finally { await c.close(); }
});

test('an ordinary token (no scope) is unchanged: it claims, checks and releases', async () => {
  const c = await boot();
  try {
    const cl = await c.call('POST', '/claim', RW, { env: 'env-a', resources: ['host-1'], agent: 'a', ttl_s: 60 });
    assert.equal(cl.status, 200);
    const chk = await c.call('GET', '/check?env=env-a&resources=host-1', RO);
    assert.equal(chk.body.free, false, 'the read-only token sees the holder');
    assert.equal(chk.body.holders[0].id, cl.body.lease.id);
    assert.equal((await c.call('POST', '/release', RW, { id: cl.body.lease.id, generation: cl.body.lease.generation })).status < 400, true);
  } finally { await c.close(); }
});

test('readClients keeps scope "read" only for that exact value; lease-token.js add --read-only stores it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-ro-tok-'));
  const h = hashToken('x-x-x-x-x-x-x-x');
  fs.writeFileSync(path.join(dir, 'clients.json'), JSON.stringify({ clients: [{ name: 'a', sha256: h, scope: 'read' }, { name: 'b', sha256: h, scope: 'READ' }, { name: 'c', sha256: h }] }));
  assert.deepEqual(readClients(path.join(dir, 'clients.json')).map((c) => c.scope), ['read', undefined, undefined]);
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-ro-tok2-'));
  const add = spawnSync('node', [path.join(ROOT, 'scripts/lease-token.js'), 'add', 'looker', '--read-only', '--dir', d2], { encoding: 'utf8' });
  assert.equal(add.status, 0, add.stderr);
  const saved = JSON.parse(fs.readFileSync(path.join(d2, 'clients.json'), 'utf8')).clients[0];
  assert.equal(saved.scope, 'read');
  assert.equal(readClients(path.join(d2, 'clients.json'))[0].scope, 'read');
  assert.ok(spawnSync('node', [path.join(ROOT, 'scripts/lease-token.js'), 'list', '--dir', d2], { encoding: 'utf8' }).stdout.includes('read-only'));
});

test('lease-token.js refuses an unknown flag or extra word instead of issuing a token', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-unknown-'));
  for (const extra of [['--read-0nly'], ['--readonly'], ['extra']]) {
    const r = spawnSync('node', [path.join(ROOT, 'scripts/lease-token.js'), 'add', 'looker', ...extra, '--dir', d], { encoding: 'utf8' });
    assert.equal(r.status, 1, extra.join(' '));
    assert.match(r.stderr, /unknown argument/);
    assert.equal(r.stdout, '');
  }
  assert.ok(!fs.existsSync(path.join(d, 'clients.json')) || !fs.readFileSync(path.join(d, 'clients.json'), 'utf8').includes('looker'));
});

test('registry-install.sh installs the token tool too (the registry host issues tokens with it)', () => {
  const sh = fs.readFileSync(path.join(ROOT, 'scripts/registry-install.sh'), 'utf8');
  const files = sh.match(/^FILES="([^"]*)"/m)[1].split(/\s+/);
  assert.ok(files.includes('scripts/lease-token.js'));
});
