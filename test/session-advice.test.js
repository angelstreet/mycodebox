import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isSmallRead, advise, adviceFor, RUN, QUIET_CALLS, RUN_GAP_MS, BATCH_NOTE, LANE_STATE_NOTE } from '../scripts/session-advice.js';

test('isSmallRead: one or two read steps per call, a leading cd set aside; a batch, an edit or a test run is not one', () => {
  for (const c of ['grep -n foo a.js', 'cd /w/repo; sed -n 1,50p src/a.ts', 'cd /w && grep -rn x src | head -5', 'ls src; wc -l src/a.js', 'git log --oneline -5', 'cat a.md | cut -c1-200'])
    assert.equal(isSmallRead(c), true, c);
  for (const c of ['grep a x; grep b x; sed -n 1,9p y', 'npm test -- test/a.test.js', 'python3 - <<EOF\nprint(1)\nEOF', 'git commit -m x', 'sed -i s/a/b/ x', 'grep a x && git push', ''])
    assert.equal(isSmallRead(c), false, c);
});

test('advise: the fourth small read in a row gets the batch note once, then a quiet stretch', () => {
  let s = {}, t = 1000, notes = [];
  for (let i = 0; i < RUN; i++) { const r = advise('grep -n a x', s, t += 5000); s = r.state; notes.push(r.note); }
  assert.deepEqual(notes, [null, null, null, BATCH_NOTE]);
  for (let i = 0; i < QUIET_CALLS; i++) { const r = advise('grep -n a x', s, t += 5000); s = r.state; assert.equal(r.note, null, `quiet call ${i}`); }
  assert.equal(advise('grep -n a x', s, t += 5000).note, BATCH_NOTE, 'the habit goes on: told again');
});

test('advise: a batched call, an edit or a pause between the reads starts the count again', () => {
  const run = (cmds, gap = 5000) => { let s = {}, t = 0, last = null; for (const c of cmds) { const r = advise(c, s, t += gap); s = r.state; last = r.note; } return last; };
  assert.equal(run(['ls', 'ls', 'ls', 'grep a x; grep b y; grep c z', 'ls']), null);
  assert.equal(run(['ls', 'ls', 'git commit -m x', 'ls', 'ls']), null);
  assert.equal(run(['ls', 'ls', 'ls', 'ls'], RUN_GAP_MS + 1), null);
});

test('advise: a read of the lane state files points at integrate status; a test log is fine', () => {
  assert.equal(advise('grep int-1a ~/.local/state/ghosty/integration/requests.jsonl | tail -2').note, LANE_STATE_NOTE);
  assert.equal(advise('grep -n FAIL ~/.local/state/ghosty/integration/test-logs/int-1a.log').note, null);
  assert.equal(advise('integrate status int-1a').note, null);
});

test('adviceFor keeps the count per session in its own file; the hook prints the note as additionalContext and lets the call run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'advice-'));
  const got = [];
  for (let i = 0; i < RUN; i++) got.push(adviceFor('ls', 'sess-a', { dir, now: 1000 + i }));
  assert.equal(got[RUN - 1], BATCH_NOTE);
  assert.equal(adviceFor('ls', 'sess-b', { dir, now: 2000 }), null, 'another session starts at zero');
  const hook = (cmd) => spawnSync(process.execPath, [new URL('../scripts/session-guard-hook.js', import.meta.url).pathname], { input: JSON.stringify({ tool_name: 'Bash', session_id: 'sess-c', tool_input: { command: cmd }, cwd: '/tmp' }), encoding: 'utf8', env: { ...process.env, GHOSTY_GUARD_OVERRIDE: '', TMUX: '', TMPDIR: dir } }).stdout.trim();
  for (let i = 0; i < RUN - 1; i++) assert.equal(hook('ls'), '');
  const out = JSON.parse(hook('ls')).hookSpecificOutput;
  assert.deepEqual(out, { hookEventName: 'PreToolUse', additionalContext: BATCH_NOTE });
});
