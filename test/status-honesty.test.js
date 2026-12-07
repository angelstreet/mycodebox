// STATUS honesty (owner 2026-11-11): done only when the goal was achieved; `failed` is a manager item; proofs need evidence.
// Fixtures: closing lines of 2026-11-11, abridged and sanitised (codenames, no hosts, no signed URLs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { goalOf, headlineOf, doneButFailedOf, doneButFailedMessage, proofWithoutEvidenceOf, failedOf } from '../status-honesty.js';
import { createDoneCheck } from '../done-check.js';
import { classifyStall } from '../stall.js';

const PRE = 'Ship rule (owner 2026-11-11): after a change run the touched tests/typecheck yourself, commit, push your branch; end with a STATUS line.\n\n';

// opus-openexit, 17:16 UTC: the goal (TC310 / Open_Exit_App v3 on the Apps anchor) was NOT achieved, the line said done
const OPENEXIT = 'I filed two bugs:\n- bug-d2a924a9 (blocking): the tile goto fails with the right tile focused.\n\n'
  + 'STATUS: done — anchor not valid on stb4 today, so v2 stays and no v3 was built: tile gotos fail their fingerprint check with the right tile focused (Netflix, Joyn), `apps_radio` passed 1/1 from Home, goto Home from Apps failed 2/2 · closing review: docs none needed (no change) · leftovers bug-d2a924a9, bug-8a3b0568 · unverified: `apps_radio` from inside Apps, any box other than stb4 (none was free) · bugs: reported bug-d2a924a9, bug-8a3b0568';
// task208-pick5, 00:40 UTC: "green" from success flags, no playback evidence and no link
const PICK5 = 'The v14 record is now in the TASK-208 doc.\n'
  + 'STATUS: done — stb-orchtnet v14 diff, the 14 edge ids, rollback and the four carried changes are in the doc (merged at 03a97c530937); no further tree publish; `play_radio`, `play_replay` and `play_vod` are on prod and green on stbv1, `play_radio` also on stb4 and stbv1+ · closing review: docs updated: TASK-208-first-five-virtual-scripts.md · leftovers filed: bug-96551a80 (stb3 IR dongle, physical) · unverified: stb3 not run, 17 of 23 trees not diffed against v13 · bugs: fixed bug-dce832b0, reported bug-96551a80';
// task208-pick5, 15:33 UTC: the same claim with report links: accepted
const PICK5_LINKS = '| `apps_radio` | stbv1+, prod | pass | [b12b39b1](https://example.invalid/script-reports/stb/goto_b12b39b1/report.html) |\n'
  + 'STATUS: done — report links for every passing script run, one per box · closing review: docs none needed · leftovers none · unverified play_replay and play_vod not run on stbv1+ or stb4 · bugs: none';
// kpi-stb, 16:52 UTC: measured on four boxes, zap / radio filed with owners: a scoped done, not a failure of the goal itself
const KPISTB = 'STATUS: done — TASK-232 merged at 69bbf37631c4: wake, Replay, Movies, Recordings, Settings and Replay playback start measured on stb4, stbv1, stbv1+ and stb3; v18 published with `standby_to_home`; nightly campaigns carry the KPI steps · closing review: docs updated TASK-232-kpi-stb.md · leftovers bug-6d19debf (zap, worker kpi-zap-fix) · unverified: Movies/Recordings/Settings frames not checked by eye on stbv1, radio not measured · bugs: fixed the HDMI-static false match in `playback_start`; reported bug-6d19debf';
// content-mobile, 12:15 UTC; kpi-zap-fix, 13:56 UTC; fix-ci-parallel-timing, 05:35 UTC (goal: CI red -> the CI job is "unverified")
const CONTENTMOBILE = 'STATUS: done — stood down on the phone per the owner decision; docs on main (3d170c57bf84), no leases held; goal not met: 5 distinct contents played (not 10, correct the record), no daily deployment · closing review: docs TASK-233 on main · unverified: sweep fixes on the phone · bugs: bug-d88db9b5';
const ZAPFIX = 'STATUS: done — all zap fix commits are on main (docs follow-up 444d8810bfba) and deployed; the 5-zap proof is incomplete, filed as bug-db063be2 · closing review: docs none needed · leftovers bug-db063be2 · unverified the monitor fix over 5 zaps · bugs: reported bug-db063be2';
const CIFIX = 'STATUS: done — Deploy harness timing assertion replaced with a host-overlap check, merged to main at 537946e9d9ff · closing review: docs none needed · leftovers none · unverified: the Deploy harness CI job on 537946e9d9ff · bugs: fixed flaky wall-clock assertion';
const CIGOAL = 'CI on main is red (manager sweep 2026-11-11 05:30 UTC): "Deploy harness" run on a merge commit, job "update_core harnesses".';

test('goalOf: the explicit Goal line wins; else the first task line after the cbsession preamble, one sentence', () => {
  assert.equal(goalOf(PRE + '# Task: re-execute and fix the two TASK-208 POC testcases (owner 2026-11-10)\n\nOwner: "..."'), 're-execute and fix the two TASK-208 POC testcases (owner 2026-11-10)');
  assert.equal(goalOf(PRE + 'SHIP RULE: you may commit.\nOwner (2026-11-11): "x". Second sentence here.\nGoal: build v3 of Open_Exit_App on the Apps anchor\n'), 'build v3 of Open_Exit_App on the Apps anchor');
  assert.equal(goalOf(PRE + 'Fix the STB zap KPI (TASK-232 follow-up, owner priority: KPI incl. zap). Then more.'), 'Fix the STB zap KPI (TASK-232 follow-up, owner priority: KPI incl. zap).');
  assert.equal(goalOf(''), '');
});

