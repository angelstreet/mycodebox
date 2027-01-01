// Bot scoring: store validation/persistence, the real-data view builder, the routes on server.js and the page HTML.
// Placeholders only (public repo): no real sessions, hostnames or user data. GHOSTY_STATE_DIR points at a temp dir.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { createBotScoring, buildScoringView, BOTS, dayKey, weekKey, monthKey } from '../bot-scoring.js';
import { renderKpis, renderQuotas, renderTable, renderDetail, sparkline } from '../public/bot-scoring.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-12-28T12:00:00Z');   // a Monday

test('store: validates, upserts and persists the five feeds', async () => {
  const dir = tmp('bot-scoring-');
  const file = path.join(dir, 'bot-scoring.json');
  const store = createBotScoring({ file, now: () => NOW });
  assert.deepEqual((await store.get()).daily, {});
  assert.equal(await fs.promises.readFile(file, 'utf8').catch(() => null), null);

  // daily snapshot: default date, merge on a second push, bot name accepted case-insensitively
  const d1 = await store.putDaily({ bot: 'Boss', goals: 3, pulse: 'ok', quota: 72 });
  assert.equal(d1.date, dayKey(NOW));
  assert.equal(d1.bot, 'boss');
  const d2 = await store.putDaily({ bot: 'boss', userBugs: 1 });
  assert.deepEqual(d2.snapshot, { goals: 3, pulse: 'ok', quota: 72, userBugs: 1 });

  // weekly score: default week, pillars and details
  const w = await store.putWeekly({ bot: 'virtualpytest', delivery: 30, usage: 20, autonomy: 16, alignment: 16, delta: 5, perTask: 0.7, approved: 4, refused: 1, cloudFirst: true });
  assert.equal(w.week, weekKey(NOW));

  // monthly trend: 4 weeks, holes allowed
  const m = await store.putMonthly({ bot: 'konto', weeks: [74, 76, null, 81] });
  assert.equal(m.month, monthKey(NOW));
  assert.deepEqual(m.weeks, [74, 76, null, 81]);

  // pausable completion and alignment logs append; every subscription key is accepted
  const p = await store.addPausable({ bot: 'voicebox', provider: 'claude', note: 're-run later' });
  assert.equal(p.event.at, new Date(NOW).toISOString());
  assert.equal(p.count, 1);
  for (const provider of ['opencode', 'grokbot', 'claude:team1', 'claude:team2', 'weekly']) {
    const ev = await store.addPausable({ bot: 'voicebox', provider });
    assert.equal(ev.event.provider, provider);
  }
  const r = await store.addAlignment({ bot: 'kozy', decision: 'refused', reason: 'scope-hold' });
  assert.deepEqual(r.counts, { approved: 0, refused: 1 });
  const a = await store.addAlignment({ bot: 'kozy', decision: 'approved' });
  assert.deepEqual(a.counts, { approved: 1, refused: 1 });
  const h = await store.addAlignment({ bot: 'hermes', decision: 'approved', task: 'discovery:dsc-test01' });
  assert.equal(h.event.bot, 'hermes');
  assert.equal(h.counts.approved, 1);

  // persisted file and a fresh store instance read it back
  const raw = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  assert.equal(raw.version, 1);
  assert.equal(raw.updatedAt, new Date(NOW).toISOString());
  const again = createBotScoring({ file });
  const state = await again.get();
  assert.deepEqual(state.daily[dayKey(NOW)].boss, { goals: 3, pulse: 'ok', quota: 72, userBugs: 1 });
  assert.equal(state.weekly[weekKey(NOW)].virtualpytest.delivery, 30);
  assert.deepEqual(state.monthly[monthKey(NOW)].konto, { weeks: [74, 76, null, 81] });
  assert.equal(state.pausable.length, 6);
  assert.equal(state.alignment.length, 3);
});

