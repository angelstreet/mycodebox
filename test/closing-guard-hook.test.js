// scripts/closing-guard-hook.js: the Stop hook checks STATUS + Summary in the same turn (owner 2026-12-05).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closingGap, applies, lastAssistantText, lastPromptOfHook, storedEntryOf, SUMMARY_KINDS, STATUS_REASON, SUMMARY_REASON } from '../scripts/closing-guard-hook.js';
import { SUMMARY_KINDS as DONE_CHECK_KINDS, summaryGapOf } from '../done-check.js';
import { withStopGuard, withGuards, stopCommand, STOP_MARK } from '../scripts/install-guard-hooks.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'closing-guard-hook.js');
const GOOD = 'Work.\n\nSummary:\n- Fixed the reader.\n- Nothing to do for you.\n\nVerification:\n1. pass — tests green\n\nSTATUS: done — branch x pushed · bugs: none';

test('closingGap: a missing STATUS, a closing STATUS without a good Summary, and what passes', () => {
  assert.equal(closingGap('just text'), STATUS_REASON);
  assert.equal(closingGap('Work.\nSTATUS: done — x'), SUMMARY_REASON);
  assert.equal(closingGap(GOOD), null);
  assert.match(closingGap('Summary:\n' + 'a\n'.repeat(11) + 'STATUS: done — x'), /there but too long: it has 11 lines, the most is 10/, 'more than 10 lines');
  assert.match(closingGap('Summary:\n' + 'x'.repeat(161) + '\nSTATUS: blocked: y'), /line 1 \("x{40}…"\) is 161 characters, the most is 160/, 'a line over 160 characters');
  assert.equal(closingGap('Started the job.\nSTATUS: waiting: run r-12'), null, 'waiting needs no Summary');
  assert.equal(closingGap(''), null);
  assert.equal(closingGap(undefined), null);
});

test('a summary with one long line is named, not reported as missing (int-wordy 2026-12-05)', () => {
  const what = 'What happened: small changes to page files, notes or tests now go live on their own, and it already worked 3 times today. The long closing text agents write is still shown in full in the reader.';
  const r = closingGap(`Summary:\n${what}\nYou decide: fold it?\n\nSTATUS: needs-owner: fold it?`);
  assert.match(r, /line 1 \("What happened: small changes to page fil…"\) is 194 characters/);
  assert.doesNotMatch(r, /add `Summary:`/);
});

test('closingGap agrees with the done check on every closing kind', () => {
  assert.deepEqual([...SUMMARY_KINDS].sort(), [...DONE_CHECK_KINDS].sort());
  for (const k of SUMMARY_KINDS) {
    const bad = `Work.\nSTATUS: ${k}: x`, ok = `Summary:\n- one line\n\nSTATUS: ${k}: x`;
    assert.equal(closingGap(bad) === SUMMARY_REASON, !!summaryGapOf(bad), k);
    assert.equal(closingGap(ok), null, k); assert.equal(summaryGapOf(ok), null, k);
  }
});

test('applies: never twice, never in a subagent, outside tmux or in the manager', () => {
  assert.equal(applies({}, 'kpi-web'), true);
  assert.equal(applies({ stop_hook_active: true }, 'kpi-web'), false);
  assert.equal(applies({ agent_id: 'a1' }, 'kpi-web'), false);
  assert.equal(applies({}, null), false);
  for (const m of ['manager', 'manager-2', 'manager_x']) assert.equal(applies({}, m), false, m);
  assert.equal(applies({}, 'managerial'), true);
});

