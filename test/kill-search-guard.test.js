// A kill of pids found by a host-wide search is refused (2026-11-30: a tester's loop ended other sessions' test processes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { killFromSearch } from '../scripts/kill-search-guard.js';
import { guardCommand } from '../scripts/session-guard-hook.js';

const cwd = '/home/u/wt-mine';
// the command that did the damage: the folder filter matched every test run's temp folder
const INCIDENT = `loops() { for p in $(pgrep -f '^sh -c if \\[ -f slow \\]; then'); do case "$(readlink /proc/$p/cwd)" in /tmp/lane-state-*) echo $p;; esac; done; }
mine=$(loops)
for p in $mine; do kill $p; done`;

const REFUSED = [
  INCIDENT,
  `for p in $(pgrep -f 'sh -c if'); do kill "$p"; done`,
  'kill $(pgrep -f "node --test")',
  'kill -9 `pidof node`',
  'pgrep -f vite | xargs -r kill -9',
  `ps aux | grep node | awk '{print $2}' | xargs kill`,
  'ps -ef | grep vite | while read u p r; do kill $p; done',
  'P=$(pgrep -f server.js); kill $P',
  'for d in /proc/[0-9]*; do kill ${d#/proc/}; done',
  `bash -c 'for p in $(pgrep -f x); do kill $p; done'`,
  'for p in $(pgrep -f /tmp/lane-gate-); do kill $p; done',   // a path, but a shared one
  'if true; then kill -s TERM $(pgrep x); fi',
  `bash <<'E'\nfor p in $(pgrep -f x); do kill -TERM $p; done\nE`,
  'for i in 1; do pkill -f "node --test"; done',   // past kill-guard.py
  'bash -c "pkill node"',
  'for p in $(pgrep -f -- "-L 9266"); do kill $p; done',
  // a signal name is not the -P / -s / -g option
  'pkill -HUP nginx', 'pkill -STOP node', 'pkill -SIGHUP node', 'kill $(pgrep -HUP node)',
  // a variable counts only when it provably holds the session's own folder
  'W=/tmp/lane-state-x; kill $(pgrep -f "$W/x")',
  'W=/home/u/wt-mine; W=/tmp/x; kill $(pgrep -f "$W")',
  'W=/home/u/wt-mine; for W in node vite; do kill $(pgrep -f "$W"); done',
  'W=/home/u/wt-mine; read -r W; kill $(pgrep -f "$W")',
  'kill $(pgrep -f "$W/x"); W=/home/u/wt-mine',
  "W=/home/u/wt-mine; kill $(pgrep -f '$W')",
  'W=node; pkill -f "$W"',
  // the tester's reopen (2026-11-30): pids fed through `<(..)`, and a kill in a shell that xargs starts
  'while read p; do kill $p; done < <(pgrep -x NAME)',
  "while read p; do kill $p; done < <(ps -eo pid,args | grep X | awk '{print $1}')",
  'mapfile -t a < <(pgrep -f X); for p in "${a[@]}"; do kill $p; done',
  "pgrep -f X | xargs -I{} sh -c 'kill {}'",
  `pgrep -f X | xargs -n1 bash -c 'kill -9 "$0"'`,
  "pgrep -f X | xargs -I{} timeout 5 sh -c 'sleep 1; kill {}'",
  "pgrep -f X | xargs -I % sh -ec 'echo %; kill %'",
  'readarray -t a < <(pidof node); kill "${a[@]}"',
  'while read p; do kill $p; done < <(grep X <(ps -eo pid,args) | cut -c1-7)',
  "for p in $(grep X <(ps -eo pid,args) | awk '{print $1}'); do kill $p; done",
  "for p in $(awk '/X/{print $1}' < <(ps -eo pid,args)); do kill $p; done",
  'pgrep -f x | tee >(xargs kill)',
];

