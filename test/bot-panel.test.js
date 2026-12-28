// bot-panel.js pure rules: payload validation for routines / needsYou / goals, the project goal parsers
// (docs/GOALS.md, docs/goals/GOAL-*.md) and the bot-scoring row mapping. Fixtures only; no I/O.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as BP from '../bot-panel.js';

test('validatePanelPayload: POST /panel needs one known field; items are normalized and checked', () => {
  const bad = (b) => BP.validatePanelPayload(b, { requireAny: true });
  assert.equal(BP.validatePanelPayload(null, { requireAny: true }).ok, false);
  assert.equal(BP.validatePanelPayload([], { requireAny: true }).ok, false);
  assert.match(bad({}).error, /at least one of routines, needsYou, goals/);
  assert.match(bad({ other: [] }).error, /unknown field "other"/);
  assert.match(bad({ routines: 'x' }).error, /routines: must be an array/);
  assert.match(bad({ routines: [{ name: '' }] }).error, /routines\.0\.name: required/);
  assert.match(bad({ routines: [{ name: 'a', bogus: 1 }] }).error, /routines\.0: unknown field "bogus"/);
  assert.match(bad({ routines: [{ name: 'a', enabled: 'yes' }] }).error, /enabled: must be true or false/);
  assert.match(bad({ routines: Array.from({ length: 51 }, (_, i) => ({ name: `r${i}` })) }).error, /at most 50 items/);
  assert.match(bad({ needsYou: [{ title: 'x', kind: 'other' }] }).error, /kind: one of approval, question, review, input/);
  assert.match(bad({ needsYou: [{ prompt: '' }] }).error, /title: required/);
  assert.match(bad({ goals: [42] }).error, /must be a string or an object/);
  assert.match(bad({ goals: [{ title: 'x'.repeat(201) }] }).error, /at most 200 characters/);
  const ok = BP.validatePanelPayload({ routines: [{ name: 'Morning', schedule: '0 9 * * *' }], needsYou: [{ prompt: 'Approve?', kind: 'approval' }], goals: ['Ship the panel', { title: 'Done one', done: true }] }, { requireAny: true });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.fields, {
    routines: [{ name: 'Morning', schedule: '0 9 * * *', trigger: null, enabled: true, note: null, nextRun: null }],
    needsYou: [{ title: 'Approve?', kind: 'approval', detail: null, since: null }],
    goals: [{ title: 'Ship the panel', status: null, done: false, note: null }, { title: 'Done one', status: null, done: true, note: null }],
  });
});

test('validatePanelPayload on /sync only checks the panel fields it finds (messages stay W.syncBody\'s job)', () => {
  const r = BP.validatePanelPayload({ messages: [], routines: [{ name: 'Hourly', trigger: 'hourly', enabled: false, note: 'quiet', nextRun: '09:00' }], extra: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.fields), ['routines']);
  assert.deepEqual(r.fields.routines[0], { name: 'Hourly', schedule: null, trigger: 'hourly', enabled: false, note: 'quiet', nextRun: '09:00' });
  assert.deepEqual(BP.validatePanelPayload({ messages: [] }), { ok: true, fields: {} });
  assert.equal(BP.validatePanelPayload({ needsYou: [{}] }).ok, false);
});

test('normalizeStoredPanel: missing or malformed panel.json reads as an empty panel', () => {
  assert.deepEqual(BP.normalizeStoredPanel(null), { version: 1, routines: [], needsYou: [], goals: [], updatedAt: null });
  assert.deepEqual(BP.normalizeStoredPanel({ routines: 'bad', needsYou: [{ title: 'x' }], updatedAt: 5 }),
    { version: 1, routines: [], needsYou: [{ title: 'x' }], goals: [], updatedAt: null });
});

