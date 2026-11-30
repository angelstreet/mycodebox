import test from 'node:test';
import assert from 'node:assert/strict';
import { testerBrief } from '../tester-worker.js';
import { count, report } from '../scripts/landed-match-count.js';

const lines = ['suggestion 1 - one', 'suggestion 2 - two', 'a free line'];
const req = { id: 'int-a', task: 'T-261130-aaaaaa', repo: 'mycodebox', session: 'dev', mergeSha: 'a'.repeat(40), state: 'merged' };
// the real brief, so a change of its wording fails here instead of counting zero
const brief = (landed) => testerBrief(req, { parts: lines, landed });
const landed = [{ id: 'int-b', repo: 'mycodebox', branch: 'x', mergeSha: 'b'.repeat(40), commits: [{ sha: 'c'.repeat(40), message: 'fix\n\nsuggestion 1' }] }];
const row = (request, promptFile, extra = {}) => ({ kind: 'run', at: '2026-12-01T10:00:00Z', started: true, request, promptFile, developer: 'dev', lineTexts: lines, ...extra });

test('suggestion lines are counted from the real brief; other lines, older runs and unstarted runs are left out', () => {
  const files = { a: brief(landed), b: brief([]) };
  const read = (f) => { if (!(f in files)) throw new Error('gone'); return files[f]; };
  const c = count([row('int-a', 'a'), row('int-a', 'a'), row('int-b', 'b'), row('int-c', 'gone'),
    row('int-old', 'a', { at: '2026-11-29T10:00:00Z' }), row('int-dry', 'a', { started: false })], { sinceMs: Date.parse('2026-11-30T00:00:00Z'), read });
  assert.deepEqual(c.matched, ['int-a line 1 (developer dev)']);
  assert.deepEqual(c.unmatched, ['int-a line 2 (developer dev)']);
  assert.equal(c.noMerges.length, 2);
  assert.equal(c.unreadable.length, 2);
  assert.match(report(c), /^suggestion lines in tester briefs: 4; name a merge: 1; merges listed, none matched: 1; no merge listed: 2;/);
});