const PASSES = [
  'kill 1234 5678',
  `pgrep -af 'node --test'`,
  'pgrep -f x | wc -l; kill 4242',
  'server & pid=$!; sleep 1; pgrep -af server; kill $pid',
  'x & kill $!',
  'pgrep -af proxy; kill $(cat /tmp/mine/proxy.pid)',
  'for p in $(pgrep -P $$); do kill $p; done',
  'pkill -P $$',
  'pkill -f /home/u/wt-mine/scripts/x',
  'kill $(pgrep -f "$(pwd)/server.js")',
  'kill $(pgrep -f $PWD/server.js)',
  'pgrep -f /home/u/wt-mine/s | xargs -r kill',
  'for p in $(pgrep -f x); do kill -0 $p && echo $p; done',
  'kill $SERVER_PID',
  'ps -o pid= --ppid $$ | grep . | xargs -r kill',
  `git commit -m 'refuse: for p in $(pgrep x); do kill $p; done'`,
  `grep -n 'kill $(pgrep' file.js`,
  `cat > t.sh <<'E'\nkill $(pgrep node)\nE`,
  'echo "never pgrep x | xargs kill"',
  '# kill $(pgrep node)\nls',
  `ssh lab-box 'kill $(pgrep ffmpeg)'`,   // another box: not this host's processes
  `W=/home/u/wt-mine; ps -ef | grep -F "\${W:?}/node_modules" | awk '{print $2}' | xargs kill`,
  'W=/home/u/wt-mine; kill $(pgrep -f "${W:?}/server.js")',
  'W="$PWD"; kill $(pgrep -f "${W:?}/x")',
  'W=$(pwd); kill $(pgrep -f "${W:?}/x")',
  'W=/home/u/wt-mine; S="${W:?}/server.js"; pkill -f "${S:?}"',
  'S=/tmp/scratch-x; pkill -f "^python3 ${S:?}/srv.py"',
  'pkill -f /home/u/wt-mine/$name', 'pkill -f "$(pwd)/x"', 'kill $(pgrep -f "${PWD}/x")', 'cd frontend && pkill -f "$PWD/node_modules"',
  'cd /home/u/wt-mine && kill $(pgrep -f "$PWD/x")', "pkill -f '/home/u/wt-mine/x$'",
  'pkill -HUP -P $$', 'pkill -TERM -f /home/u/wt-mine/x',
  'while read p; do kill $p; done < <(pgrep -P $$)',
  'mapfile -t a < <(pgrep -f /home/u/wt-mine/s); kill "${a[@]}"',
  "echo 1234 | xargs -I{} sh -c 'echo {}'",
  "pgrep -f X | xargs -I{} sh -c 'kill -0 {} && echo {}'",
  'diff <(pgrep -af a) <(pgrep -af b); kill 1234',
  'echo "< <(pgrep x)"; kill $SERVER_PID',
];

// suggestion 1 (2026-11-30): the own-folder variable was trusted although it could be emptied again, or never set in this shell
const OWN = '/home/u/wt-mine';
const LOST = [
  'unset W', 'unset -v W', 'builtin unset W', 'declare W=', 'declare W=/tmp', "printf -v W %s ''", 'W+=x', 'W=$(echo)', 'W=`echo /tmp`',
  'mapfile W < f', 'getopts ab W', '. ./env.sh', 'source env.sh', 'eval "$CFG"', '(( W = 0 ))', '(( W++ ))',
].map((change) => `W=${OWN}; ${change}; `);
const NEVER_SET = [
  `W=${OWN} true; `, `(W=${OWN}); `, `( cd x; W=${OWN} ); `, `false && W=${OWN}; `, `true || W=${OWN}; `, `if false; then W=${OWN}; fi; `,
  `if false\nthen\nW=${OWN}\nfi\n`, `for i in; do W=${OWN}; done; `, `while false; do :; W=${OWN}; done; `, `f() { :; W=${OWN}; }; `,
  `{ :; W=${OWN}; } | cat; `, `case x in y) :; W=${OWN};; esac; `, `W=${OWN} | cat; `, `echo | W=${OWN}; `, `W=${OWN} & `,
  `X=$(:; W=${OWN}); `, `if true; then :; if x; then :; fi; W=${OWN}; fi; `, `( (true); W=${OWN} ); `, `( case x in y) :;; esac; W=${OWN} ); `, `cd x && grep -q y f && W=${OWN}; `, `x || cd y && W=${OWN}; `,
  `echo $(W=${OWN}); `, `bash -c 'W=${OWN}'; `,
];

