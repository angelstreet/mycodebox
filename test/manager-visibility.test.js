// manager-status-scan.sh and manager-wake-summary.sh: the manager must see every blocked session and every event of a wake.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';

const SC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const home = tmp('mvis-');
const bin = path.join(home, 'bin'), panes = path.join(home, 'panes'); fs.mkdirSync(bin); fs.mkdirSync(panes);
// a fake tmux: list-sessions prints the files of panes/, capture-pane -t <s>: prints panes/<s>
fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh
case "$1" in
  list-sessions) ls ${panes} ;;
  capture-pane) while [ $# -gt 0 ]; do [ "$1" = "-t" ] && t="$2"; shift; done; cat "${panes}/\${t%:}" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
const pane = (n, text) => fs.writeFileSync(path.join(panes, n), text);
const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, PORT: '1' };
pane('worker-a', 'work\nSTATUS: needs-manager: merge decision for fix/x\n$ \n');
pane('worker-b', 'STATUS: needs-manager: old question\nmore\nSTATUS: working: tests\n');          // a later STATUS wins: not flagged
pane('worker-c', 'STATUS: blocked: waiting for lease\n');
pane('worker-d', '  - STATUS: ready-for-gate: branch pushed\n');
pane('worker-e', 'STATUS: needs-owner: which database?\n');
pane('worker-f', 'no status here, but the word blocked\n');
pane('worker-g', 'STATUS: working: fine\n');

test('status scan: prints sessions whose LAST STATUS needs attention, exit 0', () => {
  const r = spawnSync('bash', [path.join(SC, 'manager-status-scan.sh')], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [
    'worker-a: STATUS: needs-manager: merge decision for fix/x',
    'worker-c: STATUS: blocked: waiting for lease',
    'worker-d: - STATUS: ready-for-gate: branch pushed',
    'worker-e: STATUS: needs-owner: which database?',
  ]);
});

