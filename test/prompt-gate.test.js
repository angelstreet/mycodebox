import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerPrompts, ruleOf, parseGate, decide, savedTokens } from '../prompt-gate.js';

const t0 = Date.parse('2026-12-15T10:00:00Z'), ts = (m) => new Date(t0 + m * 60e3).toISOString();
const user = (m, content, o = {}) => JSON.stringify({ type: 'user', timestamp: ts(m), message: { role: 'user', content }, ...o });
const agent = (m, id, n, text) => JSON.stringify({ type: 'assistant', timestamp: ts(m), message: { id, role: 'assistant', usage: { cache_read_input_tokens: n }, content: [{ type: 'text', text }] } });

test('ownerPrompts: only prompts the owner sent, with the context and reply before them and the calls after', async () => {
  const lines = [user(0, 'Build the first page'), agent(1, 'a', 90000, 'Built. STATUS: done'), user(2, 'Closing check: add a Summary'), agent(3, 'b', 95000, 'STATUS: done'),
    user(4, 'Now look at the audio problem'), agent(5, 'c', 99000, 'x'), agent(5, 'c', 99000, 'y'), agent(6, 'd', 100000, 'z')];
  const c = await ownerPrompts(lines, [{ at: t0 + 4 * 60e3, text: 'Now look at the audio problem' }]);
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].context, c[0].callsAfter, c[0].goal, c[0].last], [95000, 2, 'Build the first page', 'STATUS: done']);
});

const big = { context: 150000, prompt: 'Now build a completely different page', last: 'ok STATUS: done', goal: 'g', callsAfter: 10 };
test('ruleOf: small context, short answers and open work never reach the model', () => {
  assert.equal(ruleOf({ ...big, context: 50000 }).action, 'continue');
  assert.equal(ruleOf({ ...big, prompt: 'yes do it' }).action, 'continue');
  assert.equal(ruleOf({ ...big, last: 'STATUS: done\nSTATUS: needs-owner' }).action, 'continue');
  assert.equal(ruleOf(big), null);
});

test('parseGate: low confidence is continue, an unknown action is no decision', () => {
  const d = parseGate('{"cases":[{"n":1,"action":"fresh","confidence":0.5,"reason":"r"},{"n":2,"action":"delete","confidence":1}]}', 3);
  assert.deepEqual([d[0].action, d[0].said, d[1], d[2]], ['continue', 'fresh', null, null]);
  assert.equal(parseGate('sorry', 1), null);
});

test('decide: a failed call leaves no decision and is not repeated; an unreadable one gets one more try', async () => {
  let n = 0;
  assert.equal((await decide([big], async () => { n++; return { error: 'limit' }; }))[0].action, null); assert.equal(n, 1);
  n = 0;
  const r = await decide([big], async () => ({ text: n++ ? '{"cases":[{"n":1,"action":"fresh","confidence":0.9,"reason":"new"}]}' : 'hm' }));
  assert.equal(r[0].action, 'fresh'); assert.equal(savedTokens(r[0]), 1090000);
  assert.equal(savedTokens({ ...r[0], action: 'continue' }), 0);
});