test('store: bad input is refused with 400 and nothing is written', async () => {
  const file = path.join(tmp('bot-scoring-bad-'), 'bot-scoring.json');
  const store = createBotScoring({ file, now: () => NOW });
  const bad = (p) => assert.rejects(p, (e) => e.status === 400 && typeof e.message === 'string');
  await bad(store.putDaily({ bot: 'nope', goals: 1 }));
  await bad(store.putDaily({ bot: 'boss' }));
  await bad(store.putDaily({ bot: 'boss', date: '2026-02-30', goals: 1 }));
  await bad(store.putDaily({ bot: 'boss', quota: 120 }));
  await bad(store.putDaily({ bot: 'boss', pulse: 'great' }));
  await bad(store.putDaily({ bot: 'boss', goals: 1, extra: true }));
  await bad(store.putWeekly({ bot: 'boss', usage: 26 }));
  await bad(store.putWeekly({ bot: 'boss', delivery: -1 }));
  await bad(store.putWeekly({ bot: 'boss', week: '2026-W99', delivery: 1 }));
  await bad(store.putWeekly({ bot: 'boss', cloudFirst: 'yes' }));
  await bad(store.putWeekly({ bot: 'boss' }));
  await bad(store.putMonthly({ bot: 'boss', weeks: [1, 2, 3] }));
  await bad(store.putMonthly({ bot: 'boss', weeks: [1, 2, 3, 101] }));
  await bad(store.putMonthly({ bot: 'boss', weeks: [null, null, null, null] }));
  await bad(store.addPausable({ bot: 'boss', provider: 'other' }));
  await bad(store.addPausable({ bot: 'boss', provider: 'claude:Bad' }));
  await bad(store.addPausable({ bot: 'boss', provider: 'claude:' }));
  await bad(store.addPausable({ bot: 'boss', at: 'yesterday' }));
  await bad(store.addAlignment({ bot: 'boss', decision: 'refused' }));
  await bad(store.addAlignment({ bot: 'boss', decision: 'refused', reason: '   ' }));
  await bad(store.addAlignment({ bot: 'boss', decision: 'maybe', reason: 'x' }));
  await bad(store.addAlignment({ bot: 'boss', decision: 'approved', reason: 'x'.repeat(200) }));
  assert.equal(await fs.promises.readFile(file, 'utf8').catch(() => null), null);
});

