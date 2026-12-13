import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWaste, burnVsLimit, wasteLine, foldAccounts, accountAt, seatAt, accountOfRow, ctxOf } from '../usage/waste.js';

const NOW = Date.parse('2026-11-28T00:00:00Z'), H = 3600000;
const row = (o) => ({ agent: 'claude', session: 's1', label: 'sess', trace: 't1', model: 'claude-sonnet-5-5', ts: NOW - H, subagent: false,
  usage: { input: 2, output: 500, cache_read: 100e3, cache_write_5m: 0, cache_write_1h: 0, ...(o.usage || {}) }, cost: { total: 0.1 }, ...o, ...(o.usage ? { usage: { input: 2, output: 500, cache_read: 100e3, cache_write_5m: 0, cache_write_1h: 0, ...o.usage } } : {}) });
const many = (n, o) => Array.from({ length: n }, (_, i) => row({ ...o, ts: NOW - H - i * 1000 }));

test('high average context, low cache hit, churn, subagent share, idle polling and expensive model all fire', () => {
  const rows = [
    ...many(40, { session: 'a', label: 'big', trace: 'ta', usage: { cache_read: 400e3 } }),
    ...many(40, { session: 'b', label: 'cold', trace: 'tb', usage: { cache_read: 50e3, cache_write_5m: 40e3 } }),
    ...many(40, { session: 'c', label: 'churn', trace: 'tc', usage: { cache_read: 100e3, cache_write_1h: 100e3 } }),
    ...many(40, { session: 'd', label: 'subs', trace: 'td', subagent: true, usage: { cache_read: 3e6 } }),
    ...many(40, { session: 'e', label: 'poll', trace: 'te', usage: { cache_read: 200e3, output: 20 } }),
    ...many(40, { session: 'f', label: 'opus-tiny', trace: 'tf', model: 'claude-opus-5-5', cost: { total: 0.5 }, usage: { output: 30 } }),
    ...many(10, { session: 'g', label: 'short', trace: 'tg', usage: { cache_read: 900e3 } }),   // under minTurns: ignored
  ];
  const w = buildWaste(rows, NOW);
  const kinds = (s) => w.findings.filter((f) => f.session === s && f.kind !== 'heavy-session').map((f) => f.kind);
  assert.ok(kinds('big').includes('high-avg-context'));
  assert.ok(kinds('cold').includes('low-cache-hit'));
  assert.ok(kinds('churn').includes('cache-churn'));
  assert.ok(kinds('subs').includes('subagent-heavy'));
  assert.ok(kinds('poll').includes('idle-polling'));
  assert.ok(kinds('opus-tiny').includes('expensive-model-cheap-work'));
  assert.deepEqual(kinds('short'), []);
  assert.equal(w.findings.find((f) => f.session === 'big').id, 'ta');
  assert.match(wasteLine(w), /findings/);
});

test('a healthy session raises nothing', () => {
  const w = buildWaste(many(60, { usage: { cache_read: 120e3, output: 600 } }), NOW);
  assert.deepEqual(w.findings, []);
  assert.equal(wasteLine(w), 'waste (48 h): none');
});

test('rows outside the window are ignored', () => {
  const w = buildWaste(many(60, { ts: NOW - 60 * H, usage: { cache_read: 900e3 } }).map((r, i) => ({ ...r, ts: NOW - 60 * H - i })), NOW);
  assert.deepEqual(w.findings, []);
  assert.equal(Object.keys(w.perAccount).length, 0);
});

