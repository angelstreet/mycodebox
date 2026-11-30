// The single card's header shows how long a session has been open, counted from its first open across reopens (owner 2026-11-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createSessionHistory } from '../session-history.js';
import { fmtAge } from '../public/state.js';

test('a reopened session keeps its first start; other names and v2 runs do not count', async () => {
  const dir = tmp('card-age-');
  const h = createSessionHistory({ file: join(dir, 'h.jsonl') });
  const start = (name, ts, extra = {}) => h.append({ kind: 'session.started', name, started_by: 'dashboard', ts, ...extra });
  await start('zz-a', 5000, { tmux_created: 4 });   // already running before it was first seen
  await h.append({ kind: 'session.ended', name: 'zz-a', reason: 'killed', ts: 6000 });
  await start('zz-a', 90000, { tmux_created: 90 });
  await start('zz-a-2', 95000);
  await start('zz-run', 1000, { started_by: 'v2' });
  assert.equal(h.firstStarts().get('zz-a'), 4000);
  assert.equal(h.firstStarts().get('zz-a-2'), 95000);
  assert.equal(h.firstStarts().has('zz-run'), false);
  assert.equal(createSessionHistory({ file: join(dir, 'h.jsonl') }).firstStarts().get('zz-a'), 4000, 'survives a restart of the dashboard');
});

test('the age reads in full', () => {
  assert.equal(fmtAge(40), '40s');
  assert.equal(fmtAge(12 * 60 + 5), '12m');
  assert.equal(fmtAge(3 * 3600 + 5 * 60), '3h 05m');
  assert.equal(fmtAge(2 * 86400 + 4 * 3600 + 12 * 60), '2d 4h 12m');
});

test('only the single card on a computer shows it', () => {
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.cell \.h \.age\{ display:none; \}/);
  assert.match(css, /@media \(min-width: 721px\)\{\s*\.card-pane \.cell \.h \.age:not\(:empty\)\{ display:inline-block/);
});