test('a variable that may be empty or unset at the search is not the own folder', () => {
  const kills = ['$W', '${W}', '${W:?}'].flatMap((w) => [`kill $(pgrep -f "${w}")`, `pgrep -f "${w}" | xargs kill`, `pkill -f "${w}/node"`]);
  for (const k of kills) for (const before of [...LOST, ...NEVER_SET]) assert.ok(killFromSearch(before + k, { cwd }), before + k);
  // another shell does not get a variable that is not exported
  for (const k of kills) for (const c of [`W=${OWN}; bash -c '${k}'`, `W=${OWN}; bash <<'E'\n${k}\nE`]) assert.ok(killFromSearch(c, { cwd }), c);
});

test('a plain statement outside every block still sets the own folder', () => {
  for (const c of [
    `export W=${OWN}; kill $(pgrep -f "\${W:?}")`, `cd ${OWN}\nW=${OWN}\nkill $(pgrep -f "\${W:?}")`, `set -e; cd x && ls; W=${OWN}; pgrep -f "\${W:?}" | xargs kill`,
    `W=${OWN} && kill $(pgrep -f "\${W:?}")`, `# note\nW=${OWN}\nfor p in $(pgrep -f "\${W:?}/x"); do kill $p; done`,
    // real commands: the replayed one (rewritten with `cd x || exit 1`, then a subshell), and an assignment after a closed subshell, block or loop
    `cd ${OWN} || exit 1; W=$PWD\n( cd frontend && true ) &\nfor p in $(ps -eo pid,args | grep -F "\${W:?}/node_modules" | awk '{print $1}'); do kill $p; done`,
    `(sleep 60) & mp=$!; sleep 1; W=$PWD; for p in $(pgrep -f "\${W:?}/marker"); do kill $p; done`,
    `if [ -d x ]; then echo; fi; for i in $(seq 3); do echo "$i)"; done; { echo; }; W=${OWN}; kill $(pgrep -f "\${W:?}")`,
    `W=${OWN}; while read p; do kill $p; done < <(pgrep -f "\${W:?}/x")`, `W=${OWN}; unset X; read -r Y < f; printf '%s\\n' "$W"; kill $(pgrep -f "\${W:?}")`,
  ]) assert.equal(killFromSearch(c, { cwd }), null, c);
});

// suggestion 3 (2026-11-30): `cd x && W=$PWD` was trusted on later lines, where a failed cd leaves W empty
test('a variable set behind a step that can fail counts only on the same && chain', () => {
  const kills = ['kill $(pgrep -f "${W:?}/x")', 'pgrep -f "${W:?}/x" | xargs kill'];
  for (const k of kills) {
    for (const before of [
      `cd ${OWN} && W=$PWD\n`, `cd ${OWN} && W=${OWN}; `, `mkdir -p d && W=${OWN}\n`, `set -e; cd x && W=$PWD\n`, `X=$(false) && W=${OWN}\n`,
      `cd x && W=${OWN} && echo ok\n`, `cd x && W=${OWN} || true; `, `cd x && W=${OWN} && false || `, `cd x && W=${OWN} &\n`,
      `cd x && W=${OWN} && echo $(date)\n`,
    ]) assert.ok(killFromSearch(before + k, { cwd }), before + k);
    for (const before of [
      `cd ${OWN} && W=$PWD && `, `cd ${OWN} && W=${OWN} && echo ok && `, `cd ${OWN} && W=$PWD && ( cd f && true ) && `,
      `cd ${OWN} || exit 1; W=$PWD; `, `cd ${OWN} || exit 1\nW=$PWD\n`, `cd ${OWN} || { echo no; exit 1; }\nW=${OWN}\n`, `A=1 && W=${OWN}\n`,
    ]) assert.equal(killFromSearch(before + k, { cwd }), null, before + k);
  }
  const loop = `cd ${OWN} && W=$PWD && for p in $(pgrep -f "\${W:?}/x"); do kill $p; done`;
  assert.equal(killFromSearch(loop, { cwd }), null);
});

