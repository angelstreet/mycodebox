// The daily timer prunes the old Claude Code binaries and the finished agent session transcripts (owner 2026-12-11:
// "let the daily timer prune the old Claude Code binaries and the MiniMax history").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { planClaudeVersions, versionsInUse, versionOrder } from '../scripts/claude-versions.js';
import { planSessionLogs } from '../scripts/tmp-cleanup.js';
import { runCleanup } from '../scripts/disk-cleanup.js';
import { tmp } from './helpers-tmp.js';

const DAY = 864e5;
const none = { sessions: new Set(), sessionsOk: true, branches: new Set(), worktrees: new Set(), leaseText: '' };
const OLD = Date.now() - 30 * DAY;

// A versions folder with five binaries and a `claude` link that points at one of them.
function versionsFixture() {
  const root = tmp('clv-');
  const dir = path.join(root, 'versions'), bin = path.join(root, 'bin');
  fs.mkdirSync(dir); fs.mkdirSync(bin);
  for (const v of ['2.1.339', '2.1.345', '2.1.346', '2.1.300', '2.1.9']) fs.writeFileSync(path.join(dir, v), 'x'.repeat(100));
  fs.symlinkSync(path.join(dir, '2.1.346'), path.join(bin, 'claude'));
  return { root, dir, linkPath: path.join(bin, 'claude') };
}

test('the plan keeps the current version, the newest ones, a running one and a fresh one', () => {
  const f = versionsFixture();
  for (const v of ['2.1.339', '2.1.300']) fs.utimesSync(path.join(f.dir, v), OLD / 1000, OLD / 1000);   // old enough to go
  fs.utimesSync(path.join(f.dir, '2.1.9'), Date.now() / 1000, Date.now() / 1000);   // installed today: a rollback target
  const r = planClaudeVersions({ dir: f.dir, keep: 2, minAgeDays: 7, now: Date.now(), current: '2.1.346', inUse: new Set(['2.1.300']), linkPath: f.linkPath });
  assert.deepEqual(r.items.map((i) => i.name), ['2.1.339'], 'only the old, unused version may go');
  const whys = Object.fromEntries(r.skipped.map((s) => [path.basename(s.path), s.why]));
  assert.match(whys['2.1.346'], /claude link/);
  assert.match(whys['2.1.345'], /newest/);
  assert.match(whys['2.1.300'], /running process/);
  assert.match(whys['2.1.9'], /less than 7 d ago/);
});

test('a running process keeps its version: the plan reads /proc/<pid>/exe', () => {
  const f = versionsFixture();
  const proc = path.join(f.root, 'proc');
  fs.mkdirSync(path.join(proc, '4242'), { recursive: true });
  fs.symlinkSync(path.join(f.dir, '2.1.339'), path.join(proc, '4242', 'exe'));
  const used = versionsInUse(f.dir, { procDir: proc });
  assert.deepEqual([...used], ['2.1.339']);
  const r = planClaudeVersions({ dir: f.dir, keep: 1, minAgeDays: 0, now: Date.now(), current: '2.1.346', procDir: proc, linkPath: f.linkPath });
  assert.ok(!r.items.some((i) => i.name === '2.1.339'), 'a version a session runs stays');
});

test('the version numbers are compared as numbers, not as text', () => {
  assert.ok(versionOrder('2.1.346', '2.1.9') > 0, '2.1.346 is newer than 2.1.9');
  assert.ok(versionOrder('2.1.10', '2.1.9') > 0);
});

test('old session transcript days go, the ones that still change stay', () => {
  const root = tmp('ssn-');
  const dir = path.join(root, 'sessions');
  const day = (d, age) => {
    const p = path.join(dir, d.slice(0, 4), d.slice(5, 7), d.slice(8, 10), '18-00-00-session_abc');
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, 'messages.jsonl'), 'x'.repeat(500));
    const at = (Date.now() - age) / 1000;
    for (const q of [p, path.join(p, 'messages.jsonl'), path.dirname(p)]) fs.utimesSync(q, at, at);
    return p;
  };
  const old = day('2026-09-01', 40 * DAY), fresh = day('2026-12-10', 1 * DAY);
  const r = planSessionLogs({ dir, maxAgeDays: 14, now: Date.now() });
  assert.deepEqual(r.items.map((i) => i.path), [path.dirname(old)], 'the whole day folder goes');
  assert.ok(!r.items.some((i) => i.path === path.dirname(fresh)), 'a day that changed today stays');
});

test('the daily plan carries both steps and a live run removes them', async () => {
  const root = tmp('clv-run-');
  const dir = path.join(root, 'versions'), sessions = path.join(root, 'sessions'), state = path.join(root, 'state');
  fs.mkdirSync(dir); fs.mkdirSync(state); fs.mkdirSync(path.join(sessions, '2026', '09', '01', 'sess'), { recursive: true });
  fs.writeFileSync(path.join(dir, '2.1.346'), 'x'.repeat(100));
  fs.writeFileSync(path.join(dir, '2.1.300'), 'x'.repeat(100));
  fs.writeFileSync(path.join(sessions, '2026', '09', '01', 'sess', 'messages.jsonl'), 'x'.repeat(100));
  const at = OLD / 1000;
  for (const p of [path.join(dir, '2.1.300'), path.join(sessions, '2026', '09', '01', 'sess', 'messages.jsonl'),
    path.join(sessions, '2026', '09', '01', 'sess'), path.join(sessions, '2026', '09', '01')]) fs.utimesSync(p, at, at);
  const policy = {
    repos: [], never: [], parkedFiles: [], worktrees: { minAgeH: 24 },
    claudeVersions: { dir, keep: 1, minAgeDays: 7 },
    sessionLogs: [{ dir: sessions, maxAgeDays: 14 }],
  };
  const opts = { policy, state, refs: none, cwds: new Set(), noFetch: true };
  const dry = await runCleanup({ live: false, ...opts });
  assert.ok(dry.plan.items.some((i) => i.step === 'claude-versions'), 'the plan names the old binary');
  assert.ok(dry.plan.items.some((i) => i.step === 'sessionlogs'), 'the plan names the old transcript day');
  assert.equal(dry.freed, 0, 'a dry run deletes nothing');
  const live = await runCleanup({ live: true, ...opts });
  assert.ok(!fs.existsSync(path.join(dir, '2.1.300')), 'the old binary is gone');
  assert.ok(fs.existsSync(path.join(dir, '2.1.346')), 'the kept version stays');
  assert.ok(!fs.existsSync(path.join(sessions, '2026', '09', '01')), 'the old transcript day is gone');
  assert.ok(live.freed > 0, 'the run reports what it freed');
});