test('account history: a swap appends, the row takes the account of its time, unknown when never seen', () => {
  let m = foldAccounts({}, { s1: 'default', s2: null }, 1000);
  m = foldAccounts(m, { s1: 'default' }, 2000);
  assert.deepEqual(m.s1, [{ account: 'default', at: 1000 }]);
  m = foldAccounts(m, { s1: 'team1' }, 3000);
  assert.equal(accountAt(m, 's1', 2500), 'default');
  assert.equal(accountAt(m, 's1', 3500), 'team1');
  assert.equal(accountAt(m, 'nope', 3500), null);
  assert.equal(accountOfRow({ agent: 'claude', session: 'nope', ts: 1 }, m), 'unknown');
  assert.equal(accountOfRow({ agent: 'minimax', session: 'x', ts: 1 }, m), 'minimax');
  const w = buildWaste(many(3, { session: 's1' }).map((r) => ({ ...r, ts: NOW - H })), NOW, {}, { s1: [{ account: 'team2', at: 0 }] });
  assert.equal(w.perAccount.team2.turns, 3);
  assert.equal(ctxOf(row({})), 100002);
});

// The seat history must say when a session moved to another seat: the process start is that moment (the env of a
// live process never changes), so the entry is exact and the rows before it belong to the previous seat for certain.
test('account history: a switch recorded with its moment is exact, a plain sighting is not', () => {
  let m = foldAccounts({}, { s1: { account: 'default', at: 1000, exact: true } }, 5000);
  assert.deepEqual(m.s1, [{ account: 'default', at: 1000, exact: true }]);
  m = foldAccounts(m, { s1: { account: 'team1', at: 2000, exact: true } }, 5000);
  assert.deepEqual(m.s1, [{ account: 'default', at: 1000, exact: true }, { account: 'team1', at: 2000, exact: true }]);
  assert.deepEqual(seatAt(m, 's1', 1500), { account: 'default', uncertain: false, reason: '' });
  assert.deepEqual(seatAt(m, 's1', 2500), { account: 'team1', uncertain: false, reason: '' });
  // the session ran before we first saw it: the seat of those rows is unknown, so they are counted on no seat
  assert.deepEqual(seatAt(m, 's1', 500), { account: null, uncertain: true, reason: 'unseen' });
  assert.deepEqual(seatAt(m, 'nope', 2500), { account: null, uncertain: false, reason: 'unknown' });
  // a sighting without a moment: the switch happened somewhere before it, so the rows around it are uncertain
  const s = foldAccounts({}, { s2: 'default' }, 1000);
  const s2 = foldAccounts(s, { s2: 'team1' }, 2000);
  assert.deepEqual(seatAt(s2, 's2', 1500), { account: 'default', uncertain: true, reason: 'switch' });
  assert.deepEqual(seatAt(s2, 's2', 2500), { account: 'team1', uncertain: false, reason: '' });
  // a sighting cannot move the past: the history stays ordered
  const o = foldAccounts({ s3: [{ account: 'a', at: 5000 }] }, { s3: { account: 'b', at: 1000, exact: true } }, 6000);
  assert.equal(o.s3[1].at, 5001);
  assert.equal(o.s3[1].exact, undefined);
  // the same seat seen again, with the process start known and earlier than the sighting: the start is the truth, so the
  // entry becomes exact at that moment (the rows from it on belong to this seat for certain)
  const r = foldAccounts({ s4: [{ account: 'default', at: 5000 }] }, { s4: { account: 'default', at: 3000, exact: true } }, 6000);
  assert.deepEqual(r.s4, [{ account: 'default', at: 3000, exact: true }]);
  // a start before the previous entry would move the past: the entry stays as it was
  const p = foldAccounts({ s5: [{ account: 'a', at: 1000 }, { account: 'b', at: 4000 }] }, { s5: { account: 'b', at: 500, exact: true } }, 6000);
  assert.deepEqual(p.s5, [{ account: 'a', at: 1000 }, { account: 'b', at: 4000 }]);
  // a start after the previous entry moves the seat to the moment it really changed
  const q = foldAccounts({ s6: [{ account: 'a', at: 1000 }, { account: 'b', at: 4000 }] }, { s6: { account: 'b', at: 2000, exact: true } }, 6000);
  assert.deepEqual(q.s6, [{ account: 'a', at: 1000 }, { account: 'b', at: 2000, exact: true }]);
});

