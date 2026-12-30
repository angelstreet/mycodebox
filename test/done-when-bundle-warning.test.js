// A task opened with a "Done when" line that bundles several numbered parts is warned: the goal store, the approved round's message and cbsession.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { createGoalStore, bundleWarning, roundListText, checklistFields } from '../goal-check.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const THREE = '(1) the list shows every caller. (2) those sends are held. (3) it is checked live.';
const brief = (...lines) => `Goal: probe the warning\n\nDone when:\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}\n\nTime box: 30 min\n`;

test('bundleWarning names each bundling line and its parts, in every numbering style', () => {
  assert.match(bundleWarning([THREE, 'the release note is written.']), /^Warning: "Done when" line 1 bundles 3 numbered parts\./);
  assert.match(bundleWarning(['fine', '1) a is shown; 2) b is held']), /line 2 bundles 2 /);
  assert.match(bundleWarning(['Both hold: 1. a is shown. 2. b is held.']), /line 1 bundles 2 /);
  assert.match(bundleWarning([THREE, 'x', THREE]), /line 1 bundles 3 numbered parts; "Done when" line 3 bundles 3/);
});

test('bundleWarning stays quiet on ordinary lines', () => {
  for (const line of ['the release note is written.', 'step (1) of the runbook passes', 'move to phase 2. Then check', 'the reply to line 1) names it and exits 2)',
    'version 1.2 is live after 2. 5 minutes', 'the check on (2) holds', 'suggestion 4 - Add a preview option', '']) assert.equal(bundleWarning([line]), '', line);
});

test('the goal store keeps the warning and hands it to onTask; none on a plain list', () => {
  const seen = [];
  const store = createGoalStore({ stateDir: tmp('bundle-'), newTask: () => 'T-261130-abcdef', onTask: (n, e) => seen.push(e.warning) });
  assert.match(store.capture('bundled', brief(THREE, 'the release note is written.')).warning, /line 1 bundles 3 /);
  assert.equal(store.capture('plain', brief('the page loads', 'the release note is written.')).warning, undefined);
  assert.equal(seen.length, 2);
  assert.match(seen[0], /line 1 bundles 3 /);
  assert.equal(seen[1], undefined);
});

test("an approved round's recorded list carries the warning and is still a whole checklist", () => {
  const text = roundListText({ lines: [THREE, 'the second'] });
  assert.match(text, /^Warning: "Done when" line 1 bundles 3 .*This round's "Done when" list is already recorded \(2 line/);
  assert.deepEqual(checklistFields(text), { checklist: true, checklistLines: 2 });
  assert.match(roundListText({ lines: ['one thing'] }), /^This round's/);
});

test('cbsession says it to whoever starts the session (-x), and not for a plain brief', () => {
  const home = tmp('bundle-cb-'), work = join(home, 'work');
  mkdirSync(work, { recursive: true });
  const run = (text) => {
    const file = join(home, 'brief.md');
    writeFileSync(file, text);
    return spawnSync('bash', [join(ROOT, 'scripts/cbsession'), '-n', 'zz-bundle', '-d', work, '-f', file, '-x'],
      { env: { CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: home, TMPDIR: home, CBSESSION_CAP: 'off' }, encoding: 'utf8' });
  };
  const bundled = run(brief(THREE));
  assert.equal(bundled.status, 0, bundled.stderr);
  assert.match(bundled.stderr, /cbsession: Warning: "Done when" line 1 bundles 3 numbered parts/);
  const plain = run(brief('the page loads'));
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stderr, /bundles/);
});
