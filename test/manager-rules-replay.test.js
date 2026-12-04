import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { makeTmp } from '../scripts/tmp-mark.js';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseFeed, pickDay, replayDay, format } from '../scripts/manager-rules-replay.js';

const ev = (at, kind, extra = {}) => ({ at, key: `${kind}@${at}`, kind, ...extra });
const feed = [ev('2026-12-01T10:00:00Z', 'lease'), ev('2026-12-01T11:00:00Z', 'told'), ev('2026-12-01T12:00:00Z', 'needs-manager'),
  ev('2026-12-01T13:00:00Z', 'weird'), ev('2026-12-02T10:00:00Z', 'lease')];

test('parseFeed skips bad lines; pickDay filters one UTC day and de-duplicates', () => {
  assert.equal(parseFeed('{"at":"x"}\nnot json\n\n{"at":"y"}').length, 2);
  assert.equal(pickDay(feed, '2026-12-01').length, 4);
  assert.equal(pickDay([...feed, feed[0]], '2026-12-01').length, 4);
  assert.equal(pickDay(feed, 'all').length, 5);
});

test('replayDay reports the no-model share and the unmatched kinds', () => {
  const r = replayDay(feed, '2026-12-01');
  assert.equal(r.total, 4); assert.equal(r.drop, 2); assert.equal(r.ai, 1); assert.equal(r.manager, 1);
  assert.equal(r.pct.noModel, 50);
  assert.deepEqual(r.unmatched, [{ kind: 'weird', count: 1 }]);
  assert.match(format(r), /50 % need no model/);
  assert.match(format(replayDay(feed, '2026-11-01')), /no events/);
});

test('CLI reads a feed file and prints coverage (json and text)', () => {
  const dir = makeTmp('rules-replay-');
  const f = join(dir, 'feed.jsonl');
  writeFileSync(f, feed.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const cli = new URL('../scripts/manager-rules-replay.js', import.meta.url).pathname;
  const j = JSON.parse(execFileSync('node', [cli, '--file', f, '--day', '2026-12-01', '--json'], { encoding: 'utf8' }));
  assert.equal(j.total, 4); assert.equal(j.pct.noModel, 50);
  assert.match(execFileSync('node', [cli, '--file', f, '--day', 'all'], { encoding: 'utf8' }), /5 events/);
  assert.throws(() => execFileSync('node', [cli, '--day', 'bogus'], { stdio: 'pipe' }));
});