test('lastAssistantText: the field, else the last assistant text of the transcript', (t) => {
  assert.equal(lastAssistantText({ last_assistant_message: 'hi' }), 'hi');
  const dir = makeTmp('closing-guard-'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = join(dir, 't.jsonl');
  writeFileSync(f, [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'old' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'new' }, { type: 'tool_use' }] } },
    { type: 'user', message: { content: 'x' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use' }] } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  assert.equal(lastAssistantText({ transcript_path: f }), 'new');
  assert.equal(lastAssistantText({ transcript_path: join(dir, 'none') }), '');
});

test('the hook process: blocks once in tmux, silent outside tmux and on the second pass', () => {
  // a fake tmux on PATH answers the session name
  const dir = makeTmp('closing-guard-bin-');
  try {
    writeFileSync(join(dir, 'tmux'), '#!/bin/sh\necho kpi-web\n', { mode: 0o755 });
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, TMUX: '/tmp/t,1,0', TMUX_PANE: '%1' };
    const run = (e, en = env) => spawnSync('node', [HOOK], { input: JSON.stringify(e), encoding: 'utf8', env: en });
    const r = run({ last_assistant_message: 'Work.\nSTATUS: done — x' });
    assert.equal(r.status, 0);
    assert.deepEqual(JSON.parse(r.stdout), { decision: 'block', reason: SUMMARY_REASON });
    assert.equal(run({ last_assistant_message: GOOD }).stdout, '');
    assert.equal(run({ last_assistant_message: 'Work.\nSTATUS: done — x', stop_hook_active: true }).stdout, '');
    const { TMUX, TMUX_PANE, ...noTmux } = env; void TMUX; void TMUX_PANE;
    assert.equal(run({ last_assistant_message: 'Work.\nSTATUS: done — x' }, noTmux).stdout, '');
    const bad = spawnSync('node', [HOOK], { input: 'not json', encoding: 'utf8', env });
    assert.equal(bad.status, 0); assert.equal(bad.stdout, '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('install-guard-hooks: adds the Stop hook once, keeps other Stop hooks, no-op while the checkout lacks it', () => {
  const cur = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] } };
  const a = withStopGuard(cur, '/srv/c');
  assert.equal(a.changed, true);
  assert.equal(a.settings.hooks.Stop.length, 2);
  assert.match(a.settings.hooks.Stop[1].hooks[0].command, new RegExp(STOP_MARK));
  assert.equal(withStopGuard(a.settings, '/srv/c').changed, false);
  assert.equal(cur.hooks.Stop.length, 1, 'input not mutated');
  const both = withGuards({}, '/srv/c');
  assert.equal(both.changed, true);
  assert.equal(both.settings.hooks.PreToolUse.length, 1); assert.equal(both.settings.hooks.Stop.length, 1);
  assert.equal(withGuards(both.settings, '/srv/c').changed, false);
  const r = spawnSync('sh', ['-c', stopCommand('/nonexistent-checkout')], { input: '{"last_assistant_message":"x"}', encoding: 'utf8' });
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
});

