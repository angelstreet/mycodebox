// A suggestion approved twice (tester-e9538e9d11 suggestion 6) and the checklist mark on each send line (suggestion 7), 2026-11-30.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { dashboardHeaders } from './helpers/dashboard.js';
import { shortlist, promptOf, parseReply, dupMessage, createDupCheck, BUILT_WINDOW_MS } from '../dup-approved.js';
import { roundListText, checklistFields } from '../goal-check.js';
import { sessionMessage, reconsideredMessage } from '../suggestion-triage.js';
import { forManagerSession } from '../manager-owned.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

const NOW = 1_800_000_000_000, H = 3600_000;
const yes = (n, text, over = {}) => ({ n, text, answer: 'yes', answeredAt: NOW - H, ...over });
const LEDGER = {
  first: { items: [yes(4, 'List the exact lines the final report must use when a round starts.')] },
  old: { items: [yes(1, 'List the final report lines at round start.', { built: true, proof: { at: NOW - BUILT_WINDOW_MS - H }, answeredAt: NOW - 90 * H }),
    yes(2, 'Check the final report lines of a round.', { built: true, proof: { at: NOW - 2 * H } }),
    yes(3, 'Drop the final report lines.', { dropped: true }), { n: 5, text: 'final report lines', answer: 'no', answeredAt: NOW - H }] },
  later: { items: [yes(1, 'Show the final report lines of the round.', { answeredAt: NOW + 1000 })] },
  second: { items: [yes(4, 'Keep all the lines a new round opens with in the final report.', { answeredAt: NOW }), yes(9, 'Final report lines of a round, mine.')] },
};

test('shortlist: only other sessions\' work approved earlier that is open or built in the last day', () => {
  const got = shortlist(LEDGER, 'second', LEDGER.second.items[0], { now: NOW }).map((c) => `${c.session}:${c.n}`).sort();
  assert.deepEqual(got, ['first:4', 'old:2']);   // not: old build, dropped, refused, approved after mine, my own
});

test('prompt and reply: a match names a listed candidate; NONE, an unknown letter or an unknown number give nothing', () => {
  const rows = [{ n: 4, text: 'a', candidates: [{ session: 'first', n: 4, text: 'b' }] }, { n: 6, text: 'c', candidates: [{ session: 'old', n: 2, text: 'd' }] }];
  assert.match(promptOf(rows), /NEW 4: a\nCANDIDATES:\n  A\. b\n\nNEW 6: c/);
  assert.deepEqual(parseReply('4: SAME A - same gap\n6: NONE', rows).map((m) => [m.n, m.other.session, m.why]), [[4, 'first', 'same gap']]);
  assert.deepEqual(parseReply('4: SAME B - no such\n7: SAME A - no such item\nall of them look the SAME', rows), []);
});

