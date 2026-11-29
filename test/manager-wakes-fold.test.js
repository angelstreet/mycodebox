// The wakes view folds only appended bytes of the usage ledger and the manager transcripts (codebox load 2026-11-29).
// Its result must equal a full read of the same files after appends, a half-written line, an in-place compaction and a replaced file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, renameSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { splitWakes, parseJsonl, computeWakes, createJsonlFold, _resetWakesFolds } from '../manager-wakes.js';
import { tmp } from './helpers-tmp.js';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const led = (label, session, extra = {}) => JSON.stringify({ ts: 1764400000000, agent: 'claude', label, session, ...extra }) + '\n';
let n = 0;
const at = () => new Date(Date.UTC(2026, 10, 29, 10, 0, n++)).toISOString();
const user = (text, origin = { kind: 'human' }) => JSON.stringify({ type: 'user', timestamp: at(), origin, message: { role: 'user', content: text } }) + '\n';
const toolResult = (id) => JSON.stringify({ type: 'user', timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x'.repeat(5000) }] } }) + '\n';
const asst = (id, blocks) => JSON.stringify({ type: 'assistant', timestamp: at(), message: { id, model: 'claude-sonnet-4-5', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation: { ephemeral_5m_input_tokens: 3 } }, content: blocks } }) + '\n';
const wake = (k) => user(`please check ${k}`)
  + asst(`m${k}`, [{ type: 'thinking', thinking: 'long '.repeat(500) }, { type: 'tool_use', id: `t${k}`, name: 'Bash', input: { command: `curl -X POST localhost/api/send/s${k} > /tmp/out${k}` } }])
  + toolResult(`t${k}`)
  + asst(`m${k}b`, [{ type: 'tool_use', id: `a${k}`, name: 'Agent', input: { prompt: 'p'.repeat(3000) } }, { type: 'text', text: `Decided ${k}.\nmore` }])
  + user(`<task-notification><tool-use-id>a${k}</tool-use-id><summary>agent ${k} done</summary></task-notification>`, { kind: 'task-notification' })
  + asst(`m${k}c`, [{ type: 'tool_use', id: `w${k}`, name: 'Write', input: { file_path: '/x', content: 'y'.repeat(2000) } }]);

// The algorithm before the fold: read every file whole.
async function fullRead({ stateDir, claudeDir, labels }) {
  const want = (l) => typeof l === 'string' && labels.some((w) => l === w || l.startsWith(`${w}-`));
  const ids = new Set();
  for (const r of parseJsonl(readFileSync(join(stateDir, 'usage-ledger.jsonl'), 'utf8'))) if (r.agent === 'claude' && !r.subagent && want(r.label) && /^[0-9a-f-]{36}$/.test(r.session || '')) ids.add(r.session);
  let all = [];
  for (const id of ids) for (const d of readdirSync(claudeDir)) {
    let text; try { text = readFileSync(join(claudeDir, d, `${id}.jsonl`), 'utf8'); } catch { continue; }
    all = all.concat(splitWakes(parseJsonl(text)).map((w) => ({ ...w, session: id }))); break;
  }
  return all.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

test('computeWakes folding appended bytes equals a full read, after appends, a half line, a compaction and a replaced file', async () => {
  _resetWakesFolds();
  const stateDir = tmp('wakes-fold-state-'), claudeDir = tmp('wakes-fold-claude-');
  mkdirSync(join(claudeDir, 'proj'));
  const ledger = join(stateDir, 'usage-ledger.jsonl'), tA = join(claudeDir, 'proj', `${A}.jsonl`), tB = join(claudeDir, 'proj', `${B}.jsonl`), tC = join(claudeDir, 'proj', `${C}.jsonl`);
  const opts = { stateDir, claudeDir, labels: ['manager'], pricesFile: '/nonexistent' };
  const same = async (step) => {
    const { wakes } = await computeWakes(opts);
    assert.deepEqual(wakes, await fullRead(opts), step);
    return wakes;
  };
  writeFileSync(ledger, led('manager', A) + led('other', B) + led('manager', B, { subagent: true }) + 'not json\n');
  writeFileSync(tA, wake(1) + wake(2));
  writeFileSync(tB, wake(3));
  writeFileSync(tC, wake(4));
  assert.equal((await same('first read')).length, 4);

  appendFileSync(tA, wake(5));
  const half = wake(6);
  appendFileSync(tA, half.slice(0, 700));
  await same('append + half line');
  appendFileSync(tA, half.slice(700));
  await same('half line finished');

  appendFileSync(ledger, led('manager-restart', B));
  await same('a new manager session in the ledger');

  // In-place compaction that keeps the first row and grows: the bytes before the old offset changed.
  writeFileSync(ledger, led('manager', A) + led('other', B, { pad: 'z'.repeat(400) }) + led('manager', C));
  const w = await same('compacted in place (same head, longer)');
  assert.deepEqual([...new Set(w.map((x) => x.session))].sort(), [A, C]);
  // Compaction that shrinks the file.
  writeFileSync(ledger, led('manager', C));
  assert.equal((await same('compacted, shorter')).length, 2);

  // The transcript replaced by a shorter file (new inode).
  writeFileSync(ledger, led('manager', A));
  await same('back to A');
  writeFileSync(`${tA}.new`, wake(7)); renameSync(`${tA}.new`, tA);
  assert.equal((await same('replaced, shorter')).length, 2);
});

test('createJsonlFold reads only appended bytes and serializes concurrent calls', async () => {
  const f = join(tmp('wakes-fold-unit-'), 'x.jsonl');
  const seen = [];
  const fold = createJsonlFold(f, { init: () => [], add: (s, l) => { seen.push(l); s.push(l); } });
  assert.equal(await fold(), null, 'missing file');
  writeFileSync(f, 'a\nb\n');
  const [s1, s2] = await Promise.all([fold(), fold()]);
  assert.equal(s1, s2);
  assert.deepEqual(s1, ['a', 'b']);
  appendFileSync(f, 'c\nd');
  assert.deepEqual(await fold(), ['a', 'b', 'c']);
  appendFileSync(f, '\n');
  assert.deepEqual(await fold(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(seen, ['a', 'b', 'c', 'd'], 'each line handed over once');
});
