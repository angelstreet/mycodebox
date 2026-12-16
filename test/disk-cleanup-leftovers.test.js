// Old temp files, trash and task logs (scripts/tmp-cleanup.js through disk-cleanup). Throwaway dirs; fake /proc.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { usedNames, namedInFiles, transcriptFiles, planTmp, stillUnused, planTrash, planTaskLogs, repoKeeps } from '../scripts/tmp-cleanup.js';
import { runCleanup, report, loadPolicy } from '../scripts/disk-cleanup.js';
import { tmp } from './helpers-tmp.js';

const LATER = Date.now() + 96 * 36e5;   // ctime cannot be back-dated: the clock is moved instead
const put = (root, rel, text = 'x') => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, stdio: 'pipe' });
const names = (items) => items.map((i) => path.basename(i.path)).sort();
const base = (dir, extra = {}) => ({ dir, state: tmp('ghosty-left-state-'), home: tmp('ghosty-left-home-'), now: LATER, used: new Set(), named: new Set(), keep: ['claude-'], ...extra });

test('tmp: only our old, unused, unnamed entries; protected prefixes and dot entries stay', () => {
  const root = tmp('ghosty-left-tmproot-');
  for (const f of ['old/a', 'busy/a', 'named/a', 'claude-1/a', '.hidden/a']) put(root, f);
  put(root, 'file.log');
  const r = planTmp(base(root, { used: new Set(['busy']), named: new Set(['named']) }));
  assert.deepEqual(names(r.items), ['file.log', 'old']);
  assert.deepEqual(r.skipped.map((s) => s.why).sort(), ['named in a recent or parked conversation', 'used by a process']);
  assert.deepEqual(planTmp(base(root, { now: Date.now() })).items, [], 'nothing young goes');
});

test('tmp: the house limit is 24 h, so yesterday goes and today stays', () => {
  assert.equal(loadPolicy().tmp.minAgeH, 24, 'the policy carries the shorter limit');
  const root = tmp('ghosty-left-tmproot-');
  put(root, 'a/x');
  const at = (h) => Date.now() + h * 36e5;   // ctime cannot be back-dated: the clock is moved instead
  const planned = (h, extra = {}) => planTmp(base(root, { now: at(h), ...extra })).items.map((i) => path.basename(i.path));
  assert.deepEqual(planned(30), ['a'], 'an entry idle for 30 h goes with the 24 h limit');
  assert.deepEqual(planned(10), [], 'an entry idle for 10 h stays');
  assert.deepEqual(planned(30, { minAgeH: 48 }), [], 'the old 48 h limit would have kept it');
});