test('burn vs limit: average pace, time to 100 %, hits before reset', () => {
  const limits = { team1: { five_hour: { used_percentage: 60, resets_at: (NOW + 2 * H) / 1000 }, seven_day: { used_percentage: 10, resets_at: (NOW + 100 * H) / 1000 } }, old: { five_hour: { used_percentage: 5, resets_at: (NOW - H) / 1000 } } };
  const hourly = [{ account: 'team1', hour: NOW - H, cost: 30 }, { account: 'team1', hour: NOW - 5 * H, cost: 99 }];
  const b = burnVsLimit(limits, hourly, NOW);
  const f = b.find((x) => x.account === 'team1' && x.window === 'five_hour');
  assert.equal(f.avgPctPerHour, 20);           // 60 % in the 3 h since the window opened
  assert.equal(f.etaHours, 2);                 // 40 % left at 20 %/h
  assert.equal(f.hitsBeforeReset, false);      // reset in exactly 2 h: not before
  assert.equal(f.recentCostPerHour, 10);
  assert.equal(b.find((x) => x.account === 'team1' && x.window === 'seven_day').hitsBeforeReset, false);
  assert.equal(b.find((x) => x.account === 'old').stale, true);
});

test('scorecard has a daily waste line from the day rows', async () => {
  const { wasteSection, buildScorecard } = await import('../scorecard.js');
  const from = NOW - 24 * H, to = NOW;
  const rows = many(40, { session: 'a', label: 'big', trace: 'ta', usage: { cache_read: 400e3 } });
  const s = wasteSection({ ledgerRows: rows, from, to });
  assert.match(s.line, /^waste \(day\): 1 finding/);
  assert.equal(s.top[0].kind, 'high-avg-context');
  assert.equal(wasteSection({ ledgerRows: [], from, to }).findings, 0);
  assert.equal(buildScorecard({ ledgerRows: rows, from, to, now: to }).waste.findings, 1);
});

test('usage page: Waste view renders accounts, burn, findings and loops; escapes names; says so without data', async () => {
  const { wasteHtml, pageHtml } = await import('../public/usage-view.js');
  assert.match(wasteHtml({}), /no waste data yet/);
  const w = buildWaste(many(40, { session: 'a', label: '<b>big</b>', trace: 'ta', usage: { cache_read: 400e3 } }), NOW, {}, { a: [{ account: 'team1', at: 0 }] });
  const u = { waste: w, perAccount: w.perAccount, wasteLine: wasteLine(w), burn: burnVsLimit({ team1: { five_hour: { used_percentage: 90, resets_at: (NOW + 4 * H) / 1000 } } }, w.hourly, NOW), loops: [{ kind: 'test-loop', count: 9, sample: 'npm test <x>', label: 'sess' }] };
  const h = wasteHtml(u);
  for (const s of ['By account', 'team1', 'Burn vs plan limit', 'hits the limit first', 'big context', 'test loop', '9× npm test &lt;x&gt;']) assert.ok(h.includes(s), s);
  assert.ok(!h.includes('<b>big</b>'));
  assert.match(pageHtml({ usage: u, tab: '14d', ui: { view: 'waste' } }), /data-view="waste"/);
});

test('the per-account rows carry the cached share of the counted context (point 3: the bar counts every token read)', () => {
  const rows = [
    ...many(3, { session: 'a', label: 'team1', trace: 't1', usage: { cache_read: 900e3 } }),
    ...many(2, { session: 'b', label: 'team2', trace: 't2', usage: { cache_read: 100e3 } }),
  ];
  const w = buildWaste(rows, NOW, {}, { a: [{ account: 'team1', at: 0 }], b: [{ account: 'team1', at: 0 }] });
  const a = w.perAccount.team1;
  assert.equal(a.cacheRead, 3 * 900e3 + 2 * 100e3, 'the cached reads are counted per account');
  assert.equal(a.cacheWrite, 0);
  const asked = a.cacheRead + a.cacheWrite + (a.input || 0);
  assert.ok(asked > 0, 'the asked total is what the share is computed over');
  assert.ok(a.cacheRead / asked > 0.9, 'nearly everything was a cached read');
});

