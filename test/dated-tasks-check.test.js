import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkDated, loadTasks, zurichDay } from '../scripts/dated-tasks-check.js';
import { run } from '../scripts/daily-checks.js';

const task = { id: 'count', due: '2026-12-06', title: 'Count the replies', body: 'Name the cause.', command: ['x'] };

test('a task waits before its date, is due on it and stays due until removed', () => {
  let ran = 0; const cmd = () => { ran++; return 'numbers'; };
  const before = checkDated({ tasks: [task], today: '2026-12-05', run: cmd });
  assert.deepEqual(before.findings, []); assert.equal(ran, 0); assert.match(before.report, /count: due 2026-12-06 \(waiting\)/);
  for (const today of ['2026-12-06', '2026-12-20']) {
    const r = checkDated({ tasks: [task], today, run: cmd });
    assert.deepEqual(r.findings.map((f) => f.key), ['dated:count']); assert.match(r.report, /numbers/);
  }
  assert.deepEqual(checkDated({ tasks: [] }).findings, []);
});

test('the date is the Zurich date, and a bad row is reported, not dropped', () => {
  assert.equal(zurichDay(Date.parse('2026-12-05T23:30:00Z')), '2026-12-06');
  assert.equal(checkDated({ tasks: [{ ...task, due: '6 December' }] }).findings[0].key, 'dated:invalid:0');
  const f = join(mkdtempSync(join(tmpdir(), 'dated-')), 'dated-tasks.json');
  assert.deepEqual(loadTasks(f), []);
  writeFileSync(f, '{}');
  assert.throws(() => loadTasks(f), /tasks/);
});

test('the daily runner runs it with no config entry and wakes the manager for a due task', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dated-home-')), state = join(home, '.local/state/ghosty');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'daily-checks.json'), '{"checks":[]}');
  writeFileSync(join(state, 'dated-tasks.json'), JSON.stringify({ tasks: [{ ...task, due: '2026-01-01', command: undefined }] }));
  const old = process.env.GHOSTY_STATE_DIR; process.env.GHOSTY_STATE_DIR = state;
  try { await run({ home, argv: ['--only', 'dated-tasks'], out: () => {} }); }
  finally { if (old === undefined) delete process.env.GHOSTY_STATE_DIR; else process.env.GHOSTY_STATE_DIR = old; }
  assert.match(readFileSync(join(state, 'manager-events.jsonl'), 'utf8'), /"key":"daily:dated:count"/);
});