test('tmp: git work that would be lost keeps the entry', () => {
  const root = tmp('ghosty-left-tmproot-');
  const origin = path.join(tmp('ghosty-left-origin-'), 'o.git'); git(path.dirname(origin), 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = (n) => { git(root, 'clone', '-q', origin, n); return path.join(root, n); };
  const seed = clone('pushed'); put(seed, 'a'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'a'); git(seed, 'push', '-q', 'origin', 'HEAD:main'); git(seed, 'fetch', '-q');
  const dirty = clone('dirty'); put(dirty, 'new');
  const ahead = clone('ahead'); put(ahead, 'b'); git(ahead, 'add', '.'); git(ahead, 'commit', '-qm', 'b');
  const stash = clone('stash'); put(stash, 'a', 'changed'); git(stash, 'stash', '-q');
  const hooked = clone('hooked'); git(hooked, 'config', 'core.fsmonitor', 'touch /nonexistent/never');
  const bare = path.join(root, 'bare', 'r.git'); fs.mkdirSync(path.dirname(bare)); git(root, 'clone', '-q', '--bare', ahead, bare);
  const r = planTmp(base(root));
  assert.deepEqual(names(r.items), ['pushed']);
  const why = Object.fromEntries(r.skipped.map((s) => [path.basename(s.path), s.why]));
  assert.match(why.dirty, /unsaved/); assert.match(why.ahead, /unpushed/); assert.match(why.stash, /stash/); assert.match(why.hooked, /runs commands/); assert.match(why.bare, /unpushed/);
  assert.equal(repoKeeps({ at: path.join(root, 'nothing'), gitDir: null }), 'unreadable git repository');
});

test('tmp: a change or a new user after the plan keeps the entry', () => {
  const root = tmp('ghosty-left-tmproot-'); put(root, 'e/a');
  const [item] = planTmp(base(root)).items;
  assert.equal(stillUnused(item, new Set()), null);
  assert.equal(stillUnused(item, new Set(['e'])), 'used by a process');
  assert.equal(stillUnused({ ...item, newest: item.newest - 5000 }, new Set()), 'changed since the plan');
});

test('tmp: process use is read from cwd, open files, arguments, environment, sockets and mounts', () => {
  const proc = tmp('ghosty-left-proc-');
  fs.mkdirSync(path.join(proc, '7', 'fd'), { recursive: true });
  fs.symlinkSync('/x/tmp/incwd/sub', path.join(proc, '7', 'cwd'));
  fs.symlinkSync('/x/tmp/open/f', path.join(proc, '7', 'fd', '3'));
  put(proc, '7/cmdline', 'node\0/x/tmp/arg.js\0');
  put(proc, '7/environ', 'D=/x/tmp/env\0');
  put(proc, 'net/unix', '0: 1 /x/tmp/sock/s\n');
  put(proc, 'self/mountinfo', '1 2 0:1 / /x/tmp/mnt rw\n');
  assert.deepEqual([...usedNames('/x/tmp', { procDir: proc })].sort(), ['arg.js', 'env', 'incwd', 'mnt', 'open', 'sock']);
});

test('tmp: names come from recent and parked conversations, also across a read boundary', () => {
  const home = tmp('ghosty-left-home-'), state = tmp('ghosty-left-state-');
  const parkedId = '11111111-2222-3333-4444-555555555555';
  const recent = put(home, '.claude/projects/p/a.jsonl', `{"c":"see /x/tmp/recent/f."}\n${'.'.repeat(1000)}/x/tmp/edge-name-here/z`);
  const parked = put(home, `.claude-2/projects/p/${parkedId}.jsonl`, '{"c":"/x/tmp/parked"}');
  const stale = put(home, '.codex/sessions/old.jsonl', '/x/tmp/stale');
  fs.utimesSync(parked, 0, 0); fs.utimesSync(stale, 0, 0);
  put(state, 'parked.json', JSON.stringify([{ id: parkedId }]));
  const files = transcriptFiles({ home, state });
  assert.deepEqual(files.sort(), [parked, recent].sort());
  assert.deepEqual([...namedInFiles('/x/tmp', files, { chunk: 1048 })].sort(), ['edge-name-here', 'parked', 'recent']);
});

test('trash and task logs: only old ones', () => {
  const t = tmp('ghosty-left-trash-');
  const entry = (n, date) => { put(t, `files/${n}/a`); put(t, `info/${n}.trashinfo`, `[Trash Info]\nPath=/x/${n}\nDeletionDate=${date}\n`); };
  entry('old', '2026-01-01T00:00:00'); entry('new', new Date().toISOString().slice(0, 19)); entry('nodate', 'soon');
  assert.deepEqual(names(planTrash({ dir: t }).items), ['old']);
  const logs = tmp('ghosty-left-logs-');
  for (const n of ['bg_old', 'bg_recent', 'bg_held', 'other']) put(logs, `${n}/out.log`);
  const past = new Date(Date.now() - 40 * 864e5);
  for (const n of ['bg_old', 'bg_held', 'other']) { fs.utimesSync(path.join(logs, n, 'out.log'), past, past); fs.utimesSync(path.join(logs, n), past, past); }
  fs.utimesSync(path.join(logs, 'bg_recent'), past, past);
  const [item] = planTaskLogs({ dir: logs, used: new Set(['bg_held']) }).items;
  assert.deepEqual(item.paths.map((p) => path.basename(p)), ['bg_old']);
});

test('disk cleanup: tmp, trash and task logs are listed in a dry run and removed only when live', async () => {
  const root = tmp('ghosty-left-tmproot-'), trash = tmp('ghosty-left-trash-'), logs = tmp('ghosty-left-logs-'), state = tmp('ghosty-left-state-');
  put(root, 'old/a'); put(trash, 'files/g/a'); put(trash, 'info/g.trashinfo', '[Trash Info]\nDeletionDate=2026-01-01T00:00:00\n');
  const log = put(logs, 'bg_1/out.log'); fs.utimesSync(log, 0, 0); fs.utimesSync(path.dirname(log), 0, 0);
  const policy = { repos: [], tmp: { dir: root, minAgeH: 48, keep: [] }, trash: { dir: trash, maxAgeDays: 14 }, taskLogs: [{ dir: logs, maxAgeDays: 30 }] };
  const o = { policy, state, home: tmp('ghosty-left-home-'), now: LATER, noFetch: true, cwds: new Set(), refs: { sessions: new Set(), sessionsOk: true, branches: new Set(), worktrees: new Set(), leaseText: '' } };
  const dry = await runCleanup({ live: false, ...o });
  assert.deepEqual(dry.plan.items.map((i) => i.step).sort(), ['tasklogs', 'tmp', 'trash']);
  assert.match(report(dry.plan, dry), /tmp: 1 item[\s\S]*trash: 1 item[\s\S]*tasklogs: 1 item/);
  assert.ok(fs.existsSync(path.join(root, 'old')) && fs.existsSync(path.join(trash, 'files', 'g')) && fs.existsSync(log));
  const res = await runCleanup({ live: true, ...o });
  assert.deepEqual(res.refused, []);
  assert.deepEqual([fs.readdirSync(root), fs.readdirSync(path.join(trash, 'files')), fs.readdirSync(path.join(trash, 'info')), fs.readdirSync(logs)], [[], [], [], []]);
});
