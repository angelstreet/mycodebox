import { modelProvider as dsProvider } from '../public/state.js';
import { providerOfModel as dsUsageProvider } from '../public/usage.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { displayState, displayStateOf, STATE_RANK, STATE_LABEL, isRoutineAlert } from '../public/state.js';

test('displayState: no status -> offline', () => {
  assert.equal(displayState(undefined), 'offline');
  assert.equal(displayState(null), 'offline');
  assert.equal(displayState({}), 'offline');
  assert.equal(displayState({ state: '' }), 'offline');
});

test('displayState: passes the raw state through when there is no deployWait', () => {
  for (const s of ['waiting', 'working', 'done', 'idle', 'offline']) {
    assert.equal(displayState({ state: s }), s, `state: ${s}`);
  }
});

test('displayState: a deployWait turns working/done/idle into deploy; waiting/offline win', () => {
  assert.equal(displayState({ state: 'working', deployWait: { id: 'd1', text: 'queued' } }), 'deploy');
  assert.equal(displayState({ state: 'done',    deployWait: { id: 'd1', text: 'queued' } }), 'deploy');
  assert.equal(displayState({ state: 'idle',    deployWait: { id: 'd1', text: 'queued' } }), 'deploy');
  // a live needs-you prompt is louder than the deploy hint
  assert.equal(displayState({ state: 'waiting', deployWait: { id: 'd1', text: 'queued' } }), 'waiting');
  // offline stays offline (no badge, no card)
  assert.equal(displayState({ state: 'offline', deployWait: { id: 'd1', text: 'queued' } }), 'offline');
});

test('displayState: null / missing deployWait keeps the raw state', () => {
  assert.equal(displayState({ state: 'working', deployWait: null }), 'working');
  assert.equal(displayState({ state: 'working' }), 'working');
});

test('displayStateOf: looks the session up in the status map', () => {
  const m = {
    a: { state: 'working' },
    b: { state: 'working', deployWait: { id: 'd2', text: 'awaiting' } },
    c: { state: 'waiting', deployWait: { id: 'd3', text: 'queued' } },
  };
  assert.equal(displayStateOf('a', m), 'working');
  assert.equal(displayStateOf('b', m), 'deploy');
  assert.equal(displayStateOf('c', m), 'waiting');
  assert.equal(displayStateOf('missing', m), 'offline');
  assert.equal(displayStateOf('missing', undefined), 'offline');
});

test('STATE_RANK: waiting < manager < deploy < done < working < idle < offline', () => {
  // the order is what the urgency sort uses; a deploy-wait session sorts above done/working/idle
  // but below a live needs-you prompt. 'manager' sits next to it: both wait on someone else, not on the owner's answer.
  assert.ok(STATE_RANK.waiting < STATE_RANK.manager);
  assert.ok(STATE_RANK.manager < STATE_RANK.deploy);
  assert.ok(STATE_RANK.waiting < STATE_RANK.deploy);
  assert.ok(STATE_RANK.deploy < STATE_RANK.done);
  assert.ok(STATE_RANK.done < STATE_RANK.working);
  assert.ok(STATE_RANK.working < STATE_RANK.idle);
  assert.ok(STATE_RANK.idle < STATE_RANK.offline);
});

test('needs_manager: a STATUS needs-manager stop shows as manager (its own LED), never as the blue done (2026-10-20)', () => {
  const st = (s, extra = {}) => ({ state: s, stall: { case: 'needs_manager', ...extra } });
  assert.equal(displayState(st('done')), 'manager', 'the bug: this used to read as done');
  assert.equal(displayState(st('idle')), 'manager');
  assert.equal(STATE_LABEL.manager, 'manager', 'the label, not "needs you"');
  assert.notEqual(STATE_LABEL.manager, STATE_LABEL.waiting, 'a manager stop is never an owner ask');
  // a live needs-you prompt and an offline session keep their real state
  assert.equal(displayState(st('waiting')), 'waiting');
  assert.equal(displayState(st('offline')), 'offline');
  // a plain done / needs-owner stop is untouched
  assert.equal(displayState({ state: 'done', stall: { case: 'done' } }), 'done');
  assert.equal(displayState({ state: 'done', stall: { case: 'owner_decision' } }), 'done');
  // the manager state wins over the violet deploy display, so the two never fight over one session
  assert.equal(displayState({ state: 'done', stall: { case: 'needs_manager' }, deployWait: { kind: 'requested', id: '1' } }), 'manager');
  // no stall row at all: the old behaviour
  assert.equal(displayState({ state: 'done' }), 'done');
});

