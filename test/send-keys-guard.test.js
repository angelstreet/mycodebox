// Rule (f) of the session guard: raw tmux typing into another agent session is refused. Unit cases with fake panes, then the REAL hook
// against a temporary tmux server (its own TMUX_TMPDIR, so no live session is ever listed or typed into).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { guardCommand } from '../scripts/session-guard-hook.js';
import { rawTyping } from '../scripts/send-keys-guard.js';
import { tmp } from './helpers-tmp.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const PANES = { other: [{ session: 'other-work', paneId: '%2', agent: true }], '%2': [{ session: 'other-work', paneId: '%2', agent: true }],
  manager: [{ session: 'manager', paneId: '%3', agent: true }], mine: [{ session: 'me-fix', paneId: '%1', agent: true }], helper: [{ session: 'helper', paneId: '%4', agent: false }] };
const panesOf = (t) => PANES[t] || PANES[t.replace(/^=/, '').split(':')[0].replace(/^other-work$/, 'other')] || null;
const env = { HOME: '/home/x', TMUX_PANE: '%1' };
const guard = (cmd, o = {}) => guardCommand(cmd, { session: 'me-fix', env, panesOf, ...o });

test('typing into another agent session is refused in every form the command line shows', { skip: !hasTmux && 'no tmux' }, () => {
  for (const cmd of [
    "tmux send-keys -t other-work -l 'yes 1'",
    "tmux send-keys -t other-work -l 'note'; sleep 1; tmux send-keys -t other-work C-m",
    'tmux send -t =manager: Enter',
    'tmux send-k -tother Down',
    'tmux send-keys -lt other "x"',
    'tmux send-keys -H -t %2 0d',
    '/usr/bin/tmux send-keys -t other-work:0.0 Escape',
    'tmux load-buffer -b n /tmp/n.txt && tmux paste-buffer -b n -t other-work -d',
    'tmux pasteb -tother',
    'tmux set -g mouse on \\; send-keys -t other Enter',
    'S=other-work; tmux send-keys -t "$S" -l hi',
    'S=other-work; tmux send-keys -t "=$S:" Enter',
    'T=tmux; $T send-keys -t other hi',
    'timeout 5 tmux send-keys -t other hi',
    'out=$(tmux send-keys -t other hi 2>&1)',
    "bash -c 'tmux send-keys -t other hi'",
    "sh -lc \"tmux send-keys -t other hi\"",
    "eval 'tmux send-keys -t other hi'",
    "ssh codebox 'tmux send-keys -t other hi'",
    'tmux -L default send-keys -t other hi',
    'tmux -S /tmp/tmux-1000/default send-keys -t other hi',
    'if true; then tmux send-keys -t other hi; fi',
    "tmux new-session -d -s fresh claude && sleep 9 && tmux send-keys -t fresh 'yes'",   // not a tmux start
  ]) {
    const r = guard(cmd);
    assert.equal(r?.rule, 'send-keys', cmd);
    assert.match(r.why, /\/api\/send\//, cmd);
    assert.match(r.why, /"by":"me-fix"/, 'the refusal names the sender field with the session\'s own name');
  }
});

test('a target that cannot be read before the command runs is refused', { skip: !hasTmux && 'no tmux' }, () => {
  for (const cmd of [
    'for s in $(tmux ls -F "#S"); do tmux send-keys -t "$s" Enter; done',
    'tmux send-keys -t "$(cat /tmp/name)" hi',
    'tmux send-keys -t "$UNSET_NAME:" hi',
    'tmux ls -F "#S" | xargs -I{} tmux send-keys -t {} Enter',
  ]) assert.match(guard(cmd)?.why || '', /cannot be read before the command runs/, cmd);
});

test('own pane, helpers, private servers, zz- sessions, other boxes and mere mentions pass', { skip: !hasTmux && 'no tmux' }, () => {
  for (const cmd of [
    'tmux send-keys -t me-fix Enter',
    'tmux send-keys -t =me-fix: Enter',
    'tmux send-keys -t mine Enter',
    'tmux send-keys -t "$TMUX_PANE" Enter',
    'tmux send-keys Enter',
    'tmux send-keys -t helper "ls" Enter',
    'tmux new-session -d -s helper2 bash && tmux send-keys -t helper2 ls Enter',   // not a tmux start
    'tmux -L probe send-keys -t other hi',
    'tmux -Lprobe send-keys -t other hi',
    'tmux -S /tmp/x/sock send-keys -t other hi',
    'SOCK=$(mktemp -u); tmux -S "$SOCK" send-keys -t other hi',
    'T="tmux -L zzprobe-$$"; $T send -t other x',
    'TMUX_TMPDIR=/tmp/t tmux send-keys -t other hi',
    'tmux send-keys -t zz-tester-pane -l "yes 1"',
    'S=zz-probe-$$; tmux send-keys -t "$S" hi',
    'S=zz-probe-$RANDOM; tmux send-keys -t "=$S:" hi',
    'tmux send-keys -t "=zz-probe-$(date +%s):" hi',
    "ssh vpt-pi9 'tmux send-keys -t other hi'",
    'tmux send-keys -X -t other cancel',
    'tmux capture-pane -p -t other-work | tail -20',
    'git commit -m "docs: never tmux send-keys -t other"',
    "curl -s -X POST http://127.0.0.1:7777/api/send/other-work -d '{\"by\":\"me-fix\",\"keys\":\"run tmux send-keys -t other\"}'",
    'grep -rn "tmux send-keys -t other" docs',
    "cat > note.sh <<'EOF'\ntmux send-keys -t other hi\nEOF",
    'scripts/manager-fresh.sh',
  ]) assert.equal(guard(cmd), null, cmd);
});

test('wrapper options, a substitution in quotes and a script fed to a shell are refused', { skip: !hasTmux && 'no tmux' }, () => {
  for (const cmd of [
    // timeout and sudo with their own options
    'timeout -k 2 5 tmux send-keys -t other hi', 'timeout -s KILL 5s tmux send-keys -t other hi', 'timeout --kill-after 2 --foreground 5 tmux send-keys -t other hi',
    'timeout --signal=TERM -k2 "$LIMIT" tmux send-keys -t other hi', '/usr/bin/timeout 5 tmux send-keys -t other hi',
    'sudo -u demo tmux send-keys -t other hi', 'sudo -udemo tmux send-keys -t other hi', 'sudo -uroot tmux send-keys -t other hi', 'sudo -nu demo -- tmux send-keys -t other hi',
    'sudo --user demo -H tmux send-keys -t other hi', 'sudo --user=demo tmux send-keys -t other hi', 'sudo -u demo timeout -k 1 3 tmux send-keys -t other hi',
    // command substitution
    'echo "$(tmux send-keys -t other hi)"', 'echo $(tmux send-keys -t other hi)', 'echo "sent: $(tmux send-keys -t other hi 2>&1) ok"', 'echo "`tmux send-keys -t other hi`"',
    'echo "$(echo "$(tmux send-keys -t other hi)")"', 'S=other; echo "$(tmux send-keys -t $S hi)"', "echo \"$(bash -c 'tmux send-keys -t other hi')\"",
    // a script fed to a shell
    "bash <<'E'\ntmux send-keys -t other hi\nE", 'bash <<E\necho a\ntmux send-keys -t other hi\nE\necho b', "sh -s demo <<-END\n\ttmux send-keys -t other hi\n\tEND",
    "bash -euo pipefail << 'E' 2>&1 | tail -5\ntmux send-keys -t other hi\nE", "cd /tmp && sudo -u demo bash <<E\ntmux send-keys -t other hi\nE",
    "ssh codebox bash -s <<'E'\ntmux send-keys -t other hi\nE", "ssh codebox <<'E'\ntmux send-keys -t other hi\nE", "cat <<'E' | bash\ntmux send-keys -t other hi\nE",
    "cat > a.txt <<A; bash <<B\ndata\nA\ntmux send-keys -t other hi\nB", "out=$(bash <<E\ntmux send-keys -t other hi\nE\n)",
    "bash <<< 'tmux send-keys -t other hi'", "bash<<<'tmux send-keys -t other hi'", "echo 'tmux send-keys -t other hi' | bash", "printf '%s\\n' 'tmux send-keys -t other hi' | sh -s",
  ]) assert.equal(guard(cmd)?.rule, 'send-keys', cmd);
});

test('the same shapes pass when nothing types into another agent session', { skip: !hasTmux && 'no tmux' }, () => {
  for (const cmd of [
    'timeout -k 2 5 tmux send-keys -t helper ls', 'sudo -u demo tmux -L probe send-keys -t other hi', 'timeout -k 2 5 npm test', 'sudo -u demo grep -r "send-keys" docs',
    "echo '$(tmux send-keys -t other hi)'", 'echo "\\$(tmux send-keys -t other hi)"', '# $(tmux send-keys -t other hi)\nls',
    'S=zz-probe; echo "$(tmux send-keys -t $S hi)"', 'echo "$(tmux capture-pane -p -t other)" send',
    "git commit -m \"$(cat <<'EOF'\nblock `tmux send-keys -t other` and \"quotes\" (really)\nEOF\n)\"",
    "cat > note.sh <<'EOF'\ntmux send-keys -t other hi\nEOF\nbash -n note.sh", "python3 - <<'E'\nprint('tmux send-keys -t other hi')\nE",
    "bash run.sh <<'E'\ntmux send-keys -t other hi\nE", "bash -c 'cat' <<'E'\ntmux send-keys -t other hi\nE", "ssh vpt-pi9 bash <<'E'\ntmux send-keys -t other hi\nE",
    "cat <<'E' | tee note.txt\ntmux send-keys -t other hi\nE", "bash <<'E'\ntmux send-keys -t helper ls\nE", "echo 'tmux send-keys -t other hi' | grep send",
  ]) assert.equal(guard(cmd), null, cmd);
});

test('the owner override is read from the session environment only', { skip: !hasTmux && 'no tmux' }, () => {
  const cmd = 'tmux send-keys -t other hi';
  assert.equal(guard(cmd, { override: 'send-keys' }), null);
  assert.equal(guard(cmd, { override: 'sql' })?.rule, 'send-keys');
  assert.deepEqual(rawTyping(cmd).map((c) => [c.verb, c.target]), [['send-keys', 'other']]);
});

test('a failure inside this rule skips only this rule: the SQL, host-config and restart rules still refuse', { skip: !hasTmux && 'no tmux' }, () => {
  let asked = 0;
  const broken = () => { asked++; throw new Error('ps timed out'); };
  const typing = 'tmux send-keys -t other hi; ';
  for (const [rest, rule] of [
    ['psql -c "DELETE FROM demo_rows"', 'sql'],
    ["curl -X POST http://demo.invalid/host/system/config -d '{\"devices\":{}}'", 'host-config'],
    ['vpt-lease claim dev/vpt-demo; ssh vpt-demo sudo systemctl restart vpt-host', 'restart'],
  ]) assert.equal(guard(typing + rest, { panesOf: broken, leases: [] })?.rule, rule, rest);
  assert.equal(asked, 3, 'the new rule ran first and threw each time');
  assert.equal(guard(typing, { panesOf: broken }), null);
});

const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p));