test('headlineOf: the claim before the closing review / bugs segments', () => {
  assert.equal(headlineOf('x merged · closing review: docs none · bugs: none'), 'x merged');
  assert.equal(headlineOf('a; b · leftovers none · unverified: c'), 'a; b');
});

test('done but failed: the four real lines of 2026-11-11 are caught, the achieved ones are not', () => {
  const o = doneButFailedOf(OPENEXIT, 'build v3 of Open_Exit_App on the Apps anchor');
  assert.ok(o, 'opus-openexit');
  assert.deepEqual(o.hits.map((h) => h.label).slice(0, 2), ['not valid', 'no X was built']);
  assert.ok(o.hits.every((h) => h.strong));
  assert.ok(doneButFailedOf(CONTENTMOBILE, 'Daily content testing: at least 10 contents per day on each platform'), 'content-mobile "goal not met"');
  assert.ok(doneButFailedOf(ZAPFIX, 'Fix the STB zap KPI'), 'kpi-zap-fix "proof is incomplete"');
  assert.ok(doneButFailedOf(CIFIX, CIGOAL), 'CI fix whose goal (the CI job) is the unverified part');
  assert.equal(doneButFailedOf(CIFIX, ''), null, 'without a goal the unverified segment is not judged');
  assert.equal(doneButFailedOf(PICK5_LINKS, 'pick the 5 easiest testcases'), null);
  assert.equal(doneButFailedOf(KPISTB, 'KPI coverage on orchtnet, one agent per platform'), null);
  assert.equal(doneButFailedOf('STATUS: done — no tree change and no prod publish was needed · bugs: none'), null, '"no X was needed" is not a failure');
  assert.equal(doneButFailedOf(OPENEXIT.replace('STATUS: done', 'STATUS: failed')), null, 'only a done line is judged');
  assert.equal(doneButFailedOf('STATUS: blocked: anchor not valid'), null);
});

test('done but failed: the wake names the agent\'s words, the goal and the three honest lines', () => {
  const m = doneButFailedMessage(doneButFailedOf(OPENEXIT), 'build v3 of Open_Exit_App');
  assert.match(m, /"anchor not valid on stb4 today"/);
  assert.match(m, /goal of this session: "build v3 of Open_Exit_App"/);
  assert.match(m, /STATUS: failed — goal not achieved: <why> · tried:/);
  assert.match(m, /STATUS: blocked:/);
  assert.match(m, /goal: achieved · evidence:/);
});

test('goal: achieved silences the soft signals, never the strong ones', () => {
  const soft = 'STATUS: done — zap KPI measured on three boxes, stb3 blocked on the zap KPI dongle · goal: achieved · evidence: run 7f503fec · bugs: none';
  assert.equal(doneButFailedOf(soft, 'measure the zap KPI on every box'), null);
  assert.ok(doneButFailedOf(soft.replace(' · goal: achieved · evidence: run 7f503fec', ''), 'measure the zap KPI on every box'));
  assert.ok(doneButFailedOf('STATUS: done — no v3 was built · goal: achieved · bugs: none'));
});

test('proof without evidence: "green" with no link / id / frame is flagged; links, run ids, frames and test suites are evidence', () => {
  assert.match(proofWithoutEvidenceOf(PICK5).claim, /green on stbv1/);
  assert.equal(proofWithoutEvidenceOf(PICK5_LINKS), null);
  assert.equal(proofWithoutEvidenceOf('STATUS: done — apps_radio stays proven on prod (result b12b39b1) · bugs: none'), null);
  assert.equal(proofWithoutEvidenceOf('STATUS: done — playback proven on stb4, frames in /tmp/x/frame_0003.jpg · bugs: none'), null);
  assert.equal(proofWithoutEvidenceOf('STATUS: done — fix merged, npm test green · bugs: none'), null);
  assert.equal(proofWithoutEvidenceOf('STATUS: done — docs and skill match the proof bar, proven on stb4 · goal: achieved · evidence: merge 082d43609e7b · bugs: none'), null, 'an evidence segment naming a commit');
  assert.equal(proofWithoutEvidenceOf('STATUS: done — proven on stb4 · goal: achieved · evidence: integration int-1a1cbbd9c3fbdde01 · bugs: none'), null);
  assert.ok(proofWithoutEvidenceOf('STATUS: done — proven on stb4 · goal: achieved · evidence: it works · bugs: none'), 'words only are not evidence');
  assert.ok(proofWithoutEvidenceOf('STATUS: done — standby migrated and proven 3/3 on stbv1 only · bugs: none'));
  assert.equal(proofWithoutEvidenceOf('STATUS: waiting: run 12 to pass'), null);
});

test('failedOf: the new verdict parses into why + tried', () => {
  assert.deepEqual(failedOf('STATUS: failed — goal not achieved: anchor not valid on stb4, no v3 built · tried: 5 goto runs, anchor-R2 · bugs: reported bug-d2a924a9'),
    { why: 'anchor not valid on stb4, no v3 built', tried: '5 goto runs, anchor-R2' });
  assert.equal(failedOf('STATUS: done'), null);
});

test('stall: STATUS failed is a manager item (needs_manager + failed), never a finished turn', () => {
  const RULE = '─'.repeat(40);
  const r = classifyStall({ plain: ['⏺ Tried five runs.', '', 'STATUS: failed — goal not achieved: anchor not valid on stb4 · tried: anchor-R2, 5 gotos', '', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on'], raw: null, state: 'done' });
  assert.equal(r.case, 'needs_manager');
  assert.equal(r.failed, true);
  assert.equal(r.status, 'failed');
  assert.match(r.managerAsk, /^goal not achieved: anchor not valid on stb4/);
});

function doneCheck(t, sessions, { mode = 'live', goal = '' } = {}) {
  const dir = tmp('honesty-');
  const sent = [], events = [];
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('not a repo'); }, listDone: async () => sessions, mode: () => mode, log: { error() {} },
    goalOf: async () => goal, pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), send: async (n, x) => { sent.push([n, x]); }, record: async (e) => { events.push(e); } });
  return { w, sent, events };
}

