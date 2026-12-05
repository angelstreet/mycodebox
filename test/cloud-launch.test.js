import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCloudStart, startCloud, cloudLabel, checkCodexCloudStart, startCodexCloud } from '../cloud-launch.js';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { cleanTmp, TMP_MAX_AGE_MS } from '../scripts/health-watch.js';
import { TMP_MARK } from '../scripts/tmp-mark.js';
import { tmp } from './helpers-tmp.js';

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
  assert.match(ok({ cwd: '/home/u/r', prompt: 'see @/home/u/.ghosty/uploads/a.png' }).error, /only a file attached here/);
  assert.match(ok({ cwd: '/home/u/r', prompt: 'see @/home/u/r/a.txt' }).error, /attached files stay/);
  assert.equal(ok({ cwd: '/home/u/r', prompt: 'x', model: 'a b' }).ok, false);
});
test('cloudLabel keeps the cloud-start charset', () => { assert.equal(cloudLabel('a/b c..d'), 'a-b-c..d'); assert.equal(cloudLabel('x'.repeat(80)).length, 50); });

test('startCloud passes the task as a file, tags by=dialog, reads the link and branch', async () => {
  let seen;
  const run = async (f, args, o) => { seen = { f, args, task: (await import('node:fs')).readFileSync(args[args.indexOf('-f') + 1], 'utf8'), by: o.env.MYCODEBOX_SESSION };
    return { stdout: 'https://claude.ai/code/session_abc123\n', stderr: 'cloud-start: the session pushes claude/t1; then: integrate ...\n' }; };
  const r = await startCloud({ cwd: '/home/u/r', prompt: 'do it', model: 'sonnet', label: 't1' }, { script: '/s/cloud-start', run });
  assert.deepEqual(r, { ok: true, url: 'https://claude.ai/code/session_abc123', branch: 'claude/t1', login: 'default' });
  assert.deepEqual(seen.args.slice(0, 4), ['-C', '/home/u/r', '-m', 'sonnet']);
  assert.equal(seen.task, 'do it'); assert.equal(seen.by, 'dialog'); assert.ok(seen.args.includes('-l'));
});
test('startCloud: its temp folder carries the cleanup mark, so the health watch removes one a crash left, and no look-alike', async () => {
  let dir;
  await startCloud({ cwd: '/home/u/r', prompt: 'p', model: 'sonnet', label: '' }, { script: 's', run: async (f, args) => { dir = dirname(args[args.indexOf('-f') + 1]); return { stdout: '', stderr: '' }; } });
  assert.ok(basename(dir).startsWith(`${TMP_MARK}cloud-launch-`), dir);
  assert.ok(!existsSync(dir), 'removed after the start');
  const root = tmp('cloud-left-'), left = join(root, basename(dir)), unmarked = join(root, 'cloud-launch-abc');
  mkdirSync(left); mkdirSync(unmarked);
  assert.equal(cleanTmp({ root, now: Date.now() + TMP_MAX_AGE_MS + 1000 }).removed, 1);
  assert.deepEqual(readdirSync(root), ['cloud-launch-abc']);
});
test('startCloud reports cloud-start\'s own last error line', async () => {
  const run = async () => { throw Object.assign(new Error('x'), { stderr: 'cloud-start: main is not pushed as is (origin abc): git push -u origin main first\n' }); };
  const r = await startCloud({ cwd: '/home/u/r', prompt: 'p', model: 'sonnet', label: '' }, { script: 's', run });
  assert.equal(r.ok, false); assert.match(r.error, /^main is not pushed/);
});
test('startCloud runs on the first login given, names it, and goes on to the next when the start fails', async () => {
  const seen = [];
  const run = async (f, a, o) => { seen.push([o.env.CLAUDE_CONFIG_DIR ?? null, o.env.GHOSTY_CLAUDE_ACCOUNT, o.env.MYCODEBOX_SESSION]);
    if (seen.length === 1) throw Object.assign(new Error('x'), { stderr: 'cloud-start: claude said: nothing\n' });
    return { stdout: 'https://claude.ai/code/session_zz9\n', stderr: 'cloud-start: the session pushes claude/t2; then ...\n' }; };
  const fails = [];
  const accts = [{ id: 'team2', configDir: '/h/.claude-accounts/team2' }, { id: 'default', configDir: null }];
  const r = await startCloud({ cwd: '/home/u/r', prompt: 'p', model: 'sonnet', label: 't2' }, { script: 's', run, accounts: accts, onFail: (a, why) => fails.push([a.id, why]) });
  assert.deepEqual(r, { ok: true, url: 'https://claude.ai/code/session_zz9', branch: 'claude/t2', login: 'default' });
  assert.deepEqual(seen, [['/h/.claude-accounts/team2', 'team2', 'dialog'], [null, 'default', 'dialog']]);
  assert.equal(fails.length, 1);
  const bad = await startCloud({ cwd: '/home/u/r', prompt: 'p', model: 'sonnet', label: '' }, { script: 's', run: async () => { throw new Error('boom'); }, accounts: [accts[0]] });
  assert.match(bad.error, /boom \(login team2\)/);
});

