// Approved suggestions of a session with a large context go to a new small session, not back into the old one (owner 2026-12-03:
// a 160k-context review session built 4 items after its done and cost ~$10). Opus is a fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createSuggestions } from '../suggestions.js';
import { createSuggestionTriage, sessionMessage } from '../suggestion-triage.js';

const TURN = ['Suggestions:', 'Worth doing:', '1. add a unit test for two catch-ups at once', '2. log every refused lease claim with the name of its holder',
  'STATUS: needs-owner: improvement suggestions above, nothing built - should I do 1?'].join('\n');

function rig({ big, fresh }) {
  const dir = tmp('fresh-sug-'), ledger = createSuggestions({ stateDir: dir, now: () => Date.now() });
  ledger.asked('review-x', 'STATUS: done — original goal met · closing review: docs none needed · leftovers none · unverified none · bugs: none');
  ledger.observe('review-x', TURN);
  const sent = [], applied = [], spawned = [];
  const tri = createSuggestionTriage({ stateDir: dir, ledger, mode: () => 'live', ask: async () => ({ ok: true, text: '1: YES - cheap\n2: NO - small' }),
    bigContext: async () => big, fresh: fresh === false ? null : async (n, items) => { spawned.push([n, items.map((i) => i.n)]); return { name: 'review-x-sug1' }; },
    apply: async (n, ds, opts) => { applied.push(opts); ledger.triaged(n, ds, { delegated: opts.skipRound }); return null; }, send: async (n, t) => { sent.push(t); } });
  return { tri, ledger, sent, applied, spawned };
}

test('a big-context session: the YES items go to a new session, the old one is told not to build and gets no round', async () => {
  const r = rig({ big: true });
  await r.tri.triage('review-x');
  assert.deepEqual(r.spawned, [['review-x', [1]]]);
  assert.deepEqual(r.applied, [{ skipRound: true }]);
  assert.equal(r.ledger.get('review-x').clear.how, 'delegated');
  assert.equal(r.ledger.get('review-x').replied.how, 'listed');
  assert.match(r.sent[0], /review-x-sug1/); assert.match(r.sent[0], /do NOT build them yourself/); assert.doesNotMatch(r.sent[0], /YES, build now|Build the YES items/);
});

test('a small-context session builds its own items as before; a failed spawn falls back to the old flow', async () => {
  const a = rig({ big: false });
  await a.tri.triage('review-x');
  assert.deepEqual(a.spawned, []); assert.deepEqual(a.applied, [{ skipRound: false }]); assert.match(a.sent[0], /Build the YES items/);
  assert.equal(a.ledger.get('review-x').clear, undefined, 'the original session still owns approved work');
  const b = rig({ big: true, fresh: false });
  await b.tri.triage('review-x');
  assert.match(b.sent[0], /Build the YES items/);
  assert.match(sessionMessage([{ n: 1, text: 'x', decision: 'yes' }], { fresh: 'n-sug1' }), /n-sug1/);
});