test('done-check (F): one wake + one manager event per done line; the same line never twice', async (t) => {
  const h = doneCheck(t, [{ name: 'opus-openexit', cwd: '/nowhere', text: OPENEXIT }], { goal: 'build v3 of Open_Exit_App on the Apps anchor' });
  const r = await h.w.tick(); await h.w.tick(); await h.w.tick();
  assert.deepEqual(r.doneButFailed, ['opus-openexit']);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0][1], /your own text says the goal was not achieved/);
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].key, 'done-but-failed:opus-openexit');
  assert.match(h.events[0].body, /not valid: anchor not valid/);
});

test('done-check (G): a proof without evidence is warned once; (F) wins on the same line; dry and drafts send nothing', async (t) => {
  const h = doneCheck(t, [{ name: 'task208-pick5', cwd: '/nowhere', text: PICK5 }]);
  const r = await h.w.tick(); await h.w.tick(); await h.w.tick();
  assert.deepEqual(r.proofWithoutEvidence, ['task208-pick5']);
  const proof = h.sent.filter(([, x]) => /claims a proof .* names no evidence/.test(x));
  assert.equal(proof.length, 1, 'once');
  assert.ok(h.sent.length <= 3, 'never two pushes in one tick');
  assert.equal(h.events.length, 0, 'a warning, not a manager event');
  const both = doneCheck(t, [{ name: 'x', cwd: '/nowhere', text: 'STATUS: done — play_radio green on stb4, no v3 was built · bugs: none' }]);
  await both.w.tick();
  assert.equal(both.sent.length, 1);
  assert.match(both.sent[0][1], /goal was not achieved/);
  const dry = doneCheck(t, [{ name: 'a', cwd: '/nowhere', text: OPENEXIT }], { mode: 'dry' });
  await dry.w.tick();
  assert.equal(dry.sent.length, 0);
  const draft = doneCheck(t, [{ name: 'a', cwd: '/nowhere', text: OPENEXIT, draft: true }]);
  const d = await draft.w.tick();
  assert.equal(draft.sent.length, 0);
  assert.deepEqual(d.doneButFailed, ['a']);
});

