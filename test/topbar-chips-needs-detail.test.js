// Owner 2026-12-01: Codex reads "full" at 100 %, RunPod credit in the top bar, a fuller Needs you row for a stop with no filed question.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runpodChip, fullPlanChip, quotaErrorChip } from '../public/quota-chips.js';
import { isAuthExpiredError } from '../public/quota-level.js';
import { needsDetail, needsDetailHtml } from '../public/needs-detail.js';
import { normalizeRunpod, createRunpodCredit, readKey } from '../runpod-credit.js';
import { tmp } from './helpers-tmp.js';
import fs from 'node:fs';
import path from 'node:path';

test('a plan with a used-up window reads full, whatever its other windows say', () => {
  const html = fullPlanChip([{ name: '5h', usedPercent: 0 }, { name: 'week', usedPercent: 100, resetsAt: Date.now() / 1000 + 86400 }], 'codex');
  assert.match(html, /qi crit/);
  assert.match(html, />full</);
  assert.match(html, /until /);
  assert.doesNotMatch(html, /0%/);
});

test('no window at 100 % means no full chip; unlimited and unread windows never count', () => {
  assert.equal(fullPlanChip([{ name: '5h', usedPercent: 40 }, { name: 'week', usedPercent: 99.4 }], 'codex'), '');
  assert.equal(fullPlanChip([{ name: 'week', usedPercent: null, unlimited: true }], 'x'), '');
  assert.equal(fullPlanChip([], 'x'), '');
});

test('a full window with no reset time still reads full, without an until', () => {
  const html = fullPlanChip([{ name: 'week', usedPercent: 100 }], 'codex');
  assert.match(html, />full</);
  assert.doesNotMatch(html, /until/);
});

test('the RunPod chip shows the balance with a level, and nothing without a reading', () => {
  assert.equal(runpodChip(null), '');
  assert.equal(runpodChip({ ok: false, error: 'offline' }), '');
  assert.match(runpodChip({ ok: false, noKey: true }), /runpod<\/b><span class="qi na">no key</);
  assert.match(runpodChip({ ok: true, balance: 42.5, spendPerHr: 0 }), /runpod<\/b><span class="qi ok">\$42\.50/);
  assert.match(runpodChip({ ok: true, balance: 3, spendPerHr: 1.5, hoursLeft: 2 }), /qi warn/);
  assert.match(runpodChip({ ok: true, balance: 0, spendPerHr: 0 }), /qi crit/);
  assert.match(runpodChip({ ok: true, balance: 3, spendPerHr: 1.5, hoursLeft: 2 }), /about 2 h left/);
});

test('RunPod answer: balance and spend are read, a missing balance is an error, never a zero', () => {
  assert.deepEqual(normalizeRunpod({ data: { myself: { clientBalance: 12.5, currentSpendPerHr: 0.5 } } }, 'T'), { ok: true, at: 'T', balance: 12.5, spendPerHr: 0.5, hoursLeft: 25 });
  assert.equal(normalizeRunpod({ data: { myself: {} } }).ok, false);
  assert.match(normalizeRunpod({ errors: [{ message: 'bad key' }] }).error, /bad key/);
});

test('the RunPod reader asks with the key as a bearer header, caches, and keeps the last good reading when a pull fails', async () => {
  const calls = [];
  let fail = false, t = 0;
  const fetchFn = async (url, opts) => {
    calls.push({ url, auth: opts.headers.authorization });
    if (fail) throw new Error('offline');
    return { ok: true, json: async () => ({ data: { myself: { clientBalance: 9, currentSpendPerHr: 0 } } }) };
  };
  const r = createRunpodCredit({ getKey: () => 'k-test', fetchFn, now: () => t, ttlMs: 1000 });
  assert.equal((await r.get()).balance, 9);
  await r.get();
  assert.equal(calls.length, 1, 'cached inside the ttl');
  assert.equal(calls[0].auth, 'Bearer k-test');
  fail = true; t = 5000;
  const kept = await r.get();
  assert.equal(kept.balance, 9);
  assert.match(kept.stale, /offline/);
});

test('without a key the reader never calls out and says so', async () => {
  let called = false;
  const r = createRunpodCredit({ getKey: () => '', fetchFn: async () => { called = true; } });
  const got = await r.get();
  assert.equal(called, false);
  assert.equal(got.ok, false);
  assert.equal(got.noKey, true);
  assert.doesNotMatch(JSON.stringify(got), /Bearer|key-/);
});

