// Purely technical Fable doubts go to the manager, not the owner; the same action asked by two sessions is asked once (owner / manager 2026-11-29:
// 13 of the owner's 34 parked suggestions were design / scope / risk calls, and two were asked twice). Fable is a fake: no model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createSuggestions } from '../suggestions.js';
import { createSuggestionTriage, parseVerdicts, technicalDoubt, SYSTEM } from '../suggestion-triage.js';
import { parkedRowsHtml } from '../public/parked-view.js';
import { suggestionsModel } from '../public/status-tiles.js';
import { ASK_WORDS } from '../reflection.js';

const LIST = ['Suggestions:', 'Worth doing:',
  '1. run the merge queue separately from the dashboard process',
  '2. measure key to letter latency while the owner plays a real LoL game',
  '3. buy a paid Sentry plan to catch these errors',
  'Smaller:', '4. rename the backend mcp package that hides the installed library',
  '5. put the signing passwords on the Mac too',
  `STATUS: needs-manager: ${ASK_WORDS} — should I do 1?`].join('\n');
const OPUS = ['1: DOUBT proposed yes - architecture', '2: DOUBT proposed yes - needs a game', '3: YES - better errors', '4: DOUBT proposed yes - many imports', '5: DOUBT proposed yes - secrets'].join('\n');

function rig(second) {
  const dir = tmp('sugg-dm-');
  const ledger = createSuggestions({ stateDir: dir });
  const owner = [], manager = [];
  const tri = createSuggestionTriage({ stateDir: dir, ledger, mode: () => 'live',
    ask: async () => ({ ok: true, text: OPUS }),
    askSecond: async () => (typeof second === 'function' ? second() : second),
    apply: async (name, ds) => { ledger.triaged(name, ds); }, send: async () => {},
    ownerItems: (name, rows, ds) => owner.push(...ds.map((d) => d.n)), managerItems: (name, ds) => manager.push(...ds.map((d) => d.n)) });
  return { ledger, tri, owner, manager, it: (n, s = 's1') => ledger.get(s).items.find((i) => i.n === n) };
}

test('technicalDoubt: only a stated "for manager" with a stated proposal, no floor and no in-person or secret sign', () => {
  const d = (why, extra = {}) => ({ verdict: 'doubt', proposed: 'yes', explicit: true, who: 'manager', why, ...extra });
  assert.equal(technicalDoubt({ text: 'run the merge queue separately from the dashboard' }, d('architecture choice')), true);
  assert.equal(technicalDoubt({ text: 'run the merge queue separately' }, d('x', { who: undefined })), false);   // no tag
  assert.equal(technicalDoubt({ text: 'run the merge queue separately' }, d('x', { explicit: false })), false);   // no stated proposal
  assert.equal(technicalDoubt({ text: 'buy a paid Sentry plan' }, d('x')), false);   // floor word in the item
  assert.equal(technicalDoubt({ text: 'x', floor: 'money' }, d('x')), false);
  assert.equal(technicalDoubt({ text: 'try it on the owner\'s Mac' }, d('x')), false);   // in person
  assert.equal(technicalDoubt({ text: 'put the signing passwords on the Mac' }, d('x')), false);   // a secret
  assert.equal(technicalDoubt({ text: 'remove the one-minute hold' }, d('extra test runs, the owner must approve spending')), false);   // Fable's own reason
  assert.equal(technicalDoubt({ text: 'x' }, { verdict: 'yes', who: 'manager' }), false);
});

test('the same action asked by two sessions is one row with both names; different actions and different floors stay apart', () => {
  const ledger = createSuggestions({ stateDir: tmp('sugg-tw-') });
  const park = (s, items) => { ledger.observe(s, ['Suggestions:', ...items.map((t, k) => `${k + 1}. ${t}`), `STATUS: needs-manager: ${ASK_WORDS} — should I do 1?`].join('\n'));
    ledger.triaged(s, items.map((t, k) => ({ n: k + 1, decision: 'owner', proposed: 'yes', why: 'doubt' }))); };
  park('a', ['Measure key → letter during a real moving LoL scene. The 71–79 ms was measured on a mostly dark, still frame, so it\'s the easy case.',
    'Do the frame conversion on the GPU instead of the CPU. This is the next step toward 50 ms, and likely fixes the 7 % skipped captures.']);
  park('b', ['Measure key → letter during a real moving LoL scene. Round 5 ran on a mostly dark, quiet frame, so the 71–79 ms figure is the easy case.',
    'Convert frames to NV12 on the GPU instead of the CPU (the known next step toward the 50 ms target). It removes the CPU copy, which is the likely cause of the 7 % skipped captures.',
    'Add page rm <slug> so agents can unpublish a page without deleting folders by hand.']);
  const rows = ledger.chipItems();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].also, [{ session: 'b', n: 1, text: rows[0].also[0].text }]);
  assert.deepEqual(rows[1].also.map((t) => `${t.session}:${t.n}`), ['b:2']);
  assert.equal(rows[2].also, undefined);
  assert.equal(ledger.ownerItems().length, 5);   // the record keeps both; only the list merges
  const html = parkedRowsHtml(rows);
  assert.match(html, /<b>a · 1<\/b> <b>\+ b · 1<\/b>/);
  assert.equal(suggestionsModel(rows).count, 3); assert.equal(suggestionsModel(rows).meta, '2 sessions');
});

// 2026-11-29: a parked item the second review approved was only recorded; the session heard nothing and the work was missed
test('the manager list merges twins too, so the same action is never answered twice', () => {
  const ledger = createSuggestions({ stateDir: tmp('sugg-mtw-') });
  const park = (s, t) => { ledger.observe(s, ['Suggestions:', `1. ${t}`, `STATUS: needs-manager: ${ASK_WORDS} — should I do 1?`].join('\n'));
    ledger.triaged(s, [{ n: 1, decision: 'manager', proposed: 'yes', why: 'technical' }]); };
  park('a', 'Do the frame conversion on the GPU instead of the CPU. This is the next step toward 50 ms, and likely fixes the 7 % skipped captures.');
  park('b', 'Convert frames to NV12 on the GPU instead of the CPU (the known next step toward the 50 ms target). It removes the CPU copy, which is the likely cause of the 7 % skipped captures.');
  const rows = ledger.managerItems();
  assert.equal(rows.length, 1); assert.deepEqual(rows[0].also.map((t) => `${t.session}:${t.n}`), ['b:1']);
});
