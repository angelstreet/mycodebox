// scripts/cloud-start names the model of a cloud session: Sonnet unless -m (owner 2026-11-28). git and tmux are stubs: nothing leaves the host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTmp } from '../scripts/tmp-mark.js';

const SCRIPT = fileURLToPath(new URL('../scripts/cloud-start', import.meta.url));

function run(t, args, { says = 'View: https://claude.ai/code/session_FAKE1', env = {}, path = null, tip = 'abc', ancestor = false, branch = 'b' } = {}) {
  const dir = makeTmp('cloud-start-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = (name, body) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('git', `case "$1 $2" in "rev-parse --abbrev-ref") echo ${branch} ;; "rev-parse HEAD") echo abc ;; "ls-remote origin") printf "${tip}\\tr\\n" ;; "fetch -q") ;; "merge-base --is-ancestor") exit ${ancestor ? 0 : 1} ;; *) echo https://example.invalid/repo.git ;; esac`);
  stub('tmux', 'case "$3" in new-session) for a; do last=$a; done; printf "%s" "$last" > "$STUB_DIR/cmd"; f=$(printf "%s" "$last" | sed -n "s/.*cat .\\([^ ]*\\/task\\).*/\\1/p"); [ -n "$f" ] && cp "$f" "$STUB_DIR/task.txt" ;; capture-pane) cat "$STUB_DIR/says" ;; esac');
  writeFileSync(join(dir, 'says'), `${says}\n`);
  const r = spawnSync('bash', [SCRIPT, '-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, STUB_DIR: dir, GHOSTY_STATE_DIR: dir, MYCODEBOX_SESSION: 'test', ...env, PATH: path ? path(dir) : `${dir}:${process.env.PATH}` } });
  let cmd = null;
  try { cmd = readFileSync(join(dir, 'cmd'), 'utf8'); } catch { /* refused before a start */ }
  let task = null;
  try { task = readFileSync(join(dir, 'task.txt'), 'utf8'); } catch { /* none */ }
  return { ...r, cmd, task, dir };
}

test('cloud-start starts on Sonnet by default', (t) => {
  const r = run(t, ['-t', 'task']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.cmd, /claude' --model sonnet --cloud /);
});

test('cloud-start -m wins', (t) => {
  assert.match(run(t, ['-m', 'opus', '-t', 'task']).cmd, /claude' --model opus --cloud /);
});

test('cloud-start refuses a model name that is not an id', (t) => {
  const r = run(t, ['-m', 'x; touch y', '-t', 'task']);
  assert.equal(r.status, 2);
  assert.equal(r.cmd, null);
});

// Security review 2026-11-28: the log line is JSON-encoded, the label is the lane's cloud-<label>, the file is private.
test('cloud-start refuses a bad label and a task that starts with -', (t) => {
  for (const args of [['-l', 'x"y', '-t', 'task'], ['-l', 'a b', '-t', 'task'], ['-t', '--dangerously-skip-permissions']]) {
    const r = run(t, args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.cmd, null);
  }
});

test('cloud-start logs one valid JSON line, mode 600, whatever the task holds', (t) => {
  const task = 'fix "quotes" \\ back\tslash';
  const r = run(t, ['-l', 'fix-foo', '-t', task]);
  assert.equal(r.status, 0, r.stderr);
  const f = join(r.dir, 'cloud-sessions.jsonl');
  const line = JSON.parse(readFileSync(f, 'utf8').trim());
  assert.equal(line.task, task);
  assert.equal(line.label, 'fix-foo');
  assert.equal(line.id, 'session_FAKE1');
  assert.equal(statSync(f).mode & 0o777, 0o600);
});

// 2026-11-28: a session left to name its branch pushed claude/<its own name>; codebox could not find it by label.
test('cloud-start tells the session its exact branch claude/<label>, logs it and prints the hand-off', (t) => {
  const r = run(t, ['-l', 'fix-foo', '-t', 'do it']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.task, /^do it\n\nPush your work to exactly this branch, no other name: claude\/fix-foo \(git push -u origin HEAD:claude\/fix-foo\)/);
  const line = JSON.parse(readFileSync(join(r.dir, 'cloud-sessions.jsonl'), 'utf8').trim());
  assert.equal(line.branch, 'claude/fix-foo');
  assert.equal(line.task, 'do it', 'the logged first line is the owner task, not the push rule');
  assert.match(r.stderr, /integrate request claude\/fix-foo --repo mycodebox --mac cloud-fix-foo/);
  assert.equal(r.stdout.trim(), 'https://claude.ai/code/session_FAKE1', 'stdout stays the URL alone');
  const d = run(t, ['-t', 'do it']);
  const l2 = JSON.parse(readFileSync(join(d.dir, 'cloud-sessions.jsonl'), 'utf8').trim());
  assert.match(l2.label, /^c-\d{8}-\d{6}$/);
  assert.equal(l2.branch, `claude/${l2.label}`);
});

// 2026-12-17: a session ended blocked: no node_modules for tsc and eslint, no integrate command. The VM can install the first; the second is codebox's.
test('cloud-start tells the session to install the check tools itself and to leave integration to codebox', (t) => {
  const r = run(t, ['-l', 'fix-foo', '-t', 'do it']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.task, /bash scripts\/cloud-setup\.sh/);
  assert.match(r.task, /integration is requested on codebox after your push/);
  assert.match(r.task, /never end blocked over them/);
});

// 2026-12-01: the dashboard service's PATH has no ~/.local/bin; every start from New session waited 120 s on "command not found".
test('cloud-start finds claude in ~/.local/bin when the PATH has none, and sends no API key', (t) => {
  const home = makeTmp('cloud-home-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = (dir) => `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`;
  const r = run(t, ['-t', 'task'], { env: { HOME: home, CLAUDE_BIN: '' }, path });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.cmd.startsWith(`env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN '${home}/.local/bin/claude' --model sonnet --cloud `), r.cmd);
});

test('cloud-start stops at once when claude quits, and its last line says why', (t) => {
  const began = Date.now();
  const r = run(t, ['-t', 'task'], { says: 'bash: line 1: claude: command not found\ncloud-start-ended' });
  assert.equal(r.status, 1);
  assert.ok(Date.now() - began < 20_000, 'no 120 s wait');
  assert.match(r.stderr.trim().split('\n').at(-1), /^cloud-start: no cloud session link; claude said: bash: line 1: claude: command not found/);
});

// 2026-12-01: a merge landed a minute before a start from New session; the checkout was only behind and the start was refused.
test('cloud-start starts from a checkout that is only behind, and refuses local commits that are not pushed', (t) => {
  assert.equal(run(t, ['-t', 'task'], { tip: 'def', ancestor: true }).status, 0);
  const r = run(t, ['-t', 'task'], { tip: 'def', ancestor: false });
  assert.equal(r.status, 1);
  assert.equal(r.cmd, null);
  assert.match(r.stderr, /is not pushed as is/);
});

// 2026-12-01: the project list offered the lane's own checkout, on no branch; the owner got "git push -u origin HEAD first".
test('cloud-start says in plain words that a folder on no branch cannot be used', (t) => {
  const r = run(t, ['-t', 'task'], { branch: 'HEAD' });
  assert.equal(r.status, 1);
  assert.equal(r.cmd, null);
  assert.match(r.stderr.trim(), /^cloud-start: this folder is not on a branch.*pick the project's main folder$/);
});
