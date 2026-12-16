// The cheap conflict resolver (owner 2026-12-04: the merge should be a script, and a conflict a light inexpensive model with a
// small context can resolve). No model is called here: the chain is injected, so the test is about the parsing, the prompt and
// the verification, not about a provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConflicts, buildPrompt, parseAnswer, applyBlocks, parses, verifyResolved, resolveConflicts, cacheKey, CHEAP_CHAIN } from '../conflict-resolver.js';

const TWO_WAY = [
  'const a = 1;',
  '<<<<<<< HEAD',
  'const b = 2;',
  '=======',
  'const b = 3;',
  '>>>>>>> main',
  'const c = 4;',
].join('\n');

const DIFF3 = [
  '<<<<<<< HEAD',
  'const b = 2;',
  '||||||| base',
  'const b = 0;',
  '=======',
  'const b = 3;',
  '>>>>>>> main',
].join('\n');

test('parseConflicts: the two sides of a conflict, and the ancestor of a diff3 one', () => {
  const p = parseConflicts(TWO_WAY);
  assert.equal(p.bad, null);
  assert.equal(p.blocks.length, 1);
  assert.deepEqual(p.blocks[0].ours, ['const b = 2;']);
  assert.deepEqual(p.blocks[0].theirs, ['const b = 3;']);
  assert.deepEqual(p.blocks[0].base, []);
  assert.equal(p.blocks[0].start, 1);
  assert.equal(p.blocks[0].end, 6);
  const d = parseConflicts(DIFF3);
  assert.equal(d.blocks.length, 1);
  assert.deepEqual(d.blocks[0].base, ['const b = 0;']);
});

test('parseConflicts: an open conflict is refused, not half read', () => {
  const p = parseConflicts('<<<<<<< HEAD\nconst b = 2;\n=======\nconst b = 3;');
  assert.equal(p.blocks.length, 0);
  assert.match(p.bad, /not closed/);
});

test('buildPrompt: the conflicting regions and a little context, never the whole file', () => {
  const lines = ['const faraway = 0;', ...Array.from({ length: 30 }, (_, i) => `const n${i} = 0;`), '<<<<<<< HEAD', 'const b = 2;', '=======', 'const b = 3;', '>>>>>>> main', ...Array.from({ length: 30 }, (_, i) => `const m${i} = 0;`), 'const farend = 1;'];
  const text = lines.join('\n');
  const p = parseConflicts(text);
  const prompt = buildPrompt({ file: 'src/app.js', lines, blocks: p.blocks, subjects: ['feat: one', 'fix: two'] });
  assert.match(prompt, /FILE: src\/app\.js/);
  // the lane merges the branch INTO the target: HEAD is the target, so ours = the target and theirs = the branch
  assert.match(prompt, /<<<OURS \(the target branch\)>>>/);
  assert.match(prompt, /<<<THEIRS \(the branch being merged\)>>>/);
  assert.match(prompt, /<<<RESOLVED 1>>>/, 'the answer format is in the prompt');
  assert.match(prompt, /feat: one/);
  assert.ok(prompt.length < 2000, `the prompt is small: ${prompt.length} chars`);
  assert.ok(!prompt.includes('const farend = 1;'), 'the far end of the file is not in the prompt');
  assert.ok(!prompt.includes('const faraway = 0;'), 'the far start of the file is not in the prompt');
  assert.ok(prompt.includes('const n28 = 0;'), 'the lines next to the conflict are there');
});

test('parseAnswer: one block per conflict, prose around it is ignored', () => {
  const a = parseAnswer('Sure, here it is:\n<<<RESOLVED 1>>>\nconst b = 2;\n<<<RESOLVED 2>>>\nconst d = 4;', 2);
  assert.deepEqual(a, ['const b = 2;', 'const d = 4;']);
  assert.equal(parseAnswer('<<<RESOLVED 1>>>\nconst b = 2;', 2), null, 'a missing block is not an answer');
  assert.equal(parseAnswer('const b = 2;', 1), null, 'no delimiter is not an answer');
  assert.equal(parseAnswer('<<<RESOLVED 2>>>\nconst b = 2;', 1), null, 'the wrong block number is not an answer');
});

test('applyBlocks: the conflict is replaced by the resolution, the rest of the file is kept', () => {
  const lines = TWO_WAY.split('\n');
  const p = parseConflicts(TWO_WAY);
  const out = applyBlocks(lines, p.blocks, ['const b = 2;']);
  assert.equal(out, ['const a = 1;', 'const b = 2;', 'const c = 4;'].join('\n'));
});