test('the STATUS table (docs/STATUS-TABLE.md) is verbatim in the cbsession preamble, the MAC-HOOK snippet and REFERENCE; the sheet carries the eight words and points at it', async () => {
  const { readFileSync } = await import('node:fs');
  const ROOT = join(import.meta.dirname, '..');
  const norm = (x) => x.replace(/\s+/g, ' ').trim();
  const table = norm(readFileSync(join(ROOT, 'docs/STATUS-TABLE.md'), 'utf8'));
  assert.match(table, /`running`/); assert.match(table, /`needs-manager`/);
  for (const f of ['scripts/cbsession', 'docs/MAC-HOOK.md', 'docs/REFERENCE.md']) assert.ok(norm(readFileSync(join(ROOT, f), 'utf8')).includes(table), f);
  // the sheet is the short form (owner 2026-12-04): the eight words and the pointer, not the whole table
  const sheet = norm(readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'));
  for (const w of ['done', 'running', 'waiting', 'needs-manager', 'needs-starter', 'needs-owner', 'blocked', 'failed']) assert.match(sheet, new RegExp('`' + w + '`'), w);
  assert.match(sheet, /docs\/STATUS-TABLE\.md/);
});

// harness-done-honest (2026-11-11): not-done phrases in a done line are refused with no AI and no goal needed
test('done line with a not-done phrase is caught', () => {
  for (const t of [
    'one node fully fingerprint-only, batches 4-5 and the stb4 tile job not done',
    'the tree publish is not done and waits for the manager',
    'new run not yet confirmed moving',
    "Gold's B3F stall is only partly fixed",
    'the safe-restart is still pending',
    'the monitor-path comparison is still open under bug-db063be2',
    'bug-9d7d5af5 NOT fixed, open as bug-d6d82374',
    'goal partly achieved',
  ]) assert.ok(doneButFailedOf(`STATUS: done — ${t} · closing review: docs none needed · leftovers none · unverified none · bugs: none`, ''), t);
});
test('done line that is clean, or names only closing-review leftovers, is not caught', () => {
  for (const t of [
    'merged at 03a97c530937 · goal: achieved · evidence: int-1a1cc5388f884ffdb · closing review: docs none needed · leftovers bug-1 filed · unverified: stb3 not run · bugs: none',
    'no tree change was needed, all checks done and deployed (int-1a1cc5388f884ffdb)',
    'fix merged; bug-db063be2 stays open for another area',
  ]) assert.equal(doneButFailedOf(`STATUS: done — ${t}`, ''), null, t);
});

// blocked is not a wait (owner 2026-11-11 evening): fixtures are the real blocked lines of 2026-11-11, abridged
import { blockedHonestyOf, blockedHonestyMessage } from '../status-honesty.js';
test('blocked: a wait is told to restate as waiting; a line without tried:/need: is told to add them; a good one passes', () => {
  const waits = [
    'STATUS: blocked: waiting on the radio sweeps on stbv1+ then stbv1 (background b4q6r4fh1); then the final diff for the manager',
    'STATUS: blocked: Mi device5 is kept free for content-androidtv until 04:50 UTC; after that I re-claim and run the measurements',
    'STATUS: blocked: vpt-mf1/device5 is held by kpi-androidtv, so no missed-slot sweep has run; I hold no lease',
    'STATUS: blocked: waiting on the radio sweep on stbv1+ (execution ace72ddf), which gates step 2',
  ];
  for (const w of waits) { const f = blockedHonestyOf(w); assert.ok(f?.running.length, w); assert.match(blockedHonestyMessage(f), /restate it as `STATUS: (?:running|waiting):/); }
  assert.match(blockedHonestyMessage(blockedHonestyOf(waits[0])), /restate it as `STATUS: running:/, 'own background job: running');
  assert.match(blockedHonestyMessage(blockedHonestyOf(waits[2])), /restate it as `STATUS: waiting:/, 'lease held by another session: waiting');
  const noTried = blockedHonestyOf('STATUS: blocked: signed-out S21x, needs a verified-valid login (owner/manager)');
  assert.deepEqual(noTried.running, []); assert.deepEqual(noTried.missing, ['tried:', 'need:']);
  assert.match(blockedHonestyMessage(noTried), /lacks tried: and need:/);
  assert.equal(blockedHonestyOf('STATUS: blocked: stb3 IR dongle not enumerated on vpt-pi1 (no /dev/lirc-stb3) · tried: host recovery, hub-port reset, power cycle under lease · need: the owner replugs the dongle (bug-96551a80) · closing review: docs none needed'), null);
  assert.equal(blockedHonestyOf('STATUS: waiting: integration int-1a1cc61deccbb0995'), null, 'only blocked lines');
  assert.equal(blockedHonestyOf('STATUS: done — x · goal: achieved · evidence: int-1a1cc61deccbb0995'), null);
  // false-catch guards from the replay: "no bug is queued" and "no integration is pending" are not a queued lease
  assert.equal(blockedHonestyOf('STATUS: blocked: no integration is pending and no bug is queued for the next pick; lease run needed · tried: triage · need: the manager restarts the loop'), null);
});
test('done-check (I): blocked is dry by default (journal only), live sends once per line', async (t) => {
  const line = 'STATUS: blocked: waiting on the radio sweeps (background b4q6r4fh1)';
  const mk = (blockedMode) => { const dir = tmp('blocked-'), sent = []; const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('x'); }, listDone: async () => [], listBlocked: async () => [{ name: 'content-stb', text: line }], blockedMode: () => blockedMode, mode: () => 'live', log: { error() {} }, pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), send: async (n, x) => { sent.push([n, x]); } }); return { w, sent }; };
  const dry = mk('dry'); await dry.w.tick(); assert.equal(dry.sent.length, 0);
  const live = mk('live'); await live.w.tick(); await live.w.tick();
  assert.equal(live.sent.length, 1); assert.match(live.sent[0][1], /restate it as `STATUS: running:/);
});

// harness-status-table (owner 2026-11-11): `running` is a known, non-finished, non-escalated state; an unknown word is sent back naming the seven
import { unknownStatusWordOf, unknownStatusWordMessage, SEVEN_WORDS } from '../status-honesty.js';
import { classifyStall as cs, statusLine as sl } from '../stall.js';
test('stall.js: `running` is parsed, never a finished turn and never an escalation; with a job ref it is a watched own job', () => {
  const pane = (line) => ['Working.', line, '✻ Baked for 1m', '─'.repeat(40), '❯ ', '─'.repeat(40), '  ⏵⏵ bypass permissions on'];
  assert.equal(sl(['x', 'STATUS: running: replay sweep on vpt-mf1/device5 — VOD left']).kind, 'running');
  const a = cs({ plain: pane('STATUS: running: replay sweep on vpt-mf1/device5 under lease ad7984e6 — VOD and recording left'), raw: [], state: 'done' });
  assert.equal(a.status, 'running'); assert.equal(a.case, 'background_wait'); assert.equal(a.answer, null);
  const b = cs({ plain: pane('STATUS: running: pid 4242, log /tmp/run.log — the suite'), raw: [], state: 'done' });
  assert.equal(b.status, 'running'); assert.equal(b.case, 'own_job_wait');
});
test('an unknown STATUS word is sent back naming the seven words; the seven, the tolerated replies and a done alias are not', () => {
  const f = unknownStatusWordOf('Notes.\nSTATUS: finalizing — x');
  assert.equal(f.word, 'finalizing');
  const m = unknownStatusWordMessage(f);
  for (const w of SEVEN_WORDS) assert.ok(m.includes(w), w);
  for (const w of [...SEVEN_WORDS, 'acknowledged', 'handoff', 'ok', 'shipped']) assert.equal(unknownStatusWordOf(`STATUS: ${w}: x`), null, w);
  assert.equal(unknownStatusWordOf('no status here'), null);
});

// (J) a done line while the harness sees a running / waiting fact (stop-state.js): dry journals, live sends once and the goal question is not asked
test('done-check (J): done while a lane request is open is told it is waiting (live, once); dry only journals', async () => {
  const mk = (stateMode) => { const sent = []; const w = createDoneCheck({ stateDir: tmp('doneJ-'), git: async () => { throw new Error('x'); }, listDone: async () => [{ name: 'kpi', cwd: '/nowhere', text: 'STATUS: done — x merged · goal: achieved · evidence: int-1a1cc76f2cfaa4a04 · closing review: docs none needed · leftovers none · unverified none · bugs: none' }],
    stopFacts: async () => ({ bgJobs: 0, integrations: ['int-1a1cc7e0de12c0e88'], tickets: [], workers: [], timeMs: null }), stateMode: () => stateMode, mode: () => 'live', log: { error() {} },
    pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), send: async (n, x) => { sent.push([n, x]); } }); return { w, sent }; };
  const dry = mk('dry'); await dry.w.tick(); assert.equal(dry.sent.length, 0);
  const live = mk('live'); await live.w.tick(); await live.w.tick();
  assert.equal(live.sent.length, 1); assert.match(live.sent[0][1], /your STATUS says done, but the harness sees integration int-1a1cc7e0de12c0e88: that is waiting, not done/);
});

test('the goal-first / verification-last rule (docs/GOAL-RULE.md) is verbatim in the cbsession preamble, the MAC-HOOK snippet and REFERENCE; the sheet carries the short form and the pointer', async () => {
  const { readFileSync } = await import('node:fs');
  const ROOT = join(import.meta.dirname, '..');
  const norm = (x) => x.replace(/\s+/g, ' ').trim();
  const rule = norm(readFileSync(join(ROOT, 'docs/GOAL-RULE.md'), 'utf8'));
  assert.match(rule, /Time box/); assert.match(rule, /Verification:/);
  for (const f of ['scripts/cbsession', 'docs/MAC-HOOK.md', 'docs/REFERENCE.md']) assert.ok(norm(readFileSync(join(ROOT, f), 'utf8')).includes(rule), f);
  // the sheet is the short form (owner 2026-12-04): the rule in a few lines, not the whole doc
  const sheet = norm(readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'));
  assert.match(sheet, /Goal first, verification last/);
  assert.match(sheet, /Time box/); assert.match(sheet, /Verification:/); assert.match(sheet, /Done when:/);
  assert.match(sheet, /docs\/GOAL-RULE\.md/);
});

// goal first, verification last: Verification block per stored Done-when line, time box (docs/GOAL-RULE.md)
import { readFileSync } from 'node:fs';
import { verificationRowsOf, verificationOf, verificationMessage, timeBoxOf, timeBoxWakeMessage } from '../status-honesty.js';
const PARTS = ['merged and deployed', 'bug-1 resolved', 'replay: 26 caught'];
const V = (rows, st = 'STATUS: done — x · goal: achieved · evidence: int-1a1cc905977d8c7a9 · closing review: docs none needed · leftovers none · unverified none · bugs: none') => `Done.\n\nVerification:\n${rows.join('\n')}\n\n${st}`;
test('Verification: one row per stored Done-when line, same count and numbering, all pass; fail / not checked / missing / extra rows are refused; rows are counted', () => {
  const ok = verificationOf(V(['1. pass — int-1a1cc905977d8c7a9', '2. pass — bug-1 resolved', '3. pass — replay run']), PARTS);
  assert.deepEqual([ok.ok, ok.passed, ok.total], [true, 3, 3]);
  const bad = verificationOf(V(['1. pass — x', '2. fail — still open', '3. not checked — no device']), PARTS);
  assert.equal(bad.ok, false); assert.equal(bad.passed, 1); assert.match(bad.problems.join(' '), /row 2 is fail.*row 3 is not checked/);
  assert.match(verificationOf(V(['1. pass — x', '2. pass — y']), PARTS).problems.join(' '), /row 3 is missing/);
  assert.match(verificationOf(V(['1. pass — x', '2. pass — y', '3. pass — z', '4. pass — extra']), PARTS).problems.join(' '), /row 4 has no Done-when line/);
  assert.match(verificationOf('Done.\nSTATUS: done — x', PARTS).problems[0], /no `Verification:` block/);
  assert.equal(verificationOf(V(['1. pass — x', '2. dropped by owner — y', '3. pass — z']), PARTS).ok, true, 'a row the owner dropped counts');
  assert.equal(verificationOf('Done.\nSTATUS: failed — goal not achieved: x · tried: y', PARTS), null, 'only a done line');
  assert.equal(verificationOf(V(['1. pass']), []), null, 'no stored lines: nothing to check');
  assert.match(verificationMessage(bad, PARTS), /1 of 3 rows pass/);
});
test('time box parse and wake text', () => {
  assert.equal(timeBoxOf('Goal: x\nTime box: 2 h\n'), 2 * 3600e3); assert.equal(timeBoxOf('Time box: 90 min'), 90 * 60e3); assert.equal(timeBoxOf('time box: 6h'), 6 * 3600e3);
  assert.equal(timeBoxOf('no box'), null); assert.match(timeBoxWakeMessage(120 * 60e3), /Time box reached \(120 min\).*failed.*needs-manager/);
});
test('done-check (K)/(L): done without a complete Verification is sent back once and rows journalled; all pass skips the goal question; the time box wakes once (dry journals), then one manager item', async () => {
  const entry = { goal: 'ship it', parts: PARTS, timeBoxMs: 3600e3, at: new Date(Date.now() - 2 * 3600e3).toISOString() };
  const asked = []; const goalGate = { forget: async () => {}, evaluate: async (x) => { if (!x.verified) asked.push(x.name); return null; }, sent: async () => {} };
  const mk = (text, boxMode = 'live', sessions = [], draftNow = async () => false) => { const sent = [], events = []; const dir = tmp('doneK-'); let t = Date.now();
    const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('x'); }, listDone: async () => [{ name: 'k', cwd: '/nowhere', text }], goalGate, goalEntryOf: () => entry, timeBoxMode: () => boxMode, draftNow, listSessions: async () => sessions, now: () => t, mode: () => 'live', log: { error() {} },
      pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), send: async (n, x) => { sent.push([n, x]); }, record: async (e) => { events.push(e); } }); return { w, sent, events, adv: (ms) => { t += ms; }, dir }; };
  const bad = mk(V(['1. pass — x', '2. fail — y', '3. pass — z']), 'off'); await bad.w.tick(); await bad.w.tick();
  assert.equal(bad.sent.length, 1); assert.match(bad.sent[0][1], /needs a `Verification:` block.*row 2 is fail.*2 of 3 rows pass/);
  assert.match(readFileSync(join(bad.dir, 'done-check.jsonl'), 'utf8'), /"verification":\{"passed":2,"total":3\}/);
  const good = mk(V(['1. pass — int-1a1cc905977d8c7a9', '2. pass — bug-1 resolved', '3. pass — replay run']), 'off'); const r = await good.w.tick();
  assert.equal(good.sent.length, 0); assert.ok(r.goalCheck.accepted.includes('k') && !asked.includes('k'), 'verified: the goal question is not asked');
  const idle = 'STATUS: running: pid 4242 — the suite';
  const tb = mk(idle, 'live', [{ name: 'k', working: false, text: idle }]); await tb.w.tick(); await tb.w.tick();
  assert.equal(tb.sent.filter(([, x]) => /Time box reached/.test(x)).length, 1);
  tb.adv(31 * 60e3); await tb.w.tick();
  assert.equal(tb.events.filter((e) => e.key === 'time-box:k').length, 1, 'a manager item, never a close');
  // bug-d84aa71b: a finished session is never woken, nor is a pane whose input box holds a draft (cached flag false, live pane read says draft)
  const fin = 'STATUS: done — x'; const dn = mk(fin, 'live', [{ name: 'k', working: false, text: fin }]); await dn.w.tick(); await dn.w.tick();
  assert.equal(dn.sent.filter(([, x]) => /Time box reached/.test(x)).length, 0, 'done session: no time-box text');
  const dr = mk(idle, 'live', [{ name: 'k', working: false, text: idle }], async () => true); await dr.w.tick(); await dr.w.tick();
  assert.equal(dr.sent.filter(([, x]) => /Time box reached/.test(x)).length, 0, 'non-empty input box: nothing typed');
  assert.match(readFileSync(join(dr.dir, 'done-check.jsonl'), 'utf8'), /skipped-draft/);
  const dry = mk(idle, 'dry', [{ name: 'k', working: false, text: idle }]); await dry.w.tick();
  assert.equal(dry.sent.filter(([, x]) => /Time box reached/.test(x)).length, 0); assert.match(readFileSync(join(dry.dir, 'done-check.jsonl'), 'utf8'), /"timeBox":"reached"/);
});