// the reopen of T-261130-acc90c (2026-11-30): 21 commands still allowed, because the reader missed a block or a change by a computed name
test('the reopen cases are refused however the search writes the variable', () => {
  const never = [`function cleanup {\n W=${OWN}\n}\n`, `if(( 0 )); then\n echo hi\n W=${OWN}\nfi\n`, `if(test -d /nonexistent); then\n W=${OWN}\nfi\n`,
    `while(false); do :; W=${OWN}; done; `, `until(true); do :; W=${OWN}; done; `, `for((i=0;i<0;i++)); do :; W=${OWN}; done; `, `coproc { :; W=${OWN}; }; `,
    `coproc job { :; W=${OWN}; }; `];
  const lost = ['read -aW </dev/null', 'read -raW </dev/null', 'unset {W,Z}', 'N=W; unset $N', 'N=W; printf -v "$N" %s ""', 'N=W; printf -v"$N" x', 'declare -n R=W; R=',
    'local -n R=W; R=', 'f(){ unset "$1"; }; f W', 'f() { read -r "$1"; }; f W', 'trap "unset W" DEBUG', "trap 'W=' EXIT", 'X=unset; $X W', '"$X" W', '{unset,W}',
    'export "$N="', '(( $N = 0 ))',
    'coproc W { sleep 1; }', 'exec {W}>/dev/null', 'for((W=0;W<1;W++)); do :; done', '$(echo unset) W', '`echo unset` W'].map((change) => `W=${OWN}; ${change}; `);
  for (const w of ['$W', '${W}', '${W:?}']) {
    const rows = [...never, ...lost].map((before) => `${before}kill $(pgrep -f "${w}")`);
    for (const before of ['unset W; ', 'W=; ']) rows.push(`W=${OWN}; ${before}pkill -f "${w}/"`, `W=${OWN}; ${before}pkill -f "${w}/node"`);
    rows.push(`(W=${OWN}); pkill -f "${w}/node"`, `false && W=${OWN}; pkill -f "${w}/"`);
    for (const c of rows) assert.ok(killFromSearch(c, { cwd }), c);
  }
});

test('a plain, braced or unset-only form of a variable is not enough: it must be written ${W:?}', () => {
  for (const w of ['$W', '${W}', '${W?}', '${W:-}', '${W:=node}', '${W%/*}']) {
    for (const c of [`W=${OWN}; kill $(pgrep -f "${w}/x")`, `W=${OWN}; pkill -f "${w}/x"`, `W=${OWN}; ps -ef | grep -F "${w}/x" | awk '{print $2}' | xargs kill`]) {
      assert.ok(killFromSearch(c, { cwd }), c);
    }
  }
  // the pkill rule's any-path allowance is not a search's own folder, and an unset one never counts
  for (const c of ['S=/tmp/lane-state-x; kill $(pgrep -f "${S:?}/x")', 'S=/tmp/x; unset S; pkill -f "${S:?}/x"', 'S=$(mktemp -d); pkill -f "${S:?}/x"', 'S=node; pkill -f "${S:?}"']) assert.ok(killFromSearch(c, { cwd }), c);
  // a value built from an unguarded variable, a variable this command never set, and a path that starts with one
  for (const c of [`W=${OWN}; S="$W/server.js"; pkill -f "\${S:?}"`, 'pkill -f "${HOME:?}/node"', 'pkill -f "$HOME/wt/mine/x"', 'pkill -f $DIR/node',
    'pkill -f "$(cat f)/x"', 'pkill -f "`cat f`/x"', 'kill $(pgrep -f "/home/u/$x")']) assert.ok(killFromSearch(c, { cwd }), c);
});