test('verifyResolved: a marker left, a broken file or an empty answer is refused', () => {
  assert.equal(verifyResolved('a.js', 'const a = 1;\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> main').ok, false);
  assert.equal(verifyResolved('a.js', 'const a = ;').ok, false, 'a broken file does not parse');
  assert.equal(verifyResolved('a.js', '   ').ok, false, 'an empty answer is refused');
  assert.equal(verifyResolved('a.js', 'const a = 1;\nconst b = 2;').ok, true);
  assert.equal(verifyResolved('a.json', '{"a": 1}').ok, true);
  assert.equal(verifyResolved('a.json', '{"a": }').ok, false);
  assert.equal(verifyResolved('a.py', 'x = 1\n').ok, true);
  assert.equal(verifyResolved('a.py', 'x = (\n').ok, false);
  assert.equal(parses('a.txt', 'anything').ok, true, 'a file with no parser is only checked for markers');
});

test('resolveConflicts: the first model that answers with a usable resolution wins, the next one is not called', async () => {
  const calls = [];
  const steps = [
    { name: 'first', ask: async (p) => { calls.push('first'); return { text: '<<<RESOLVED 1>>>\nconst b = 2;' }; } },
    { name: 'second', ask: async () => { calls.push('second'); return { text: '<<<RESOLVED 1>>>\nconst b = 3;' }; } },
  ];
  const res = await resolveConflicts({ files: [{ file: 'src/app.js', text: TWO_WAY }], steps });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(calls, ['first']);
  assert.equal(res.files[0].text, ['const a = 1;', 'const b = 2;', 'const c = 4;'].join('\n'));
  assert.equal(res.model, 'first');
});

test('resolveConflicts: a model that answers badly gives way to the next one', async () => {
  const steps = [
    { name: 'bad', ask: async () => ({ text: 'const b = 2;' }) },                                  // no delimiter
    { name: 'marker', ask: async () => ({ text: '<<<RESOLVED 1>>>\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> main' }) },   // a marker left
    { name: 'good', ask: async () => ({ text: '<<<RESOLVED 1>>>\nconst b = 3;' }) },
  ];
  const res = await resolveConflicts({ files: [{ file: 'src/app.js', text: TWO_WAY }], steps });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.model, 'good');
});

test('resolveConflicts: no model answers, the request goes back to the session', async () => {
  const steps = [{ name: 'a', ask: async () => ({ error: 'out of credits' }) }, { name: 'b', ask: async () => ({ error: 'timeout' }) }];
  const res = await resolveConflicts({ files: [{ file: 'src/app.js', text: TWO_WAY }], steps });
  assert.equal(res.ok, false);
  assert.match(res.why, /out of credits/);
});

test('resolveConflicts: the same conflict is resolved once (the cache)', async () => {
  let calls = 0;
  const cache = new Map();
  const steps = [{ name: 'm', ask: async () => { calls++; return { text: '<<<RESOLVED 1>>>\nconst b = 2;' }; } }];
  const a = await resolveConflicts({ files: [{ file: 'src/app.js', text: TWO_WAY }], steps, cache });
  const b = await resolveConflicts({ files: [{ file: 'src/app.js', text: TWO_WAY }], steps, cache });
  assert.equal(a.ok, true); assert.equal(b.ok, true);
  assert.equal(calls, 1, 'the second run reads the cache');
  assert.equal(b.files[0].model, 'cache');
  assert.equal(cacheKey('src/app.js', TWO_WAY), cacheKey('src/app.js', TWO_WAY));
  assert.notEqual(cacheKey('src/app.js', TWO_WAY), cacheKey('src/other.js', TWO_WAY));
});

test('resolveConflicts: too many files, no step, or a file without a conflict stops the resolution', async () => {
  const step = { name: 'm', ask: async () => ({ text: '<<<RESOLVED 1>>>\nconst b = 2;' }) };
  assert.equal((await resolveConflicts({ files: [], steps: [step] })).ok, false);
  assert.equal((await resolveConflicts({ files: [{ file: 'a.js', text: TWO_WAY }], steps: [] })).ok, false);
  assert.equal((await resolveConflicts({ files: [{ file: 'a.js', text: 'const a = 1;\n' }], steps: [step] })).ok, false);
});

test('the chain is cheap first, and Claude before OpenCode (opencode does not exit on a provider error)', () => {
  assert.deepEqual(CHEAP_CHAIN.map((s) => s.name), ['minimax', 'claude', 'opencode']);
  assert.equal(CHEAP_CHAIN[0].model, 'minimax/DeepSeek-Flash');
  assert.match(CHEAP_CHAIN[1].model, /haiku/);
});
