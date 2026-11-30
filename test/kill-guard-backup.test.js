// scripts/kill-guard-backup.py, installed as ~/.claude/hooks/kill-guard.py: it reads commands, not quoted text or heredoc bodies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/kill-guard-backup.py', import.meta.url));
const run = (command) => execFileSync('python3', ['-I', script], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8' });

const REFUSED = [
  'killall node', 'killall', 'sudo killall -9 node', 'pkill node', 'pkill', 'pkill -f "node --test"', 'pkill -u bob', 'A=1 pkill node',
  'sudo -n pkill node', 'command pkill node', 'exec pkill node', '/usr/bin/pkill node', '"pkill" node', 'cd /x && pkill node', 'ls | pkill node',
  'x || killall node', 'echo a\npkill node', 'pkill node 2>/dev/null', 'pkill node >/tmp/log 2>&1', 'pkill -f /home/u/a node', 'pkill -g 0',
  // in a loop, a group or a case
  'for i in 1; do pkill node; done', 'if true; then killall node; fi', '( pkill node )', '{ pkill node; }', 'case x in x) pkill node;; esac',
  // what a shell runs
  'bash -c "pkill node"', "sh -ec 'cd /x; killall node'", 'eval "pkill node"', 'x | xargs -I{} sh -c "pkill node"', 'su bob -c "pkill node"',
  'echo $(pkill node)', 'echo "$(true; pkill node)"', 'x=`killall node`', 'cat <(pkill node)', 'echo $(( $(pkill node) + 1 ))',
  "ssh codebox 'true; pkill node'", 'ssh -o ConnectTimeout=5 u@localhost "killall node"',
  'echo "pkill node" | bash', "printf 'true\\npkill node\\n' | sh", "bash <<< 'pkill node'",
  // heredocs fed to a shell, and substitutions in a body the shell expands
  "bash <<'E'\npkill node\nE", 'sudo -u bob bash <<E\nkillall node\nE', "ssh box <<'E'\npkill node\nE", "cat <<'E' | bash\npkill node\nE",
  'bash <<-E\n\tpkill node\n\tE', 'cat > f <<E\n$(pkill node)\nE', "cat > f <<'E'\nx\nE\npkill node", "cat <<'A' <<'B'\nx\nA\ny\nB\nkillall z",
  // arithmetic is not a heredoc
  'echo $((1<<n))\npkill node\nn', '((x<<=2))\npkill node',
  `git commit -m "$(cat <<'EOF'\ndon't\nEOF\n)" && pkill node`, "x=$(bash <<'E'\npkill node\nE\n)", "x=$(ls # )\npkill node\n)",
  // unreadable: matched the old way
  'echo "open\npkill node', 'cat <<E\npkill node',
];

const PASSES = [
  'kill 1234', 'pkill -P 123', 'pkill -P123 node', 'pkill -s 5 x', 'pkill --parent 5 x', 'pkill -f /home/u/wt-mine/', 'pkill -f /home/u/wt-mine/ >log',
  'echo killall', 'man pkill', '# pkill node', 'ls # then; pkill node',
  // quoted text
  'git commit -m "no killall; no pkill node"', 'echo "a; pkill node"', "scripts/tester-verdict --proof 'refused: for-loop pkill; killall node'",
  'scripts/tester-verdict --proof "old rule: pkill stays allowed. Tool: W=<own> | pkill node"', 'grep -n "x|killall" f', "echo 'line one\nkillall node'",
  "echo $'a\\npkill node'", 'echo "\\$(pkill node)"', "echo '$(pkill node)'", 'echo "a | bash"; echo "; pkill node"',
  // the usual commit form: apostrophes, brackets and comments inside `$(..)`
  `git commit -m "$(cat <<'EOF'\nfix: don't (stop\n\npkill node; killall x\nEOF\n)"`, "x=$(cat <<-E\n\tit's) pkill node\n\tE\n)", "x=$(ls # don't (\n)\necho 'a; pkill node'",
  "ssh lab-box 'cd /x && pkill -f \"port 8193\"'",
  // heredoc bodies that are data
  "cat > t.py <<'EOF'\ncases=[\n 'x',\n f'W={W}; pkill -f \"$S\"',\n]\nkillall node\nEOF", 'cat > doc.md <<E\npkill node\nE', "python3 - <<'E'\nprint('x; pkill node')\nE",
  "git commit -F - <<'E'\nfix: x\n\npkill node\nE\ngit log -1", "bash -c 'echo hi' <<'E'\npkill node\nE",
];

test('killall and an unscoped pkill that a shell would run are refused', () => {
  for (const c of REFUSED) assert.match(run(c), /"permissionDecision": "deny"/, c);
});

test('quoted text, heredoc bodies and kills of the session\'s own processes pass', () => {
  for (const c of PASSES) assert.equal(run(c), '', c);
});