// failed is not an ending (owner 2026-11-12): a failed line carries cause: and plan:
import { failedHonestyOf, failedHonestyMessage } from '../status-honesty.js';
test('failedHonestyOf: a failed line without cause: / plan: is caught; a complete one and other words are not', () => {
  const bare = failedHonestyOf('STATUS: failed — goal not achieved: empty wakes 54% against 25% · tried: four wake rules · closing review: docs none · plan: nothing');
  assert.deepEqual(bare.missing, ['cause:', 'plan:'], 'a plan: after the closing review does not count');
  assert.match(failedHonestyMessage(bare), /lacks cause: and plan:/);
  assert.match(failedHonestyMessage(bare), /Failing is not an ending/);
  assert.deepEqual(failedHonestyOf('STATUS: failed — goal not achieved: x').missing, ['tried:', 'cause:', 'plan:']);
  assert.equal(failedHonestyOf('STATUS: failed — goal not achieved: 54% against 25% · tried: four rules · cause: 60 of 109 empty wakes are asks stops the manager reads and leaves (replay 2026-11-11) · plan: a rules table per stop class, built by me, replay first'), null);
  assert.equal(failedHonestyOf('STATUS: blocked: x · tried: y · need: z'), null);
  assert.equal(failedHonestyOf('STATUS: done — x · goal: achieved · evidence: int-1a1cc61deccbb0995'), null);
});
test('done-check (I): a failed line without cause: / plan: is sent back once when blockedCheck is live, journalled when dry', async () => {
  const line = 'STATUS: failed — goal not achieved: anchor not valid on stb4 · tried: 5 goto runs';
  const mk = (blockedMode, text = line) => { const dir = tmp('failed-'), sent = []; const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('x'); }, listDone: async () => [], listBlocked: async () => [{ name: 'content-stb', text }], blockedMode: () => blockedMode, mode: () => 'live', log: { error() {} }, pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), send: async (n, x) => { sent.push([n, x]); } }); return { w, sent, dir }; };
  const dry = mk('dry'); await dry.w.tick(); assert.equal(dry.sent.length, 0);
  assert.match(readFileSync(join(dry.dir, 'done-check.jsonl'), 'utf8'), /"failedHonesty":"lacks cause: plan:/);
  const live = mk('live'); await live.w.tick(); await live.w.tick();
  assert.equal(live.sent.length, 1); assert.match(live.sent[0][1], /your STATUS is failed, but it lacks cause: and plan:/);
  const good = mk('live', line + ' · cause: the stb4 anchor frame predates the firmware update (frame 2026-11-02 vs build 11-09) · plan: recapture the anchor under lease, then rerun'); await good.w.tick();
  assert.equal(good.sent.length, 0);
});

