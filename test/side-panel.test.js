// The single card's right panel: what is read from a session file, which decisions are listed, and the front-end's pure rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createPanelReader, emptyState, addLine, addCodexLine, addMinimaxLine, panelOfOpencode, panelView } from '../session-panel.js';
import { allDecisions, pickDecisions } from '../session-decisions.js';
import { createDecisionStore } from '../session-decision-store.js';
import { panelTarget, findPrompt, newerSameAs, promptBefore, shortPrompt, shortName, whenLabel, splitPath } from '../public/side-panel-model.js';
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

// "…/....jpg" in prose is an ellipsis the owner typed, not a file: the Files section must not list it (owner 2026-12-03).
test('a path whose name is only dots is not a file', () => {
  const st = emptyState();
  addLine(st, line('user', 'fix the file list: /home/jndoye/.ghosty/uploads/....jpg and /home/....png look broken'));
  addLine(st, line('user', 'the real one is /home/jndoye/.ghosty/uploads/1796286045602-2750f7-Screenshot_2026-12-03_at_09.20.42.jpg'));
  assert.deepEqual(panelView(st, []).files.map((f) => f.path), ['/home/jndoye/.ghosty/uploads/1796286045602-2750f7-Screenshot_2026-12-03_at_09.20.42.jpg']);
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

// The owner attached a picture in a session that is not a Claude one: the Files section must list it (owner 2026-12-03: it stayed
// empty for every OpenCode, Codex and MiniMax session, so the picture was never listed and never clickable).
const SHOT = '/home/jndoye/.ghosty/uploads/1796286045602-2750f7-Screenshot_2026-12-03_at_09.20.42.jpg';
const PROMPT = `look at this @${SHOT} and tell me`;

test('a Codex rollout gives the same panel: the prompt, the attached picture, the reply', () => {
  const st = emptyState();
  addCodexLine(st, JSON.stringify({ type: 'response_item', timestamp: '2030-01-01T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: PROMPT }] } }));
  addCodexLine(st, JSON.stringify({ type: 'response_item', timestamp: '2030-01-01T10:00:01Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.\n\nSummary:\nThe picture is fine.\n\nSTATUS: done' }] } }));
  const v = panelView(st, []);
  assert.deepEqual(v.prompts.map((p) => p.text), [PROMPT]);
  assert.deepEqual(v.files.map((f) => [f.path, f.how]), [[SHOT, 'mentioned']]);
  assert.deepEqual(v.summary.lines, ['The picture is fine.']);
});

test('a MiniMax session record gives the same panel', () => {
  const st = emptyState();
  addMinimaxLine(st, JSON.stringify({ message: { role: 'user', timestamp: 1796294796791, content: [{ type: 'text', text: PROMPT }] } }));
  addMinimaxLine(st, JSON.stringify({ message: { role: 'assistant', timestamp: 1796294796930, content: [{ type: 'text', text: 'Done.\n\nSummary:\nThe picture is fine.' }] } }));
  const v = panelView(st, []);
  assert.deepEqual(v.prompts.map((p) => p.text), [PROMPT]);
  assert.deepEqual(v.files.map((f) => f.path), [SHOT]);
  assert.equal(v.prompts[0].at, '2026-12-03T10:46:36.791Z');   // a ms epoch becomes an ISO time
  assert.deepEqual(v.summary.lines, ['The picture is fine.']);
});

test('an OpenCode conversation gives the same panel', () => {
  const v = panelOfOpencode([
    { role: 'user', at: 1796286053909, parts: [{ type: 'text', text: PROMPT }] },
    { role: 'assistant', at: 1796286053948, parts: [{ type: 'reasoning', text: 'thinking' }] },
    { role: 'assistant', at: 1796286059456, parts: [{ type: 'text', text: 'Done.\n\nSummary:\nThe picture is fine.' }] },
  ], []);
  assert.deepEqual(v.prompts.map((p) => p.text), [PROMPT]);
  assert.deepEqual(v.files.map((f) => f.path), [SHOT]);
  assert.equal(v.prompts[0].at, '2026-12-03T08:20:53.909Z');
  assert.deepEqual(v.summary.lines, ['The picture is fine.']);
});

test('a reader with its own record reads only what was appended', async () => {
  const dir = await makeTmpAsync('side-panel-');
  const file = join(dir, 'c.jsonl'), r = createPanelReader({ record: addCodexLine });
  const rec = (text) => JSON.stringify({ type: 'response_item', timestamp: '2030-01-01T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  await writeFile(file, `${rec('one')}\n`);
  assert.equal((await r.read(file)).prompts.length, 1);
  await appendFile(file, `${rec('two')}\n`);
  assert.deepEqual((await r.read(file)).prompts.map((p) => p.text), ['two', 'one']);
  await rm(dir, { recursive: true, force: true });
});

// The owner asked why a session's seven questions were not in the right panel (owner 2026-12-03): the panel reads them from the
// session's own reply, so they show even when nothing was filed in the owner-asks ledger.
const QUESTIONS = `**Open questions**\n\n1. **Reply backend** — which one to build first?\n   - (a) The local tool.\n   - (b) A webhook service.\n   - (c) Both. **Recommendation: (c).**\n\n2. **Keep the old bot?** — or drop it?\n\nSTATUS: needs-owner: answer open questions 1–2\n`;

test('the panel shows the open questions the session asked in its own words', () => {
  const st = emptyState();
  addLine(st, line('assistant', [{ type: 'text', text: QUESTIONS }]));
  const v = panelView(st, []);
  assert.equal(v.questions.items.length, 2);
  assert.equal(v.questions.items[0].what, 'Reply backend — which one to build first?');
  assert.deepEqual(v.questions.items[0].options.map((o) => o.n), ['a', 'b', 'c']);
  assert.deepEqual(v.questions.items[0].options.map((o) => o.rec), [false, false, true]);
});

test('the panel shows choices from a plain-word owner stop', () => {
  const st = emptyState();
  addLine(st, line('assistant', [{ type: 'text', text: 'Summary:\nYou decide: which changes to build: 1 cache repeats, 2 bound retries, 3 switch provider, 4 retrain.\nChoice 1: fix the current path.\nChoice 2: works for all models.\nVerification:\n1. Run ended.\nSTATUS: needs-owner: should I do 1, 2, 3, 4?' }]));
  assert.deepEqual(panelView(st, []).questions.items.map((q) => q.n), ['1', '2', '3', '4']);
});

test('a turn that ends without questions moved on: the old ones are not open any more', () => {
  const st = emptyState();
  addLine(st, line('assistant', [{ type: 'text', text: QUESTIONS }]));
  addLine(st, line('user', 'answer (c)'));
  addLine(st, line('assistant', [{ type: 'text', text: 'Done.\n\nSTATUS: done — built' }]));
  assert.equal(panelView(st, []).questions, null);
});

test('a session with no question block has no questions', () => {
  const st = emptyState();
  addLine(st, line('assistant', [{ type: 'text', text: 'All good.\n\nSTATUS: done' }]));
  assert.equal(panelView(st, []).questions, null);
});

// The times are compared as dates: "10:00:00Z" is before "10:00:00.295Z", the wrong way round as plain strings.
test('the owner reply is read by its date, not by the text of the time', () => {
  const st = emptyState();
  addLine(st, line('assistant', [{ type: 'text', text: QUESTIONS }], { timestamp: '2030-01-01T10:00:00.295Z' }));
  addLine(st, line('user', 'the question before, in the same second', { timestamp: '2030-01-01T10:00:00Z' }));
  assert.equal(panelView(st, []).questions?.items.length, 2, 'a prompt from before the questions does not close them');
  addLine(st, line('user', 'the answer', { timestamp: '2030-01-01T10:00:05Z' }));
  assert.equal(panelView(st, []).questions, null, 'a prompt from after them does');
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
  assert.equal(panelTarget({ ...base, simple: true }), null);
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
  assert.equal(shortName('short.png'), 'short.png');
  const long = '1796305756636-e6099b-Screenshot_2026-12-03_at_14.49.12.png';
  const cut = shortName(long);
  assert.ok(cut.length <= 34, cut);
  assert.ok(cut.startsWith('1796305756636'), cut);
  assert.ok(cut.endsWith('.png'), cut);
  assert.ok(cut.includes('…'), cut);
});
