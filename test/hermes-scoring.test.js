// Hermes scoring job: model, idempotency, source marking, view and Europe/Paris schedule. Placeholder values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createBotScoring, buildScoringView } from '../bot-scoring.js';
import { createHermesScoring } from '../hermes-scoring.js';
import { monthWeeks } from '../hermes-scoring-model.js';
import { nextRunAt, startHermesSchedule } from '../hermes-scoring-schedule.js';
import { SCORED_BOTS } from '../hermes-scoring-constants.js';
import { renderTable } from '../public/bot-scoring.js';

const NOW = Date.parse('2026-12-30T17:00:00Z');   // Wednesday of 2026-W53
const quota = { plans: [{ plan: 'claude', windows: [{ name: 'week', usedPercent: 70 }] }] };

function setup({ instances = [], quotaNow = quota } = {}) {
  const file = path.join(tmp('hermes-scoring-'), 'bot-scoring.json');
  const clock = { now: NOW };
  const store = createBotScoring({ file, now: () => clock.now });
  const view = async (stored, now) => buildScoringView({ stored, quota: quotaNow, instances, now });
  return { file, clock, store, view, scoring: createHermesScoring({ store, view, now: () => clock.now }) };
}
const seed = async (store) => {
  for (const bot of SCORED_BOTS) await store.putWeekly({ bot, delivery: 28, usage: 10, autonomy: 10, alignment: 10, userBugs: 0, perTask: 1 });
};
const bugSession = (name, day) => ({ name, start: Date.parse(`${day}T10:00:00Z`), end: Date.parse(`${day}T11:00:00Z`), started_by: 'dashboard' });

test('model: pillars, score, pulse for the 8 bots', async () => {
  const { store, scoring } = setup();
  await seed(store);
  await store.addAlignment({ bot: 'konto', decision: 'approved' });
  await store.addAlignment({ bot: 'konto', decision: 'refused', reason: 'scope' });
  await store.addAlignment({ bot: 'konto', decision: 'approved' });
  const r = await scoring.run();
  assert.deepEqual(Object.keys(r.weekly), SCORED_BOTS);
  // usage 8 + 7 = 15, autonomy unknown = 18, alignment neutral = 10
  assert.deepEqual([r.weekly.boss.delivery, r.weekly.boss.usage, r.weekly.boss.autonomy, r.weekly.boss.alignment], [28, 15, 18, 10]);
  assert.equal(r.daily.boss.score, 71);
  assert.equal(r.daily.boss.pulse, 'ok');
  assert.equal(r.weekly.konto.alignment, 13);
});

test('model: archived % drives autonomy and a new user bug session costs 1 delivery, once', async () => {
  const instances = [bugSession('kozy-bug-1', '2026-12-29')];
  const { store, scoring } = setup({ instances });
  await seed(store);
  for (let i = 0; i < 3; i++) await scoring.run();
  const w = (await store.get()).weekly['2026-W53'].kozy;
  assert.equal(w.delivery, 27);
  assert.equal(w.autonomy, 18);   // 100% archived
  assert.equal(w.perTask, 1);
});

test('model: delivery is carried into the next week; no stored delivery means no score', async () => {
  const { store, scoring, clock } = setup({ quotaNow: null });
  await store.putWeekly({ bot: 'boss', delivery: 30, usage: 12 });
  clock.now = Date.parse('2027-01-05T18:00:00Z');
  const r = await scoring.run();
  assert.equal(r.weekly.boss.delivery, 30);
  assert.equal(r.weekly.boss.usage, 12);   // no quota reading: carried
  assert.equal(r.weekly.kozy.delivery, undefined);
  assert.equal(r.daily.kozy.score, undefined);
});