test('STATE_LABEL: every state the UI shows, including a "waiting deploy" for the chip', () => {
  assert.equal(STATE_LABEL.waiting, 'needs you');
  assert.equal(STATE_LABEL.deploy, 'waiting deploy');
  assert.equal(STATE_LABEL.working, 'working');
  assert.equal(STATE_LABEL.done, 'done');
  assert.equal(STATE_LABEL.idle, 'idle');
  assert.equal(STATE_LABEL.offline, 'offline');
});

test('isRoutineAlert: deploy started/done with a ghosty-deploy- tag is routine', () => {
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt frontend started' }), true);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt frontend done' }), true);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy prod api done' }), true);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy staging backend started' }), true);
});

test('isRoutineAlert: a plain done with a version suffix is routine, with skipped hosts it counts', () => {
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt server done (v1.2.3)' }), true);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt host done (v1.2.3), 1 host(s) skipped' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt host done, 1 host(s) skipped' }), false);
});

test('isRoutineAlert: deploy failed / skipped / orphaned / approval still count', () => {
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt frontend failed' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt frontend done, 2 host(s) skipped' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt frontend orphaned' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy needs approval: prod api' }), false);
});

test('isRoutineAlert: non-deploy alerts always count (any tag, any title)', () => {
  assert.equal(isRoutineAlert({ tag: 'ghosty-ask', title: 'codebox asks you to pick a model' }), false);
  assert.equal(isRoutineAlert({ tag: undefined, title: 'codebox needs you' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-quota', title: 'codebox quota at 92%' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-credits', title: 'OpenRouter credit is low ($2.10)' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-disk', title: 'disk almost full on /var' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-held', title: 'session held: waiting for owner' }), false);
});

test('isRoutineAlert: ghosty-deploy-* tag with a non-routine title still counts', () => {
  // belt-and-braces: an unrelated deploy-classified alert must not be silenced by the prefix alone
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy node1-vpt frontend running' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-d42', title: 'deploy approval expired' }), false);
});

test('isRoutineAlert: missing / wrong-typed tag or title is safe (returns false)', () => {
  assert.equal(isRoutineAlert(undefined), false);
  assert.equal(isRoutineAlert(null), false);
  assert.equal(isRoutineAlert({}), false);
  assert.equal(isRoutineAlert({ tag: null, title: 'deploy x y started' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-x', title: undefined }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-x', title: '' }), false);
  assert.equal(isRoutineAlert({ tag: 'ghosty-deploy-x', title: 123 }), false);
  // tag without the deploy prefix -> never routine even if the title looks routine
  assert.equal(isRoutineAlert({ tag: 'deploy-x', title: 'deploy x y started' }), false);
  assert.equal(isRoutineAlert({ tag: '', title: 'deploy x y started' }), false);
});
test('displayState: a deployWait of kind "said" (only the agent\'s words) does not make the session violet', () => {
  assert.equal(displayState({ state: 'done', deployWait: { kind: 'said' } }), 'done');
  assert.equal(displayState({ state: 'done', deployWait: { kind: 'requested', id: '1' } }), 'deploy');
  assert.equal(displayState({ state: 'done', deployWait: { kind: 'waiter' } }), 'deploy');
});

test('displayState: a done session waiting on a loop / wakeup / background work shows as working (green)', () => {
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 0, crons: 1 } }), 'working');
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 2, crons: 0 } }), 'working');
  assert.equal(displayState({ state: 'done', stall: { case: 'background_wait' } }), 'working');
});

test('displayState: a plain done session stays done; loop signals do not touch other states', () => {
  assert.equal(displayState({ state: 'done' }), 'done');
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 0, crons: 0 }, stall: { case: 'done' } }), 'done');
  assert.equal(displayState({ state: 'idle', reporter: { crons: 1 } }), 'idle');
  assert.equal(displayState({ state: 'waiting', reporter: { crons: 1 } }), 'waiting');
  assert.equal(displayState({ state: 'done', reporter: { crons: 1 }, deployWait: { id: 'd1' } }), 'deploy');
});

