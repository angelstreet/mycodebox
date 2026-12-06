// Two different reviewer chains exist and a reader must not take one order for the other (suggestion of
// harness-poster-review-cut, 2026-12-06): an integrate request is read Opus first (ai-approver.js), while a
// needs-manager / blocked / failed stop is reviewed Sonnet first (manager-judgement.js). The poster and the canonical
// STATUS table must each say which chain they mean, and the poster's order must follow the code that runs it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_APPROVER_ORDER } from '../ai-approver.js';
import { nextModel } from '../manager-judgement.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const poster = read('docs/harness-pages/harness-poster.html');
const statusTable = read('docs/STATUS-TABLE.md');

// How the poster names each step of ai-approver.js on screen.
const LABEL = { opus: 'Opus', sonnet: 'Sonnet', codex: 'Codex', minimax: 'MiniMax', 'opencode-deepseek': 'OpenCode DeepSeek' };
const shown = AI_APPROVER_ORDER.map((n) => {
  assert.ok(LABEL[n], `the poster has no on-screen name for the approver step "${n}"`);
  return LABEL[n];
});

test('the poster names the integrate-approval chain in the order ai-approver.js runs it', () => {
  assert.match(poster, new RegExp(`Integrate-approval chain: ${shown.join(', ')}\\.`));
});

test('the poster does not present that order as the stop review', () => {
  // The old unqualified line is what a reader matched against the STATUS table.
  assert.doesNotMatch(poster, /Order: Opus/);
  assert.match(poster, /A <code>needs-manager<\/code> stop is read by a different chain: Sonnet, then Opus, then Fable\./);
  assert.equal(nextModel('sonnet'), 'opus');
  assert.equal(nextModel('opus'), 'fable');
  assert.equal(nextModel('fable'), null);
});

test('the canonical STATUS table says its chain is the stop one and names the Opus-first integrate chain', () => {
  assert.match(statusTable, /Sonnet -> Opus -> Fable/);
  assert.match(statusTable, /This is the \*\*stop-review chain\*\*, not the Opus-first \*\*integrate-approval\*\* chain/);
  assert.match(statusTable, /Opus, Sonnet, Codex, MiniMax, OpenCode DeepSeek/);
});
