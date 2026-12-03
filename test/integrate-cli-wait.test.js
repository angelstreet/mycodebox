// scripts/integrate against a fake service: the main_red_stopped wording (bug-1138d951) and `integrate wait` ending on SIGTERM
// (bug-ad60db60: the trap removed the temp dir and the poll loop went on).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp as makeTmpDir } from './helpers-tmp.js';

const SCRIPT = resolve(fileURLToPath(import.meta.url), '../../scripts/integrate');

async function fake(handler) {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const home = makeTmpDir('intcli-');
  mkdirSync(join(home, 'cfg')); writeFileSync(join(home, 'cfg', 'token'), 'fake-token-0123456789abcdef', { mode: 0o600 });
  const env = { ...process.env, HOME: home, MYCODEBOX_URL: url, GHOSTY_URL: url, MYCODEBOX_CONFIG_DIR: join(home, 'cfg'), GHOSTY_STATE_DIR: join(home, 'st'), INTEGRATE_RETRY_SEC: '1', MYCODEBOX_SESSION: 'caller-test', TMUX: '', TMUX_PANE: '' };
  return { env, close: () => { srv.closeAllConnections?.(); srv.close(); } };
}
const run = (args, env) => { const p = spawn('sh', [SCRIPT, ...args], { env }); let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); return { p, done: new Promise((r) => p.on('close', (code, signal) => r({ code, signal, out }))) }; };

test('integrate wait: a main_red_stopped return says nothing to fix on the branch', async () => {
  const f = await fake((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('id=int-x\nstate=returned\noutcome=main_red_stopped\nfinal=true\nexit=4\ntext=Integration int-x: returned: main stayed red for 24 h\n'); });
  try {
    const r = await run(['wait', 'int-x', '--timeout', '1'], f.env).done;
    assert.match(r.out, /nothing to fix on your branch/, r.out);
    assert.doesNotMatch(r.out, /Fix it on your branch/, r.out);
    assert.equal(r.code, 4, r.out);
  } finally { f.close(); }
});

test('integrate wait ends on SIGTERM instead of polling on', async () => {
  let polls = 0;
  const f = await fake((req, res) => { polls++; setTimeout(() => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('id=int-y\nstate=running\nfinal=false\n'); }, 300); });
  try {
    const w = run(['wait', 'int-y', '--timeout', '1'], f.env);
    await new Promise((r) => setTimeout(r, 150));
    w.p.kill('SIGTERM');
    const timer = setTimeout(() => w.p.kill('SIGKILL'), 5000);
    const r = await w.done; clearTimeout(timer);
    assert.notEqual(r.signal, 'SIGKILL', `still polling after SIGTERM (${polls} polls): ${r.out}`);
    assert.ok(r.code === 143 || r.signal === 'SIGTERM', `code ${r.code} signal ${r.signal}: ${r.out}`);
  } finally { f.close(); }
});

test('integrate request: an ignored task id is said, with how to file under it', async () => {
  const kv = 'id=int-x\nposition=1\nrepo=env-a\ntask=T-261129-aaaaaa\nignoredTask=T-261129-bbbbbb\ncoalesced=1\n';
  const f = await fake((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(kv); });
  try {
    const r = await run(['request', 'feat', '--repo', 'env-a', '--task', 'T-261129-bbbbbb', '--no-push-check'], f.env).done;
    assert.match(r.out, /Task T-261129-bbbbbb ignored: the queued request keeps T-261129-aaaaaa/, r.out);
    assert.match(r.out, /integrate cancel int-x, then request again with --task T-261129-bbbbbb/, r.out);
  } finally { f.close(); }
});

// suggestion 2: a wait that prints nothing looks like a hang (a session waited on it twice and gave up on it). One line per poll.
test('integrate wait says it is waiting while it waits (suggestion 2)', async () => {
  let polls = 0;
  const f = await fake((req, res) => {
    polls++;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(polls === 1 ? 'id=int-x\nstate=running\nfinal=false\n' : 'id=int-x\nstate=merged\nfinal=true\nexit=0\ntext=Integration int-x: merged into main\n');
  });
  try {
    const r = await run(['wait', 'int-x', '--timeout', '1'], f.env).done;
    assert.match(r.out, /integrate: waiting for int-x \(running\)/, r.out);
    assert.match(r.out, /Integration int-x: merged into main/, r.out);
  } finally { f.close(); }
});

// A different tmux session may be active when an agent invokes the CLI.
for (const mode of ['pane', 'explicit', 'missing', 'stale', 'external']) {
  test(`integrate request caller identity: ${mode}`, async () => {
    const bodies = [];
    const f = await fake((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        bodies.push(JSON.parse(body));
        res.end('id=int-x\nposition=1\nrepo=env-a\n');
      });
    });
    try {
      const bin = join(f.env.HOME, 'bin'); mkdirSync(bin);
      writeFileSync(join(bin, 'tmux'), `#!/bin/sh
if [ "$*" = 'display-message -p -t %42 #{session_name}' ]; then
  [ "$CALLER_MODE" != stale ] || exit 1
  echo caller-pane
else
  echo unrelated-active-session
fi
`, { mode: 0o755 });
      const env = { ...f.env, PATH: `${bin}:${process.env.PATH}`, CALLER_MODE: mode,
        MYCODEBOX_SESSION: mode === 'explicit' ? 'explicit-caller' : '',
        TMUX: 'fake-tmux', TMUX_PANE: ['pane', 'explicit', 'stale'].includes(mode) ? '%42' : '' };
      const args = ['request', 'feat', '--repo', 'env-a', '--no-push-check'];
      if (mode === 'external') args.push('--mac', 'cloud-test');
      const r = await run(args, env).done;
      if (['missing', 'stale'].includes(mode)) {
        assert.equal(r.code, 1, r.out);
        assert.match(r.out, /cannot identify the caller/);
        assert.equal(bodies.length, 0, 'unidentified requests must never reach the lane');
      } else {
        assert.equal(r.code, 0, r.out);
        assert.equal(bodies.length, 1);
        assert.equal(bodies[0].session, mode === 'explicit' ? 'explicit-caller' : mode === 'pane' ? 'caller-pane' : undefined);
        if (mode === 'external') assert.equal(bodies[0].mac, 'cloud-test');
      }
    } finally { f.close(); }
  });
}