test('install-guard-hooks --all-accounts: a symlinked account settings file is written through, the link stays', async (t) => {
  const { symlinkSync, mkdirSync, lstatSync, readFileSync } = await import('node:fs');
  const home = makeTmp('closing-guard-home-'); t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.claude')); mkdirSync(join(home, '.claude-accounts', 'a'), { recursive: true });
  writeFileSync(join(home, '.claude', 'settings.json'), '{"model":"x"}');
  symlinkSync(join(home, '.claude', 'settings.json'), join(home, '.claude-accounts', 'a', 'settings.json'));
  const { allSettingsFiles } = await import('../scripts/install-guard-hooks.js');
  assert.deepEqual(allSettingsFiles(home), [join(home, '.claude', 'settings.json')]);
  const script = join(dirname(HOOK), 'install-guard-hooks.js');
  // the link given directly is resolved too
  const r = spawnSync('node', [script, '--settings', join(home, '.claude-accounts', 'a', 'settings.json'), '--checkout', '/c'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(lstatSync(join(home, '.claude-accounts', 'a', 'settings.json')).isSymbolicLink());
  assert.match(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'), new RegExp(STOP_MARK));
});

// Short closing (owner 2026-12-05): a follow-up after a done is the done STATUS line alone; neither check asks it for a new Summary.
test('a bare done STATUS line owes no Summary; any other text above it still does', async () => {
  const { isBareStatus } = await import('../public/status-line.js');
  const bare = 'STATUS: done — reader pin live · bugs: none';
  assert.equal(isBareStatus(bare), true);
  assert.equal(isBareStatus(`\n${bare}\n`), true);
  assert.equal(isBareStatus('STATUS: done — a long line\n  wrapped by the pane'), true);
  assert.equal(isBareStatus(`Restart seen, all fine.\n${bare}`), false);
  assert.equal(isBareStatus('STATUS: needs-owner: pick 1 or 2'), false, 'only done: a question to the owner keeps its summary');
  assert.equal(closingGap(bare), null);
  assert.equal(summaryGapOf(bare), null);
  assert.equal(closingGap(`Restart seen.\n${bare}`), SUMMARY_REASON);
  assert.ok(summaryGapOf(`Restart seen.\n${bare}`));
});

test('AGENTS.md, the brief and the OpenCode rules carry the short closing rule', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.match(read('AGENTS.md'), /\*\*Short closing\*\* \(owner 2026-11-28; short 2026-12-05(?:; bullets 2026-12-06)?\).*A follow-up after a done gets the done STATUS line alone/);
  assert.match(read('AGENTS.md'), /\*\*Short closing\*\*.*bullet points are fine/);   // owner 2026-12-06: a bulleted summary is not sent back
  assert.match(read('scripts/cbsession'), /Short closing \(owner 2026-12-05\)/);
  assert.match(read('scripts/cbsession'), /bullet points are fine/);
  assert.match(read('opencode-instructions.md'), /\*\*Short closing\*\* \(owner 2026-12-05\)/);
  // the closing block carries the reflection answer (owner 2026-12-05): the session writes it in its first closing turn, so the harness
  // asks nothing more and never sends it back
  const line = (f, re) => read(f).split('\n').find((l) => re.test(l)) || '';
  assert.match(line('AGENTS.md', /\*\*Short closing\*\*/), /your reflection answer \(the reflection rule below\)/);
  assert.match(line('AGENTS.md', /\*\*Reflection after an accepted done\*\*/), /`Suggestions:`/);
  assert.match(line('AGENTS.md', /\*\*Reflection after an accepted done\*\*/), /`no suggestions`/);
  assert.match(line('opencode-instructions.md', /\*\*Short closing\*\*/), /`Suggestions:` or the single line `no suggestions`/);
  assert.match(read('scripts/cbsession'), /Above the STATUS line: the \\?`Suggestions:\\?` block or the single line \\?`no suggestions\\?`/);   // the heredoc escapes the backticks
});

// Owner 2026-12-06: the waiting-on-integration turn is the closing turn; a clean merge does not wake the session again.
test('a waiting: integration turn owes Summary and Verification; other waits do not', async () => {
  const { closingGap, WAIT_INTEGRATION_REASON } = await import('../scripts/closing-guard-hook.js');
  assert.equal(closingGap('Pushed.\n\nSTATUS: waiting: integration int-1a2b3c'), WAIT_INTEGRATION_REASON);
  assert.equal(closingGap('Summary:\nIt streams at 30 fps.\n\nSTATUS: waiting: integration int-1a2b3c'), WAIT_INTEGRATION_REASON, 'no Verification');
  assert.equal(closingGap('Summary:\nIt streams at 30 fps.\n\nVerification:\n1. pass — 29.9 fps over 30 s\n\nSTATUS: waiting: integration int-1a2b3c'), null);
  assert.equal(closingGap('STATUS: waiting: lease ticket 42'), null, 'a lease wait is not a closing turn');
});

test('closingGap: an answer-only turn ends bare; a work turn and a commit do not (suggestion 1, 2026-12-06)', () => {
  const entry = { goal: 'what are the things we can know without retraining?', parts: [] };
  assert.equal(closingGap('You can know the latency and the encoder load.\n\nSTATUS: done — answered', entry), null);
  assert.equal(closingGap('Work.\n\nSTATUS: done — x', { goal: 'fix the lease catch-up', parts: [] }), SUMMARY_REASON, 'a work goal still owes the summary');
  assert.equal(closingGap('Merged as int-1a24af1e1a55e8ce8.\n\nSTATUS: done — x', entry), SUMMARY_REASON, 'a cited integration id reports work');
  assert.equal(closingGap('just text', entry), STATUS_REASON, 'a STATUS line is still owed');
});

test('storedEntryOf: the session goal entry from goals.json, null when the file or the session is absent', (t) => {
  const dir = makeTmp('closing-guard-goals-'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = join(dir, 'goals.json');
  writeFileSync(f, JSON.stringify({ q: { goal: 'read x and explain', parts: [] } }));
  assert.equal(storedEntryOf('q', () => readFileSync(f, 'utf8'))?.goal, 'read x and explain');
  assert.equal(storedEntryOf('other', () => readFileSync(f, 'utf8')), null);
  assert.equal(storedEntryOf('q', () => { throw new Error('missing'); }), null);
  assert.equal(storedEntryOf(null), null);
});

// Owner 2026-12-06: "for each question i ask i get polluted by summarize". The turn's own prompt decides, not the stored goal.
test('closingGap: a question asked inside a work session (Done-when parts) ends bare; an order there still owes the block', () => {
  const entry = { goal: 'fix the board stream', parts: ['stream works', 'docs updated'] };
  const answer = 'The check lives in the Stop hook.\nIt reads the stored goal.\n\nSTATUS: done — explained';
  assert.equal(closingGap(answer, entry, 'where in our harness do we enforce it and how to make it better'), null, 'a question');
  assert.equal(closingGap(answer, entry, 'is the board up?'), null, 'a yes / no question');
  assert.equal(closingGap(answer, entry, 'all four'), SUMMARY_REASON, 'an answer to "should I do 1-4" is work');
  assert.equal(closingGap(answer, entry, 'why is the wall red? fix it'), SUMMARY_REASON, 'a question followed by an order');
  assert.equal(closingGap('Fixed in commit 3fa1004ab.\n\nSTATUS: done — x', entry, 'is it fixed?'), SUMMARY_REASON, 'a commit reports work');
  assert.equal(closingGap(answer, entry), SUMMARY_REASON, 'no prompt known: the stored goal decides (parts = work)');
});

test('closingGap: a short done reply to a lane or judge notice ends bare; a long one, a new commit for a judge or a wait does not', () => {
  const lane = 'Integration int-1a24b122c29c69c0a: merged feat/unoq into main at e120346c1185.';
  const judge = '[ghosty over-cap judge (guidance)] Run git status and report.';
  assert.equal(closingGap('Merged into main at e120346c1185; nothing else pending.\n\nSTATUS: done — merged', null, lane), null);
  assert.equal(closingGap('Tree clean, nothing uncommitted.\n\nSTATUS: done — clean', null, judge), null);
  assert.equal(closingGap('a\nb\nc\nd\n\nSTATUS: done — x', null, lane), SUMMARY_REASON, 'more than 3 prose lines');
  assert.equal(closingGap('Done in commit 3fa1004ab.\n\nSTATUS: done — x', null, judge), SUMMARY_REASON, 'new work for a judge');
  assert.equal(closingGap('Deploy failed.\n\nSTATUS: failed — goal not achieved: x', null, lane), SUMMARY_REASON, 'only done ends bare');
  assert.match(closingGap('Pushed.\n\nSTATUS: waiting: integration int-1a24b', null, lane), /last turn/, 'a new wait owes the block');
});

test('lastPromptOfHook: the newest owner text of the transcript; hook feedback (isMeta) and tool results do not count', () => {
  const tmp = makeTmp('closing-prompt');
  const f = join(tmp, 't.jsonl');
  const rows = [
    { type: 'user', message: { content: 'fix the stream' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
    { type: 'user', message: { content: [{ type: 'text', text: 'where do we enforce it?' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } },
    { type: 'user', isMeta: true, message: { content: 'Stop hook feedback:\nClosing check' } },
  ];
  writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  assert.equal(lastPromptOfHook({ transcript_path: f }), 'where do we enforce it?');
  assert.equal(lastPromptOfHook({ transcript_path: join(tmp, 'missing.jsonl') }), null);
  rmSync(tmp, { recursive: true, force: true });
});
