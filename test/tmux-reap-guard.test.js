// Every test file that starts a private tmux server (`tmux -L <name>`, or the real tmux under its own TMUX_TMPDIR) also calls reapTmuxWhenGone (test/helpers/reap-tmux.js): a run cut off by a
// time out or a restart never reaches after(), and its tmux server stayed (bug-bf40f5b6, 2026-11-30: 20 files had no reaper). The call comes before the start: a run cut off in between left it too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const DIR = dirname(SELF);

// A start is 'new-session' as the first argument of a call or of an argv list; tmux named inside a shell-command string is not one.
const START = /[([]\s*['"]new-session['"]/;
const CALL = /reapTmuxWhenGone\(/;

// -> what is wrong with a test file's source, or null. Order is read by position in the file, so a start wrapped in a function
// has to be defined below the call too.
function problem(source) {
  const s = source.replace(/^\s*\/\/.*$/gm, '');   // a comment naming either is not code
  const named = /(?:'-L',|-L \$\{|-L "\$)/.test(s);
  const ownDir = /TMUX_TMPDIR/.test(s) && /\/usr\/bin\/tmux|command -v tmux|which tmux/.test(s);   // a stub tmux names neither
  if (!/new-session/.test(s) || !(named || ownDir)) return null;
  const at = (re, text) => text.search(re);
  if (at(CALL, s) < 0) return 'no reapTmuxWhenGone call';
  if (at(START, s) < 0) return "no start the guard can read (pass 'new-session' as the first argument)";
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
  assert.match(problem(`${head}${call}run('tmux new-session -d');\n`), /no start the guard can read/);
});
