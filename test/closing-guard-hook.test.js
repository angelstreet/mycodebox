// scripts/closing-guard-hook.js: the Stop hook checks STATUS + Summary in the same turn (owner 2026-12-05).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closingGap, closingBlockGaps, applies, lastAssistantText, lastPromptOfHook, storedEntryOf, SUMMARY_KINDS, STATUS_REASON, SUMMARY_REASON, REVIEW_REASON, gateSwitches, managerConfigOf, ALL_ON, WAIT_INTEGRATION_REASON as WAIT_REASON } from '../scripts/closing-guard-hook.js';
import { SUMMARY_KINDS as DONE_CHECK_KINDS, summaryGapOf } from '../done-check.js';
import { withStopGuard, withGuards, stopCommand, STOP_MARK } from '../scripts/install-guard-hooks.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'closing-guard-hook.js');
const GOOD = 'Work.\n\nSummary:\n- Fixed the reader.\n- Nothing to do for you.\n\nVerification:\n1. pass — tests green\n\nSTATUS: done — branch x pushed · bugs: none';

test('closingGap: a missing STATUS, a closing STATUS without a good Summary, and what passes', () => {
  assert.equal(closingGap('just text'), STATUS_REASON);
  assert.equal(closingGap('Work.\nSTATUS: done — x'), SUMMARY_REASON);
  assert.equal(closingGap(GOOD), null);
  assert.equal(closingGap('Summary:\n' + 'a\n'.repeat(11) + 'STATUS: done — x'), null, 'more than 10 lines is accepted (owner 2026-12-07)');
  assert.equal(closingGap('Summary:\n' + 'x'.repeat(161) + '\nSTATUS: blocked: y'), null, 'a long line is accepted');
  assert.equal(closingGap('Started the job.\nSTATUS: waiting: run r-12'), null, 'waiting needs no Summary');
  assert.equal(closingGap(''), null);
  assert.equal(closingGap(undefined), null);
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
  assert.equal(both.settings.hooks.PreToolUse.length, 2); assert.equal(both.settings.hooks.Stop.length, 1);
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
  assert.match(read('AGENTS.md'), /\*\*Short closing\*\*.*bullets fine/);   // owner 2026-12-06: a bulleted summary is not sent back
  assert.match(read('scripts/cbsession'), /Short closing \(owner 2026-12-05, 12-06\)/);
  assert.match(read('scripts/cbsession'), /bullet points are fine/);
  assert.match(read('opencode-instructions.md'), /\*\*Short closing\*\* \(owner 2026-12-05/);
  // suggestions are optional (approved suggestion 3, 2026-12-06): the closing block carries them only when the session recommends some
  const line = (f, re) => read(f).split('\n').find((l) => re.test(l)) || '';
  assert.match(line('AGENTS.md', /\*\*Short closing\*\*/), /your suggestions if any/);
  assert.match(line('AGENTS.md', /\*\*Reflection after an accepted done\*\*/), /`Suggestions:`/);
  assert.match(line('AGENTS.md', /\*\*Reflection after an accepted done\*\*/), /the harness asks nothing after the done/);
  assert.match(line('opencode-instructions.md', /\*\*Short closing\*\*/), /your suggestions if you have any/);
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
  assert.match(closingGap('Work.\n\nSTATUS: done — x', { goal: 'fix the lease catch-up', parts: [] }), /add `Summary:`/, 'a work goal still owes the summary');
  assert.match(closingGap('Merged as int-1a24af1e1a55e8ce8.\n\nSTATUS: done — x', entry), /add `Summary:`/, 'a cited integration id reports work');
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
  assert.match(closingGap(answer, entry, 'all four'), /add `Summary:`/, 'an answer to "should I do 1-4" is work');
  assert.match(closingGap(answer, entry, 'why is the wall red? fix it'), /add `Summary:`/, 'a question followed by an order');
  assert.match(closingGap('Fixed in commit 3fa1004ab.\n\nSTATUS: done — x', entry, 'is it fixed?'), /add `Summary:`/, 'a commit reports work');
  assert.match(closingGap(answer, entry), /add `Summary:`/, 'no prompt known: the stored goal decides (parts = work)');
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

// Owner 2026-12-06: the done-check pushed "your STATUS: done line has no closing review" and then "row 1 is missing"
// two minutes after the closing, so the reader showed the check between the agent's closing prose and its summary card.
// The gate answers every gap of the closing block in ONE bounce, in the same turn (the gate's reason is a meta record:
// the reader never shows it), so the late push has nothing left to say.
test('the gate names the closing review, the open items and the Verification rows of a done line', () => {
  const entry = { goal: 'fix the board stream', parts: ['stream works'] };
  const block = (tail) => `Summary:\n- One line.\n\nVerification:\n1. pass — green\n\n${tail}`;
  const none = 'STATUS: done — x · closing review: leftovers none · unverified none';
  assert.equal(closingGap(block(none), entry), null, 'a complete closing says nothing');
  assert.equal(closingBlockGaps(block(none), entry).length, 0);
  assert.match(closingGap(block('STATUS: done — x'), entry), /carries no closing review/, 'no closing review on the line');
  assert.match(closingGap(block('STATUS: done — x · closing review: leftovers none · unverified the live run'), entry),
    /lists unverified: the live run/, 'the review names something open');
  assert.equal(closingGap(block('STATUS: done — x · closing review: leftovers none · unverified none (checked: the live run)'), entry),
    null, 'a checked note is nothing open');
  // a Verification table is not the numbered rows the rule asks for: the gate says so in the same turn
  const table = `Summary:\n- One line.\n\nVerification:\n| Done when | Result |\n|---|---|\n| stream works | pass |\n\n${none}`;
  assert.match(closingGap(table, entry), /needs a `Verification:` block with one row per Done-when line/);
  // a review in its own paragraph is accepted (owner 2026-12-07: no resend for layout); what it names as open still holds the line
  const paragraph = `Summary:\n- One line.\n\nVerification:\n1. pass — green\n\nclosing review: leftovers none · unverified none\n\nSTATUS: done — x`;
  assert.equal(closingGap(paragraph, entry), null);
  const open = closingGap(paragraph.replace('unverified none', 'unverified the live run'), entry);
  assert.doesNotMatch(open, /carries no closing review/);
  assert.match(open, /lists unverified: the live run/);
});

test('one bounce names every gap at once, and a session without a stored goal owes none of it', () => {
  const entry = { goal: 'fix the board stream', parts: ['stream works'] };
  const r = closingGap('Work.\n\nSTATUS: done — x', entry);
  assert.match(r, /add `Summary:`/, 'the summary gap');
  assert.match(r, /carries no closing review/, 'the closing review gap');
  assert.match(r, /needs a `Verification:` block/, 'the Verification gap');
  assert.equal(r.split('\n\n').length, 3, 'one bounce, three parts');
  // no stored goal: not a task session, the done-check stays the backup
  assert.equal(closingGap('Work.\n\nSTATUS: done — x', null), SUMMARY_REASON, 'the summary is still owed');
  assert.deepEqual(closingBlockGaps('Work.\n\nSTATUS: done — x', null), []);
  assert.deepEqual(closingBlockGaps('Work.\n\nSTATUS: done — x', { goal: 'g', parts: [] }), [REVIEW_REASON], 'no Done-when line, no Verification rows');
});

test('a tester owes its verdict line and a throwaway session owes nothing', () => {
  const entry = { goal: 'test the board stream', parts: ['stream works'] };
  const done = 'Checked it on the device.\n\nSTATUS: done — tester verdict pass for T-1';
  assert.deepEqual(closingBlockGaps(done, entry, 'tester-9b263f3204'), [], 'a tester is judged by its verdict');
  assert.deepEqual(closingBlockGaps(done, entry, 'zz-e2e-resume'), [], 'a throwaway session');
  assert.equal(closingBlockGaps(done, entry, 'board-1')[0], REVIEW_REASON, 'an ordinary session owes the review');
});

test('a done line that reports a failure is restated as failed, not reviewed', () => {
  const entry = { goal: 'fix the board stream', parts: ['stream works'] };
  const failed = 'The stream still drops frames.\n\nSummary:\n- One line.\n\nSTATUS: done — the goal was not achieved, the board stream still drops frames';
  assert.deepEqual(closingBlockGaps(failed, entry, 'board-1'), [], 'the (F) check asks for another status, not a closing review');
});

// Harness unhobbling review (2026-12-09): the owner's switches on the rules page turn the gate's checks off too, not only the late push.
test('gateSwitches: the rules-page switches and rule lines turn each gate check off; no config keeps all on', () => {
  assert.deepEqual(gateSwitches({}), ALL_ON);
  assert.deepEqual(gateSwitches({ doneCheck: 'live', goalCheck: 'live', summaryCheck: 'live' }), ALL_ON);
  assert.deepEqual(gateSwitches({ rulesOff: ['donecheck.closingReview'] }), { ...ALL_ON, review: false });
  assert.deepEqual(gateSwitches({ rulesOff: ['donecheck.openItems', 'not.a.rule'] }), { ...ALL_ON, openItems: false });
  assert.deepEqual(gateSwitches({ doneCheck: 'dry' }), { ...ALL_ON, review: false, openItems: false });
  assert.deepEqual(gateSwitches({ goalCheck: 'off', summaryCheck: 'dry' }), { ...ALL_ON, verification: false, summary: false });
  assert.deepEqual(gateSwitches({ goalCheck: 'bogus' }), ALL_ON, 'a value outside the list is the default');
  assert.deepEqual(managerConfigOf(() => { throw new Error('ENOENT'); }), {}, 'unreadable config: every check stays on');
  assert.deepEqual(managerConfigOf(() => '{"rulesOff":["donecheck.closingReview"]}'), { rulesOff: ['donecheck.closingReview'] });
});

test('a check switched off does not block the stop', () => {
  const entry = { goal: 'fix the board stream', parts: ['stream works'] };
  const bare = 'Work.\n\nSTATUS: done — x';
  const off = (cfg) => closingGap(bare, entry, null, null, gateSwitches(cfg));
  assert.equal(off({ rulesOff: ['donecheck.closingReview'], goalCheck: 'off', summaryCheck: 'off' }), null, 'every gap switched off');
  const noReview = off({ rulesOff: ['donecheck.closingReview'] });
  assert.doesNotMatch(noReview, /carries no closing review/);
  assert.match(noReview, /add `Summary:`/);
  assert.match(noReview, /needs a `Verification:` block/);
  const open = 'Summary:\n- One line.\n\nVerification:\n1. pass — green\n\nSTATUS: done — x · closing review: leftovers none · unverified the live run';
  assert.match(closingGap(open, entry), /lists unverified: the live run/);
  assert.equal(closingGap(open, entry, null, null, gateSwitches({ rulesOff: ['donecheck.openItems'] })), null, 'open items off');
  // the integration wait owes only what is still switched on
  const wait = 'Summary:\nIt streams.\n\nSTATUS: waiting: integration int-1a2b3c';
  assert.equal(closingGap(wait), WAIT_REASON);
  assert.equal(closingGap(wait, null, null, null, gateSwitches({ goalCheck: 'off' })), null);
});

// 2026-12-09 (vpt-player4-1080p30): its two-line reply to a routine lane result kept `STATUS: failed` from its last closing and was
// bounced into a full Summary / Verification block again.
test('closingGap: a short reply to a routine lane result that restates the previous failed STATUS ends bare; a changed status or bad news does not', async () => {
  const { unchangedAfterRoutine } = await import('../goal-check.js');
  const PREV = 'STATUS: failed — goal not achieved: shown about 22 fps at 1080p (goal 29) and the display offers only 1280x720 · tried: 3-thread decode · plan: owner decides; the launcher is documented and works';
  const SAME = 'STATUS: failed — goal not achieved: shown about 22 fps at 1080p (goal 29) and the display offers only 1280x720 · tried: 3-thread decode, 2 and 4 threads · plan: owner decides';
  const reply = `That message is about the earlier request; the later one merged at 604c033cb9be, so nothing is lost.\n\n${SAME}`;
  const stale = 'Integration int-1a25c2ab3dfc4cdde: nothing new: feat/vpt-player4-1080p30 at 3d09c0d73cbd is already in main, no commit of yours was merged';
  const merged = 'Integration int-1a25c2b1f776fa666: merged feat/vpt-player4-1080p30 into main at 604c033cb9be.';
  const entry = { goal: 'reach 30 fps at 1080p', parts: ['shown 29 fps', '1080p mode', 'merged'] };
  assert.equal(closingGap(reply, entry, stale, null, undefined, PREV), null, 'nothing new + same failed headline');
  assert.equal(closingGap(reply, entry, merged, null, undefined, PREV), null, 'merged + same failed headline');
  assert.match(closingGap(reply, entry, merged), /add `Summary:`/, 'no previous closing known: the block is owed (as before)');
  assert.match(closingGap(reply.replace('22 fps', '25 fps'), entry, merged, null, undefined, PREV), /add `Summary:`/, 'a changed headline');
  assert.match(closingGap(reply, entry, 'Integration int-1: merged feat/x into main at abc but CI is red (tests).', null, undefined, PREV), /add `Summary:`/, 'bad news');
  assert.match(closingGap(reply, entry, 'Integration int-1 (feat/x) returned: conflicts.', null, undefined, PREV), /add `Summary:`/, 'a return');
  assert.match(closingGap('a\nb\nc\nd\n\n' + SAME, entry, merged, null, undefined, PREV), /add `Summary:`/, 'more than 3 prose lines');
  assert.equal(unchangedAfterRoutine('STATUS: running: x', merged, 'STATUS: running: x'), false, 'only a settled status repeats');
  assert.equal(unchangedAfterRoutine(SAME, '[ghosty over-cap judge] x', PREV), false, 'a judge notice is not a lane result');
});

// 2026-12-14 (review-task-323-phase2): waiting on request B, the merge notice of earlier request A bounced a full block (ping-pong)
test('closingGap: restating `waiting: integration <B>` after the routine merge of another request ends bare; the merge of <B> itself does not', async () => {
  const { unchangedAfterRoutine } = await import('../goal-check.js');
  const W = 'STATUS: waiting: integration int-1a2720c416c7bba6e (alert email fix; goal 1 done)';
  const other = 'Integration int-1a2720b810e7339c4: merged feat/x into main at 408ad5567b50.';
  const own = 'Integration int-1a2720c416c7bba6e: merged feat/x into main at f8bd82a9a452.';
  const entry = { goal: 'archive nightly', parts: ['nightly run passes'] };
  assert.equal(closingGap(`That merge was the docs update.\n\n${W}`, entry, other, null, undefined, W), null, 'another request merged');
  assert.equal(unchangedAfterRoutine(W, own, W), false, 'its own request merged: must move on');
  assert.equal(unchangedAfterRoutine(W, other.replace('.', ' but CI is red (tests).'), W), false, 'bad news');
  assert.equal(unchangedAfterRoutine('STATUS: waiting: approval of feat/x', other, 'STATUS: waiting: approval of feat/x'), false, 'other waits keep the block');
});

test('prevStatusLineOf: the STATUS line of the closing before the newest prompt; hook feedback does not count as a prompt', async () => {
  const { prevStatusLineOf } = await import('../conversation.js');
  const a = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  const u = (text, extra = {}) => ({ type: 'user', message: { content: text }, ...extra });
  const rows = [u('fix it'), a('Work.\n\nSTATUS: failed — x · tried y'), u('Integration int-1: merged feat/x into main at abc.'),
    a('Short.\n\nSTATUS: failed — x'), u('Stop hook feedback: Closing check', { isMeta: true })];
  const j = rows.map((r) => JSON.stringify(r)).join('\n');
  assert.equal(prevStatusLineOf(j), 'STATUS: failed — x · tried y');
  assert.equal(prevStatusLineOf(JSON.stringify(u('hi'))), '');
});

// owner 2026-12-11: session node3-to-dell-infra asked "Your call: approve or decline" over a waiting line; the owner never saw the ask
test('closingGap: a waiting line on a turn that asks the owner to decide is sent back to needs-owner', async () => {
  const { WAIT_OWNER_REASON } = await import('../scripts/closing-guard-hook.js');
  const ask = 'All merged.\n\nSummary:\n- Your call: approve or decline the dashboard change.\n\nSTATUS: waiting: approval of fix/m175q-box-launcher';
  assert.equal(closingGap(ask), WAIT_OWNER_REASON);
  assert.equal(closingGap('Merged.\nThe dashboard change needs your approval.\nSTATUS: waiting: approval of fix/x'), WAIT_OWNER_REASON);
  // waiting on the lane's own AI review, nothing asked of the owner: fine
  assert.equal(closingGap('An AI reviewer reads it now.\nSTATUS: waiting: approval of fix/x'), null);
  // the same ask on needs-owner passes
  assert.equal(closingGap('Your call: approve or decline it.\nSTATUS: needs-owner: approve fix/x on the dashboard (Integration)? [1 approve / 2 decline]'), null);
});
