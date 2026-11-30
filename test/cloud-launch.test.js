import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCloudStart, startCloud, cloudLabel } from '../cloud-launch.js';

const home = '/home/u', exists = () => true;
const ok = (b) => checkCloudStart(b, { home, exists });

test('checkCloudStart: a project under home, a task, default model sonnet', () => {
  assert.deepEqual(ok({ cwd: '/home/u/repo', prompt: ' fix x ', label: 'my task!' }), { ok: true, cwd: '/home/u/repo', prompt: 'fix x', model: 'sonnet', label: 'my-task' });
});
test('checkCloudStart refuses: outside home, traversal, no git, no task, -task, attached file, bad model', () => {
  assert.equal(ok({ cwd: '/etc', prompt: 'x' }).ok, false);
  assert.equal(ok({ cwd: '/home/u/../root', prompt: 'x' }).ok, false);
  assert.equal(checkCloudStart({ cwd: '/home/u/r', prompt: 'x' }, { home, exists: () => false }).ok, false);
  assert.match(ok({ cwd: '/home/u/r', prompt: '  ' }).error, /first message/);
  assert.equal(ok({ cwd: '/home/u/r', prompt: '--help' }).ok, false);
  assert.match(ok({ cwd: '/home/u/r', prompt: 'see @/home/u/.ghosty/uploads/a.png' }).error, /attached files/);
  assert.equal(ok({ cwd: '/home/u/r', prompt: 'x', model: 'a b' }).ok, false);
});
test('cloudLabel keeps the cloud-start charset', () => { assert.equal(cloudLabel('a/b c..d'), 'a-b-c..d'); assert.equal(cloudLabel('x'.repeat(80)).length, 50); });

test('startCloud passes the task as a file, tags by=dialog, reads the link and branch', async () => {
  let seen;
  const run = async (f, args, o) => { seen = { f, args, task: (await import('node:fs')).readFileSync(args[args.indexOf('-f') + 1], 'utf8'), by: o.env.MYCODEBOX_SESSION };
    return { stdout: 'https://claude.ai/code/session_abc123\n', stderr: 'cloud-start: the session pushes claude/t1; then: integrate ...\n' }; };
  const r = await startCloud({ cwd: '/home/u/r', prompt: 'do it', model: 'sonnet', label: 't1' }, { script: '/s/cloud-start', run });
  assert.deepEqual(r, { ok: true, url: 'https://claude.ai/code/session_abc123', branch: 'claude/t1' });
  assert.deepEqual(seen.args.slice(0, 4), ['-C', '/home/u/r', '-m', 'sonnet']);
  assert.equal(seen.task, 'do it'); assert.equal(seen.by, 'dialog'); assert.ok(seen.args.includes('-l'));
});
test('startCloud reports cloud-start\'s own last error line', async () => {
  const run = async () => { throw Object.assign(new Error('x'), { stderr: 'cloud-start: main is not pushed as is (origin abc): git push -u origin main first\n' }); };
  const r = await startCloud({ cwd: '/home/u/r', prompt: 'p', model: 'sonnet', label: '' }, { script: 's', run });
  assert.equal(r.ok, false); assert.match(r.error, /^main is not pushed/);
});