test('checkCodexCloudStart: same project and task rules, optional environment', () => {
  const okc = (b) => checkCodexCloudStart(b, { home, exists });
  assert.deepEqual(okc({ cwd: '/home/u/repo', prompt: ' fix x ', label: 'my task!' }), { ok: true, cwd: '/home/u/repo', prompt: 'fix x', env: null, label: 'my-task' });
  assert.equal(okc({ cwd: '/home/u/repo', prompt: 'x', env: 'mycodebox' }).env, 'mycodebox');
  assert.equal(okc({ cwd: '/etc', prompt: 'x' }).ok, false);
  assert.equal(okc({ cwd: '/home/u/../root', prompt: 'x' }).ok, false);
  assert.equal(checkCodexCloudStart({ cwd: '/home/u/r', prompt: 'x' }, { home, exists: () => false }).ok, false);
  assert.match(okc({ cwd: '/home/u/r', prompt: '  ' }).error, /first message/);
  assert.equal(okc({ cwd: '/home/u/r', prompt: '--help' }).ok, false);
  assert.match(okc({ cwd: '/home/u/r', prompt: 'see @/home/u/r/a.txt' }).error, /attached files stay/);
  assert.match(okc({ cwd: '/home/u/r', prompt: 'x', env: 'a b' }).error, /environment/);
});
test('startCodexCloud passes the task as a file, tags by=dialog, reads the script JSON line', async () => {
  let seen;
  const run = async (f, args, o) => { seen = { f, args, task: readFileSync(args[args.indexOf('-f') + 1], 'utf8'), by: o.env.MYCODEBOX_SESSION };
    return { stdout: 'starting\n{"ok":true,"id":"task-1","env":"mycodebox","branch":"main"}\n', stderr: '' }; };
  const r = await startCodexCloud({ cwd: '/home/u/r', prompt: 'do it', env: 'mycodebox', label: 't1' }, { script: '/s/codex-cloud-start', run });
  assert.deepEqual(r, { ok: true, id: 'task-1', env: 'mycodebox', branch: 'main', kind: 'codex' });
  assert.deepEqual(seen.args.slice(0, 2), ['-C', '/home/u/r']);
  assert.ok(seen.args.includes('-e') && seen.args.includes('mycodebox'));
  assert.ok(seen.args.includes('-l') && seen.args.includes('t1'));
  assert.equal(seen.task, 'do it'); assert.equal(seen.by, 'dialog');
});
test('startCodexCloud reports the last stderr line and a JSON refusal', async () => {
  const c = { cwd: '/home/u/r', prompt: 'p', env: null, label: '' };
  const thrown = await startCodexCloud(c, { script: 's', run: async () => { throw Object.assign(new Error('x'), { stderr: 'codex-cloud-start: Usage limit exceeded\n' }); } });
  assert.equal(thrown.ok, false); assert.match(thrown.error, /^Usage limit exceeded/);
  const refused = await startCodexCloud(c, { script: 's', run: async () => ({ stdout: '{"ok":false,"error":"environment \'x\' not found"}\n', stderr: '' }) });
  assert.match(refused.error, /not found/);
  const notJson = await startCodexCloud(c, { script: 's', run: async () => ({ stdout: 'nonsense\n', stderr: '' }) });
  assert.match(notJson.error, /nonsense/);
});
