// bug-c4485fab: every opener write used `tmux set-option -t "=NAME" @ghosty_parent ...`. tmux 3.3a refuses that target
// ("no such session: =NAME"); the error was swallowed, so no session ever carried its opener, the tick adopted each new
// cbsession / dashboard session as 'host' and told the manager it was "opened outside the harness". "=NAME:" works.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

const FILES = ['scripts/cbsession', 'scripts/manager-fresh.sh', 'server.js'];

test('every @ghosty_parent write targets "=NAME:" (exact session), never bare "=NAME"', () => {
  let writes = 0;
  for (const f of FILES) {
    for (const line of readFileSync(resolve(f), 'utf8').split('\n')) {
      if (!/set-option/.test(line) || !/@ghosty_parent/.test(line)) continue;
      writes++;
      const target = line.match(/-t['",\s]+[`"]?(=[^`"\s]+)[`"]/)?.[1];
      assert.ok(target, `${f}: no -t target found in: ${line.trim()}`);
      assert.match(target, /:$/, `${f}: target ${target} must end with ':' (bug-c4485fab)`);
    }
  }
  assert.ok(writes >= 5, `expected the opener writes of cbsession, manager-fresh.sh and server.js, found ${writes}`);
});

test('tmux accepts "=NAME:" for a session option and refuses nothing (private tmux server)', { skip: spawnSync('tmux', ['-V']).status !== 0 && 'no tmux' }, () => {
  const sock = `ghosty-parent-test-${process.pid}`;
  const t = (...a) => spawnSync('tmux', ['-L', sock, ...a], { encoding: 'utf8' });
  reapTmuxWhenGone(sock);
  try {
    assert.equal(t('new-session', '-d', '-s', 'probe', 'sleep 30').status, 0);
    assert.equal(t('set-option', '-t', '=probe:', '@ghosty_parent', 'manager').status, 0);
    assert.equal(t('list-sessions', '-F', '#{session_name}|#{@ghosty_parent}').stdout.trim(), 'probe|manager');
  } finally { t('kill-server'); }
});

// suggestion 1 (2026-12-03): the writes ended in `2>/dev/null || true` / an empty catch, which is how bug-c4485fab stayed unseen.
test('no @ghosty_parent write hides its failure', () => {
  for (const f of FILES) {
    const lines = readFileSync(resolve(f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/set-option/.test(line) || !/@ghosty_parent/.test(line)) return;
      const near = lines.slice(i, i + 2).join('\n');
      assert.doesNotMatch(near, /2>\/dev\/null \|\| true|catch \{/, `${f}:${i + 1}: an opener write must log its failure`);
      assert.match(near, /console\.error|>&2/, `${f}:${i + 1}: an opener write must log its failure`);
    });
  }
});

// suggestion 14 (2026-12-03): the resume paths shared a copied opener block; one copy kept a silent catch and turned the test run
// red. The opener of a resumed session is worked out in one helper only.
test('server.js works out a resumed session\'s opener in one place (restoreOpener)', () => {
  const src = readFileSync(resolve(import.meta.dirname, '..', 'server.js'), 'utf8');
  assert.equal(src.match(/started_by === 'dashboard' \? 'owner'/g)?.length, 1, 'one copy of the opener rule');
  assert.ok((src.match(/await restoreOpener\(/g) || []).length >= 2, 'both resume paths call the helper');
});
