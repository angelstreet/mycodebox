// The claim on an approved suggestion (2026-12-06): a builder takes the item before it starts, so the sweep cannot hand the same item to a
// second builder. The sweep gave map2's item 1 to two builders (map2-sug4812 and map2-sug9450): the same suggestion was built twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { createSuggestions, CLAIM_GRACE_MS } from '../suggestions.js';
import { claimItems } from '../suggestion-builder.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIST = ['Suggestions:', '1. fix the two stale assertions in ui-pages-map.test.js', 'STATUS: done'].join('\n');

// a session with one approved item, and a gone session (its work is the backlog's)
function rig({ clock = Date.now } = {}) {
  const dir = tmp('sugg-claim-');
  const ledger = createSuggestions({ stateDir: dir, now: clock });
  ledger.observe('map2', LIST);
  ledger.triaged('map2', [{ n: 1, decision: 'yes', why: 'cheap fix' }]);
  return { dir, ledger };
}

test('an approved item is in the backlog; a builder that holds it takes it out of it', () => {
  let clock = Date.now();
  const { ledger } = rig({ clock: () => clock });
  assert.deepEqual(ledger.backlog(() => false).map((b) => b.n), [1]);   // the session is gone: the item waits for a builder
  ledger.claimItem('map2', 1, { by: 'map2-sug4812' });
  assert.deepEqual(ledger.backlog(() => false, new Set(['map2-sug4812'])).map((b) => b.n), []);   // held: no second builder
  assert.deepEqual(ledger.backlog(() => false, new Set(['map2-sug9450'])).map((b) => b.n), []);   // the builder may still be starting: still held
  clock += CLAIM_GRACE_MS + 1000;   // the builder is gone for long: the claim is stale
  assert.deepEqual(ledger.backlog(() => false, new Set(['map2-sug9450'])).map((b) => b.n), [1]);   // the item is free again
  assert.deepEqual(ledger.claimsOf('map2'), [], 'the stale claim file is gone with it');
});

test('a second builder is refused the item; a stale claim (its builder is gone for long) may be taken over', () => {
  let clock = Date.now();
  const { ledger } = rig({ clock: () => clock });
  ledger.claimItem('map2', 1, { by: 'map2-sug4812' });
  const second = ledger.claimItem('map2', 1, { by: 'map2-sug9450', live: new Set(['map2-sug4812']) });
  assert.equal(second.ok, false);
  assert.equal(second.by, 'map2-sug4812');
  // the builder is gone but its claim is young: it may still be starting, so the item stays held
  const young = ledger.claimItem('map2', 1, { by: 'map2-sug9450', live: new Set(['map2-sug9450']) });
  assert.equal(young.ok, false, 'a claim younger than the grace counts as held');
  // the claim is older than the grace and its builder is gone: it is stale, the item may be taken over
  clock += CLAIM_GRACE_MS + 1000;
  const taken = ledger.claimItem('map2', 1, { by: 'map2-sug9450', live: new Set(['map2-sug9450']) });
  assert.equal(taken.ok, true);
  assert.deepEqual(ledger.claimsOf('map2').map((c) => c.by), ['map2-sug9450']);
});

test('the claim is on disk: a second dashboard process (a deploy overlaps them) sees it', () => {
  const { dir, ledger } = rig();
  ledger.claimItem('map2', 1, { by: 'map2-sug4812' });
  const other = createSuggestions({ stateDir: dir });   // another process, its own copy of the ledger
  const r = other.claimItem('map2', 1, { by: 'map2-sug9450', live: new Set(['map2-sug4812']) });
  assert.equal(r.ok, false);
  assert.equal(r.by, 'map2-sug4812');
  assert.deepEqual(other.claimsOf('map2').map((c) => c.by), ['map2-sug4812']);   // it survives a restart too
});

test('the builder that does not start leaves the item free; closing it frees it as well', () => {
  const { ledger } = rig();
  ledger.claimItem('map2', 1, { by: 'map2-sug4812' });
  ledger.releaseItem('map2', 1);
  assert.deepEqual(ledger.claimsOf('map2'), []);
  assert.deepEqual(ledger.backlog(() => false).map((b) => b.n), [1]);
  ledger.claimItem('map2', 1, { by: 'map2-sug9450' });
  assert.ok(ledger.closeItem('map2', 1, { outcome: 'built', by: 'manager-agent' }));
  assert.deepEqual(ledger.claimsOf('map2'), []);
});

test('one builder per item: the second one gets nothing and is told who holds it', () => {
  const { ledger } = rig();
  const items = [{ n: 1, text: 'fix the two stale assertions in ui-pages-map.test.js' }];
  const first = claimItems({ ledger, session: 'map2', items, by: 'map2-sug4812', live: new Set(['map2-sug4812']) });
  assert.deepEqual(first.taken.map((i) => i.n), [1]);
  assert.deepEqual(first.busy, []);
  const second = claimItems({ ledger, session: 'map2', items, by: 'map2-sug9450', live: new Set(['map2-sug4812', 'map2-sug9450']) });
  assert.deepEqual(second.taken, []);
  assert.deepEqual(second.busy.map((b) => [b.n, b.claimedBy]), [[1, 'map2-sug4812']]);
});

test('the server claims the items before it starts a builder, and frees them when it does not start', () => {
  const s = readFileSync(join(ROOT, 'server.js'), 'utf8');
  const fn = s.slice(s.indexOf('async function startFreshForSuggestions'), s.indexOf('const suggestionTriage = createSuggestionTriage'));
  assert.ok(fn.indexOf('claimItems(') < fn.indexOf('startOnChain('), 'the claim comes before the builder starts');
  assert.match(fn, /suggestions\.releaseItem\(name, Number\(it\.n\)\)/, 'a builder that does not start frees the items');
  assert.match(s, /const builderLive = listOk \?[^;]*: null;/, 'a broken tmux list frees nothing: every claim counts as held');
  assert.match(s, /suggestions\.backlog\(.*builderLive\);/, 'the backlog skips an item a builder holds');
});
