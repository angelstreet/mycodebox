import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../scripts/full-suite-check.js';

test('green suite: no findings', () => {
  const r = summarize('ℹ tests 10\nℹ pass 10\nℹ fail 0\n', 0, 'abc12345');
  assert.deepEqual(r.findings, []);
  assert.match(r.summary, /10 of 10 passed/);
});

test('plugin tests: named when green; a failure or a skip is a finding although node is green', () => {
  const node = 'ℹ tests 10\nℹ pass 10\nℹ fail 0\n';
  const ran = `${node}test-run: claude plugin test claude-plugin/one\n`;
  const ok = summarize(ran, 0, 'abc12345');
  assert.deepEqual(ok.findings, []);
  assert.match(ok.summary, /10 of 10 passed \+ plugin tests of claude-plugin\/one$/);
  const red = summarize(`${ran}(fail) a slow one [5000.99ms]\n  Error: timed out after 5000 ms\n(fail) a slow one [5000.99ms]\ntest-run: plugin tests of claude-plugin/one FAILED (exit 1)\n`, 1, 'abc12345');
  assert.equal(red.findings[0].key, 'full-suite:red');
  assert.match(red.findings[0].title, /0 failing, plugin tests not green/);
  assert.match(red.report, /- plugin tests of claude-plugin\/one FAILED \(exit 1\)\n- a slow one$/);
  assert.doesNotMatch(red.summary, /\+ plugin tests of/);
  const skipped = summarize(`${node}test-run: plugin tests of claude-plugin/one SKIPPED, not checked: no claude command\n`, 0, 'abc12345');
  assert.equal(skipped.findings.length, 1);
  assert.match(skipped.findings[0].body, /SKIPPED, not checked/);
});

test('red suite: one high finding naming the failing tests once', () => {
  const out = '✖ a breaks (1.2ms)\n✖ test/x.test.js (300001ms)\nℹ tests 10\nℹ pass 8\nℹ fail 2\n✖ failing tests:\n✖ a breaks (1.2ms)\n';
  const r = summarize(out, 1, 'abc12345');
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].key, 'full-suite:red');
  assert.match(r.findings[0].title, /2 failing/);
  assert.match(r.report, /- a breaks\n- test\/x\.test\.js/);
  assert.doesNotMatch(r.report, /failing tests:/);
});