test('parseGoalsMarkdown: level-2 goals with ids, status line or table, generic headings skipped, deduped', () => {
  const md = [
    '# Goals', '', '## Product goals', '',
    '## G0. Ship the Grok panel', 'Status: active', 'some text', '',
    '## G1. Speed up the bot', '| 1 | x | Status | done |', '',
    '## Goal 2: Keep the rail', '**Status**: paused', '',
    '## G0. Ship the Grok panel', '',
  ].join('\n');
  assert.deepEqual(BP.parseGoalsMarkdown(md), [
    { id: 'G0', title: 'Ship the Grok panel', status: 'active', description: 'some text' },
    { id: 'G1', title: 'Speed up the bot', status: 'done', description: null },
    { id: 'G2', title: 'Keep the rail', status: 'paused', description: null },
  ]);
  // no ids at all: every ## heading except the generic ones; a quote/paragraph before the first subheading is the description
  const plain = '## Notes\n## Alpha goal\nStatus: open\n## Beta goal\n> Quoted line\n> continues here\n\n## Gamma goal\n**Status:** done\n## Checks\n';
  assert.deepEqual(BP.parseGoalsMarkdown(plain), [
    { id: null, title: 'Alpha goal', status: 'open', description: null },
    { id: null, title: 'Beta goal', status: null, description: 'Quoted line continues here' },
    { id: null, title: 'Gamma goal', status: 'done', description: null },
  ]);
  assert.deepEqual(BP.parseGoalsMarkdown(''), []);
  assert.equal(BP.parseGoalsMarkdown(md, { limit: 2 }).length, 2);
});

test('parseGoalFile: frontmatter/bold status, first # heading stripping the id, preamble description', () => {
  const fm = '---\nstatus: "in progress"\n---\n# GOAL-7: Write the docs\nbody\n';
  assert.deepEqual(BP.parseGoalFile('GOAL-7', fm), { id: 'GOAL-7', title: 'Write the docs', status: 'in progress', description: 'body' });
  const line = '# Something else\nStatus: done\n';
  assert.deepEqual(BP.parseGoalFile('GOAL-8', line), { id: 'GOAL-8', title: 'Something else', status: 'done', description: null });
  assert.deepEqual(BP.parseGoalFile('GOAL-9', 'no heading\n'), { id: 'GOAL-9', title: 'GOAL-9', status: null, description: null });
  // real goal-file shape: **Status:** active, **Arbitrator:** line, then the paragraph before the first subheading
  const real = '# GOAL-01 — Autonomous ops VM\n\n**Status:** active\n**Arbitrator:** the owner\n\nThe goal text.\ncontinues here.\n\n## End state\n- x\n';
  assert.deepEqual(BP.parseGoalFile('GOAL-01', real), { id: 'GOAL-01', title: 'Autonomous ops VM', status: 'active', description: 'The goal text. continues here.' });
  assert.deepEqual(BP.parseGoalFile('GOAL-01-ops-vm', real), { id: 'GOAL-01-ops-vm', title: 'Autonomous ops VM', status: 'active', description: 'The goal text. continues here.' });
});

test('scoreRowOf: grokbot-<name>/project maps to the bot-scoring row, aliases included, else null', () => {
  const view = { bots: [
    { id: 'mycodebox', name: 'mycodebox', weekly: { score: 80, pillars: { delivery: 20, usage: 20, autonomy: 20, alignment: 20 }, delta: 2 } },
    { id: 'virtualpytest', name: 'virtualpytest', weekly: { score: 70 } },
    { id: 'voicebox', name: 'voicebox', weekly: { score: 60 } },
    { id: 'boss', name: 'boss', weekly: { score: 50 } },
  ] };
  assert.equal(BP.scoreRowOf(view, { id: 'grokbot-mycodebox', project: null }).id, 'mycodebox');
  assert.equal(BP.scoreRowOf(view, { id: 'grokbot-virtualpytest', project: null }).id, 'virtualpytest');
  assert.equal(BP.scoreRowOf(view, { id: 'grokbot-voicebox', project: null }).id, 'voicebox');
  assert.equal(BP.scoreRowOf(view, { id: 'grokbot-boss', project: null }).id, 'boss');
  // fallback to bot.project when the id itself has no row
  assert.equal(BP.scoreRowOf(view, { id: 'grokbot-custom', project: 'mycodebox' }).id, 'mycodebox');
  assert.equal(BP.scoreRowOf(view, { id: 'grokbot-custom', project: 'virtualpytest-internal' }).id, 'virtualpytest');
  assert.equal(BP.scoreRowOf(view, { id: 'grokbot-nope', project: null }), null);
  assert.equal(BP.scoreRowOf(null, { id: 'grokbot-boss' }), null);
  assert.equal(BP.scoreRowOf({ bots: [] }, { id: 'grokbot-boss' }), null);
  assert.equal(BP.scoreRowOf(view, null), null);
});
