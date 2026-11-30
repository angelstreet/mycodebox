// scripts/tester-verdict across a dashboard restart (suggestion 1): a lost reply is looked up before anything is posted again.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'tester-verdict');
const PASS = ['--request', 'int-1', '--verdict', 'pass', '--proof', '  1. checked on live dev  ', '--by', 'tester-1'];
const NOTE = ['--request', 'int-1', '--note', 'seen again later', '--by', 'tester-1'];
const rowOf = (b) => (b.note != null ? { kind: 'note', request: b.request, by: b.by, note: b.note.trim() }
  : { kind: 'verdict', request: b.request, by: b.by, verdict: b.verdict, proof: b.proof.trim() });

// plan: one word per POST / GET, in order. save-cut: written, reply lost. cut: reply lost, nothing written. ok: normal
async function run(args, { posts = [], gets = [], rows = [] } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const how = (req.method === 'POST' ? posts : gets).shift() || 'ok';
      calls.push(req.method);
      if (how === 'cut') return req.socket.destroy();
      if (req.method === 'GET') return res.end(JSON.stringify({ ok: true, rows }));
      if (how === 'refuse') { res.statusCode = 409; return res.end('{"ok":false,"error":"refused"}'); }
      rows.push(rowOf(JSON.parse(raw)));
      if (how === 'save-cut') return req.socket.destroy();
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const child = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, GHOSTY_URL: `http://127.0.0.1:${server.address().port}`, TESTER_VERDICT_WAIT_MS: '5' } });
  let out = '', err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const code = await new Promise((r) => child.on('close', r));
  server.close();
  return { code, out, err, calls, rows };
}

test('a normal reply is printed, with no look-up', async () => {
  const r = await run(PASS);
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls, ['POST']);
});

test('recorded but the reply lost: not posted again', async () => {
  for (const args of [PASS, NOTE]) {
    const r = await run(args, { posts: ['save-cut'] });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.calls, ['POST', 'GET']);
    assert.equal(JSON.parse(r.out).alreadyRecorded, true);
    assert.equal(r.rows.length, 1);
  }
});

test('not recorded: posted again, once', async () => {
  const r = await run(PASS, { posts: ['cut'] });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.calls, ['POST', 'GET', 'POST']);
  assert.equal(r.rows.length, 1);
});

test('nothing is posted while the list cannot be read', async () => {
  const r = await run(NOTE, { posts: ['cut'], gets: ['cut', 'cut'] });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.filter((m) => m === 'POST').length, 2);
  assert.equal(r.calls.at(-1), 'POST');
  assert.ok(r.calls.slice(1, -1).every((m) => m === 'GET') && r.calls.length > 3);
});

test("another session's row or another verdict is not taken for this one", async () => {
  const rows = [{ kind: 'verdict', request: 'int-1', by: 'tester-0', verdict: 'pass', proof: '1. checked on live dev' }];
  const r = await run(PASS, { posts: ['cut', 'refuse'], rows });
  assert.equal(r.code, 1);
  assert.deepEqual(r.calls, ['POST', 'GET', 'POST']);
  assert.match(r.out, /refused/);
});

test('a refusal is final', async () => {
  const r = await run(PASS, { posts: ['refuse'] });
  assert.equal(r.code, 1);
  assert.deepEqual(r.calls, ['POST']);
});

test('a dashboard that stays away: 3 posts at most, then exit 1', async () => {
  const r = await run(PASS, { posts: ['cut', 'cut', 'cut', 'cut'] });
  assert.equal(r.code, 1);
  assert.equal(r.calls.filter((m) => m === 'POST').length, 3);
  assert.equal(r.calls.filter((m) => m === 'GET').length, 12);
  assert.match(r.err, /gave up/);
});

test('a closed port (the dashboard is down) ends with exit 1', async () => {
  const child = spawn(process.execPath, [SCRIPT, ...PASS], { env: { ...process.env, GHOSTY_URL: 'http://127.0.0.1:1', TESTER_VERDICT_WAIT_MS: '1' } });
  let err = '';
  child.stderr.on('data', (c) => { err += c; });
  assert.equal(await new Promise((r) => child.on('close', r)), 1);
  assert.match(err, /gave up after 1 post/);
});