test('status scan --json: a JSON array; no tmux server still exits 0 with []', () => {
  const r = spawnSync('bash', [path.join(SC, 'manager-status-scan.sh'), '--json'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0);
  const a = JSON.parse(r.stdout);
  assert.deepEqual(a.map((x) => x.session), ['worker-a', 'worker-c', 'worker-d', 'worker-e']);
  assert.match(a[0].status, /needs-manager/);
  const empty = path.join(home, 'bin-empty'); fs.mkdirSync(empty);
  fs.writeFileSync(path.join(empty, 'tmux'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });      // "no server running"
  const none = spawnSync('bash', [path.join(SC, 'manager-status-scan.sh'), '--json'], { env: { PATH: `${empty}:/usr/bin:/bin`, HOME: home, PORT: '1' }, encoding: 'utf8' });
  assert.equal(none.status, 0); assert.deepEqual(JSON.parse(none.stdout), []);
});

test('wake summary: every event on its own line, needs-manager / asks / hold flagged, nothing truncated', () => {
  const evs = [];
  for (let i = 0; i < 12; i++) evs.push({ k: `k${i}`, l: { at: `2026-10-22T10:00:${String(i).padStart(2, '0')}Z`, kind: i === 3 ? 'asks' : i === 5 ? 'hold' : 'lease', session: `s${i}`, title: `title ${i}`, body: i === 7 ? 'STATUS: needs-manager: pick' : 'x', jev: i === 3 ? { pick: 'merge' } : undefined } });
  evs.push({ at: '2026-10-22T11:00:00Z', kind: 'health', session: 'h', title: 'raw event without wrapper' });   // unwrapped events too
  const f = path.join(home, 'wake.jsonl'); fs.writeFileSync(f, evs.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const r = spawnSync('bash', [path.join(SC, 'manager-wake-summary.sh'), f], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.equal(lines.length, 13);
  assert.match(lines[3], /^!! 2026-10-22T10:00:03Z \| asks \| s3 \| title 3 \| jev merge$/);
  assert.match(lines[5], /^!! .*\| hold \|/);
  assert.match(lines[7], /^!! /);
  assert.match(lines[0], /^ {3}2026.*\| lease \| s0 \| title 0 \| jev -$/);
  assert.match(lines[12], /raw event without wrapper/);
  assert.equal(lines.filter((l) => l.startsWith('!!')).length, 3);
  assert.equal(spawnSync('bash', [path.join(SC, 'manager-wake-summary.sh')], { env, encoding: 'utf8' }).status, 2);
});

test('manager-fresh kick text names both scripts and the never-idle rule', () => {
  const src = fs.readFileSync(path.join(SC, 'manager-fresh.sh'), 'utf8');
  assert.match(src, /read ALL events \(scripts\/manager-wake-summary\.sh\) and run scripts\/manager-status-scan\.sh in every sweep; a session whose last STATUS is needs-manager\/needs-owner\/blocked is never "idle"/);
  assert.match(src, /Close only a session you started, once it is really done \(its ready-to-close event/);
  assert.doesNotMatch(src, /Never close a session/);
  assert.match(src, /explicitly asks you to start, start it with cbsession -O: the owner closes it/);
});

// ---- compact defaults (owner 2026-12-03: manager token bleed; each output stays under 4 KB, --full keeps the old form) ----
import http from 'node:http';
import { spawn } from 'node:child_process';
const runAsync = (args, e) => new Promise((resolve) => {
  const p = spawn('bash', args, { env: e }); let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.on('close', (status) => resolve({ status, stdout: out }));
});

test('status scan default is compact: bugs fold into one line, orphaned rows into one line per task, under 4 KB; --full keeps every line', async () => {
  const bugs = Array.from({ length: 60 }, (_, i) => ({ id: `bug-${i}`, title: `bug title number ${i} `.padEnd(140, 'x'), session: 's' }));
  const orphaned = Array.from({ length: 30 }, (_, i) => ({ task: `TASK-${i % 3}`, open: [{ n: 'A1' }, { n: 'A2' }], why: 'no live session' }));
  const srv = http.createServer((q, r) => {
    const body = q.url === '/api/bugs' ? { bugs } : q.url === '/api/unfinished' ? { orphaned } : {};
    r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(body));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const e = { ...env, PORT: String(srv.address().port) };
  try {
    const c = await runAsync([path.join(SC, 'manager-status-scan.sh')], e);
    assert.equal(c.status, 0);
    assert.ok(Buffer.byteLength(c.stdout) < 4096, `compact is ${Buffer.byteLength(c.stdout)} bytes`);
    const lines = c.stdout.trim().split('\n');
    assert.deepEqual(lines.slice(0, 4).map((l) => l.split(':')[0]), ['worker-a', 'worker-c', 'worker-d', 'worker-e'], 'blocked sessions first, in full');
    assert.equal(lines.filter((l) => l.startsWith('open-bugs: 60 unresolved')).length, 1);
    assert.equal(lines.filter((l) => /^TASK-\d: orphaned-task: 20 row\(s\) open in 10 doc\(s\)/.test(l)).length, 3);
    assert.ok(lines.every((l) => l.length <= 240));
    const f = await runAsync([path.join(SC, 'manager-status-scan.sh'), '--full'], e);
    assert.equal(f.stdout.split('\n').filter((l) => l.includes(': open-bug: ')).length, 60);
    const small = await runAsync([path.join(SC, 'manager-status-scan.sh')], { ...e, STATUS_SCAN_MAX_BYTES: '400' });
    assert.ok(Buffer.byteLength(small.stdout) <= 400, small.stdout);
    assert.match(small.stdout, /\.\.\. \d+ more line\(s\): manager-status-scan\.sh --full\n$/);
    assert.match(small.stdout, /^worker-a: /, 'the cut keeps the first lines');
  } finally { srv.close(); }
});

test('wake summary default is compact: every event counted, "!!" lines kept first, rest folded under 4 KB; --full prints all', () => {
  const evs = [];
  for (let i = 0; i < 200; i++) evs.push({ k: `k${i}`, l: { at: '2026-12-03T10:00:00Z', kind: i % 50 === 7 ? 'asks' : i % 2 ? 'lease' : 'bug-drain', session: `s${i}`, title: `title ${i} `.padEnd(300, 'y') } });
  const f = path.join(home, 'wake-big.jsonl'); fs.writeFileSync(f, evs.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const r = spawnSync('bash', [path.join(SC, 'manager-wake-summary.sh'), f], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Buffer.byteLength(r.stdout) < 4096, `compact is ${Buffer.byteLength(r.stdout)} bytes`);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.filter((l) => /^!! .*\| asks \|/.test(l)).length, 4, 'all 4 asks kept');
  const fold = lines.at(-1).match(/^ {3}\+(\d+) more: (.*)\(--full lists them\)$/);
  assert.ok(fold, lines.at(-1));
  assert.equal(lines.length - 1 + Number(fold[1]), 200, 'shown + folded = every event');
  assert.match(fold[2], /lease x\d+/); assert.match(fold[2], /bug-drain x\d+/);
  const full = spawnSync('bash', [path.join(SC, 'manager-wake-summary.sh'), f, '--full'], { env, encoding: 'utf8' });
  assert.equal(full.stdout.trim().split('\n').length, 200);
  assert.ok(full.stdout.includes('y'.repeat(250)), '--full never cuts');
});

test('manager-fresh kick reads only the index, never the two 35-40 KB manual files, and carries the lean output rule', () => {
  const src = fs.readFileSync(path.join(SC, 'manager-fresh.sh'), 'utf8');
  const kick = src.match(/^KICK='(.*)'$/m)[1];
  assert.match(kick, /Read ONLY ~\/vpt-manager\/docs\/tasks\/TASK-44-MANAGER-INDEX\.md/);
  assert.doesNotMatch(kick, /TASK-44-MANAGER\.md|TASK-44-ai-manager\.md|TASK-44-MANAGER-REF\.md/);
  assert.match(kick, /cap every Bash/);
  assert.ok(Buffer.byteLength(kick) < 4500, `kick is ${Buffer.byteLength(kick)} bytes`);
});