test('heavy-session: 24 h volume or a high latest context fires for any agent, with no minTurns; quiet and old sessions do not', () => {
  const rows = [
    ...many(5, { session: 'v', label: 'vol', trace: 'tv', agent: 'codex', usage: { cache_read: 50e6 } }),          // 250M in 24 h
    row({ session: 'x', label: 'ctx', trace: 'tx', usage: { cache_read: 600e3 } }),                                // one call at 600k
    ...many(5, { session: 'q', label: 'quiet', trace: 'tq', usage: { cache_read: 100e3 } }),
    ...many(5, { session: 'o', label: 'old', trace: 'to', usage: { cache_read: 50e6 } }).map((r) => ({ ...r, ts: r.ts - 30 * H })),   // outside 24 h
  ];
  const w = buildWaste(rows, NOW);
  const heavy = (s) => w.findings.find((f) => f.session === s && f.kind === 'heavy-session');
  assert.match(heavy('vol').detail, /250M context tokens in 24 h/);
  assert.equal(heavy('vol').agent, 'codex');
  assert.match(heavy('ctx').detail, /latest call holds 600k/);
  assert.ok(!heavy('quiet'));
  assert.ok(!heavy('old'));
});

test('heavy lines: GHOSTY_HEAVY_VOL / GHOSTY_HEAVY_CTX override the defaults; bad values are ignored; opts win', async () => {
  const { parseTokens, heavyEnv } = await import('../usage/waste.js');
  assert.equal(parseTokens('200M'), 200e6);
  assert.equal(parseTokens('500k'), 500e3);
  assert.equal(parseTokens('1.5m'), 1.5e6);
  assert.equal(parseTokens('300000'), 300000);
  for (const bad of ['', 'abc', '0', '-5', '5G', undefined]) assert.equal(parseTokens(bad), null);
  assert.deepEqual(heavyEnv({ GHOSTY_HEAVY_VOL: '1G', GHOSTY_HEAVY_CTX: '700k' }), { heavyCtx: 700e3 });
  const rows = [row({ session: 'x', label: 'ctx', trace: 'tx', usage: { cache_read: 600e3 } })];
  const find = (o) => buildWaste(rows, NOW, o).findings.some((f) => f.kind === 'heavy-session');
  assert.ok(find());
  process.env.GHOSTY_HEAVY_CTX = '700k';
  try {
    assert.ok(!find(), 'env line 700k: a 600k call is quiet');
    assert.equal(buildWaste(rows, NOW).thresholds.heavyCtx, 700e3);
    assert.ok(find({ heavyCtx: 500e3 }), 'explicit opts beat the env');
  } finally { delete process.env.GHOSTY_HEAVY_CTX; }
});

test('runaway session: cost or call count over the line fires; a normal session does not', () => {
  const rows = [
    ...many(60, { session: 'r', label: 'costly', trace: 'tr', model: 'claude-opus-5-5', cost: { total: 0.5 } }),   // $30
    ...many(410, { session: 'n', label: 'loop', trace: 'tn', cost: { total: 0.01 } }),                             // 410 calls, $4
    ...many(60, { session: 'q', label: 'calm', trace: 'tq' }),                                                       // $6, 60 calls
  ];
  const w = buildWaste(rows, NOW);
  const runaway = (s) => w.findings.some((f) => f.session === s && f.kind === 'runaway-session');
  assert.ok(runaway('costly'));
  assert.ok(runaway('loop'));
  assert.ok(!runaway('calm'));
  assert.equal(w.thresholds.runawayCost, 25);
});
