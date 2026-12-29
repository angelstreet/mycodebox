// scripts/cloud-start names the model of a cloud session: Sonnet unless -m (owner 2026-11-28). git and tmux are stubs: nothing leaves the host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, rmSync, statSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTmp } from '../scripts/tmp-mark.js';

const SCRIPT = fileURLToPath(new URL('../scripts/cloud-start', import.meta.url));

function run(t, args, { says = 'View: https://claude.ai/code/session_FAKE1', env = {}, path = null, tip = 'abc', ancestor = false, branch = 'b', setup = null, cwd = null } = {}) {
  const dir = makeTmp('cloud-start-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = (name, body) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('git', `case "$1 $2" in "rev-parse --abbrev-ref") echo ${branch} ;; "rev-parse HEAD") echo abc ;; "ls-remote origin") printf "${tip}\\tr\\n" ;; "fetch -q") ;; "merge-base --is-ancestor") exit ${ancestor ? 0 : 1} ;; *) echo https://example.invalid/repo.git ;; esac`);
  stub('tmux', 'case "$3" in new-session) for a; do last=$a; done; printf "%s" "$last" > "$STUB_DIR/cmd"; f=$(printf "%s" "$last" | sed -n "s/.*cat .\\([^ ]*\\/task\\).*/\\1/p"); [ -n "$f" ] && cp "$f" "$STUB_DIR/task.txt" ;; capture-pane) cat "$STUB_DIR/says" ;; send-keys) printf "%s\\n" "$6" >> "$STUB_DIR/keys" ;; esac');
  writeFileSync(join(dir, 'says'), `${says}\n`);
  if (setup) setup(dir);
  const r = spawnSync('bash', [SCRIPT, '-C', cwd || dir, ...args], { encoding: 'utf8', env: { ...process.env, STUB_DIR: dir, GHOSTY_STATE_DIR: dir, MYCODEBOX_SESSION: 'test', ...env, PATH: path ? path(dir) : `${dir}:${process.env.PATH}` } });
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
  const r = run(t, ['-t', 'task'], { env: { HOME: home, CLAUDE_BIN: '', CLAUDE_CONFIG_DIR: '' }, path });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.cmd.startsWith(`env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CONFIG_DIR -u GHOSTY_CLAUDE_ACCOUNT '${home}/.local/bin/claude' --model sonnet --cloud `), r.cmd);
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

// 2026-12-29: a cloud start stalled on Claude's folder-trust prompt ("❯ No, exit  Yes, I trust this folder"): accept it, never Enter on No.
test('cloud-start accepts the folder-trust prompt (moves to Yes, then confirms) and still returns the session link', (t) => {
  const r = run(t, ['-l', 'fix-foo', '-t', 'do it'], {
    setup(dir) {
      writeFileSync(join(dir, 'tmux'), `#!/bin/sh
case "$3" in
  new-session) for a; do last=$a; done; printf "%s" "$last" > "$STUB_DIR/cmd"; printf NO > "$STUB_DIR/sel" ;;
  capture-pane)
    case "$(cat "$STUB_DIR/sel")" in
      DONE) echo 'View: https://claude.ai/code/session_FAKE1' ;;
      CANCEL) echo 'cloud-start-ended' ;;
      YES) echo 'Do you trust the files in this folder?'; echo '❯ Yes, I trust this folder  No, exit  enter to confirm · esc to cancel' ;;
      *) echo 'Do you trust the files in this folder?'; echo '❯ No, exit  Yes, I trust this folder  enter to confirm · esc to cancel' ;;
    esac ;;
  send-keys) printf '%s\\n' "$6" >> "$STUB_DIR/keys"
    case "$6" in
      Left|Right) [ "$(cat "$STUB_DIR/sel")" = NO ] && printf YES > "$STUB_DIR/sel" ;;
      Enter) if [ "$(cat "$STUB_DIR/sel")" = YES ]; then printf DONE > "$STUB_DIR/sel"; else printf CANCEL > "$STUB_DIR/sel"; fi ;;
    esac ;;
esac`, { mode: 0o755 });
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'https://claude.ai/code/session_FAKE1');
  const keys = readFileSync(join(r.dir, 'keys'), 'utf8').trim().split('\n');
  assert.equal(keys.at(-1), 'Enter');
  assert.ok(keys.length >= 2, 'navigated before confirming');
  assert.ok(!keys.slice(0, -1).includes('Enter'), 'never Enter while No is selected');
});

// 2026-12-29: a trust prompt that will not resolve is named in the one-line error and does not wait 120 s.
test('cloud-start names an unresolved folder-trust prompt in its last error line and stops bounded', (t) => {
  const began = Date.now();
  const r = run(t, ['-t', 'task'], {
    setup(dir) {
      writeFileSync(join(dir, 'tmux'), `#!/bin/sh
case "$3" in
  new-session) for a; do last=$a; done; printf "%s" "$last" > "$STUB_DIR/cmd" ;;
  capture-pane) echo 'Do you trust the files in this folder?'; echo '❯ No, exit  Yes, I trust this folder  enter to confirm · esc to cancel' ;;
  send-keys) printf '%s\\n' "$6" >> "$STUB_DIR/keys" ;;
esac`, { mode: 0o755 });
    },
  });
  assert.equal(r.status, 1);
  assert.ok(Date.now() - began < 20_000, 'bounded, no 120 s wait');
  assert.match(r.stderr.trim().split('\n').at(-1), /^cloud-start: no cloud session link; unresolved folder-trust prompt; claude said: /);
  const keys = readFileSync(join(r.dir, 'keys'), 'utf8').trim().split('\n');
  assert.ok(keys.length <= 4, 'bounded keys');
  assert.ok(!keys.includes('Enter'), 'no blind Enter');
});

// 2026-12-29: any other prompt is left alone.
test('cloud-start does not answer an unrelated prompt', (t) => {
  const r = run(t, ['-t', 'task'], { says: 'Do you want to proceed?  ❯ No, exit  Yes, allow  enter to confirm · esc to cancel\ncloud-start-ended' });
  assert.equal(r.status, 1);
  assert.equal((() => { try { return readFileSync(join(r.dir, 'keys'), 'utf8'); } catch { return ''; } })(), '');
  assert.doesNotMatch(r.stderr, /folder-trust prompt/);
});

// 2026-12-29: trust is pre-seeded for the chosen account only: default, team accounts, fresh worktrees; settings and mode kept.
test('cloud-start pre-seeds trust in the chosen account config only, preserving its settings and mode', (t) => {
  const home = makeTmp('cloud-home-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const acct1 = join(home, '.claude-accounts', 'team1'), acct2 = join(home, '.claude-accounts', 'team2');
  mkdirSync(acct1, { recursive: true }); mkdirSync(acct2, { recursive: true });
  const homeCfg = join(home, '.claude.json');
  writeFileSync(homeCfg, JSON.stringify({ numStartups: 1, projects: {} }), { mode: 0o600 });
  const cfg1 = join(acct1, '.claude.json'), cfg2 = join(acct2, '.claude.json');
  writeFileSync(cfg1, JSON.stringify({ numStartups: 2, theme: 'light', projects: { '/other': { hasTrustDialogAccepted: true } } }), { mode: 0o600 });
  writeFileSync(cfg2, JSON.stringify({ numStartups: 7, theme: 'dark', projects: { '/other': { hasTrustDialogAccepted: true } } }), { mode: 0o600 });
  // team2 (fresh worktree folder)
  const r2 = run(t, ['-t', 'task'], { env: { HOME: home, CLAUDE_CONFIG_DIR: acct2, GHOSTY_CLAUDE_ACCOUNT: 'team2' } });
  assert.equal(r2.status, 0, r2.stderr);
  const c2 = JSON.parse(readFileSync(cfg2, 'utf8'));
  assert.equal(c2.projects[r2.dir].hasTrustDialogAccepted, true);
  assert.equal(c2.projects['/other'].hasTrustDialogAccepted, true);
  assert.equal(c2.theme, 'dark'); assert.equal(c2.numStartups, 7);
  assert.deepEqual(Object.keys(c2.projects).sort(), [r2.dir, '/other'].sort());
  assert.equal(statSync(cfg2).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(cfg1, 'utf8')).projects[r2.dir], undefined, 'team1 config untouched');
  assert.equal(JSON.parse(readFileSync(homeCfg, 'utf8')).projects[r2.dir], undefined, 'default config untouched');
  // team1
  const r1 = run(t, ['-t', 'task'], { env: { HOME: home, CLAUDE_CONFIG_DIR: acct1, GHOSTY_CLAUDE_ACCOUNT: 'team1' } });
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(JSON.parse(readFileSync(cfg1, 'utf8')).projects[r1.dir].hasTrustDialogAccepted, true);
  assert.equal(JSON.parse(readFileSync(cfg2, 'utf8')).projects[r1.dir], undefined, 'team2 config untouched');
  // default (no CLAUDE_CONFIG_DIR)
  const r0 = run(t, ['-t', 'task'], { env: { HOME: home, CLAUDE_CONFIG_DIR: '', GHOSTY_CLAUDE_ACCOUNT: 'default' } });
  assert.equal(r0.status, 0, r0.stderr);
  const c0 = JSON.parse(readFileSync(homeCfg, 'utf8'));
  assert.equal(c0.projects[r0.dir].hasTrustDialogAccepted, true);
  assert.equal(JSON.parse(readFileSync(cfg2, 'utf8')).projects[r0.dir], undefined, 'team2 config untouched by default');
});

test('cloud-start trusts a symlinked checkout by its requested and canonical path', (t) => {
  const home = makeTmp('cloud-home-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cfg = join(home, '.claude.json');
  writeFileSync(cfg, JSON.stringify({ projects: {} }), { mode: 0o600 });
  const linkBase = makeTmp('cloud-link-');
  t.after(() => rmSync(linkBase, { recursive: true, force: true }));
  const target = makeTmp('cloud-real-');
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const link = join(linkBase, 'proj');
  symlinkSync(target, link);
  const r = run(t, ['-t', 'task'], { cwd: link, env: { HOME: home, CLAUDE_CONFIG_DIR: '', GHOSTY_CLAUDE_ACCOUNT: 'default' } });
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(readFileSync(cfg, 'utf8'));
  assert.equal(c.projects[link]?.hasTrustDialogAccepted, true);
  assert.equal(c.projects[target]?.hasTrustDialogAccepted, true);
});

// 2026-12-29: overlapping starts on the shared private tmux server kept an earlier launcher's account env.
test('cloud-start pins the account env in each tmux pane command, so overlapping launches and default use their own account', (t) => {
  const home = makeTmp('cloud-home-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const acct2 = join(home, '.claude-accounts', 'team2');
  mkdirSync(acct2, { recursive: true });
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: {} }));
  writeFileSync(join(acct2, '.claude.json'), JSON.stringify({ projects: {} }));
  const bin = join(home, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "ACCOUNT=${GHOSTY_CLAUDE_ACCOUNT-unset} CONFIG=${CLAUDE_CONFIG_DIR-unset} KEY=${ANTHROPIC_API_KEY-unset}"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // a shared tmux server env left by an earlier launcher: team1 config, API key, wrong marker
  const serverEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CLAUDE_BIN: join(bin, 'claude'), HOME: home, CLAUDE_CONFIG_DIR: '/stale/team1', GHOSTY_CLAUDE_ACCOUNT: 'team1', ANTHROPIC_API_KEY: 'dummy-api-key', STUB_DIR: '', GHOSTY_STATE_DIR: home };
  const r2 = run(t, ['-t', 'task'], { env: { HOME: home, CLAUDE_BIN: join(bin, 'claude'), CLAUDE_CONFIG_DIR: acct2, GHOSTY_CLAUDE_ACCOUNT: 'team2' } });
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(r2.cmd.includes(`CLAUDE_CONFIG_DIR=${acct2} GHOSTY_CLAUDE_ACCOUNT=team2`), r2.cmd);
  assert.ok(r2.cmd.includes('-u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN'), r2.cmd);
  const out2 = spawnSync('sh', ['-c', r2.cmd], { encoding: 'utf8', env: serverEnv });
  assert.match(out2.stdout, new RegExp(`ACCOUNT=team2 CONFIG=${acct2} KEY=unset`));
  // default: explicitly unsets both account vars instead of inheriting stale/team1 from the shared server
  const r0 = run(t, ['-t', 'task'], { env: { HOME: home, CLAUDE_BIN: join(bin, 'claude'), CLAUDE_CONFIG_DIR: '', GHOSTY_CLAUDE_ACCOUNT: 'default' } });
  assert.equal(r0.status, 0, r0.stderr);
  assert.ok(r0.cmd.includes('-u CLAUDE_CONFIG_DIR -u GHOSTY_CLAUDE_ACCOUNT'), r0.cmd);
  const out0 = spawnSync('sh', ['-c', r0.cmd], { encoding: 'utf8', env: serverEnv });
  assert.match(out0.stdout, /ACCOUNT=unset CONFIG=unset KEY=unset/);
});