// a machine message is never a goal (2026-11-12)
import { createGoalStore } from '../goal-check.js';
import { writeFileSync } from 'node:fs';
test('goal store: hook feedback, a notification or an image marker is not a goal; a stored one is replaced by the first real prompt', () => {
  for (const junk of ['Stop hook feedback:\nStatus check: your done line lacks goal', '<task-notification>\n<task-id>x</task-id>', '[Image: source: /private/tmp/x.png]', 'This session is being continued from a previous conversation']) assert.equal(goalOf(junk), '', junk);
  const dir = tmp('goalstore-'), store = createGoalStore({ stateDir: dir });
  assert.equal(store.capture('mac:t208', 'Stop hook feedback:\nStatus check', 'mac-first-prompt'), null);
  writeFileSync(join(dir, 'goals.json'), JSON.stringify({ 'mac:t208': { goal: 'Stop hook feedback:', parts: [], source: 'mac-first-prompt' } }));
  const e = store.capture('mac:t208', 'Build the radio, replay and VOD functional scripts and prove one run of each on stbv1.', 'mac-first-prompt');
  assert.match(e.goal, /^Build the radio, replay and VOD functional scripts/);
  assert.match(store.capture('mac:t208', 'pause the 5 nightly deployments until we fix', 'mac-first-prompt').goal, /^Build the radio/, 'a later side request does not replace the goal');
});