test('displayState: a done session with a MiniMax/Codex background footer (paneBackground) shows as working (green)', () => {
  assert.equal(displayState({ state: 'done', paneBackground: true }), 'working');
  // same signal on idle keeps the old "idle stays idle" rule (the cron / bg work is not active work)
  assert.equal(displayState({ state: 'idle', paneBackground: true }), 'idle');
});

test('displayState: a pane running a script-wrapped `claude -p` / `sleep` (scriptBusy) shows as working, not idle', () => {
  assert.equal(displayState({ state: 'idle', scriptBusy: true }), 'working');
  assert.equal(displayState({ state: 'done', scriptBusy: true }), 'working');
  // without the signal, the raw state passes through
  assert.equal(displayState({ state: 'idle' }), 'idle');
  assert.equal(displayState({ state: 'idle', scriptBusy: false }), 'idle');
});

test('displayState: scriptBusy does not override waiting / deploy / offline', () => {
  // a live needs-you prompt always wins
  assert.equal(displayState({ state: 'waiting', scriptBusy: true }), 'waiting');
  // a queued deploy is still violet
  assert.equal(displayState({ state: 'idle', scriptBusy: true, deployWait: { id: 'd1' } }), 'deploy');
  // offline stays offline
  assert.equal(displayState({ state: 'offline', scriptBusy: true }), 'offline');
});

test('displayState: a done turn whose STATUS is "waiting" on its own job reads as working, not done', () => {
  const w = (over) => ({ state: 'done', stall: { status: 'waiting', case: 'waiting_deploy', question: "Sonnet worker's full test run on v2/r13c-wire", ...over } });
  assert.equal(displayState(w({})), 'working');
  assert.equal(displayState({ state: 'done', stall: { case: 'own_job_wait' } }), 'working');
  assert.equal(displayState(w({ question: 'the owner go-ahead' })), 'waiting');
  assert.equal(displayState(w({ deployHint: { id: 'd-42' } })), 'working');
});

test('displayState: a wait on the session\'s own merged/deployed integration shows done, with no AI turn (owner 2026-12-08)', () => {
  const lane = (state) => ({ state: 'done', stall: { status: 'waiting', case: 'own_job_wait' }, waitLane: { id: 'int-1a25', state } });
  // the routine success states: the harness does not wake the session for these, so the card reads done by itself
  for (const state of ['merged', 'deployed', 'merged_ci_superseded']) assert.equal(displayState(lane(state)), 'done', state);
  // a lane that is not settled (still running, returned, failed) keeps the old green wait rule
  for (const state of ['queued', 'running', 'returned', 'deploy_failed', 'merged_ci_red', 'cancelled']) {
    assert.equal(displayState(lane(state)), 'working', state);
  }
  // the lane alone is not enough: it must be the stall's wait on its own job, not another session's merge
  assert.equal(displayState({ state: 'done', stall: { status: 'waiting', case: 'merge_wait' }, waitLane: { id: 'int-1a25', state: 'merged' } }), 'working');
  assert.equal(displayState({ state: 'done', stall: { status: 'waiting', case: 'waiting_deploy' }, waitLane: { id: 'int-1a25', state: 'merged' } }), 'working');
  // a live prompt, a real spinner and offline still win; a real queued deploy is still violet
  assert.equal(displayState({ ...lane('merged'), state: 'waiting' }), 'waiting');
  assert.equal(displayState({ ...lane('merged'), state: 'working' }), 'working');
  assert.equal(displayState({ ...lane('merged'), state: 'offline' }), 'offline');
  assert.equal(displayState({ ...lane('merged'), deployWait: { kind: 'requested', id: 'd1' } }), 'deploy');
  // no waitLane: the old rule (green) is unchanged
  assert.equal(displayState({ state: 'done', stall: { status: 'waiting', case: 'own_job_wait' } }), 'working');
});

