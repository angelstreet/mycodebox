// scripts/bash-output-cap.js + scripts/bash-output-cap-hook.sh: a PostToolUse(Bash) hook caps a large output at about 8,000
// characters and saves the full output to a file (owner suggestion grok-bot-limit-leaks, 2026-12-15).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, utimesSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAP, KEEP_MS, capFromEnv, capStreams, cutAt, capBashResponse, fullText, lineCount, saveOutput,
} from '../scripts/bash-output-cap.js';
import { withOutputCap, withGuards, OUTPUT_CAP_MARK, outputCapCommand } from '../scripts/install-guard-hooks.js';
import { tmp } from './helpers-tmp.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SH = join(HERE, '..', 'scripts', 'bash-output-cap-hook.sh');
const T = 1_800_000_000_000;

const hookInput = (stdout, stderr = '', extra = {}) => ({
  hook_event_name: 'PostToolUse', tool_name: 'Bash', session_id: 's1', tool_use_id: 'call_abc123',
  tool_input: { command: 'seq 1 2000' },
  tool_response: { stdout, stderr, interrupted: false, isImage: false, noOutputExpected: false, ...extra },
});
const lines = (n, width = 30) => Array.from({ length: n }, (_, i) => `line ${String(i + 1).padStart(4, '0')} ${'x'.repeat(width)}`).join('\n') + '\n';

test('small output passes untouched; exactly CAP is left alone; empty, image and noOutputExpected results are skipped', () => {
  assert.equal(capBashResponse(hookInput('hello')), null);
  assert.equal(capBashResponse(hookInput('a'.repeat(CAP))), null);
  assert.equal(capBashResponse(hookInput('a'.repeat(CAP), '', { isImage: true })), null);
  assert.equal(capBashResponse(hookInput('a'.repeat(CAP), '', { noOutputExpected: true })), null);
  assert.equal(capBashResponse(hookInput('')), null);
  assert.equal(capBashResponse({}), null);
  assert.equal(capStreams('short', ''), null);
});

test('a large output keeps a whole-line head of at most CAP characters, saves the full text, and names the file in a notice', () => {
  const dir = tmp('bash-output-cap-');
  const full = lines(2000), total = full.length;
  assert.ok(total > CAP);
  const r = capBashResponse(hookInput(full, '', { interrupted: false }), { stateDir: dir, now: T, cap: CAP });
  assert.ok(r);
  const kept = r.output.stdout;
  const noticeAt = kept.indexOf('\n[output capped at ');
  assert.ok(noticeAt > 0, 'notice after the kept head');
  const head = kept.slice(0, noticeAt + 1);
  assert.ok(head.length <= CAP, `kept head ${head.length} <= ${CAP}`);
  assert.ok(head.length > CAP / 2, 'kept about the cap, not a tiny head');
  assert.ok(full.startsWith(head), 'head is the start of the output');
  assert.ok(head.endsWith('\n'), 'cut at a line boundary');
  assert.ok(!head.includes('line 1000'), 'tail is not in the head');
  const notice = kept.slice(noticeAt + 1);
  assert.match(notice, new RegExp(`output capped at ${CAP} characters`));
  assert.match(notice, new RegExp(`${total} characters, ${lineCount(full)} lines`));
  assert.ok(notice.includes(r.saved));
  assert.match(notice, /Read tool \(offset\/limit\)/);
  assert.equal(r.total, total);
  assert.equal(r.saved.startsWith(join(dir, 'bash-output')), true);
  assert.equal(existsSync(r.saved), true);
  assert.equal(readFileSync(r.saved, 'utf8'), full, 'saved file is the full output');
  assert.equal(r.output.interrupted, false);
  assert.equal(r.output.isImage, false);
  assert.equal(r.output.noOutputExpected, false);
  assert.equal(r.output.stderr, '');
  assert.equal(r.output.persistedOutputPath, undefined);
});

