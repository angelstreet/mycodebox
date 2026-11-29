import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maskKeys, maskedJson } from '../mask-keys.js';
import { createReporter } from '../reporter.js';
import { buildScorecard } from '../scorecard.js';
import { opusSummary, managerBlockHtml } from '../public/usage.js';

// built at run time so no key-shaped literal sits in the repo
const fake = (head, n = 40) => head + 'fakeFAKE0'.repeat(12).slice(0, n);

test('maskKeys: known key shapes keep only their prefix', () => {
  for (const [head, n] of [['sk-ant-', 40], ['sk-proj-', 40], ['sk-', 48], ['ghp_', 36], ['github_pat_', 40], ['xoxb-', 20], ['AIza', 35]]) {
    assert.equal(maskKeys(`key=${fake(head, n)} end`), `key=${head}*** end`, head);
  }
  assert.equal(maskKeys(`AKIA${'A1'.repeat(8)}`), 'AKIA***');
  const jwt = [fake('eyJ', 20), fake('eyJ', 20), fake('', 20)].join('.');
  assert.equal(maskKeys(`Bearer ${jwt}`), 'Bearer eyJ***');
});

test('maskKeys: ids, hashes, task names and short mentions stay readable', () => {
  const t = `task-engine-run-0123456789abcdef0123456789abcdef int-1a22922d4130b4913 ${'a1'.repeat(20)} sk-ant-… needs sk-ant-admin ask-opus-on-doubt-20261126`;
  assert.equal(maskKeys(t), t);
});

test('maskedJson: a key after a newline or nested in a record is masked, and the line stays valid JSON', () => {
  const line = maskedJson({ type: 'stall', excerpt: `printed:\n${fake('sk-ant-api03-')}`, peer: { text: [fake('sk-ant-admin01-')] }, n: 3 });
  assert.ok(!line.includes('fakeFAKE0'));
  assert.deepEqual(JSON.parse(line), { type: 'stall', excerpt: 'printed:\nsk-ant-***', peer: { text: ['sk-ant-***'] }, n: 3 });
});

test('reporter-sessions.json is written masked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mask-rep-'));
  try {
    const rep = createReporter({ stateDir: dir });
    await rep.init();
    rep.ingest({ v: 1, session: 's', sessionId: 'sid', cwd: '/w', event: 'prompt', text: `use ${fake('sk-ant-admin01-')}` });
    rep.ingest({ v: 1, session: 's', sessionId: 'sid', cwd: '/w', event: 'turn.end', text: `printed:\n${fake('sk-ant-api03-')}`, usage: { input_tokens: 1, output_tokens: 1 } });
    await rep.flush();
    const saved = readFileSync(join(dir, 'reporter-sessions.json'), 'utf8');
    assert.ok(saved.includes('sk-ant-***') && !saved.includes('fakeFAKE0'), saved);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scorecard opus section: doubts, asks and verdicts inside the window', () => {
  const from = Date.parse('2026-11-29T00:00:00Z'), to = from + 86400000, at = '2026-11-29T10:00:00Z';
  const askRecs = [
    { at, point: 'stop', in_doubt: true }, { at, point: 'stop' }, { at, point: 'suggestion-triage', verdict: 'yes' },
    { at, point: 'opus', source: 'opus', verdict: 'answer' }, { at, point: 'opus', source: 'opus', verdict: 'error' },
    { at, point: 'opus', source: 'floor', verdict: 'owner' }, { at, point: 'opus', source: 'floor', verdict: 'owner', opus_reply: 'x' },
    { at: '2026-11-20T10:00:00Z', point: 'opus', source: 'opus', verdict: 'answer' },
  ];
  const sc = buildScorecard({ askRecs, eventRecs: [{ at, askOpus: 'in doubt' }, { at }], from, to });
  assert.deepEqual(sc.opus, { doubts: { stops: 1, events: 1 }, asked: 3, floored: 1, verdicts: { answer: 1, owner: 1, error: 1 } });
  const sum = opusSummary([sc, sc, {}]);
  assert.equal(sum.asked, 6);
  assert.match(managerBlockHtml(sc, [sc]), /Opus \(1 d\).*3 asked.*1 stops, 1 questions.*1 answer, 1 owner, 1 failed.*1 kept for the owner/s);
  assert.equal(opusSummary([{ opus: buildScorecard({ from, to }).opus }]), null);
});