test('every matching session is named, however the model lists them, and none twice', () => {
  const candidates = ['one', 'two', 'three'].map((session) => ({ session, n: 1, text: session, answeredAt: NOW - H }));
  const rows = [{ n: 4, text: 'a', candidates }];
  for (const reply of ['4: SAME B - x\n4: SAME C - y\n4: SAME B - again', '4: SAME B, C - x', '4: SAME B and C - x']) {
    assert.deepEqual(parseReply(reply, rows).map((m) => m.other.session), ['two', 'three'], reply);
  }
  assert.deepEqual(parseReply('4: SAME A - a gap, B is not it', rows).map((m) => m.other.session), ['one']);   // a letter in the reason is no match
  const text = dupMessage(parseReply('4: SAME B - x\n4: SAME C - y', rows), { now: NOW });
  assert.match(text, /^Duplicate-work check .*: 2 other sessions have approved fixes .*\(two, three\)/);
  for (const s of ['two', 'three']) assert.ok(text.includes(`suggestion 1 of session ${s},`), s);
  assert.match(text, /the work of EACH of these sessions/);
  assert.match(dupMessage(parseReply('4: SAME B - x', rows), { now: NOW }), /another session has an approved fix .*look for that session's work/);
});

test('check: tells the later session once; off, no candidate, no match and a model error tell nobody', async () => {
  const run = async ({ reply = { ok: true, text: '4: SAME A - same gap' }, mode = 'live', ledger = LEDGER } = {}) => {
    const sent = [], events = [], asked = [];
    const r = await createDupCheck({ sessions: () => ledger, now: () => NOW, mode: () => mode, ask: async (p) => { asked.push(p); return reply; }, send: async (n, t) => sent.push([n, t]), logEvent: (e) => events.push(e), log: {} }).check('second', [LEDGER.second.items[0]]);
    return { r, sent, events, asked };
  };
  const hit = await run();
  assert.equal(hit.sent.length, 1);
  assert.equal(hit.sent[0][0], 'second');
  assert.match(hit.sent[0][1], /Your 4 looks like suggestion \d of session (first|old), approved before yours/);
  assert.equal(hit.events[0].matches.length, 1);
  assert.deepEqual([(await run({ mode: 'off' })).asked, (await run({ ledger: { second: LEDGER.second } })).asked], [[], []]);
  assert.deepEqual((await run({ reply: { ok: true, text: '4: NONE' } })).sent, []);
  const failed = await run({ reply: { ok: false, error: 'limit' } });
  assert.deepEqual([failed.sent, failed.events[0].type], [[], 'suggestion-dup-error']);
  const threw = await createDupCheck({ sessions: () => { throw new Error('bad ledger'); }, ask: async () => ({}), send: async () => {}, log: {} }).check('second', [{ n: 1, text: 'x' }]);
  assert.equal(threw.error, 'bad ledger');
});

test('checklist mark: every approval message reads true with its list and false without it', () => {
  const lines = ['suggestion 6 - tell the session | now', 'suggestion 7 - record it'];
  const round = roundListText({ lines });
  const decisions = [{ n: 6, text: 'tell the session', decision: 'yes', why: 'cheap' }];
  const parked = (r) => `The owner approved your suggestion 6 (it was parked with the owner): tell the session. Build it as a new round, then end with your done line.${r ? ` ${r}` : ''}`;
  for (const build of [(r) => sessionMessage(decisions, { round: r }), (r) => reconsideredMessage(decisions, { round: r }), parked]) {
    assert.deepEqual(checklistFields(build(round)), { checklist: true, checklistLines: 2 });
    assert.deepEqual(checklistFields(build('')), { checklist: false });
    assert.deepEqual(checklistFields(forManagerSession(build(round))), { checklist: true, checklistLines: 2 });
  }
  assert.deepEqual(checklistFields(round), { checklist: true, checklistLines: 2 });   // the follow-up to a typed yes
  assert.deepEqual(checklistFields(round.slice(0, round.indexOf(' | 2. '))), { checklist: false });   // cut before its last line
  assert.deepEqual(checklistFields(sessionMessage([{ n: 1, text: 'x', decision: 'no' }])), {});   // nothing to build: none expected
  assert.deepEqual(checklistFields('continue'), {});
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: an approval sends the list, logs that it was complete, and the duplicate warning follows', { timeout: 90_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('dup-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', routerShadow: false, wakeShadow: false }));
  const at = Date.now();
  writeFileSync(join(state, 'suggestions.json'), JSON.stringify({ since: at - 1000, s: {
    'zz-other': { items: [{ n: 2, tier: 'worth', text: 'split the lease view into two screens', at, answer: 'yes', by: 'opus', via: 'triage', answeredAt: at - 60000 }] },
    'zz-asker': { items: [{ n: 3, tier: 'worth', text: 'split the lease view into two pages', at, answer: 'owner', by: 'opus', via: 'triage', proposed: 'yes', why: 'product choice', answeredAt: at }] },
  } }));
  // the model: a stand-in claude that always names the first candidate
  const model = join(bin, 'fake-claude');
  writeFileSync(model, '#!/bin/sh\ncat > /dev/null\necho "3: SAME A - the same split of the lease view"\n'); chmodSync(model, 0o755);
  const socket = `dupwire${process.pid}`, tmuxBin = join(bin, 'tmux');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'zz-asker', '-x', '200', '-y', '50', 'cat']);
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: `${bin}:${process.env.PATH}`, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', CLAUDE_BIN: model, GHOSTY_ZZ_CHECKS: '1' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`${url}`, () => log, { child });
  const r = await fetch(`${url}/api/suggestions/owner`, { method: 'POST', headers: { 'content-type': 'application/json', ...dashboardHeaders(url) }, body: JSON.stringify({ session: 'zz-asker', n: 3, answer: 'yes' }) });
  assert.equal(r.status, 200, await r.text());
  const actions = () => { try { return readFileSync(join(state, 'stalls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const sends = () => actions().filter((a) => a.type === 'send' && a.session === 'zz-asker');
  for (let i = 0; i < 150 && !(sends().some((a) => /^Duplicate-work check/.test(a.text)) && sends().some((a) => a.checklist === true)); i++) await sleep(200);
  const approval = sends().find((a) => /^The owner approved your suggestion 3/.test(a.text));
  assert.deepEqual([approval?.checklist, approval?.checklistLines], [true, 1], JSON.stringify(actions().slice(-6)) + log.slice(-800));
  const dup = sends().find((a) => /^Duplicate-work check/.test(a.text));
  assert.ok(dup && !('checklist' in dup), JSON.stringify(sends()));
  assert.deepEqual(actions().find((a) => a.type === 'suggestion-dup-check')?.matches, ['3=zz-other:2']);
  const pane = execFileSync(tmuxBin, ['capture-pane', '-p', '-J', '-S', '-200', '-t', 'zz-asker']).toString().replace(/\n/g, '');
  assert.match(pane, /looks like suggestion 2 of session zz-other/);
});