// done only with nothing open (owner 2026-11-12)
import { doneWithOpenOf, doneWithOpenMessage } from '../status-honesty.js';
test('doneWithOpenOf: filed leftovers or an unverified list hold a done line; leftovers none + unverified none does not', () => {
  const head = 'STATUS: done — harness rules merged · goal: achieved · evidence: int-1a1ceef9ed9027539 · closing review: docs TASK-239';
  assert.equal(doneWithOpenOf(head + ' · leftovers none · unverified none · bugs: none'), null);
  assert.equal(doneWithOpenOf(head + ' · leftovers none · unverified none · bugs: reported bug-aaaaaaaa'), null, 'a reported bug outside the task does not hold the line');
  const a = doneWithOpenOf(head + ' · leftovers bug-67c65223, bug-04d3f3c9 · unverified: Mac guard hook not installed, live wake share · bugs: fixed bug-ceb8ffff');
  assert.deepEqual(a.open, ['leftovers: bug-67c65223, bug-04d3f3c9', 'unverified: Mac guard hook not installed, live wake share']); assert.equal(a.ids, 2);
  assert.match(doneWithOpenMessage(a), /done is only for a task with nothing open/);
  assert.equal(doneWithOpenOf('STATUS: waiting: integration int-1a1cc61deccbb0995'), null);
  assert.equal(doneWithOpenOf('STATUS: done — x'), null, 'no closing review: check (C) speaks');
});
test('done-check (N): a done line with an unverified list is sent back once and is not asked the goal question', async () => {
  const line = 'STATUS: done — rules merged · goal: achieved · evidence: int-1a1ceef9ed9027539 · closing review: docs none needed · leftovers none · unverified: the live row · bugs: none';
  const sent = [];
  const w = createDoneCheck({ stateDir: tmp('doneN-'), git: async () => { throw new Error('x'); }, listDone: async () => [{ name: 'kpi', cwd: '/nowhere', text: line }], mode: () => 'live', log: { error() {} },
    pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), send: async (n, x) => { sent.push([n, x]); },
    goalGate: { forget: async () => {}, evaluate: async () => ({ kind: 'ask', message: 'Goal check: Goal as given: x' }), sent: async () => {} } });
  await w.tick(); await w.tick();
  assert.equal(sent.length, 1, JSON.stringify(sent)); assert.match(sent[0][1], /lists unverified: the live row/);
});

test('Verification rows: a row wrapped in the pane is one row; evidenced pass rows are the evidence of "all Done-when lines pass" (bugs-fix-first, 2026-11-12)', () => {
  const pane = [
    'Verification:',
    '  1. pass — canonical sentence at AGENTS.md:43, scripts/cbsession:114 and docs/MAC-HOOK.md:142, merged',
    '     (int-1a1cb947d679920d3, ef4eff8af74f); test/found-bugs-enforce.test.js passes.',
    '  2. pass — scripts/found-bug exits 2 without --why-not-fixed (test/found-bug-cli.test.js asserts it).',
    '     Merged as int-1a1cb9aefe7683ba4 (44f549ffa5f5).',
    '  3. pass — reported counts: 206 open real bugs, 94 distinct filers.',
    '',
    '  goal: achieved · evidence: these are API reads, commits, integration ids and test runs.',
    '',
    '  STATUS: done — all three Done-when lines pass · closing review: docs AGENTS.md · leftovers none · unverified none · bugs: none',
  ].join('\n');
  const rows = verificationRowsOf(pane);
  assert.deepEqual(rows.map((r) => `${r.n}${r.verdict}`), ['1pass', '2pass', '3pass']);
  assert.match(rows[1].text, /int-1a1cb9aefe7683ba4/);
  assert.equal(proofWithoutEvidenceOf(pane), null);
  assert.ok(proofWithoutEvidenceOf('Verification:\n1. pass — looked fine\n\nSTATUS: done — all Done-when lines pass · bugs: none'), 'pass rows with no reference are no evidence');
  assert.equal(verificationRowsOf('Verification:\n1. pass — a\n2. fail — b\nsome prose\n3. pass — c').length, 2, 'an unindented line still ends the block');
});