// a value filled in never supplies the `/` the written pattern lacks (`S=/` would match nearly every process)
test('pkill: a pattern that is only a variable or $PWD is refused, whatever it holds', () => {
  for (const set of ['', 'S=/; ', 'S=/tmp/x; ', 'W=$PWD; ', 'W=$PWD; S="${W:?}"; ']) for (const pat of ['$PWD', '${PWD}', '$(pwd)', '${PWD:?}', '${S:?}', '${W:?}', '${S:?}node', 'node$PWD', '$PWD|node', '${S:?}.*']) {
    assert.ok(killFromSearch(`${set}pkill -f "${pat}"`, { cwd }), `${set}${pat}`);
  }
  // a variable that holds an own path typed out brings its slash, as `$S` did before
  assert.equal(killFromSearch('S=/home/u/wt-mine/server.js; pkill -f "${S:?}"', { cwd }), null);
});

// tester-ef60c40c11 suggestion 1: an empty W shrinks the pattern to /x
test('pkill: a variable that was never set, or set behind a cd that can fail, is refused; the rewrite the message names passes', () => {
  for (const w of ['$W', '${W:?}']) for (const before of ['', 'cd /nope && W=$PWD\n', 'cd /nope && W=$PWD; ', 'cd nope && W=$PWD\n']) {
    assert.ok(killFromSearch(`${before}pkill -f "${w}/x"`, { cwd }), `${before}${w}`);
  }
  const { why } = guardCommand('cd nope && W=$PWD\npkill -f "$W/x"', { cwd });
  assert.match(why, /`cd <folder> \|\| exit 1; W=\$PWD; pkill -f "\$\{W:\?\}\/server\.js"`/);
  assert.equal(killFromSearch('cd /home/u/wt-mine || exit 1; W=$PWD; pkill -f "${W:?}/server.js"', { cwd }), null);
});

test('$PWD and $(pwd) count only while nothing in the command can empty, unset or move them', () => {
  const uses = ['pkill -f "$PWD/"', 'pkill -f "$PWD/node"', 'kill $(pgrep -f "$PWD")', 'pgrep -f "${PWD:?}/x" | xargs kill', 'W=$PWD; pkill -f "${W:?}/node"', 'pkill -f "$(pwd)/node"'];
  for (const use of uses) {
    for (const before of ['PWD=; ', 'unset PWD; ', 'unset -v PWD\n', 'PWD=/; ', 'export PWD=; ', 'read -r PWD < f; ', 'printf -v PWD x; ', 'declare PWD=; ', 'N=PWD; unset $N; ',
      'source ./env.sh; ', 'cd /; ', 'cd; ', 'cd ..; ', 'cd a/../..; ', 'cd - ; ', 'cd /tmp && ', 'cd "$D" && ', 'builtin cd /; ', 'command cd /; ', 'CDPATH=/; cd tmp; ', 'pushd /tmp; ', 'popd; ']) assert.ok(killFromSearch(before + use, { cwd }), before + use);
    for (const before of ['', 'cd frontend && ', `cd ${OWN}/f && `, 'cd ~/virtualpytest && ', 'unset X; ', 'trap "rm -f x.tmp" EXIT; ']) {
      // `cd x && W=$PWD; ..` is the && chain rule's: the cd can fail and leave W unset on the next statement
      if (use.startsWith('W=') && before.startsWith('cd ')) continue;
      assert.equal(killFromSearch(before + use, { cwd }), null, before + use);
    }
  }
  assert.ok(killFromSearch(`ssh codebox 'pkill -f "$PWD/x"'`, { cwd }));   // there it is the home folder
  assert.ok(killFromSearch('kill $(pgrep -f "${PWD%/*/*}")', { cwd }));
});

test('a kill of searched pids is refused', () => {
  for (const c of REFUSED) assert.ok(killFromSearch(c, { cwd }), c);
});

test('kills of the session\'s own processes, listings and quoted text pass', () => {
  for (const c of PASSES) assert.equal(killFromSearch(c, { cwd }), null, c);
});