test('store: idempotent per period, dry run writes nothing, source marking and view', async () => {
  const { file, store, scoring, view } = setup();
  await seed(store);
  const before = fs.readFileSync(file, 'utf8');
  const dry = await scoring.run({ dryRun: true });
  assert.equal(dry.stored.weekly.boss.delivery, 28);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(await scoring.hasToday(), false);
  assert.equal((await view(await store.get(), NOW)).bots[0].weekly.source, 'boss');

  await scoring.run();
  const first = fs.readFileSync(file, 'utf8');
  await scoring.run();
  assert.equal(fs.readFileSync(file, 'utf8'), first);
  assert.equal(await scoring.hasToday(), true);
  const v = await view(await store.get(), NOW);
  for (const k of ['daily', 'weekly', 'monthly']) {
    assert.equal(v.bots[0][k].source, 'hermes');
    assert.equal(v.bots[0][k].computedAt, new Date(NOW).toISOString());
    assert.match(renderTable(v, k), />Hermes<\/em>/);
  }
  assert.equal(v.bots.at(-1).weekly.source, null);   // the hermes row is not scored

  await store.putWeekly({ bot: 'boss', delta: 1 });
  assert.equal((await view(await store.get(), NOW)).bots[0].weekly.source, 'boss');
  await assert.rejects(store.putDaily({ bot: 'boss', goals: 1, source: 'hermes' }), /unknown field/);
});

test('monthly: last 4 ISO weeks of the UTC month, earlier stored entries kept', async () => {
  assert.deepEqual(monthWeeks(NOW), { month: '2026-12', weeks: ['2026-W50', '2026-W51', '2026-W52', '2026-W53'] });
  const { store, scoring } = setup();
  await seed(store);
  await store.putMonthly({ bot: 'boss', month: '2026-12', weeks: [60, null, 65, 1] });
  assert.deepEqual((await scoring.run()).monthly.boss.weeks, [60, null, 65, 71]);
});

test('monthly: on 2027-01-01 the page reads the Hermes snapshot under 2027-01, mid-month fills its own slot', async () => {
  const { store, scoring, view, clock } = setup();
  await seed(store);
  clock.now = Date.parse('2027-01-01T10:54:00Z');
  const first = await scoring.run();
  assert.equal(first.month, '2027-01');
  const jan1 = await view(await store.get(), clock.now);
  for (const bot of jan1.bots.filter((b) => SCORED_BOTS.includes(b.id))) {
    assert.equal(bot.monthly.source, 'hermes');
    assert.deepEqual(bot.monthly.weeks, [first.daily[bot.id].score, null, null, null]);   // 2026-W53: first slot
  }

  clock.now = Date.parse('2027-01-14T18:00:00Z');   // 2027-W02: second slot
  const mid = await scoring.run();
  const saved = await store.get();
  assert.deepEqual(saved.monthly['2027-01'].boss.weeks, [first.daily.boss.score, mid.daily.boss.score, null, null]);
  await scoring.run();
  assert.deepEqual((await store.get()).monthly, saved.monthly);
});

test('monthly: the last days of a month whose week belongs to the next one take the last slot', async () => {
  const { store, scoring, clock } = setup();
  await seed(store);
  await store.putMonthly({ bot: 'boss', month: '2027-03', weeks: [60, 61, 62, 63] });
  clock.now = Date.parse('2027-03-30T17:00:00Z');   // 2027-W13, Thursday in April
  const r = await scoring.run();
  assert.deepEqual(r.monthly.boss.weeks, [60, 61, 62, r.daily.boss.score]);
});

test('schedule: the start-up catch-up runs only when today has no Hermes snapshot', async () => {
  for (const [has, expected] of [[false, 1], [true, 0]]) {
    let runs = 0;
    startHermesSchedule({ scoring: { hasToday: async () => has, run: async () => { runs++; } }, delayMs: 1 });
    await new Promise((done) => setTimeout(done, 20));
    assert.equal(runs, expected);
  }
});

test('schedule: 19:00 Europe/Paris across both DST changes', () => {
  const next = (iso) => new Date(nextRunAt(Date.parse(iso))).toISOString();
  assert.equal(next('2026-12-30T12:00:00Z'), '2026-12-30T18:00:00.000Z');
  assert.equal(next('2026-12-30T18:00:00Z'), '2026-12-31T18:00:00.000Z');
  assert.equal(next('2027-03-27T19:00:00Z'), '2027-03-28T17:00:00.000Z');
  assert.equal(next('2027-10-30T18:00:00Z'), '2027-10-31T18:00:00.000Z');
});
