import test from 'node:test';
import assert from 'node:assert/strict';
import { commandKey, parseStat, cgroupLeaf, summarize } from '../scripts/codebox-spawns.js';

test('commandKey folds one loop into one row', () => {
  assert.equal(commandKey('git -C /home/u/repo show a1b2c3d4e5f6a7b8:setup/db/001_x.sql', '/home/u'), 'git -C ~/repo show <id>:setup/db/N_x.sql');
  assert.equal(commandKey('tmux capture-pane -t =s1: -p -e -S -300', '/home/u'), 'tmux capture-pane -t =s1: -p -e');
  assert.equal(commandKey('', '/home/u'), '');
});
test('commandKey names a node --test child; its zero coverage thresholds are not coverage', () => {
  const child = '/h/node/bin/node --test-coverage-functions=0 --test-concurrency=3 --test-coverage-lines=0 --test-isolation=process test/a.test.js';
  assert.equal(commandKey(child, '/h'), '~/node/bin/node [node --test file]');
  assert.equal(commandKey(`${child} --experimental-test-coverage`, '/h'), '~/node/bin/node [node --test file] (coverage on)');
  assert.equal(commandKey('node --test test/a.test.js', '/h'), 'node --test test/a.test.js');
});
test('parseStat reads a name with spaces and parentheses', () => {
  assert.deepEqual(parseStat('42 (tmux: client (x)) S 7 42 42 0'), { comm: 'tmux: client (x)', ppid: 7 });
  assert.equal(parseStat('garbage'), null);
});
test('cgroupLeaf is the last path part', () => {
  assert.equal(cgroupLeaf('0::/codebox.slice/codebox-tests.slice/cb-lane.scope\n'), 'cb-lane.scope');
  assert.equal(cgroupLeaf('0::/'), '/');
});
test('summarize counts by group and by command, an exited one by its name', () => {
  const r = (group, cmd, comm = 'x') => ({ group, cmd, comm, parent: 'node /srv/server.js' });
  const s = summarize([r('svc', 'git show 1234:a'), r('svc', 'git show 5678:a'), r('svc', '', 'git'), r('lane', 'bash check.sh')], { home: '/h' });
  assert.equal(s.total, 4);
  assert.deepEqual(s.groups, [['svc', 3], ['lane', 1]]);
  assert.deepEqual(s.commands[0], { n: 2, group: 'svc', parent: 'node /srv/server.js', cmd: 'git show N:a' });
  assert.ok(s.commands.some((c) => c.cmd === '[git]'));
  assert.deepEqual(summarize([r('svc', 'a'), r('lane', 'b')], { group: 'lane', home: '/h' }).commands.map((c) => c.cmd), ['b']);
});