// what ~/.claude/hooks/kill-guard.py refused and let pass, held here too since 2026-11-30
test('the rules taken over from kill-guard.py: killall and an unscoped pkill, behind wrappers too', () => {
  for (const c of ['killall node', 'sudo killall -9 node', 'cd /x && killall node', 'pkill node', 'pkill -f "node --test"', 'pkill -9 -f vite', 'pkill -u bob', 'pkill',
    'pkill -f /home/u/wt-mine/a node', 'ls | pkill node', 'A=1 pkill node', 'sudo -n pkill node', 'timeout 5 pkill node', 'nice -n 5 pkill node',
    'command pkill node', 'exec pkill node', 'env A=1 pkill node', 'setsid pkill node', '/usr/bin/pkill node', 'x || pkill node', 'echo a\npkill node']) assert.ok(killFromSearch(c, { cwd }), c);
  for (const c of ['pkill -P 123', 'pkill -P123 node', 'pkill -s 5 x', 'pkill --parent 5 x', 'pkill -f /home/u/wt-mine/', 'echo killall', 'man pkill', 'setsid -f',
    'git commit -m "no killall; no pkill node"', `cat > doc.md <<'E'\nkillall node\nE`]) assert.equal(killFromSearch(c, { cwd }), null, c);
  assert.match(guardCommand('killall node', { cwd }).why, /^session-guard \(kill-search\): `killall node` matches processes of every session/);
});

test('killall and an unscoped pkill run by find -exec are refused; a scoped or own-path one passes', () => {
  for (const c of [String.raw`find . -exec pkill node \;`, `find . -exec pkill -f "node --test" ';'`, String.raw`find /tmp -name x -execdir killall node \;`,
    'find . -exec killall -9 node {} +', String.raw`find . -ok pkill node \;`, String.raw`find . -okdir killall node \;`, String.raw`find . -exec sudo -n pkill node \;`,
    String.raw`find . -exec timeout 5 pkill -HUP node \;`, String.raw`find . -exec true \; -exec pkill node \;`, String.raw`find . \( -name a -o -name b \) -exec pkill node \;`,
    String.raw`find . -exec sh -c 'pkill node' \;`, String.raw`find . -exec bash -c 'killall node' _ {} \;`, String.raw`find . -name '*.pid' -exec pkill -f {} \;`,
    String.raw`for i in 1; do find . -exec pkill node \; ; done`, `bash -c 'find . -exec pkill node +'`, String.raw`echo . | xargs -I{} find {} -exec pkill node \;`]) assert.ok(killFromSearch(c, { cwd }), c);
  for (const c of [String.raw`find . -exec pkill -P 123 \;`, String.raw`find . -exec pkill -f /home/u/wt-mine/x \;`, String.raw`find . -exec grep -n pkill {} \;`,
    'find . -exec grep -l killall {} +', 'find . -name pkill', 'find . -name killall -delete', String.raw`find . -exec echo pkill node \;`,
    `find . -exec cat {} + | grep pkill`, `echo 'find . -exec pkill node'`]) assert.equal(killFromSearch(c, { cwd }), null, c);
});

// suggestion 2 (2026-11-30): a process group counts only when it is the session's own
test('pkill / pgrep -g ties a command to its own process group only', () => {
  for (const c of ['pkill -g 3', 'pkill -g 3 node', 'pkill -g3 node', 'pkill -fg 3 node', 'pkill --pgroup 3 node', 'pkill --pgroup=3 node', 'pkill -g 0,3 node',
    'pkill -g "$PGID" node', 'pkill -g $! node', "pkill -g '$$' node", 'pkill -g 01 node', 'ls | xargs pkill -g 3', 'ls | xargs pkill -g', 'bash -c "pkill -g 3 node"',
    'kill $(pgrep -g 3)', 'pgrep -g 3 node | xargs kill']) assert.ok(killFromSearch(c, { cwd }), c);
  for (const c of ['pkill -g 0', 'pkill -g 0 node', 'pkill -g0 node', 'pkill -fg 0 node', 'pkill --pgroup 0 node', 'pkill --pgroup=0 node', 'pkill -g $$ node',
    'pkill -g "${$}" node', 'pkill -TERM -g 0', 'ls | xargs pkill -g 0', 'kill $(pgrep -g 0)', 'pgrep -g $$ | xargs -r kill',
    'pkill -g 3 -P $$', 'pkill -g 3 -f /home/u/wt-mine/x']) assert.equal(killFromSearch(c, { cwd }), null, c);
});