test('builder: merges stored feeds with live quota, sessions, archived % and user-opened bug sessions', () => {
  const now = NOW;
  const sec = Math.floor(now / 1000);
  const quota = {
    at: now,
    plans: [
      { plan: 'minimax', label: 'MiniMax', windows: [
        { name: '5h', usedPercent: 84, resetsAt: sec + 72 * 60 },
        { name: 'week', usedPercent: null, resetsAt: sec + 5 * 86400, unlimited: true },   // skipped: unlimited
        { name: 'month', usedPercent: 10, resetsAt: sec + 10 * 86400, expired: true },     // skipped: expired
      ] },
      { plan: 'claude', label: 'Claude (Claude Max)', windows: [{ name: '5h', usedPercent: 1, resetsAt: sec + 3600 }],
        accounts: [
          { id: 'default', label: 'Claude Max', active: true, windows: [
            { name: '5h', usedPercent: 78, resetsAt: sec + 125 * 60 },
            { name: 'week', usedPercent: 71, resetsAt: sec + 3 * 86400 },
          ] },
          { id: 'team1', label: 'Claude Team1', windows: [
            { name: '5h', usedPercent: 55, resetsAt: sec + 180 * 60 },
            { name: 'week', usedPercent: 30, resetsAt: sec + 2 * 86400 },
          ] },
          { id: 'team2', label: 'Claude Team2', windows: [
            { name: '5h', usedPercent: 90, resetsAt: sec + 60 * 60 },
            { name: 'week', usedPercent: 88, resetsAt: sec + 4 * 86400 },
          ] },
        ] },
      { plan: 'codex', label: 'Codex', windows: [
        { name: '5h', usedPercent: 62, resetsAt: sec + 220 * 60 },
        { name: 'week', usedPercent: 40, resetsAt: sec + 5 * 86400 },
      ] },
      { plan: 'opencode', label: 'OpenCode', windows: [
        { name: '5h', usedPercent: 45, resetsAt: sec + 90 * 60 },
        { name: 'week', usedPercent: 50, resetsAt: sec + 6 * 86400 },
        { name: 'month', usedPercent: 20, resetsAt: sec + 20 * 86400 },
      ] },
      // a subscription added to quota state later shows up without a code change; its expired window is skipped
      { plan: 'zai', label: 'Z.ai', windows: [
        { name: '5h', usedPercent: 25, resetsAt: sec + 2 * 3600 },
        { name: 'week', usedPercent: 60, resetsAt: sec - 600 },   // reset time already passed: skipped
      ] },
      // pay-as-you-go balance-only items: no usable usage window, skipped
      { plan: 'openrouter', label: 'OpenRouter', balanceUsd: 12.5 },
      { plan: 'runpod', label: 'RunPod', balanceUsd: 3, windows: [{ name: 'credit', usedPercent: null }] },
    ],
  };
  const grokbot = { plan: 'Grok Bot', weeklyLimitUsedPct: 66, resetsAt: new Date(now + 4 * 86400e3).toISOString(), updatedAt: new Date(now - 3600e3).toISOString() };
  const iso = (offsetH) => new Date(now + offsetH * 3600e3).toISOString();
  const stored = {
    daily: { [dayKey(now)]: { mycodebox: { goals: 5, pulse: 'ok', quota: 80, userBugs: 2 } } },
    weekly: {
      [weekKey(now)]: {
        mycodebox: { delivery: 31, usage: 19, autonomy: 17, alignment: 17, delta: 3, perTask: 0.6, postBugs: 1, overrides: 1, cloudFirst: true },
        virtualpytest: { delivery: 30, usage: 20, autonomy: 16, alignment: 16, delta: 5 },
      },
    },
    monthly: { [monthKey(now)]: { mycodebox: { weeks: [76, 79, 81, 84] } } },
    pausable: [
      { bot: 'voicebox', at: iso(-1), provider: 'claude', note: 'wait for night' },
      { bot: 'kozy', at: iso(-2), provider: 'minimax' },
      { bot: 'kozy', at: new Date('2026-12-01T00:00:00Z').toISOString(), provider: 'claude' },
      { bot: 'konto', at: iso(-3), provider: 'opencode' },
      { bot: 'konto', at: iso(-4), provider: 'grokbot' },
      { bot: 'boss', at: iso(-5), provider: 'claude:team1' },
    ],
    alignment: [
      { bot: 'virtualpytest', decision: 'approved', at: iso(-2) },
      { bot: 'virtualpytest', decision: 'refused', reason: 'defer-refactor', at: iso(-1) },
      { bot: 'virtualpytest', decision: 'approved', at: iso(-3) },
      { bot: 'kozy', decision: 'refused', reason: 'old-tag', at: new Date('2026-12-01T00:00:00Z').toISOString() },
    ],
  };
  const day = Date.parse('2026-12-28T00:00:00Z');
  const instances = [
    // virtualpytest: archived + unarchived done + a user-opened bug session today
    { name: 'vpt-archived', cwd: '/repo/virtualpytest', started_by: 'dashboard', start: day + 3600e3, end: day + 7200e3 },
    { name: 'vpt-open-done', cwd: '/repo/virtualpytest', started_by: 'cbsession', start: day + 2 * 3600e3, end: null },
    { name: 'virtualpytest-fix-bug-123', cwd: '/repo/virtualpytest', started_by: 'dashboard', prompt_ref: 'fix the bug in the login page', start: day + 3 * 3600e3, end: null },
    { name: 'vpt-auto-bug-note', cwd: '/repo/virtualpytest', started_by: 'cbsession', prompt_ref: 'bug report', start: day + 4 * 3600e3, end: null },
    // mycodebox: an old ended session this month (not today / this week)
    { name: 'mycodebox-old', cwd: '/repo/ghosty-sessions', started_by: 'cbsession', start: Date.parse('2026-12-05T10:00:00Z'), end: Date.parse('2026-12-05T12:00:00Z') },
    // konto: one archived, one unarchived done this month
    { name: 'konto-a', cwd: '/repo/konto', started_by: 'cbsession', start: Date.parse('2026-12-10T10:00:00Z'), end: Date.parse('2026-12-10T12:00:00Z') },
    { name: 'konto-b', cwd: '/repo/konto', started_by: 'cbsession', start: Date.parse('2026-12-11T10:00:00Z'), end: null },
    // unknown project: attributed to no bot
    { name: 'anything', cwd: '/tmp/elsewhere', started_by: 'dashboard', start: day + 3600e3, end: day + 7200e3 },
  ];
  const liveStatus = { 'vpt-open-done': { state: 'done' }, 'konto-b': { state: 'done' }, 'vpt-auto-bug-note': { state: 'done' }, 'virtualpytest-fix-bug-123': { state: 'working' } };

  const view = buildScoringView({ stored, quota, grokbot, liveStatus, instances, now });
  assert.equal(view.bots.length, 9);
  assert.deepEqual(view.bots.map((b) => b.id), BOTS.map((b) => b.id));

  // dynamic quota strip: every usable refreshing window, skips unlimited / expired / balance-only entries
  assert.deepEqual(view.quotas.map((q) => [q.key, q.window, q.name, q.pct, q.resetsIn, q.bg, q.cls]), [
    ['minimax', '5h', 'MiniMax 5h', 84, '1h12m', 1, ''],
    ['claude', '5h', 'Claude Max 5h', 78, '2h05m', 1, 'ok'],
    ['claude', 'week', 'Claude Max week', 71, 'd3/7', 1, 'ok'],
    ['claude:team1', '5h', 'Claude Team1 5h', 55, '3h00m', 1, 'low'],
    ['claude:team1', 'week', 'Claude Team1 week', 30, 'd2/7', 1, 'low'],
    ['claude:team2', '5h', 'Claude Team2 5h', 90, '1h00m', 0, ''],
    ['claude:team2', 'week', 'Claude Team2 week', 88, 'd4/7', 0, ''],
    ['codex', '5h', 'Codex 5h', 62, '3h40m', 0, 'low'],
    ['codex', 'week', 'Codex week', 40, 'd5/7', 0, 'low'],
    ['opencode', '5h', 'OpenCode 5h', 45, '1h30m', 1, 'low'],
    ['opencode', 'week', 'OpenCode week', 50, 'd6/7', 1, 'low'],
    ['opencode', 'month', 'OpenCode month', 20, 'd20/30', 1, 'low'],
    ['zai', '5h', 'Z.ai 5h', 25, '2h00m', 0, 'low'],
    ['grokbot', 'week', 'Grok Bot week', 66, 'd4/7', 1, 'ok'],
  ]);
  for (const q of view.quotas) assert.ok(Number.isFinite(q.pct), `${q.name} has a numeric pct`);
  assert.ok(view.quotas.every((q) => q.name !== 'MiniMax week'), 'unlimited MiniMax week is skipped');
  assert.ok(!view.quotas.some((q) => /OpenRouter|RunPod|credit/i.test(q.name)), 'balance-only items are skipped');
  assert.equal(view.quotas.filter((q) => q.key === 'opencode').length, 3);
  assert.ok(view.quotas.some((q) => q.key === 'grokbot' && q.pct === 66));
  // QUOTA FILL = mean of all 14 usable windows above: 804 / 14 = 57.43 -> 57
  const pcts = [84, 78, 71, 55, 30, 90, 88, 62, 40, 45, 50, 20, 25, 66];
  assert.equal(view.kpis.quotaFillPct, Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length));
  assert.equal(view.kpis.quotaFillPct, 57);

  const mc = view.bots.find((b) => b.id === 'mycodebox');
  assert.equal(mc.weekly.score, 84);
  assert.equal(mc.weekly.delta, 3);
  assert.deepEqual(mc.weekly.pillars, { delivery: 31, usage: 19, autonomy: 17, alignment: 17 });
  assert.equal(mc.weekly.detail.goals, 0);              // no snapshot goals, none today's week real sessions
  assert.equal(mc.weekly.detail.postBugs, 1);
  assert.equal(mc.weekly.detail.userBugs, 0);
  assert.equal(mc.weekly.detail.perTask, 0.6);
  assert.equal(mc.weekly.detail.quota, 57);              // stored quota 80 absent -> mean of live quota cards
  assert.equal(mc.weekly.detail.bg, 0);
  assert.equal(mc.weekly.detail.overrides, 1);
  assert.equal(mc.weekly.detail.cloudFirst, true);
  assert.equal(mc.daily.goals, 5);
  assert.equal(mc.daily.pulse, 'ok');
  assert.equal(mc.daily.quota, 80);
  assert.equal(mc.daily.userBugs, 2);
  assert.deepEqual(mc.monthly, { source: 'boss', computedAt: null, weeks: [76, 79, 81, 84], delta: 8 });
  assert.equal(mc.live.sessions.month, 1);
  assert.equal(mc.live.archived.month.archived, 1);
  assert.equal(mc.live.archived.month.pct, 100);
  assert.equal(mc.live.sessions.week, 0);

  const vp = view.bots.find((b) => b.id === 'virtualpytest');
  assert.equal(vp.weekly.score, 82);
  assert.equal(vp.weekly.detail.approved, 2);
  assert.equal(vp.weekly.detail.refused, 1);
  assert.equal(vp.weekly.detail.refusalReason, 'defer-refactor');
  assert.equal(vp.weekly.detail.bg, 0);
  assert.equal(vp.weekly.detail.quota, 57);
  assert.equal(vp.daily.goals, 4);                       // no daily snapshot goals -> real session starts today
  assert.equal(vp.daily.userBugs, 1);                    // only the dashboard-opened bug session
  assert.equal(vp.daily.archivedPct, 33);                // 1 archived / (1 archived + 2 open done)
  assert.equal(vp.live.sessions.today, 4);
  assert.equal(vp.live.userBugSessions.today, 1);
  assert.deepEqual(vp.live.archived.today, { archived: 1, unarchivedDone: 2, pct: 33 });
  assert.equal(vp.daily.pulse, null);                    // no snapshot: missing stays missing

  const kozy = view.bots.find((b) => b.id === 'kozy');
  assert.equal(kozy.weekly.detail.bg, 1);                // only the event in this week (the Dec 1 one is out)
  assert.equal(kozy.weekly.detail.refusalReason, null);  // the Dec 1 refusal is outside this week

  const konto = view.bots.find((b) => b.id === 'konto');
  assert.deepEqual(konto.live.archived.month, { archived: 1, unarchivedDone: 1, pct: 50 });
  assert.equal(konto.live.sessions.today, 0);

  // KPIs from real + stored data
  assert.equal(view.kpis.fleetAvg, 83);                  // mean of 84 and 82
  assert.equal(view.kpis.quotaFillPct, 57);
  assert.equal(view.kpis.bgPausable, 5);                 // voicebox, kozy, konto x2 and boss in this week
  assert.equal(view.kpis.userBugsWeek, 1);               // virtualpytest's real user-opened bug session this week
  assert.deepEqual(view.kpis.alignment, { approved: 2, refused: 1, pct: 67 });

  // missing or unusable quota data: no cards invented, the mean stays null
  const empty = buildScoringView({ now });
  assert.equal(empty.bots.length, 9);
  const boss = empty.bots[0];
  assert.equal(boss.weekly.score, null);
  assert.deepEqual(boss.weekly.pillars, { delivery: null, usage: null, autonomy: null, alignment: null });
  assert.equal(boss.weekly.delta, null);
  assert.equal(boss.weekly.detail.perTask, null);
  assert.equal(boss.weekly.detail.quota, null);
  assert.equal(boss.weekly.detail.archivedPct, null);
  assert.equal(boss.weekly.detail.cloudFirst, null);
  assert.equal(boss.weekly.detail.bg, 0);
  assert.equal(boss.daily.goals, 0);
  assert.equal(boss.daily.pulse, null);
  assert.equal(boss.daily.archivedPct, null);
  assert.deepEqual(boss.monthly, { source: null, computedAt: null, weeks: [null, null, null, null], delta: null });
  assert.deepEqual(empty.quotas, []);
  assert.equal(empty.kpis.quotaFillPct, null);
  assert.deepEqual(empty.kpis, {
    fleetAvg: null, quotaFillPct: null, bgPausable: 0, userBugsWeek: 0,
    alignment: { approved: 0, refused: 0, pct: null },
  });

  // only unusable entries: unlimited, expired, past reset, missing usedPercent, balance-only, expired Grok snapshot -> null mean
  const unusable = buildScoringView({ now, quota: { at: now, plans: [
    { plan: 'minimax', label: 'MiniMax', windows: [{ name: 'week', usedPercent: null, unlimited: true }] },
    { plan: 'claude', label: 'Claude Max', windows: [{ name: '5h', usedPercent: 12, expired: true }, { name: 'week', resetsAt: sec - 10 }] },
    { plan: 'openrouter', label: 'OpenRouter', balanceUsd: 9 },
  ] }, grokbot: { weeklyLimitUsedPct: 44, resetsAt: new Date(now - 3600e3).toISOString() } });
  assert.deepEqual(unusable.quotas, []);
  assert.equal(unusable.kpis.quotaFillPct, null);

  // partial unusable data: skips never enter or break the mean
  const partial = buildScoringView({ now, quota: { at: now, plans: [
    { plan: 'opencode', label: 'OpenCode', windows: [
      { name: '5h', usedPercent: 70, resetsAt: sec + 3600 },
      { name: 'week', usedPercent: null, unlimited: true },
      { name: 'month', usedPercent: 10, expired: true },
    ] },
  ] }, grokbot: { weeklyLimitUsedPct: 50, resetsAt: new Date(now + 86400e3).toISOString() } });
  assert.deepEqual(partial.quotas.map((q) => [q.key, q.name, q.pct]), [
    ['opencode', 'OpenCode 5h', 70],
    ['grokbot', 'Grok Bot week', 50],
  ]);
  assert.equal(partial.kpis.quotaFillPct, 60);
});