test('the real hook: refuses a pane that runs claude, allows a shell pane, a zz- one and its own', { skip: !REAL_TMUX }, (t) => {
  const dir = tmp('sendguard-');
  const fake = path.join(dir, 'claude');
  fs.writeFileSync(fake, '#!/bin/sh\nsleep 600\n', { mode: 0o755 });
  const penv = { PATH: process.env.PATH, HOME: dir, TMUX_TMPDIR: dir, GHOSTY_STATE_DIR: dir };
  const tmux = (...a) => execFileSync(REAL_TMUX, a, { encoding: 'utf8', env: penv }).trim();
  // by socket path: with the temp dir gone, a name-based kill-server falls back to /tmp, the live server
  t.after(() => { try { tmux('-S', path.join(dir, `tmux-${process.getuid()}`, 'default'), 'kill-server'); } catch { /* none */ } });
  reapTmuxWhenGone('default', dir);
  tmux('new-session', '-d', '-s', 'demo-agent', fake);
  tmux('new-session', '-d', '-s', 'demo-shell', 'sleep 600');
  tmux('new-session', '-d', '-s', 'zz-demo', fake);
  tmux('new-session', '-d', '-s', 'demo-self', fake);
  const self = tmux('list-panes', '-t', '=demo-self:', '-F', '#{pane_id}');
  const hook = fileURLToPath(new URL('../scripts/session-guard-hook.js', import.meta.url));
  const run = (command) => execFileSync(process.execPath, [hook], { encoding: 'utf8', env: { ...penv, VPT_LEASE_AGENT: 'codebox:demo-self', TMUX_PANE: self },
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: dir }) }).trim();
  for (const target of ['demo-agent', '=demo-agent:', 'demo-ag']) {
    const out = JSON.parse(run(`tmux send-keys -t ${target} -l 'a note'`)).hookSpecificOutput;
    assert.equal(out.permissionDecision, 'deny', target);
    assert.match(out.permissionDecisionReason, /agent session "demo-agent"/);
  }
  for (const target of ['demo-shell', 'zz-demo', 'demo-self', self, 'no-such']) assert.equal(run(`tmux send-keys -t '${target}' hi`), '', target);
});
