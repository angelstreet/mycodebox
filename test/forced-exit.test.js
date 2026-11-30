// Piped stdout is asynchronous: process.exit() drops what the pipe has not taken yet, so a long report arrives cut off
// (bug-923421c6, codebox-spawns --json). This reads every command-line Node script that writes to stdout and calls process.exit.
// A call on a line that only writes to stderr (usage / error bail) is let through. New script flagged: set `process.exitCode` and
// let it end, or flush first (`await new Promise((r) => process.stdout.write('', r))`). List it below only when everything it can
// have printed by then is small (the pipe takes 64 KB), with the number of such calls and why.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const STDOUT = /console\.(log|info|table|dir)\s*\(|process\.stdout\.write\s*\(|writeSync\(1,/;
const STDERR = /console\.(error|warn)\s*\(|process\.stderr\.write\s*\(/;
const EXIT = /\bprocess\.exit\s*\(/g;

const isCli = (file, source) => /^#!.*\bnode\b/.test(source) || (/^(scripts|agent|usage)\/.*\.[mc]?js$/.test(file));
// -> how many calls of this source force an exit in a script that prints (0: it prints nothing to stdout)
function forcedExits(source) {
  const code = source.split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l));
  if (!code.some((l) => STDOUT.test(l))) return 0;
  return code.filter((l) => STDOUT.test(l) || !STDERR.test(l)).reduce((n, l) => n + (l.match(EXIT) || []).length, 0);
}

// file: [calls, why what it has printed by then is small]
const SMALL = {
  'scripts/agent/rtsp_tiles.mjs': [1, 'the one "skipped" record; the full report ends without exit()'],
  'scripts/ask-opus.js': [1, 'one verdict record, its text cut at 2000 characters'],
  'scripts/bug-drain-tick.js': [1, 'error path: nothing printed yet'],
  'scripts/cgroup-placer.js': [1, '--dry-run: one line per tmux scope'],
  'scripts/docs-check.js': [1, 'bad option, before the findings'],
  'scripts/install-guard-hooks.js': [2, 'one line, or the PreToolUse block of a settings file'],
  'scripts/jev-ask.js': [3, 'input errors, before the record is printed'],
  'scripts/lease-serve.js': [1, 'signal handler of a service that logs one line'],
  'scripts/manager-ask.js': [1, 'usage text'],
  'scripts/manager-event-policy.js': [1, 'a policy table and at most 40 report rows'],
  'scripts/manager-model-replay.js': [1, 'one summary line per command'],
  'scripts/mcp-ready.js': [2, 'one line per MCP server that is down'],
  'scripts/page': [4, 'help, one URL; `page list` flushes before it exits'],
  'scripts/reader-audio-check.js': [2, 'a few PASS / FAIL lines'],
  'scripts/reader-width-check.js': [2, 'a few PASS / FAIL lines'],
  'scripts/resume-task': [1, 'dry run: one command line'],
  'scripts/router-dryrun.js': [3, 'help, one hint or a fixtures error, before the table'],
  'scripts/router-replay-stop.js': [1, 'input error, before the report'],
  'scripts/run-if-changed.js': [3, 'one line of its own; the command writes to the terminal itself'],
  'scripts/send-drill.mjs': [2, 'usage, or a few PASS / FAIL lines'],
  'scripts/send-ui-check.js': [2, 'a few PASS / FAIL lines'],
  'scripts/task.js': [1, 'one "no record" line'],
  'scripts/term-links-check.js': [2, 'a few PASS / FAIL lines'],
  'scripts/tester-defer': [2, 'one reply of the local API'],
  'scripts/tester-verdict': [2, 'one reply of the local API'],
  'scripts/v2-bench-http.js': [3, 'watchdog and signal exits; the report ends with exitCode'],
  'scripts/v2-live-smoke.js': [1, 'inside the source of a child check that prints nothing'],
  'scripts/v2-ui-check.js': [2, 'one PASS / FAIL line per check'],
  'scripts/vpt-mcp-agent-header.js': [1, 'one line per project'],
};

test('no command-line script prints and then forces an exit, except the listed small ones', () => {
  const found = {};
  // untracked files too: a script is checked before its first commit
  for (const file of execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')) {
    if (!file || /^(test|public)\//.test(file)) continue;
    let source; try { source = readFileSync(join(ROOT, file), 'utf8'); } catch { continue; }
    const n = isCli(file, source) ? forcedExits(source) : 0;
    if (n) found[file] = n;
  }
  const over = Object.entries(found).filter(([f, n]) => n > (SMALL[f]?.[0] || 0)).map(([f, n]) => `${f}: ${n} forced exit(s), ${SMALL[f]?.[0] || 0} listed`);
  assert.deepEqual(over, [], 'piped output would be cut off: set process.exitCode or flush first (see the top of this test)');
  const stale = Object.entries(SMALL).filter(([f, [n]]) => (found[f] || 0) < n).map(([f, [n]]) => `${f}: ${n} listed, ${found[f] || 0} left`);
  assert.deepEqual(stale, [], 'lower or remove these exceptions, so a new forced exit cannot hide behind them');
});

test('what the check flags', () => {
  assert.equal(forcedExits('console.log(JSON.stringify(all));\nprocess.exit(0);'), 1);
  assert.equal(forcedExits('process.stdout.write(report);\nmain().then((c) => process.exit(c));'), 1);
  assert.equal(forcedExits('console.error("usage");\nconsole.log(all); process.exit(0);'), 1);
  assert.equal(forcedExits('console.log(a); console.error("b"); process.exit(1);'), 1, 'stdout on the same line is not an error bail');
  assert.equal(forcedExits('console.log(a);\nif (bad) { console.error("usage"); process.exit(2); }'), 0);
  assert.equal(forcedExits('console.log(a);\nprocess.exitCode = 1;\n// process.exit(1) would cut it'), 0);
  assert.equal(forcedExits('console.error("x");\nprocess.exit(1);'), 0, 'prints nothing to stdout');
  assert.ok(isCli('scripts/page', '#!/usr/bin/env node\n') && isCli('scripts/x.mjs', '') && !isCli('server.js', 'import x'));
});
