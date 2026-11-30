// A pipe takes about 64 KB at once and Node writes the rest later: a script that calls process.exit right after printing loses it
// (bug-923421c6: `codebox-spawns --json` was cut off). Each command runs into a real shell pipe whose reader starts late.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'pipeout-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const BIG = 128 * 1024;

// -> { out, code }: stdout as the late reader got it, and the command's own exit code
function piped(args, { cwd = ROOT, env = {} } = {}) {
  const codeFile = join(tmp, 'code');
  const r = spawnSync('sh', ['-c', '{ "$@"; echo $? > "$CODE_FILE"; } | { sleep 1; cat; }', 'sh', process.execPath, ...args],
    { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env, CODE_FILE: codeFile } });
  return { out: r.stdout, code: Number(execFileSync('cat', [codeFile], { encoding: 'utf8' })) };
}

test('codebox-spawns --json arrives whole through a pipe', () => {
  // a made-up /proc: the first listing is empty, the later ones hold 2000 new processes, each in its own group
  const fake = join(tmp, 'fake-proc.mjs');
  writeFileSync(fake, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const dir = fs.readdirSync, file = fs.readFileSync; let listed = 0;
fs.readdirSync = (p, ...a) => (p === '/proc' ? (listed++ ? Array.from({ length: 2000 }, (_, i) => String(i + 1)) : []) : dir(p, ...a));
fs.readFileSync = (p, ...a) => {
  const m = /^\\/proc\\/(\\d+)\\/(stat|cgroup|cmdline)$/.exec(String(p));
  if (!m) return file(p, ...a);
  const word = [...m[1]].map((d) => 'abcdefghij'[d]).join('');
  return m[2] === 'stat' ? m[1] + ' (x) S 0 0' : m[2] === 'cgroup' ? '0::/cb-' + word + '.scope' : 'tool\\0' + word + '\\0';
};
syncBuiltinESMExports();
`);
  const { out, code } = piped(['--import', pathToFileURL(fake).href, 'scripts/codebox-spawns.js', '--json', '--seconds', '1', '--top', '2000']);
  assert.ok(out.length > BIG, `only ${out.length} bytes`);
  const j = JSON.parse(out);
  assert.equal(j.total, 2000);
  assert.equal(j.commands.length, 2000);
  assert.equal(code, 0);
});

test('leak-scan lists every finding through a pipe and still exits 1', () => {
  const repo = join(tmp, 'repo');
  mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: repo });
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'base');
  writeFileSync(join(repo, 'hits.txt'), 'host 10.1.2.3\n'.repeat(8000)); // leak-scan: allow
  git('add', 'hits.txt'); git('commit', '-q', '-m', 'hits');
  const { out, code } = piped([join(ROOT, 'scripts/leak-scan.js'), 'HEAD~1..HEAD'], { cwd: repo });
  assert.ok(out.length > BIG, `only ${out.length} bytes`);
  assert.match(out, /leak-scan: 8000 finding\(s\) in HEAD~1\.\.HEAD\n$/);
  assert.equal(code, 1);

  writeFileSync(join(repo, 'big.md'), '[x](missing-file.md)\n'.repeat(4000));
  git('add', 'big.md');
  const docs = piped([join(ROOT, 'scripts/docs-check.js'), '--all'], { cwd: repo });
  assert.ok(docs.out.length > BIG, `only ${docs.out.length} bytes`);
  assert.match(docs.out, /4000 finding\(s\)\n$/);
  assert.equal(docs.code, 1);
});

test('task.js --json prints a long history whole through a pipe', () => {
  const state = join(tmp, 'task-state'), id = 'T-261130-abcdef';
  mkdirSync(state);
  const line = JSON.stringify({ at: '2026-11-30T00:00:00.000Z', task: id, kind: 'lane', state: 'merged', reason: 'r'.repeat(300) });
  writeFileSync(join(state, 'tasks.jsonl'), `${line}\n`.repeat(1000));
  const { out, code } = piped(['scripts/task.js', id, '--json'], { env: { GHOSTY_STATE_DIR: state } });
  assert.ok(out.length > BIG, `only ${out.length} bytes`);
  assert.equal(JSON.parse(out).history.length, 1000);
  assert.equal(code, 0);
});

test('page list prints every page through a pipe', () => {
  const state = join(tmp, 'page-state');
  for (let i = 0; i < 800; i++) {
    const slug = `page-${i}`, dir = join(state, 'pages', slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ slug, title: 't'.repeat(200), updated: '2026-11-30T00:00:00.000Z' }));
  }
  const { out, code } = piped(['scripts/page', 'list'], { env: { GHOSTY_STATE_DIR: state, PUBLIC_URL: 'https://dash.example.com' } });
  assert.ok(out.length > BIG, `only ${out.length} bytes`);
  assert.equal(out.trim().split('\n').length, 800);
  assert.equal(code, 0);
});

test('lease-import delivers the whole plan through a pipe when it fails after printing it', async (t) => {
  const leases = join(tmp, 'leases.json'), token = join(tmp, 'token');
  writeFileSync(leases, JSON.stringify({ leases: Array.from({ length: 2000 }, (_, i) => ({ id: `L${i}`, env: 'dev', resource: `host-${i}`, agent: 'a'.repeat(80), expires: 4e9 })) }));
  writeFileSync(token, 'fake\n');
  // /refuse answers 409; anything else imports but reports one conflict
  const server = createServer((req, res) => {
    const refuse = req.url.startsWith('/refuse');
    req.resume();
    res.writeHead(refuse ? 409 : 200, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(refuse ? { code: 'refused' } : { leases: 1999, deploys: 0, skipped: [{ id: 'L0', conflict: true, reason: 'held' }] }));
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  // async: the fake service runs in this process
  const run = (args) => new Promise((resolve, reject) => {
    const codeFile = join(tmp, 'li-code');
    execFile('sh', ['-c', '{ "$@"; echo $? > "$CODE_FILE"; } | { sleep 1; cat; }', 'sh', process.execPath, 'scripts/lease-import.js', '--leases', leases, '--apply', ...args],
      { cwd: ROOT, maxBuffer: 64 * 1024 * 1024, timeout: 30000, env: { ...process.env, CODE_FILE: codeFile } },
      (e, out) => (e ? reject(e) : resolve({ out, code: Number(execFileSync('cat', [codeFile], { encoding: 'utf8' })) })));
  });
  const cases = [
    ['no --url', [], /lease L1999: .*\n$/],
    ['unreadable token file', ['--url', url, '--token-file', join(tmp, 'absent')], /lease L1999: .*\n$/],
    ['import refused', ['--url', `${url}/refuse`, '--token-file', token], /import failed: refused ?\n$/],
    ['conflict', ['--url', url, '--token-file', token], /NOT imported \(conflict\) L0: held\n$/],
  ];
  for (const [name, args, end] of cases) {
    const { out, code } = await run(args);
    assert.ok(out.length > BIG, `${name}: only ${out.length} bytes`);
    assert.match(out, end, name);
    assert.equal(code, 1, name);
  }
});