test('the key comes from the environment first, then from the key file', () => {
  const dir = tmp('runpod-key-');
  const file = path.join(dir, 'api.env');
  assert.equal(readKey({}, file), '');
  fs.writeFileSync(file, '# note\nexport RUNPOD_API_KEY="from-file"\n');
  assert.equal(readKey({}, file), 'from-file');
  assert.equal(readKey({ RUNPOD_API_KEY: 'from-env' }, file), 'from-env');
  const home = path.join(dir, 'home.env');
  fs.writeFileSync(home, 'RUNPOD_API_KEY=from-home\n');
  assert.equal(readKey({}, [path.join(dir, 'none.env'), home]), 'from-home', 'falls through to the next file');
});

test('a stopped session with no filed question lists what it said, why it needs you and what the AI would answer', () => {
  const rows = needsDetail({ lastMessage: 'Done: merged and verified', triage: { ai: { proposed_reply: 'Yes, continue.', reasoning: 'It asks for a go-ahead.', owner_needed_why: '', options: [{ id: '1', summary: 'Continue' }] } }, starter: 'owner' });
  assert.deepEqual(rows.map((r) => r.label), ['Its last message', 'Why it stopped', 'AI would answer', 'Option 1']);
  assert.equal(rows[2].text, '“Yes, continue.”');
  const html = needsDetailHtml(rows);
  assert.match(html, /nldetail/);
  assert.match(html, /Its last message<\/b> <span>Done: merged and verified/);
});

test('when the AI says it needs you, the row says why; the owner-facing line wins over the raw last message', () => {
  const rows = needsDetail({ ownerAsk: 'Pick the login for cloud starts', lastMessage: 'raw', triage: { ai: { proposed_reply: '', owner_needed_why: 'It spends money.' } } });
  assert.deepEqual(rows.map((r) => r.label), ['Asks', 'Why you', 'AI would answer']);
  assert.equal(rows[2].text, 'nothing, this needs you');
});

test('no information falls back to the one-line text, and page text is escaped', () => {
  assert.match(needsDetailHtml(needsDetail({})), /Stopped: needs your answer in the session/);
  assert.match(needsDetailHtml([{ label: 'A', text: '<img src=x>' }]), /&lt;img src=x&gt;/);
});

// The Needs you detail says what became of the integration the session waits on (2026-12-03, suggestion 1): a session that
// stopped on "waiting: integration int-…" used to keep that sentence with no word about the request that merged an hour ago.
test('the Needs you detail says what became of the integration the session waits on', () => {
  const st = { lastMessage: 'STATUS: waiting: integration int-1a23c373eefff0979', waitLane: { id: 'int-1a23c373eefff0979', state: 'deployed', branch: 'feat/x', at: '2026-12-03T14:03:14.113Z' } };
  const rows = needsDetail(st);
  const lane = rows.find((r) => r.label === 'Its integration');
  assert.ok(lane, rows.map((r) => r.label).join(', '));
  assert.equal(lane.text, 'int-1a23c373eefff0979: deployed at 14:03 UTC (feat/x)');
  assert.match(needsDetailHtml(rows), /Its integration<\/b> <span>int-1a23c373eefff0979: deployed at 14:03 UTC/);
});

test('expired-auth text in the top bar is red for every provider, never muted grey', () => {
  const errors = [
    'mcode login expired — open mcode once',            // MiniMax
    'login expired',                                    // Claude / generic
    'OpenCode Go key rejected — sign in again with `opencode /connect`',
    'not signed in',                                    // Codex
    'HTTP 401', 'HTTP 403', 'token expired',
  ];
  for (const e of errors) {
    assert.equal(isAuthExpiredError(e), true, e);
    assert.match(quotaErrorChip(e), /<span class="qi crit">login expired<\/span>/, e);
    assert.doesNotMatch(quotaErrorChip(e), /qi na/, e);
  }
  assert.equal(isAuthExpiredError('minimax HTTP 500'), false);
  assert.match(quotaErrorChip('minimax HTTP 500'), /<span class="qi na">\?<\/span>/);
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /if \(isAuthExpiredError\(p\.error\)\) return group\(p\.error, quotaErrorChip\(p\.error\)\);/);
  assert.doesNotMatch(app, /<span class="qi na">\$\{\/login\|expired\/i\.test\(p\.error/);
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.quota \.qi\.crit\{[^}]*color:var\(--waiting\)/);
  assert.match(css, /\.quota \.qi\.warn\{[^}]*color:var\(--accent\)/);
});