test('cutAt: whole lines when a newline is near the budget; one huge line is cut at the budget', () => {
  assert.equal(cutAt('aaaa\nbbbb\n', 6), 'aaaa\n');
  assert.equal(cutAt('a'.repeat(50), 10), 'a'.repeat(10));
  assert.equal(cutAt('short', 10), 'short');
  assert.equal(cutAt('x', 0), '');
  const s = 'ab\n' + 'x'.repeat(100);
  assert.equal(cutAt(s, 5), 'ab\nxx', 'newline at index 2 is under half the budget: raw slice at the cap');
});

test('stdout and stderr share the CAP; stderr keeps the rest; the notice joins the stream that carries the output', () => {
  const dir = tmp('bash-output-cap-');
  const out = 'o'.repeat(6000), err = 'e'.repeat(5000);
  const r = capBashResponse(hookInput(out, err), { stateDir: dir, now: T, cap: CAP });
  assert.ok(r);
  assert.equal(r.output.stdout.slice(0, 6000), out, 'stdout fits: kept whole');
  const noticeAt = r.output.stdout.indexOf('\n[output capped at ');
  assert.equal(noticeAt, 6000, 'notice follows stdout');
  const keptErr = r.output.stderr;
  assert.equal(keptErr.length, CAP - 6000);
  assert.equal(keptErr, 'e'.repeat(CAP - 6000));
  assert.equal(r.total, 11000);
  assert.equal(readFileSync(r.saved, 'utf8'), out + '\n' + err, 'both streams saved');
  // stdout empty: the notice goes to stderr
  const r2 = capBashResponse(hookInput('', 'e'.repeat(CAP + 500)), { stateDir: dir, now: T });
  assert.equal(r2.output.stdout, '');
  assert.match(r2.output.stderr, /\[output capped at \d+ characters/);
  assert.equal(readFileSync(r2.saved, 'utf8'), 'e'.repeat(CAP + 500));
});

test('when Claude Code already persisted the full output, the notice points at that file instead of writing another', () => {
  const dir = tmp('bash-output-cap-');
  const persisted = join(dir, 'persisted-full.txt');
  const r = capBashResponse(hookInput('x'.repeat(30000), '', { persistedOutputPath: persisted, persistedOutputSize: 208894 }), { stateDir: dir, now: T });
  assert.ok(r);
  assert.equal(r.saved, persisted);
  assert.equal(existsSync(join(dir, 'bash-output')), false, 'no second copy written');
  assert.match(r.output.stdout, /208894 characters/);
  assert.ok(r.output.stdout.includes(persisted));
  assert.ok(r.output.stdout.indexOf('[output capped at ') >= CAP);
  assert.equal('persistedOutputPath' in r.output, false, 'persisted fields are not in the rewritten response');
  assert.equal('persistedOutputSize' in r.output, false);
  assert.equal(r.output.interrupted, false, 'other response fields kept');
});

test('saveOutput keeps 7 days of saved outputs and removes older ones', () => {
  const dir = tmp('bash-output-cap-');
  const folder = join(dir, 'bash-output');
  mkdirSync(folder, { recursive: true });
  const old = join(folder, 'old.txt'), keep = join(folder, 'recent.txt'), other = join(folder, 'note.md');
  writeFileSync(old, 'old'); writeFileSync(keep, 'recent'); writeFileSync(other, 'leave');
  utimesSync(old, new Date(T - KEEP_MS - 1000), new Date(T - KEEP_MS - 1000));
  utimesSync(keep, new Date(T - 1000), new Date(T - 1000));
  utimesSync(other, new Date(T - KEEP_MS - 1000), new Date(T - KEEP_MS - 1000));
  const p = saveOutput('new text', { stateDir: dir, now: T, toolUseId: 'call_xyz' });
  assert.ok(p.startsWith(folder) && p.endsWith('call_xyz.txt'));
  assert.equal(existsSync(old), false, 'old .txt removed');
  assert.equal(existsSync(keep), true, 'recent kept');
  assert.equal(existsSync(other), true, 'only .txt files are pruned');
  assert.equal(readFileSync(p, 'utf8'), 'new text');
});

test('the sh hook: large output -> updatedToolOutput JSON and a saved file; small, invalid, off and image inputs print nothing', () => {
  const dir = tmp('bash-output-cap-');
  const env = { ...process.env, GHOSTY_STATE_DIR: dir, GHOSTY_OUTPUT_CAP: '' };
  const run = (input, extra = {}) => spawnSync('sh', [SH], { input, env: { ...env, ...extra }, encoding: 'utf8' });
  const big = lines(2000);
  const r = run(JSON.stringify(hookInput(big)));
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(o.hookEventName, 'PostToolUse');
  assert.ok(o.updatedToolOutput.stdout.length < CAP + 400);
  assert.match(o.updatedToolOutput.stdout, /\[output capped at 8000 characters;/);
  const m = /saved to (\S+?\.txt)\./.exec(o.updatedToolOutput.stdout);
  assert.ok(m, 'saved path in the notice');
  assert.equal(readFileSync(m[1], 'utf8'), big);
  assert.equal(run(JSON.stringify(hookInput('small output'))).stdout, '', 'small passes: fast path');
  assert.equal(run('not json '.repeat(2000)).stdout, '', 'large broken input fails open');
  assert.equal(run(JSON.stringify(hookInput(big)), { GHOSTY_OUTPUT_CAP: 'off' }).stdout, '', 'off');
  assert.equal(run(JSON.stringify(hookInput(big, '', { isImage: true }))).stdout, '', 'image skipped');
  assert.equal(run(JSON.stringify({ ...hookInput(big), tool_name: 'Read' })).stdout, '', 'only Bash');
  const smallCap = run(JSON.stringify(hookInput('z'.repeat(500))), { GHOSTY_OUTPUT_CAP: '300' });
  const o2 = JSON.parse(smallCap.stdout).hookSpecificOutput;
  assert.match(o2.updatedToolOutput.stdout, /output capped at 300 characters; full output \(500 characters/);
  assert.ok(o2.updatedToolOutput.stdout.length < 700);
});

test('capFromEnv: default CAP, a positive integer of at least 200, else CAP', () => {
  assert.equal(capFromEnv(undefined), CAP);
  assert.equal(capFromEnv(''), CAP);
  assert.equal(capFromEnv('12000'), 12000);
  assert.equal(capFromEnv('199'), CAP);
  assert.equal(capFromEnv('abc'), CAP);
  assert.equal(capFromEnv('8000.9'), 8000);
});

test('install-guard-hooks: adds one PostToolUse(Bash) entry, keeps other PostToolUse hooks, idempotent; wired in withGuards', () => {
  const cur = { model: 'x', hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'other.sh' }] }] } };
  const a = withOutputCap(cur, '/srv/checkout');
  assert.equal(a.changed, true);
  assert.equal(a.settings.model, 'x');
  assert.equal(a.settings.hooks.PostToolUse.length, 2);
  const bash = a.settings.hooks.PostToolUse.find((e) => e.matcher === 'Bash').hooks;
  assert.equal(bash.length, 1);
  assert.match(bash[0].command, new RegExp(OUTPUT_CAP_MARK));
  assert.equal(withOutputCap(a.settings, '/srv/checkout').changed, false);
  assert.equal(cur.hooks.PostToolUse.length, 1, 'input not mutated');
  const g = withGuards({}, '/srv/checkout');
  assert.equal(g.changed, true);
  assert.equal(g.settings.hooks.PostToolUse.length, 1);
  assert.equal(g.settings.hooks.PostToolUse[0].matcher, 'Bash');
  assert.equal(withGuards(g.settings, '/srv/checkout').changed, false);
  const r = spawnSync('sh', ['-c', outputCapCommand('/nonexistent-checkout')], { input: '{"tool_name":"Bash"}', encoding: 'utf8' });
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
});