test('the guard names the rule and the way out; the owner override switches it off', () => {
  const r = guardCommand(INCIDENT, { cwd });
  assert.equal(r.rule, 'kill-search');
  assert.match(r.why, /SEPARATE command `kill <pid> <pid>`/);
  // the message says how to write the folder form, and that form passes
  assert.match(r.why, /`W=\/home\/<user>\/<worktree>; pkill -f "\$\{W:\?\}\/server\.js"`/);
  assert.equal(killFromSearch('W=/home/u/wt-mine; pkill -f "${W:?}/server.js"', { cwd }), null);
  assert.equal(guardCommand(INCIDENT, { cwd, override: 'kill-search' }), null);
});

test('as the installed hook runs it: the incident command gets a deny, a literal kill nothing', () => {
  const hook = fileURLToPath(new URL('../scripts/session-guard-hook.js', import.meta.url));
  const run = (command) => execFileSync(process.execPath, [hook], { input: JSON.stringify({ cwd, tool_input: { command } }), encoding: 'utf8' });
  assert.equal(JSON.parse(run(INCIDENT)).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(run('kill 1234'), '');
  assert.match(run('W=/home/u/wt-mine; unset W; pkill -f "$W/node"'), /"deny"/);
  assert.equal(run('W=/home/u/wt-mine; pkill -f "${W:?}/node"'), '');
});

test('a killall or an unscoped pkill run by xargs is refused: the piped words are not readable (bug-2102de98)', () => {
  for (const c of ['pgrep -f x | xargs -r killall', 'echo node | xargs killall', 'pgrep -f x | xargs pkill node', 'ls | xargs -n1 pkill -f',
    'pgrep x | xargs sudo killall -9', 'pgrep x | xargs /usr/bin/pkill', 'pgrep -f x | xargs pkill -P', 'cat l | xargs -r -I{} pkill -f {}']) assert.ok(killFromSearch(c, { cwd }), c);
  assert.deepEqual(killFromSearch('pgrep -f x | xargs -r killall', { cwd }), { killall: 'xargs killall' });
  for (const c of ['echo x | xargs pkill -P 123', 'ls | xargs grep killall', 'ls | xargs echo']) assert.equal(killFromSearch(c, { cwd }), null, c);
});

test('xargs with clustered options or a wrapper such as ionice in front of killall / pkill is refused too (bug-7ee43d1c)', () => {
  for (const c of ['pgrep x | xargs -rn 1 killall', 'pgrep x | xargs -rn1 killall', 'pgrep x | xargs -0rI {} killall {}', 'pgrep x | xargs -r -P 4 -n 1 killall',
    'pgrep x | xargs ionice -c3 killall', 'pgrep x | xargs ionice -c 3 -n 7 killall', 'pgrep x | xargs chrt 10 killall', 'pgrep x | xargs taskset 0x3 killall',
    'pgrep x | xargs -rn 1 sudo -u root killall', 'pgrep x | xargs timeout -k 5 10s pkill node', 'pgrep x | xargs nice -n 5 ionice -c3 pkill node',
    'pgrep x | xargs --max-args 1 killall', 'pgrep x | xargs -rn 1 /usr/bin/killall']) assert.ok(killFromSearch(c, { cwd }), c);
  for (const c of ['ls | xargs -rn 1 grep killall', 'ls | xargs ionice -c3 grep killall', 'ls | xargs -rn 1 echo', 'echo 1 | xargs -rn 1 pkill -P 123']) assert.equal(killFromSearch(c, { cwd }), null, c);
});

test('a broad pkill behind stdbuf with any buffer mode (-o0, -i0, -e0, -o1M, --output=0) is refused (bug-0dfb42e0)', () => {
  for (const c of ['stdbuf -o0 pkill node', 'stdbuf -i0 -o0 -e0 pkill node', 'stdbuf -oL pkill node', 'stdbuf -o1M killall node', 'stdbuf --output=0 pkill node'])
    assert.ok(killFromSearch(c, { cwd }), c);
  assert.equal(killFromSearch('stdbuf -o0 pkill -P 123', { cwd }), null);
});
