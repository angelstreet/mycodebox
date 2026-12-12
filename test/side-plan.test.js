// The session list plan with bots (TASK-280): sections, the bot filter, threads under a bot, pinned bots apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sidePlan, botOfStarter } from '../public/side-plan.js';

const proj = { a: 'mycodebox', b: 'mycodebox', c: 'virtualpytest', d: 'virtualpytest', m: 'mycodebox' };
const bots = [{ id: 'codebox', project: 'mycodebox' }, { id: 'vpt', project: 'virtualpytest' }];
const startedBy = { a: 'codebox', c: 'vpt' };
const base = (over = {}) => {
  const layout = { pins: [], botPins: [], collapsed: [], groupBy: 'project', ...(over.layout || {}) };
  const secOf = (n) => (layout.pins.includes(n) ? 'pin' : `g:${proj[n]}`);
  return { names: Object.keys(proj), layout, secOf, groupNames: ['mycodebox', 'virtualpytest'], bots, botOf: (n) => startedBy[n] || null, ...over, layout };
};
// a compact view of the plan: '#title count', 'bot:id', '  name' (a thread), 'name'
const view = (plan) => plan.map((p) => (p.shared ? 'shared' : p.hdr ? `#${p.hdr.title} ${p.count}` : p.bot ? `bot:${p.bot}` : p.thread ? `  ${p.name}` : p.name));

test('a bot is the first row of its project group, its sessions under it like threads', () => {
  assert.deepEqual(view(sidePlan(base())), ['#mycodebox 4', 'bot:codebox', '  a', 'b', 'm', '#virtualpytest 3', 'bot:vpt', '  c', 'd']);
  const thr = sidePlan(base()).find((p) => p.name === 'a');
  assert.equal(thr.thread, 'codebox');
  assert.equal(thr.sec, 'g:mycodebox');
});

test('the bot filter keeps only the bots and their threads, under the Shared row', () => {
  assert.deepEqual(view(sidePlan(base({ botsOnly: true }))), ['shared', '#mycodebox 2', 'bot:codebox', '  a', '#virtualpytest 2', 'bot:vpt', '  c']);
});

test('the bot filter drops a section without a bot', () => {
  const plan = sidePlan(base({ botsOnly: true, bots: [bots[0]] }));
  assert.deepEqual(view(plan), ['shared', '#mycodebox 2', 'bot:codebox', '  a']);
  // no bot: no Shared row; the filter off: no Shared row
  assert.equal(sidePlan(base({ botsOnly: true, bots: [] })).some((p) => p.shared), false);
  assert.equal(sidePlan(base()).some((p) => p.shared), false);
});

test('the hidden-bots filter drops the bots and their threads, keeps every other session', () => {
  assert.deepEqual(view(sidePlan(base({ botsHidden: true }))), ['#mycodebox 2', 'b', 'm', '#virtualpytest 1', 'd']);
  // a pinned session started by a bot stays (its pin wins, as in the bots-only view)
  assert.deepEqual(view(sidePlan(base({ botsHidden: true, layout: { pins: ['a'] } }))), ['#Pinned 1', 'a', '#mycodebox 2', 'b', 'm', '#virtualpytest 1', 'd']);
  // never the Shared row, and never a Bots section when the bots are hidden
  assert.equal(sidePlan(base({ botsHidden: true })).some((p) => p.shared), false);
  const flat = sidePlan({ names: ['a', 'b'], layout: { pins: [], botPins: [], collapsed: [], groupBy: '' }, secOf: () => 'other', bots, botOf: (n) => startedBy[n] || null, botsHidden: true });
  assert.deepEqual(view(flat), ['b']);
});

test('pinned bots and pinned sessions are two groups on top; a pinned bot keeps its threads', () => {
  const plan = sidePlan(base({ layout: { pins: ['d'], botPins: ['codebox'] } }));
  assert.deepEqual(view(plan), ['#Pinned bots 2', 'bot:codebox', '  a', '#Pinned sessions 1', 'd', '#mycodebox 2', 'b', 'm', '#virtualpytest 2', 'bot:vpt', '  c']);
  assert.equal(plan.find((p) => p.name === 'a').sec, 'botpin');
});

test('a pinned session started by a bot stays in Pinned (its pin wins)', () => {
  const plan = sidePlan(base({ layout: { pins: ['a'] } }));
  assert.deepEqual(view(plan).slice(0, 4), ['#Pinned 1', 'a', '#mycodebox 3', 'bot:codebox']);
  assert.ok(!plan.some((p) => p.name === 'a' && p.thread));
});

test('not grouped by project: bots get their own Bots section after the pins', () => {
  const layout = { pins: [], botPins: [], collapsed: [], groupBy: '' };
  const plan = sidePlan({ names: ['a', 'b', 'c'], layout, secOf: () => 'other', groupNames: [], bots, botOf: (n) => startedBy[n] || null });
  assert.deepEqual(view(plan), ['#Bots 4', 'bot:codebox', '  a', 'bot:vpt', '  c', '#Other 1', 'b']);
});

test('no bots: the plan is the list as before (no headers without pins or groups)', () => {
  const layout = { pins: [], botPins: [], collapsed: [], groupBy: '' };
  assert.deepEqual(view(sidePlan({ names: ['a', 'b'], layout, secOf: () => 'other', bots: [] })), ['a', 'b']);
});

test('a session of a bot that is gone stays a normal row', () => {
  const plan = sidePlan(base({ bots: [bots[1]] }));
  assert.deepEqual(view(plan).slice(0, 4), ['#mycodebox 3', 'a', 'b', 'm']);
});

test('filters: a hidden thread is not listed, a folded section folds its bot and threads', () => {
  const plan = sidePlan(base({ visible: new Set(['b', 'c', 'd', 'm']), filtered: true, layout: { collapsed: ['g:virtualpytest'] } }));
  assert.deepEqual(view(plan), ['#mycodebox 3/4', 'bot:codebox', 'b', 'm', '#virtualpytest 3', 'bot:vpt', '  c', 'd']);
  assert.ok(plan.filter((p) => p.sec === 'g:virtualpytest' && !p.hdr).every((p) => p.closed));
});

test('the starter of a bot session is bot:<id>', () => {
  assert.equal(botOfStarter('bot:mcb-codebox'), 'mcb-codebox');
  assert.equal(botOfStarter('owner'), null);
  assert.equal(botOfStarter('bot:'), null);
  assert.equal(botOfStarter('bot:../x'), null);
  assert.equal(botOfStarter(null), null);
});
