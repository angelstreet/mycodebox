import test from 'node:test';
import assert from 'node:assert/strict';
import { rowsOf, report, drillCwd } from '../scripts/summary-gap-count.js';

const line = (type, content, at, cwd) => JSON.stringify({ type, cwd, timestamp: at, message: { content, model: 'm' } });
const reply = (text, cwd) => rowsOf([line('user', 'go', '2026-12-01T00:00:00Z', cwd), line('assistant', [{ type: 'text', text }], '2026-12-01T00:01:00Z', cwd)].join('\n'), 0);

test('only the testers\' drill folders in /tmp are left out', () => {
  for (const c of ['/tmp/tester-ab12-drill/work', '/tmp/zz-hold-Ab12', '/tmp/uif-probe']) assert.ok(drillCwd(c), c);
  for (const c of ['/tmp', '/tmp/real-work', '/tmp/uif-probe-2', '/home/u/tmp/tester-1', '/home/u/wt/tester-1']) assert.ok(!drillCwd(c), c);
});

test('the report shows before, left out and after, and names other /tmp folders', () => {
  const rows = [...reply('OK\n\nSTATUS: done — replied', '/tmp/uif-probe'), ...reply('x\n\nSTATUS: done — y', '/tmp/real-work'),
    ...reply('Summary:\nIt works.\n\nSTATUS: done — y', '/home/u/ghosty-sessions')];
  const r = report(rows, '/home/u');
  assert.match(r, /before \(every closing reply\): 2\/3 lack/);
  assert.match(r, /left out, \/tmp drill sessions: 1\/1 lack/);
  assert.match(r, /after \(counted\): 1\/2 lack/);
  assert.match(r, /other \/tmp folders, counted \(check them\): \/tmp\/real-work: 1\/1 lack/);
});
