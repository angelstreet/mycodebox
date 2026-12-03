// The single card's right panel: what is read from a session file, which decisions are listed, and the front-end's pure rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createPanelReader, emptyState, addLine, panelView } from '../session-panel.js';
import { allDecisions, pickDecisions } from '../session-decisions.js';
import { createDecisionStore } from '../session-decision-store.js';
import { panelTarget, findPrompt, newerSameAs, promptBefore, shortPrompt, whenLabel, splitPath } from '../public/side-panel-model.js';
import { makeTmpAsync } from '../scripts/tmp-mark.js';

const line = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2030-01-01T10:00:00Z', message: { content }, ...extra });
const text = (t) => [{ type: 'text', text: t }];

test('prompts, files, links and the last summary come out of the session file', () => {
  const st = emptyState();
  addLine(st, line('user', 'first request, see https://example.test/page.'));
  addLine(st, line('user', 'look at this @/home/jndoye/.ghosty/uploads/1796286045602-2750f7-Screenshot_2026-12-03_at_09.20.42.jpg'));
  addLine(st, line('assistant', [{ type: 'tool_use', name: 'Edit', input: { file_path: '/home/fake/app/main.js' } }, { type: 'text', text: 'Done.\n\nSummary:\nThe page works.\n\nSTATUS: done' }]));
  addLine(st, line('user', 'second request'));
  addLine(st, line('user', 'This session is being continued; the user said: first request', { isCompactSummary: true }));
  addLine(st, line('user', 'a subagent prompt', { isSidechain: true }));
  addLine(st, 'not json "type":"user"');
  const v = panelView(st, []);
  assert.deepEqual(v.prompts.map((p) => p.text), ['second request', 'look at this @/home/jndoye/.ghosty/uploads/1796286045602-2750f7-Screenshot_2026-12-03_at_09.20.42.jpg', 'first request, see https://example.test/page.']);
  assert.deepEqual(v.files.map((f) => [f.path, f.how]), [['/home/fake/app/main.js', 'edited'], ['/home/jndoye/.ghosty/uploads/1796286045602-2750f7-Screenshot_2026-12-03_at_09.20.42.jpg', 'mentioned']]);
  assert.deepEqual(v.links.map((l) => l.url), ['https://example.test/page']);
  assert.deepEqual(v.summary.lines, ['The page works.']);
});

test('the reader takes only what was appended, and a half-written line waits', async () => {
  const dir = await makeTmpAsync('side-panel-');
  const file = join(dir, 's.jsonl'), r = createPanelReader();
  await writeFile(file, `${line('user', 'one')}\n`);
  assert.equal((await r.read(file)).prompts.length, 1);
  const next = line('user', 'two');
  await appendFile(file, next.slice(0, 20));
  assert.equal((await r.read(file)).prompts.length, 1);
  await appendFile(file, `${next.slice(20)}\n`);
  assert.deepEqual((await r.read(file)).prompts.map((p) => p.text), ['two', 'one']);
  await writeFile(file, `${line('user', 'new')}\n`);   // shorter: read again from the start
  assert.deepEqual((await r.read(file)).prompts.map((p) => p.text), ['new']);
  await rm(dir, { recursive: true, force: true });
});

const records = {
  actions: [{ at: '2030-01-01T09:00:00Z', session: 'alpha, beta', kind: 'answer', decision: 'Use the blue one.' }],
  asks: [{ at: '2030-01-01T11:00:00Z', point: 'suggestion-triage', session: 'alpha', n: 2, text: 'add a test', verdict: 'yes', why: 'small and safe' }],
  finals: [{ at: '2030-01-01T10:00:00Z', type: 'accepted', session: 'beta', by: 'manager-agent' }, { at: '2030-01-01T10:00:00Z', type: 'accepted', session: 'beta', by: 'owner' }],
  decided: [{ id: 'lane-1', at: '2030-01-01T12:00:00Z', session: 'alpha', kind: 'merge', what: 'Merged a branch.' }],
};

test('every decision is listed newest first; routine ones only when asked', () => {
  const all = allDecisions(records);
  assert.deepEqual(all.map((d) => [d.session, d.result, d.who]), [['alpha', 'approved', 'lane rules'], ['alpha', 'yes', 'Opus'], ['beta', 'accepted', 'manager'], ['alpha', 'answered', 'manager'], ['beta', 'answered', 'manager']]);
  assert.equal(new Set(all.map((d) => d.id)).size, all.length);
  const mine = pickDecisions(all, { session: 'alpha' });
  assert.deepEqual([mine.total, mine.hidden, mine.items[0].why], [2, 1, 'small and safe']);
  assert.equal(pickDecisions(all, { session: 'alpha', auto: true }).total, 3);
  assert.equal(pickDecisions(all, { limit: 1 }).items.length, 1);
});

test('the store reads the records and survives missing and broken files', async () => {
  const dir = await makeTmpAsync('side-panel-');
  await writeFile(join(dir, 'manager-actions.jsonl'), `${JSON.stringify(records.actions[0])}\n{broken\n`);
  const store = createDecisionStore({ stateDir: dir, stallRecs: async () => [], readJournal: async () => [] });
  const got = await store.get({ session: 'beta' });
  assert.equal(got.total, 1);
  assert.equal(got.items[0].a, 'Use the blue one.');
  await rm(dir, { recursive: true, force: true });
});

test('the panel shows on a computer with exactly one card', () => {
  const base = { phone: false, width: 1440, mode: 'card', active: 'alpha' };
  assert.equal(panelTarget(base), 'alpha');
  assert.equal(panelTarget({ ...base, phone: true }), null);
  assert.equal(panelTarget({ ...base, width: 800 }), null);
  assert.equal(panelTarget({ ...base, reading: true }), null);
  assert.equal(panelTarget({ ...base, mode: 'list' }), null);
  assert.equal(panelTarget({ ...base, mode: 'grid', gridNames: ['alpha', 'beta'] }), null);
  assert.equal(panelTarget({ ...base, mode: 'grid', gridNames: ['beta'] }), 'beta');
});

test('a picked prompt is found in the reader, not in a block that only quotes it', () => {
  const blocks = ['implement the mockup', 'continue', 'continue', 'AI · context summary: the user said "implement the mockup"'];
  assert.equal(findPrompt(blocks, 'implement the mockup'), 0);
  assert.equal(findPrompt(blocks, 'continue'), 2);
  assert.equal(findPrompt(blocks, 'continue', 1), 1);
  assert.equal(findPrompt(blocks, 'never said'), -1);
  assert.equal(findPrompt(['look at this please'], '@/tmp/fake.png look at this please'), 0);
  const prompts = [{ text: 'continue', at: '2030-01-01T12:00:00Z' }, { text: 'continue', at: '2030-01-01T10:00:00Z' }];
  assert.equal(newerSameAs(prompts, 1), 1);
  assert.equal(promptBefore(prompts, '2030-01-01T11:00:00Z'), 1);
  assert.equal(promptBefore(prompts, '2030-01-01T09:00:00Z'), -1);
  assert.equal(shortPrompt('@/home/fake/.ghosty/uploads/1-a.png look'), '[attachment] look');
  assert.equal(whenLabel(''), '');
  assert.deepEqual(splitPath('/a/b/c.js'), { name: 'c.js', dir: '/a/b' });
});
