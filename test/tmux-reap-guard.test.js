// Every test file that starts a private tmux server (`tmux -L <name>`, or the real tmux under its own TMUX_TMPDIR) also calls reapTmuxWhenGone (test/helpers/reap-tmux.js): a run cut off by a
// time out or a restart never reaches after(), and its tmux server stayed (bug-bf40f5b6, 2026-11-30: 20 files had no reaper).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

test('a test file that starts a private tmux server calls reapTmuxWhenGone', () => {
  const missing = readdirSync(DIR).filter((f) => f.endsWith('.test.js')).filter((f) => {
    const s = readFileSync(join(DIR, f), 'utf8');
    const named = /(?:'-L',|-L \$\{|-L "\$)/.test(s);
    const ownDir = /TMUX_TMPDIR/.test(s) && /\/usr\/bin\/tmux|command -v tmux|which tmux/.test(s);   // a stub tmux names neither
    const privateServer = /new-session/.test(s) && (named || ownDir);
    return privateServer && !/reapTmuxWhenGone\(/.test(s);
  });
  assert.deepEqual(missing, [], 'call reapTmuxWhenGone(<socket>) from test/helpers/reap-tmux.js before the first new-session');
});
