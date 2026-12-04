// Every test file that starts a private tmux server (`tmux -L <name>`, or the real tmux under its own TMUX_TMPDIR) also calls reapTmuxWhenGone (test/helpers/reap-tmux.js): a run cut off by a
// time out or a restart never reaches after(), and its tmux server stayed (bug-bf40f5b6, 2026-11-30: 20 files had no reaper). The call comes before the start: a run cut off in between left it too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const DIR = dirname(SELF);

// A start is read from the text, wherever it stands: new-session as any argument or inside a command string, the `new` alias and
// start-server. A line that only holds such text as data (never run) ends in `// not a tmux start`. Not read: a command put
// together at run time, a shortened command name, a start inside a helper file.
const START = /(?<![\w./-])(?:new-session|start-server)(?![\w.-])|['"`]new['"`]\s*,\s*['"`]-|\btmux\b[^\n]*?\snew\s+-/;
const DATA = /^.*\/\/ not a tmux start\s*$/gm;
// a private server by name or socket path: tmux's socket flag ('-L' name, '-S' path), as an argument or inside a command string.
// The flag counts only when tmux is the program that gets it: '-L' and '-S' are tmux's flags, but another program may use the
// same letter (cbsession's '-S SEAT' is a unified seat, 2026-12-03) and that is no tmux server. So the flag is read in the
// statement it stands in: tmux there (the call, or the argument list built for it) means a private server, another program
// there means nothing.
const SOCKET_FLAG = /['"`]-[LS]['"`]\s*,/g;
const TMUX_TOKEN = /\w*TMUX\b|\btmux\b/;
const NAMED_TEXT = /-L \$\{|-L "\$|\btmux\b[^\n]*?\s-[LS]\s/;   // a socket flag inside a command string
function namedServer(s) {
  if (NAMED_TEXT.test(s)) return true;
  for (const m of s.matchAll(SOCKET_FLAG)) {
    const before = s.slice(0, m.index);
    const stmt = before.slice(before.lastIndexOf(';') + 1);   // the statement the flag stands in
    if (TMUX_TOKEN.test(stmt)) return true;                   // tmux gets the flag
    if (!stmt.includes('(')) return true;                      // the flag stands alone: tmux is called with it elsewhere
  }
  return false;
}
const CALL = /reapTmuxWhenGone\(/;

// -> what is wrong with a test file's source, or null. Order is read by position in the file, so a start wrapped in a function
// has to be defined below the call too.
function problem(source) {
  const s = source.replace(DATA, '').replace(/^\s*\/\/.*$/gm, '');   // a comment naming either is not code
  const named = namedServer(s);
  const ownDir = /TMUX_TMPDIR/.test(s) && /\/usr\/bin\/tmux|command -v tmux|which tmux/.test(s);   // a stub tmux names neither
  if (!START.test(s) || !(named || ownDir)) return null;
  const at = (re, text) => text.search(re);
  if (at(CALL, s) < 0) return 'no reapTmuxWhenGone call';
  // the whole file, then each top-level test on its own: a later test starts its own server after its own call
  for (const part of [s, ...s.split(/^(?=test\()/m)]) {
    const call = at(CALL, part), start = at(START, part);
    if (call >= 0 && start >= 0 && start < call) return 'tmux is started before the reapTmuxWhenGone call';
  }
  return null;
}

test('a test file that starts a private tmux server calls reapTmuxWhenGone before the start', () => {
  const bad = readdirSync(DIR).filter((f) => f.endsWith('.test.js') && f !== basename(SELF))
    .map((f) => [f, problem(readFileSync(join(DIR, f), 'utf8'))]).filter(([, why]) => why);
  assert.deepEqual(bad, [], 'call reapTmuxWhenGone(<socket>) from test/helpers/reap-tmux.js before the first new-session');
});

test('the guard fails on a missing call and on a call that comes after the start', () => {
  const head = "execFileSync(TMUX, ['-L', SOCK, 'kill-server']);\n";
  const call = 'reapTmuxWhenGone(SOCK);\n';
  const start = "execFileSync(TMUX, ['new-session', '-d']);\n";
  const inTest = (body) => `test('x', () => {\n${body}});\n`;
  assert.equal(problem(head + call + start), null);
  assert.match(problem(head + start), /no reapTmuxWhenGone call/);
  assert.match(problem(head + start + call), /before the reapTmuxWhenGone call/);
  assert.match(problem(`${head}// reapTmuxWhenGone(SOCK) comes later\n${start}${call}`), /before the reapTmuxWhenGone call/);
  assert.match(problem(head + inTest(call + start) + inTest(start + call)), /before the reapTmuxWhenGone call/);
});

test('a socket flag another program gets is not a private tmux server', () => {
  const shim = "fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh\\n[ \"$1\" = new-session ] && exit 1\\n`);\n";
  const seat = "spawnSync('bash', [SCRIPT, '-x', '-n', 'cb-seat', '-S', 'minimax:main']);\n";
  assert.equal(problem(shim + seat), null, 'cbsession -S names a unified seat, not a tmux socket');
  // tmux is the program that gets the flag: that file needs the reaper
  assert.match(String(problem("execFileSync('tmux', ['-L', SOCK, 'new-session']);\n")), /no reapTmuxWhenGone call/);
  // the flag stands alone and tmux is called with it elsewhere: still a private server
  assert.match(String(problem("const args = ['-L', SOCK, 'new-session'];\nexecFileSync('tmux', args);\n")), /no reapTmuxWhenGone call/);
});

test('the guard reads a start however it is written, also with a later plain one after the call', () => {
  const call = 'reapTmuxWhenGone(SOCK);\n';
  const later = "execFileSync(TMUX, ['new-session', '-d']);\n";
  const head = "execFileSync(TMUX, ['-L', SOCK, 'kill-server']);\n";
  const ways = [
    "execFileSync('tmux', ['-L', SOCK, 'new-session', '-d']);",
    "tmux('-f', '/dev/null', \"new-session\", '-d');",
    "execFileSync('tmux', [\n  '-L', SOCK,\n  'new-session', '-d']);",
    "execSync('tmux new-session -d');",
    'execSync(`tmux -L ${SOCK} new-session -d`);',
    "execFileSync('sh', ['-c', 'cd /tmp && tmux new-session -d']);",
    "tmux('new', '-d');",
    "execFileSync('tmux', ['-L', SOCK, 'new', '-s', 'x']);",
    "execSync('tmux -L x new -d');",
    "tmux('start-server');",
  ];
  for (const way of ways) {
    assert.match(String(problem(`${head}${way}\n${call}${later}`)), /before the reapTmuxWhenGone call/, way);
    assert.match(String(problem(`${head}${way}\n`)), /no reapTmuxWhenGone call/, way);
    assert.equal(problem(`${head}${call}${way}\n`), null, way);
  }
  // the private server is named only inside the command string
  assert.match(String(problem("execSync('tmux -L abc new-session -d');\n")), /no reapTmuxWhenGone call/);
  assert.match(String(problem("execFileSync('tmux', [\"-S\", path, 'new-session']);\n")), /no reapTmuxWhenGone call/);
  // marked data is not a start; names that only contain the words are not either
  assert.equal(problem(`${head}  'tmux new-session -d',   // not a tmux start\n${call}${later}`), null);
  assert.equal(problem(`${head}import x from '../public/new-session-error.js';\nread('new-session.js'); const a = ['new', 'old'];\n${call}${later}`), null);
});