test('page: mockup structure, view labels, missing data and escaping', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/bot-scoring.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/bot-scoring.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/ui-pages.json'), 'utf8'));

  // page structure and theme
  assert.match(html, /<body class="bs-page">/);
  assert.match(html, /--accent: #f59e0b/);
  assert.match(html, /id="cadenceTabs"[\s\S]*data-mode="daily"[\s\S]*data-mode="weekly" class="active"[\s\S]*data-mode="monthly"/);
  for (const id of ['kpis', 'quotas', 'scoreTable', 'detail']) assert.match(html, new RegExp(`id="${id}"`));
  // quota strip auto-fits the dynamic number of cards on desktop and mobile (no fixed 4 columns)
  assert.match(html, /\.quotas\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit, minmax\(150px, 1fr\)\)/);
  assert.doesNotMatch(html, /\.quotas\s*\{[^}]*repeat\(4,/);
  assert.match(html, /mycodebox[\s\S]*\/[\s\S]*Bot scoring/);
  // no sample numbers or handover paths shipped
  for (const bad of ['mockup-first', 'defer-refactor', 'theme-defer', 'early-rewrite', 'bot-scoring-mockup']) {
    assert.doesNotMatch(html, new RegExp(bad));
    assert.doesNotMatch(js, new RegExp(bad));
  }
  // nav drawer: directly below Usage & cost and above Pages; PAGES, boot link and page map
  const iUsage = index.indexOf('id="usageBtn"'), iScoring = index.indexOf('id="botScoringBtn"'), iPages = index.indexOf('id="pagesBtn"');
  assert.ok(iUsage > 0 && iScoring > iUsage && iPages > iScoring, 'Bot scoring sits between Usage & cost and Pages');
  assert.match(index, /id="botScoringBtn"[\s\S]{0,300}<span class="ml">Bot scoring<\/span>/);
  assert.match(app, /\{ id: 'botscoring', label: 'Bot scoring', url: '\/bot-scoring\.html' \}/);
  assert.match(app, /botScoringBtn'\)\.onclick = \(\) => openPageById\('botscoring'\)/);
  assert.match(app, /get\('bot-scoring'\)\) openPage\('\/bot-scoring\.html'\)/);
  assert.ok(map.pages.some((p) => p.deep === 'bot-scoring' && p.url === '/bot-scoring.html'));

  // KPIs
  const k = renderKpis({ fleetAvg: 77, quotaFillPct: 74.4, bgPausable: 3, userBugsWeek: 2, alignment: { approved: 4, refused: 1, pct: 80 } });
  assert.match(k, /Fleet<\/span><span class="kpi-val">77<span>\/100<\/span>/);
  assert.match(k, /Quota fill<\/span><span class="kpi-val">74%<span>3 bg<\/span>/);
  assert.match(k, /User bugs<\/span><span class="kpi-val">2<span>\/wk<\/span>/);
  assert.match(k, /Alignment<\/span><span class="kpi-val">80%<span>4\+ 1-<\/span>/);
  const kEmpty = renderKpis({});
  assert.doesNotMatch(kEmpty, /NaN|undefined/);
  assert.match(kEmpty, /—<span>\/100<\/span>/);

  // quotas
  const q = renderQuotas([
    { key: 'minimax', name: 'MiniMax 5h', pct: 84, resetsIn: '1h12m', bg: 2, cls: '' },
    { key: 'claude', name: 'Claude 5h', pct: null, resetsIn: '', bg: 0, cls: '' },
  ]);
  assert.match(q, /MiniMax 5h[\s\S]*84%<em>1h12m · 2 bg<\/em>/);
  assert.match(q, /bar-fill\s*" style="width:84%"/);
  assert.match(q, /Claude 5h[\s\S]*—[\s\S]*bar-track"><\/div>/);

  // bots payload with one full row and one empty row
  const data = {
    kpis: { fleetAvg: 80, quotaFillPct: 74, bgPausable: 1, userBugsWeek: 1, alignment: { approved: 2, refused: 1, pct: 67 } },
    quotas: [],
    bots: [
      { id: 'alpha', name: 'alpha', weekly: { score: 80, pillars: { delivery: 30, usage: 20, autonomy: 15, alignment: 15 }, delta: 4, detail: { goals: 7, postBugs: 1, userBugs: 1, perTask: 0.7, quota: 80, bg: 1, overrides: 2, archivedPct: 90, cloudFirst: true, approved: 2, refused: 1, refusalReason: '<img src=x onerror=1>' } }, daily: { score: 80, goals: 4, quota: 75, bg: 1, archivedPct: 90, userBugs: 2, pulse: 'watch' }, monthly: { weeks: [70, 74, 77, 80], delta: 10 } },
      { id: 'beta', name: 'beta', weekly: { score: null, pillars: {}, delta: null, detail: {} }, daily: {}, monthly: { weeks: [null, null, null, null], delta: null } },
    ],
  };

  // weekly table
  const tw = renderTable(data, 'weekly', 'alpha');
  for (const h of ['Bot', 'Score', 'Delivery /35', 'Usage /25', 'Autonomy /20', 'Alignment /20', 'Δ']) assert.match(tw, new RegExp(h.replace('/', '\\/')));
  assert.match(tw, /class="bot-row selected" data-id="alpha"/);
  assert.ok(tw.indexOf('data-id="alpha"') < tw.indexOf('data-id="beta"'), 'rows sorted by score desc');
  assert.match(tw, /score-num g">80</);
  assert.match(tw, /delta pos">\+4</);
  assert.match(tw, /data-id="beta"[\s\S]*score-num m">—</);

  // daily table
  const td = renderTable(data, 'daily', 'alpha');
  for (const h of ['Bot', 'Score', 'Goals', 'Quota', 'bg-pausable', 'Archived', 'User bugs', 'Status']) assert.match(td, new RegExp(h));
  assert.match(td, /pill accent">1</);
  assert.match(td, /delta neg">2</);
  assert.match(td, /pill accent">watch</);
  assert.match(td, /data-id="beta"[\s\S]*—/);
  assert.doesNotMatch(td, /NaN|undefined/);

  // monthly table
  const tm = renderTable(data, 'monthly', 'alpha');
  for (const h of ['Bot', 'W1', 'W2', 'W3', 'W4', 'Trend', 'Δ 30d']) assert.match(tm, new RegExp(h));
  assert.match(tm, /<svg class="spark"/);
  assert.match(tm, /delta pos">\+10</);
  assert.match(tm, /data-id="beta"[\s\S]*muted">—</);
  assert.equal(sparkline([null, null, null, null]), '');
  assert.equal(sparkline([80]), '');
  assert.match(sparkline([70, 75]), /stroke="#22c55e"/);
  assert.match(sparkline([80, 70]), /stroke="#ef4444"/);
  assert.doesNotMatch(tm, /NaN|undefined/);

  // detail panel labels and escaping
  const det = renderDetail(data, 'alpha');
  for (const label of ['Delivery', 'Usage', 'Autonomy', 'Alignment', 'Goals', 'Post-done bugs', 'User bug fixes', 'Per task', 'Quota fill', 'bg-pausable', 'Overrides', 'Archived', 'Cloud-first', 'Approved', 'Refused', 'Log']) {
    assert.match(det, new RegExp(`>${label}<`));
  }
  assert.match(det, /Delivery<\/span><b>30\/35<\/b>/);
  assert.match(det, /Usage<\/span><b>20\/25<\/b>/);
  assert.match(det, /Autonomy<\/span><b>15\/20<\/b>/);
  assert.match(det, /Alignment<\/span><b>15\/20<\/b>/);
  assert.match(det, /Per task<\/span><b>0\.7x<\/b>/);
  assert.match(det, /Cloud-first<\/span><b>yes<\/b>/);
  assert.match(det, /Approved<\/span><b>\+2<\/b>/);
  assert.match(det, /Refused<\/span><b>-1<\/b>/);
  assert.match(det, /Log<\/span><b>&lt;img src=x onerror=1&gt;<\/b>/);
  assert.doesNotMatch(det, /<img/);

  // detail with missing data
  const detEmpty = renderDetail(data, 'beta');
  assert.match(detEmpty, /Delivery<\/span><b>—\/35<\/b>/);
  assert.match(detEmpty, /Per task<\/span><b>—<\/b>/);
  assert.match(detEmpty, /Cloud-first<\/span><b>—<\/b>/);
  assert.match(detEmpty, /Log<\/span><b>—<\/b>/);
  assert.doesNotMatch(detEmpty, /NaN|undefined/);
});

const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const TMP = fs.realpathSync(tmp('bot-scoring-srv-'));
const SOCK = `botscoring-${randomBytes(4).toString('hex')}`;
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
let child = null;
after(() => {
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
});
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

test('routes: the page is served, API writes persist to bot-scoring.json and show up in GET /api/bot-scoring', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort(), state = path.join(TMP, 'state'), home = path.join(TMP, 'home');
  fs.mkdirSync(state); fs.mkdirSync(home);
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
      TMUX_BIN: TMUX, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem') } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  await waitServer(base, () => log, { child });

  const html = await fetch(`${base}/bot-scoring.html`);
  assert.equal(html.status, 200);
  const page = await html.text();
  assert.match(page, /id="cadenceTabs"/);
  assert.match(page, /Bot scoring/);

  const empty = await (await fetch(`${base}/api/bot-scoring`)).json();
  assert.equal(empty.ok, true);
  assert.equal(empty.bots.length, 9);
  assert.deepEqual(empty.quotas, []);     // no live quota reading yet: no hardcoded cards
  assert.equal(empty.kpis.fleetAvg, null);
  assert.equal(empty.kpis.quotaFillPct, null);

  const post = (kind, body) => fetch(`${base}/api/bot-scoring/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  assert.equal((await post('daily', { bot: 'mycodebox', goals: 4, pulse: 'ok' })).status, 200);
  assert.equal((await post('weekly', { bot: 'mycodebox', delivery: 30, usage: 19, autonomy: 17, alignment: 17, delta: 2 })).status, 200);
  assert.equal((await post('monthly', { bot: 'mycodebox', weeks: [70, 74, 79, 83] })).status, 200);
  assert.equal((await post('pausable', { bot: 'mycodebox', provider: 'codex', note: 'paused run' })).status, 200);
  assert.equal((await post('pausable', { bot: 'boss', provider: 'opencode' })).status, 200);
  assert.equal((await post('pausable', { bot: 'konto', provider: 'grokbot' })).status, 200);
  assert.equal((await post('pausable', { bot: 'kozy', provider: 'claude:team1' })).status, 200);
  assert.equal((await post('pausable', { bot: 'kozy', provider: 'other' })).status, 400);
  // a Grok Bot snapshot passed to the view shows up as a quota card (server.js wiring)
  const grokPost = await fetch(`${base}/api/grokbot-usage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    updatedAt: new Date().toISOString(), plan: 'Grok Bot', weeklyLimitUsedPct: 44, sharedWithOtherApps: false,
    resetsAt: new Date(Date.now() + 4 * 86400e3).toISOString(), additionalCreditsUsd: 0, onDemandNote: '', pageUrl: 'https://example.test/usage',
    windows: { thisWeek: [], last7Days: [], last30Days: [] }, byDayLast30Days: [],
  }) });
  assert.equal(grokPost.status, 200);
  assert.equal((await post('alignment', { bot: 'mycodebox', decision: 'approved' })).status, 200);
  const refusedBad = await post('alignment', { bot: 'mycodebox', decision: 'refused' });
  assert.equal(refusedBad.status, 400);
  assert.equal(refusedBad.json ? (await refusedBad.json()).ok : false, false);
  assert.equal((await post('alignment', { bot: 'mycodebox', decision: 'refused', reason: 'scope-hold' })).status, 200);
  assert.equal((await post('daily', { bot: 'nope', goals: 1 })).status, 400);
  assert.equal((await post('weekly', { bot: 'mycodebox', usage: 99 })).status, 400);
  const unknown = await post('other', { bot: 'mycodebox' });
  assert.equal(unknown.status, 404);

  // manual Hermes run: a dry run writes nothing, a real one stamps the snapshots
  const stored = () => fs.readFileSync(path.join(state, 'bot-scoring.json'), 'utf8');
  const run = async (q) => (await post(`hermes/run${q}`, {})).json();
  const view = await (await fetch(`${base}/api/bot-scoring`)).json();
  assert.equal(view.ok, true);
  const mc = view.bots.find((b) => b.id === 'mycodebox');
  assert.equal(mc.weekly.score, 83);
  assert.equal(mc.weekly.delta, 2);
  assert.equal(mc.daily.goals, 4);
  assert.equal(mc.daily.pulse, 'ok');
  assert.equal(mc.daily.bg, 1);
  assert.deepEqual(mc.monthly, { source: 'boss', computedAt: null, weeks: [70, 74, 79, 83], delta: 13 });
  assert.equal(mc.weekly.detail.approved, 1);
  assert.equal(mc.weekly.detail.refused, 1);
  assert.equal(mc.weekly.detail.refusalReason, 'scope-hold');
  assert.equal(view.kpis.fleetAvg, 83);
  assert.deepEqual(view.kpis.alignment, { approved: 1, refused: 1, pct: 50 });
  const grokCard = view.quotas.find((q) => q.key === 'grokbot');
  assert.ok(grokCard, 'Grok Bot snapshot becomes a quota card');
  assert.equal(grokCard.name, 'Grok Bot week');
  assert.equal(grokCard.pct, 44);
  assert.equal(grokCard.bg, 1);
  assert.equal(view.kpis.quotaFillPct, 44);

  const persisted = JSON.parse(fs.readFileSync(path.join(state, 'bot-scoring.json'), 'utf8'));
  assert.equal(persisted.weekly[view.periods.week].mycodebox.delivery, 30);
  assert.equal(persisted.pausable.length, 4);
  assert.equal(persisted.alignment.length, 2);
  const raw = await (await fetch(`${base}/api/bot-scoring/state`)).json();
  assert.equal(raw.ok, true);
  assert.equal(raw.state.alignment[1].reason, 'scope-hold');
  assert.equal((await fetch(`${base}/api/bot-scoring/nope`)).status, 404);
  const before = stored();
  assert.equal((await run('?dryRun=1')).source, 'hermes');
  assert.equal(stored(), before);
  assert.equal((await run('')).ok, true);
  assert.equal((await (await fetch(`${base}/api/bot-scoring`)).json()).bots[0].daily.source, 'hermes');
});