test('displayState: waiting on another session\'s merge is not a blue done (owner 2026-11-28)', () => {
  const stall = { status: 'waiting', case: 'merge_wait', no_status: false, source: 'rule', question: "ghosty-sonnet-takeover's merge adding the intlog- prefix, which fixes the" };
  assert.equal(displayState({ state: 'done', stall }), 'working');
  // A real queued deploy stays violet; an owner wait is not done either. A guessed status is unchanged.
  assert.equal(displayState({ state: 'done', stall, deployWait: { kind: 'queued', id: 'd1' } }), 'deploy');
  assert.equal(displayState({ state: 'done', stall: { ...stall, question: 'your approval of the merge' } }), 'waiting');
  assert.equal(displayState({ state: 'done', stall: { ...stall, no_status: true } }), 'done');
});

test('an unresolved explicit wait never falls back to done, even before the stall row arrives', () => {
  const row = { state: 'done', lastTurn: { status: 'waiting', info: 'the scheduled job' } };
  assert.equal(displayState(row), 'working');
  const stall = { status: 'waiting', question: 'your reading after the check', no_status: false };
  assert.equal(displayState({ ...row, stall }), 'waiting');
  assert.equal(displayState({ ...row, stall: { ...stall, escalatedTo: 'manager' } }), 'working');
  assert.equal(displayState({ ...row, stall, starter: 'parent' }), 'starter');
  assert.equal(displayState({ ...row, stall, acceptedFinal: { at: 1 } }), 'done');
  assert.equal(displayState({ ...row, stall: { status: 'done', no_status: false } }), 'done');
});

test('displayState: an explicit STATUS: done outranks a stale reporter count; ambiguous or other closing lines do not', () => {
  const saidDone = { case: 'done', source: 'rule', no_status: false };
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 1, crons: 0 }, stall: saidDone }), 'done');
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 0, crons: 2 }, stall: saidDone }), 'done');
  // no STATUS line (a guessed done) or a pane signal: still working
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 1 }, stall: { case: 'done', source: 'ambiguous', no_status: true } }), 'working');
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 1 }, stall: { case: 'done' } }), 'working');
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 1 }, stall: saidDone, paneBackground: true }), 'working');
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 1 }, stall: saidDone, scriptBusy: true }), 'working');
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 1 }, stall: { case: 'background_wait', source: 'rule', no_status: false } }), 'working', 'STATUS: running stays green');
});

test('displayState: a closing STATUS: needs-owner / blocked / failed outranks a reporter background count and the background_wait stall; real process signals still count', () => {
  const turn = (status) => ({ at: 1, status, source: 'reporter' });
  const bg = { backgroundWork: 1, crons: 0 }, stall = { case: 'background_wait', source: 'rule', no_status: false };
  for (const st of ['done', 'needs-owner', 'needs-manager', 'blocked', 'failed']) {
    assert.notEqual(displayState({ state: 'done', reporter: bg, stall, lastTurn: turn(st) }), 'working', st);
  }
  // the live case: reporter says done, stall is the state-derived background_wait (source 'state'), 3 background tasks counted
  assert.equal(displayState({ state: 'done', reporter: { backgroundWork: 3, crons: 0 }, stall: { case: 'background_wait', source: 'state', no_status: false }, lastTurn: turn('done') }), 'done');
  assert.equal(displayState({ state: 'done', reporter: bg, stall, lastTurn: turn('needs-owner') }), 'done');
  assert.equal(displayState({ state: 'done', reporter: bg, stall, lastTurn: turn('running') }), 'working');   // running / waiting keep the old rule
  assert.equal(displayState({ state: 'done', reporter: bg, stall, lastTurn: turn('needs-owner'), paneBackground: true }), 'working');
});

test('displayState: a "1 shell" footer keeps a finished turn green, but not over a STATUS: done line', () => {
  const saidDone = { case: 'done', source: 'rule', no_status: false };
  assert.equal(displayState({ state: 'done', paneShell: true }), 'working');
  assert.equal(displayState({ state: 'done', paneShell: true, stall: saidDone }), 'done');
  assert.equal(displayState({ state: 'done', paneShell: true, lastTurn: { status: 'done', source: 'reporter' } }), 'done');
});

test('DeepSeek-Flash on the MiniMax plan counts as MiniMax', () => {
  for (const m of ['DeepSeek-Flash', 'minimax/DeepSeek-Flash', 'DeepSeek-Flash-1214']) {
    assert.equal(dsProvider(m), 'minimax');
    assert.equal(dsUsageProvider(m), 'minimax');
  }
  assert.equal(dsUsageProvider('deepseek/deepseek-v4.1-flash-1214'), 'openrouter');
});