test('done-check reads the long closing text: a Verification block longer than the 16-line excerpt is found (harness-pass2-opus, 2026-11-12)', async () => {
  const { closingTextOf } = await import('../done-check.js');
  const rows = ['  Verification:'];
  for (let n = 1; n <= 6; n++) rows.push(`  ${n}. pass — part ${n}: status-honesty.js:${n}0; int-1a1cf632e7f3ccd5${n}; replay with the leases held at the`, '     time, 17 restarts or stops, 5 refused, all of them real by hand against', '     the registry events of the day.');
  rows.push('', '  STATUS: done — all six parts live · goal: achieved · evidence: int-1a1cf632e7f3ccd57 · closing review: docs REFERENCE.md ·', '  leftovers none · unverified none · bugs: none');
  const closing = rows.join('\n'), excerpt = rows.slice(-16).join('\n');
  const parts = ['one', 'two', 'three', 'four', 'five', 'six'];
  assert.equal(verificationOf(excerpt, parts).ok, false, 'the 16-line excerpt has lost the header');
  assert.equal(closingTextOf({ excerpt, closing }), closing);
  assert.equal(verificationOf(closingTextOf({ excerpt, closing }), parts).ok, true);
  assert.equal(closingTextOf({ excerpt }), excerpt, 'no long text: the excerpt');
  assert.equal(closingTextOf(null), '');
});

test('goal achieved + all-pass Verification + reported bug id: a mentioned failed run is not done-but-failed (bug-6b6e6440)', () => {
  const v = (n) => `Verification:\n1. pass — run 7f503fec\n2. ${n} — x\n\n`;
  const line = 'STATUS: done — fixed; the r5 run failed 3/3 and could not start, filed out of scope · goal: achieved · evidence: run 7f503fec · bugs: reported bug-9a737e9b';
  assert.equal(doneButFailedOf(v('pass') + line, 'fix the thing'), null);
  assert.ok(doneButFailedOf(v('fail') + line, 'fix the thing'), 'a failing row still fires');
  assert.ok(doneButFailedOf(line, 'fix the thing'), 'no Verification block still fires');
  assert.ok(doneButFailedOf(v('pass') + line.replace('could not start', 'goal not achieved'), 'fix the thing'), 'goal not achieved still fires');
  assert.ok(doneButFailedOf(v('pass') + line.replace(' · goal: achieved', '').replace('bug-9a737e9b', 'none'), 'fix the thing'));
});

// suggestion 13 (2026-12-03): the word after the number is the verdict only when a separator follows it; a label-first row
// `<n>. <label>: pass — <evidence>` reads the verdict after the label (a label starting "Failed ..." read as fail before).
test('verification rows: a label-first row reads its verdict after the label, a label starting with Failed is not a fail', () => {
  const rows = verificationRowsOf('Verification:\n1. Failed opener writes are logged (suggestion 1): pass. Merged at c29f4b6161ab\n2. Notices about zz- sessions: pass — live check\n3. pass — the plain form\n4. fail: still red\n5. pass ok\n6. Failing tests on main: not checked — the run has not started');
  assert.deepEqual(rows.map((r) => [r.n, r.verdict]), [[1, 'pass'], [2, 'pass'], [3, 'pass'], [4, 'fail'], [5, 'pass'], [6, 'not checked']]);
  assert.match(rows[0].text, /^Failed opener writes are logged \(suggestion 1\): Merged at c29f4b6161ab$/, 'the label stays in the evidence');
  assert.deepEqual(verificationRowsOf('Verification:\n1. failing tests were fixed\n2. pass — b').map((r) => r.n), [2], 'a row with no verdict is not read as a fail');
});

test('goalOf: a sentence wrapped over several lines is the whole first paragraph (session modelB, 2026-12-06)', () => {
  const p = 'read \n  ~/handovers/next-pi4-2G-modelB-handover.md \nand explain in short if you underetsnad the goal of thsis rpi4-modelB';
  assert.equal(goalOf(p), 'read ~/handovers/next-pi4-2G-modelB-handover.md and explain in short if you underetsnad the goal of thsis rpi4-modelB');
  assert.equal(goalOf('read\nthe handover and explain it'), 'read the handover and explain it', 'a short first line takes the next');
  assert.equal(goalOf('Fix the top bar\nIt overlaps on 390px.'), 'Fix the top bar', 'a complete first sentence is not continued');
  assert.equal(goalOf('# Read the handover\nand explain it'), 'Read the handover', 'a heading is its own line');
  assert.equal(goalOf('read ~/handovers/x.md\nDone when:\n1. explained'), 'read ~/handovers/x.md', 'a label ends the paragraph');
});

// A reply that only answers questions may attach a note after none (suggestion 3, session harness-ping, 2026-12-06).
test('doneWithOpenOf: answerOnly accepts a note after none; a work line and a non-none list still hold the line', () => {
  const head = 'STATUS: done — explained · closing review: docs none needed · leftovers none · unverified ';
  const note = 'none (the figures are quoted, not re-measured, and are not part of the explanation) · bugs: none';
  assert.ok(doneWithOpenOf(head + note), 'a work line keeps the strict rule');
  assert.equal(doneWithOpenOf(head + note, { answerOnly: true }), null);
  assert.equal(doneWithOpenOf(head + 'none (checked: all three live) · bugs: none', { answerOnly: true }), null);
  assert.ok(doneWithOpenOf(head + 'live Pi state not checked · bugs: none', { answerOnly: true }), 'a non-none list is still open');
  assert.ok(doneWithOpenOf('STATUS: done — x · closing review: docs none needed · leftovers bug-1a2b3c4d · unverified none · bugs: none', { answerOnly: true }), 'a listed id in leftovers is work');
});
test('doneWithOpenOf: a self-review note after `unverified none` is its own part, not an open item', () => {
  assert.equal(doneWithOpenOf('STATUS: done · closing review: leftovers none · unverified none · self-review: read the diff; nothing else reads it'), null);
  assert.equal(doneWithOpenOf('STATUS: done · closing review: leftovers none · self-review: read the diff · unverified none'), null);
  assert.ok(doneWithOpenOf('STATUS: done · closing review: leftovers none · unverified the phone layout · self-review: read the diff'));
});
