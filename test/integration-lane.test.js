// The integration lane against real throwaway git repos (a bare remote + clones); CI, deploys and notify are fakes.
import { readRequests } from '../integration-log.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createIntegrationLane, createTestLog, validateConfig, normalizeRemoteUrl, buildNumber, restamp, FINAL } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { git, commit } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';
import { makeTmp } from '../scripts/tmp-mark.js';
import { approvalNextText, integrationText } from '../integration-notify.js';

const mk = (w, o = {}) => {
  const stateDir = o.stateDir || tmp('lane-state-');
  const events = [];
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg(o.cfg) } }, notify: (r, e) => events.push({ id: r.id, state: r.state, ...e }),
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), ...o.lane });
  lane.start();
  return { lane, stateDir, events };
};
const go = async (lane, input, ms = 30000) => { const q = lane.enqueue({ repo: 'env-a', ...input }); return lane.wait(q.id, ms); };
const CLOUD = 'cloud-fix-foo';   // the label that makes a request a cloud one: the gate that still asks for a manager (owner 2026-12-04)

test('buildNumber: the build line of a version stamp; nothing in a file that has no number to move', () => {
  assert.equal(buildNumber('current:main-2026.10.23-89724\nprevious:main-2026.10.23-89723-01d9a70\n').value, 89724);
  assert.equal(buildNumber('3\n').value, 3);
  assert.equal(buildNumber('v1.2.3\n').value, 3);
  assert.equal(buildNumber('# Changelog\n- 2026: nothing\n'), null);
  assert.equal(buildNumber(''), null);
});

test('restamp: the target label with a build number above every side, the rest of the file untouched', () => {
  assert.equal(restamp('current:main-2026.10.23-89724\nprevious:x\n', ['current:feat-2026.10.23-89730\n']),
    'current:main-2026.10.23-89731\nprevious:x\n');
  assert.equal(restamp('current:main-2026.10.23-89724\n', ['current:feat-2026.10.23-89730\n', 'current:main-2026.10.23-89724\n']),
    'current:main-2026.10.23-89731\n');
  assert.equal(restamp('# Changelog\n', ['1\n']), null);   // no build number: the caller keeps the file as it is
});

test('restamp with the target branch: a feature label on the target is put back to the target (bug-06b27913)', () => {
  assert.equal(restamp('current:claude/x-9460ec-2026.11.29-96860\nprevious:main-2026.11.24-96833-118f53d\n', ['current:feat/y-2026.11.29-96861\n'], 'main'),
    'current:main-2026.11.29-96862\nprevious:main-2026.11.24-96833-118f53d\n');
  assert.equal(restamp('current:main-2026.10.23-89724\n', ['current:feat-2026.10.23-89730\n'], 'main'), 'current:main-2026.10.23-89731\n');
  assert.equal(restamp('version: 1.2.3\n', [], 'main'), 'version: 1.2.4\n');   // no label: only the number moves
});

test('clean merge: merged, pushed to the bare remote, every transition notified', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const { lane, events } = mk(w);
  const r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.main(), r.sha);
  assert.equal(w.show('main', 'new.js'), 'x\n');
  assert.deepEqual(r.steps.map((s) => s.name).slice(0, 4), ['fetch', 'resolve', 'evaluate', 'worktree']);
  assert.ok(r.steps.every((s) => s.startedAt && s.endedAt));
  const kinds = events.map((e) => e.kind);
  assert.equal(kinds[0], 'queued'); assert.ok(kinds.includes('running')); assert.equal(kinds.at(-1), 'final');
  assert.equal(events.at(-1).final, true); assert.equal(events.at(-1).state, 'merged');
  assert.deepEqual(lane.holders(), [{ id: r.id, deployId: r.deployId, session: 's1', forSession: r.forSession, mac: r.mac }]);
});

test('a final request leaves no merge worktree behind, even one a crash left in wt/<id>', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const stateDir = tmp('lane-state-');
  const { lane } = mk(w, { stateDir, lane: { notify: (r, e) => { if (e.final) { mkdirSync(join(stateDir, 'integration', 'wt', r.id), { recursive: true }); writeFileSync(join(stateDir, 'wt', r.id, 'stale'), 'x'); } } } });
  const r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  const p = join(stateDir, 'integration', 'wt', r.id);
  for (let i = 0; i < 100 && existsSync(p); i++) await new Promise((x) => setTimeout(x, 50));
  assert.equal(existsSync(p), false, 'merge worktree dir removed after the final transition');
});

test('red tests: returned with the output tail, target untouched', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const before = w.main();
  const { lane } = mk(w, { cfg: { test: 'echo BOOM-line; echo second >&2; exit 2' } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned'); assert.match(r.reason, /tests red \(exit 2\)/);
  assert.match(r.tail, /BOOM-line/); assert.match(r.tail, /second/);
  assert.equal(w.main(), before);
});

test('a test run saves its whole output to a file and the returned request names it', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  // more than the 200k the step keeps, a first line that no tail holds, and a remote URL with a password
  const cmd = 'echo FIRST-LINE; echo https://user:fake-pass@example.test/r.git; i=0; while [ $i -lt 6000 ]; do echo filler line $i with some padding text; i=$((i+1)); done; echo LAST-LINE; exit 1';
  const { lane, stateDir } = mk(w, { cfg: { test: cmd } });
  const r = await go(lane, { branch: 'feat' });
  const file = join(stateDir, 'integration', 'test-logs', `${r.id}.log`);
  assert.equal(r.state, 'returned');
  assert.equal(r.reason, `tests red (exit 1) · full output: ${file}`);
  assert.equal(r.testLog, file);
  const log = readFileSync(file, 'utf8');
  assert.ok(log.length > 200_000, `${log.length}`);
  assert.match(log, /^FIRST-LINE\n/); assert.match(log, /LAST-LINE\n\n\[lane: exit 1\]\n$/);
  assert.doesNotMatch(log, /fake-pass/); assert.match(log, /https:\/\/\*\*\*@example\.test/);
  assert.doesNotMatch(r.tail, /FIRST-LINE/);
});

test('test logs: a run that streamed nothing still gets its output, old files are pruned, an unwritable place is not an error', () => {
  const d = makeTmp('tlog-');
  for (let i = 0; i < 5; i++) { writeFileSync(join(d, `old${i}.log`), 'x'); utimesSync(join(d, `old${i}.log`), 1000 + i, 1000 + i); }
  const t = createTestLog(join(d, 'new.log'), { keep: 3 });
  assert.equal(t.end({ out: 'only-in-result', code: 2 }), join(d, 'new.log'));
  assert.equal(readFileSync(join(d, 'new.log'), 'utf8'), 'only-in-result\n[lane: exit 2]\n');
  assert.deepEqual(readdirSync(d).sort(), ['new.log', 'old3.log', 'old4.log']);
  const bad = createTestLog(join(d, 'new.log', 'under-a-file.log'));
  bad.write('a\n');
  assert.equal(bad.end({ code: 1 }), null);
  rmSync(d, { recursive: true, force: true });
});

test('test timeout is a return, not a hang', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const { lane } = mk(w, { cfg: { test: 'sleep 30', testTimeoutMin: 0.01 } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned'); assert.match(r.reason, /timed out/);
});

test('conflict outside convention files: returned with the file list (floor and merge step)', async () => {
  const w = makeWorld(); w.branch('feat', { 'src.js': 'export const a = 1;\n' }); w.moveMain({ 'src.js': 'export const a = 2;\n' });
  const before = w.main();
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned'); assert.match(r.reason, /conflicts outside convention: src\.js/);
  assert.equal(w.main(), before);
  // with a permissive evaluation the merge step itself reports the files
  const m = mk(w, { lane: { mergeEval: async () => ({ verdict: 'merge', reasons: [] }) } });
  const r2 = await go(m.lane, { branch: 'feat' });
  assert.equal(r2.state, 'returned'); assert.match(r2.reason, /merge conflict outside convention files: src\.js/); assert.deepEqual(r2.conflicts, ['src.js']);
  assert.equal(w.main(), before);
});

test('VERSION.txt conflict: take-target keeps the target label and gives main a fresh build number', async () => {
  const w = makeWorld(); w.branch('feat', { 'VERSION.txt': '2\n', 'new.js': 'n\n' }); w.moveMain({ 'VERSION.txt': '3\n' });
  const { lane } = mk(w, { cfg: { conventionResolver: 'take-target' } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', 'VERSION.txt'), '4\n');   // above both sides (3 and 2), never the target's own number
  assert.equal(w.show('main', 'new.js'), 'n\n');
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /; resolved VERSION\.txt \(take-target\)$/);
});

test('VERSION.txt conflict: max-plus-one bumps the number', async () => {
  const w = makeWorld(); w.branch('feat', { 'VERSION.txt': '2\n', 'new.js': 'n\n' }); w.moveMain({ 'VERSION.txt': '3\n' });
  const { lane } = mk(w, { cfg: { conventionResolver: 'max-plus-one' } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', 'VERSION.txt'), '4\n');
  assert.equal(w.show('main', 'new.js'), 'n\n');
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /; resolved VERSION\.txt \(max-plus-one\)$/);
});

// The bug (2026-10-23, virtualpytest): take-target copied main's build number into the merge, so the merge
// deployed as its parent's build and the branch's stamp was lost.
test('a conflicting VERSION.txt: the merge gets a build number above main\'s and the branch\'s', async () => {
  const base = { 'src.js': 'export const a = 0;\n', 'VERSION.txt': 'current:main-2026.10.23-89724\nprevious:main-2026.10.23-89723-01d9a70\n' };
  const w = makeWorld({ base });
  w.branch('feat', { 'VERSION.txt': 'current:feat/x-2026.10.23-89725\nprevious:main-2026.10.23-89724-3835904\n', 'new.js': 'n\n' });
  w.moveMain({ 'VERSION.txt': 'current:main-2026.10.23-89731\nprevious:main-2026.10.23-89730-3f96a82\n' });
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', 'VERSION.txt'), 'current:main-2026.10.23-89732\nprevious:main-2026.10.23-89730-3f96a82\n');
});

test('a clean merge of a changed VERSION.txt: the target label, a build number above both sides, still a merge', async () => {
  const base = { 'src.js': 'export const a = 0;\n', 'VERSION.txt': 'current:main-2026.10.23-89724\nprevious:main-2026.10.23-89723-01d9a70\n' };
  const w = makeWorld({ base });
  w.branch('feat', { 'VERSION.txt': 'current:feat/x-2026.10.23-89725\nprevious:main-2026.10.23-89724-3835904\n', 'new.js': 'x\n' });
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', 'VERSION.txt'), 'current:main-2026.10.23-89726\nprevious:main-2026.10.23-89723-01d9a70\n');
  assert.equal(w.show('main', 'new.js'), 'x\n');
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /; resolved VERSION\.txt \(take-target\)$/);
  assert.equal(git(w.remote, 'rev-list', '--parents', '-n', '1', r.sha).trim().split(' ').length, 3);   // amended, still a merge
});

test('clean merge of a changed VERSION.txt: main keeps the target file, the merge still has two parents', async () => {
  const w = makeWorld(); w.branch('feat', { 'VERSION.txt': 'current:fix/branch-label-2026.10.20-1\n', 'new.js': 'x\n' });
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', 'VERSION.txt'), '2\n');       // the target's label, never the branch's, and a fresh number
  assert.equal(w.show('main', 'new.js'), 'x\n');
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /; resolved VERSION\.txt \(take-target\)$/);
  assert.equal(git(w.remote, 'rev-list', '--parents', '-n', '1', r.sha).trim().split(' ').length, 3);   // amended, still a merge
});

test('clean merge that leaves VERSION.txt alone: the target file is untouched and nothing is resolved', async () => {
  for (const [i, moved] of [[0, false], [1, true]]) {   // main itself may have moved its own file: that is the target's version too
    const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
    if (moved) w.moveMain({ 'VERSION.txt': '5\n', 'other.js': 'o\n' });
    const { lane } = mk(w);
    const r = await go(lane, { branch: 'feat' });
    assert.equal(r.state, 'merged', `${i}: ${JSON.stringify(r)}`);
    assert.equal(w.show('main', 'VERSION.txt'), moved ? '5\n' : '1\n', `case ${i}`);
    assert.equal(w.show('main', 'new.js'), 'x\n');
    assert.doesNotMatch(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /resolved/, `case ${i}`);
  }
});

test('union conflict: both sides entries are kept and the merge goes through', async () => {
  const base = { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'docs/release_note/README.md': '# Release notes\n- base\n' };
  const w = makeWorld({ base });
  w.branch('feat', { 'docs/release_note/README.md': '# Release notes\n- base\n- branch entry\n' });
  w.moveMain({ 'docs/release_note/README.md': '# Release notes\n- base\n- target entry\n' });
  const { lane } = mk(w, { cfg: { unionFiles: ['docs/release_note/README.md'] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  const notes = w.show('main', 'docs/release_note/README.md');
  assert.match(notes, /- target entry/); assert.match(notes, /- branch entry/);   // nothing is dropped
  assert.doesNotMatch(notes, /<<<<<<<|>>>>>>>/, 'no conflict markers are left behind');
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /; resolved docs\/release_note\/README\.md \(union\)$/);
});

// 2026-11-26: two mycodebox branches each adding at the top of the flat list came back three times in a row
test('flat release note (docs/RELEASE-NOTES.md): two branches adding at the top both merge, each entry once; an edit lands as a new entry', async () => {
  const F = 'docs/RELEASE-NOTES.md';
  const rn = (...e) => `# notes\n\n## Unreleased\n\n${e.join('\n\n')}\n`;
  const w = makeWorld({ base: { 'src.js': 'a\n', 'VERSION.txt': '1\n', [F]: rn('- old (TASK-44)') } });
  w.branch('feat', { [F]: rn('- mine (TASK-44)', '- old (TASK-44)') });
  w.branch('edits', { [F]: rn('- other', '- old, rewritten') });
  w.moveMain({ [F]: rn('- theirs (TASK-44)', '- old (TASK-44)') });
  const { lane } = mk(w, { cfg: { unionFiles: [F] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', F), rn('- mine (TASK-44)', '- theirs (TASK-44)', '- old (TASK-44)'));
  const edited = await go(lane, { branch: 'edits' });
  assert.equal(edited.state, 'merged', JSON.stringify(edited));
  const out = w.show('main', F);
  assert.match(out, /- other/); assert.match(out, /- old, rewritten/); assert.match(out, /- old \(TASK-44\)/, 'main\'s own entry is kept');
});

test('release note: main promoted entries to a shipped build next to the branch addition: shipped sections stay main\'s, no duplicates', async () => {
  const rn = (un, shipped) => `# Release Notes\n\n## Unreleased\n\n### Bug fixes\n${un}\n${shipped}`;
  const old = '## build 5\n\n### Bug fixes\n- **old** ([BUG-1](x))\n';
  const w = makeWorld({ base: { 'src.js': 'a\n', 'VERSION.txt': '1\n', 'docs/release_note/README.md': rn('- **p** ([BUG-2](x))', old) } });
  w.branch('feat', { 'docs/release_note/README.md': rn('- **mine** ([BUG-9](x))\n- **p** ([BUG-2](x))', old) });
  w.moveMain({ 'docs/release_note/README.md': rn('- **new main** ([BUG-3](x))', '## build 6\n\n### Bug fixes\n- **p** ([BUG-2](x))\n\n' + old.replace('## build 5', '## build 5')) });
  const { lane } = mk(w, { cfg: { unionFiles: ['docs/release_note/README.md'] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  const n = w.show('main', 'docs/release_note/README.md');
  assert.match(n, /\*\*mine\*\*/); assert.match(n, /\*\*new main\*\*/);
  assert.equal((n.match(/BUG-2/g) || []).length, 1, 'the promoted entry is not duplicated into Unreleased');
  assert.ok(n.endsWith(n.slice(n.indexOf('## build 6'))) && n.indexOf('## build 6') > n.indexOf('mine'));
});

test('release note: a branch that edits a shipped section is returned with a message naming the line', async () => {
  const rn = (un, shipped) => `# Release Notes\n\n## Unreleased\n\n### Bug fixes\n${un}\n## build 5\n\n- ${shipped}\n`;
  const w = makeWorld({ base: { 'src.js': 'a\n', 'VERSION.txt': '1\n', 'docs/release_note/README.md': rn('- u', 'shipped') } });
  w.branch('feat', { 'docs/release_note/README.md': rn('- u\n- mine', 'shipped EDITED') });
  w.moveMain({ 'docs/release_note/README.md': rn('- u\n- main', 'shipped') });
  const { lane } = mk(w, { cfg: { unionFiles: ['docs/release_note/README.md'] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.match(r.reason, /release note conflict with main.*shipped EDITED/);
});

test('a red test that says a shipped release-note section differs is reported as a conflict with main, not the branch', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const { lane } = mk(w, { cfg: { test: `echo 'ERROR: release note: "## build 9" differs from what tag t carries'; exit 1` } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned'); assert.match(r.reason, /^release note conflict with main: merge origin\/main and keep main's shipped sections/);
});

test('regenerate conflict: the target version is taken, the generator runs and its output is staged', async () => {
  // a tiny stand-in for scripts/gen_docs_index.py: rewrite the index from the docs it finds, plus one sibling file
  const gen = `import { readdirSync, writeFileSync, mkdirSync } from 'node:fs';
mkdirSync('docs/agent', { recursive: true });
const files = readdirSync('docs').filter((f) => f.endsWith('.md')).sort();
writeFileSync('docs/agent/INDEX.json', JSON.stringify({ files }) + '\\n');
writeFileSync('docs/agent/INDEX.md', '# Index\\n\\n' + files.map((f) => '- ' + f).join('\\n') + '\\n');
`;
  const w = makeWorld({ base: { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'gen.mjs': gen, 'docs/a.md': '# a\n', 'docs/agent/INDEX.json': '{"files":["a.md"]}\n' } });
  w.branch('feat', { 'docs/b.md': '# b\n', 'docs/agent/INDEX.json': '{"files":["a.md","b.md"]}\n' });
  w.moveMain({ 'docs/c.md': '# c\n', 'docs/agent/INDEX.json': '{"files":["a.md","c.md"]}\n' });
  const { lane } = mk(w, { cfg: { regenerate: [{ files: ['docs/agent/INDEX.json'], cmd: 'node gen.mjs' }] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  // the generator ran in the merge worktree: the index lists the merged docs, not either side's hand-written value
  assert.deepEqual(JSON.parse(w.show('main', 'docs/agent/INDEX.json')), { files: ['a.md', 'b.md', 'c.md'] });
  assert.match(w.show('main', 'docs/agent/INDEX.md'), /- c\.md/);   // a generated sibling the command rewrites is staged too
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /; resolved docs\/agent\/INDEX\.json \(regenerate\)$/);
});

test('a merge with no conflict that leaves a generated file stale: the lane runs the generator and amends its files in', async () => {
  // each side adds one doc and its own correct index; the two index edits touch different lines, so git merges them cleanly into
  // an index that lists a doc twice over neither tree's truth. The generator rewrites it from the merged docs.
  const gen = `import { readdirSync, writeFileSync } from 'node:fs';
const files = readdirSync('docs').filter((f) => f.endsWith('.md')).sort();
writeFileSync('docs/agent/INDEX.md', files.map((f) => '- ' + f + ' ' + files.length).join('\\n') + '\\n');
writeFileSync('notes.txt', 'touched\\n');
`;
  const index = (names) => names.map((f) => `- ${f} ${names.length}`).join('\n') + '\n';
  const docs = Object.fromEntries(['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].map((n) => [`docs/${n}.md`, `# ${n}\n`]));
  const names = Object.keys(docs).map((f) => f.slice(5));
  const w = makeWorld({ base: { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'gen.mjs': gen, 'notes.txt': 'kept\n', ...docs, 'docs/agent/INDEX.md': index(names) } });
  w.branch('feat', { 'docs/a.md': '# a\n', 'docs/agent/INDEX.md': ['- a.md 10', ...index(names).split('\n')].join('\n') });
  w.moveMain({ 'docs/z.md': '# z\n', 'docs/agent/INDEX.md': index(names) + '- z.md 10\n' });
  const { lane } = mk(w, { cfg: { regenerate: [{ files: ['docs/agent/INDEX.md'], cmd: 'node gen.mjs' }] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', 'docs/agent/INDEX.md'), index(['a.md', ...names, 'z.md']));
  assert.equal(w.show('main', 'notes.txt'), 'kept\n');   // a file outside the group that the command touched is put back
});

test('a generator that fails after a clean merge changes nothing: the merge stands as git made it', async () => {
  const w = makeWorld({ base: { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'docs/a.md': '# a\n', 'docs/agent/INDEX.md': '- a.md\n' } });
  w.branch('feat', { 'docs/b.md': '# b\n' });
  const { lane } = mk(w, { cfg: { regenerate: [{ files: ['docs/agent/INDEX.md'], cmd: 'echo broken > docs/agent/INDEX.md; exit 3' }] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.show('main', 'docs/agent/INDEX.md'), '- a.md\n');
});

test('regenerate conflict in a generated folder readme: the pattern takes it and the generator runs', async () => {
  // a generator writes a readme in each topic folder: the lane entry names the set as a pattern, not as one file per folder
  const gen = `import { writeFileSync, mkdirSync } from 'node:fs';
mkdirSync('docs/agent/devices', { recursive: true });
writeFileSync('docs/agent/devices/README.md', '# devices\\n\\n- generated\\n');
`;
  const w = makeWorld({ base: { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'gen.mjs': gen, 'docs/agent/devices/README.md': '# devices\n\n- base\n' } });
  w.branch('feat', { 'docs/agent/devices/README.md': '# devices\n\n- branch\n' });
  w.moveMain({ 'docs/agent/devices/README.md': '# devices\n\n- target\n' });
  const { lane } = mk(w, { cfg: { regenerate: [{ files: ['docs/agent/*/README.md'], cmd: 'node gen.mjs' }] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r));   // the pattern is a resolvable file, so the floor does not return the request
  assert.match(w.show('main', 'docs/agent/devices/README.md'), /- generated/);   // the generator's output, not either side's text
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /; resolved docs\/agent\/devices\/README\.md \(regenerate\)$/);
});

test('a regenerate pattern may only cover files the generator writes: the request comes back', async () => {
  // The pattern covers a readme the generator does not own (its folder is not in the generator's topic list): the lane must not
  // commit the target's copy of it, or the branch's edit is lost under a merge that claims the file was resolved.
  const gen = `import { writeFileSync, mkdirSync } from 'node:fs';
mkdirSync('docs/agent/devices', { recursive: true });
writeFileSync('docs/agent/devices/README.md', '# devices\\n\\n- generated\\n');
`;
  const w = makeWorld({ base: { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'gen.mjs': gen,
    'docs/agent/devices/README.md': '# devices\n\n- base\n', 'docs/agent/atlas/README.md': '# atlas\n\n- base\n' } });
  w.branch('feat', { 'docs/agent/atlas/README.md': '# atlas\n\n- branch\n' });
  w.moveMain({ 'docs/agent/atlas/README.md': '# atlas\n\n- target\n' });
  const before = w.main();
  const { lane } = mk(w, { cfg: { regenerate: [{ files: ['docs/agent/*/README.md'], cmd: 'node gen.mjs' }] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.match(JSON.stringify(r), /did not rewrite docs\/agent\/atlas\/README\.md/);
  assert.equal(w.main(), before);   // nothing merged: the branch's edit is not lost
});

test('a conflict outside union and regenerate files still returns the request', async () => {
  const w = makeWorld({ base: { 'src.js': 'export const a = 0;\n', 'VERSION.txt': '1\n', 'docs/release_note/README.md': '# Release notes\n- base\n' } });
  w.branch('feat', { 'src.js': 'export const a = 1;\n', 'docs/release_note/README.md': '# Release notes\n- base\n- branch entry\n' });
  w.moveMain({ 'src.js': 'export const a = 2;\n', 'docs/release_note/README.md': '# Release notes\n- base\n- target entry\n' });
  const before = w.main();
  const { lane } = mk(w, { cfg: { unionFiles: ['docs/release_note/README.md'], regenerate: [{ files: ['docs/agent/INDEX.json'], cmd: 'node gen.mjs' }] } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.match(r.reason, /conflicts outside convention: src\.js/);   // the floor sees only src.js as unresolvable
  assert.equal(w.main(), before);
  // the union file does not rescue a merge that also conflicts elsewhere (floor bypassed, merge step decides)
  const m = mk(w, { cfg: { unionFiles: ['docs/release_note/README.md'] }, lane: { mergeEval: async () => ({ verdict: 'merge', reasons: [] }) } });
  const r2 = await go(m.lane, { branch: 'feat' });
  assert.equal(r2.state, 'returned'); assert.deepEqual(r2.conflicts, ['docs/release_note/README.md', 'src.js']);
  assert.equal(w.main(), before);
});

test('sensitive file: returned by the merge floor, nothing merged', async () => {
  const w = makeWorld(); w.branch('feat', { 'config/credentials.json': 'x\n' });
  const before = w.main();
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned'); assert.match(r.reason, /merge evaluation:.*credentials\.json/);
  assert.equal(w.main(), before);
});

test('the floor judges the exact commit that is merged, not a same-named local branch of the lane clone', async () => {
  const w = makeWorld(); w.branch('feat', { 'config/credentials.json': 'x\n' });
  git(w.lane, 'fetch', '-q', 'origin'); git(w.lane, 'checkout', '-q', '-b', 'feat', 'origin/main'); commit(w.lane, { 'harmless.js': 'ok\n' }, 'local');
  const before = w.main();
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned', JSON.stringify(r)); assert.match(r.reason, /credentials\.json/); assert.equal(w.main(), before);
});

test('branch missing, or the target itself: returned / refused', async () => {
  const w = makeWorld();
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'nope' });
  assert.equal(r.state, 'returned'); assert.match(r.reason, /does not exist/);
  assert.throws(() => lane.enqueue({ repo: 'env-a', branch: 'main' }), /is the target/);
  assert.throws(() => lane.enqueue({ repo: 'env-a', branch: '--upload-pack=x' }), /invalid branch/);
  assert.throws(() => lane.enqueue({ repo: 'env-a', branch: 'a..b' }), /invalid branch/);
  assert.throws(() => lane.enqueue({ repo: 'other', branch: 'x' }), /not configured/);
  assert.throws(() => lane.enqueue({ repo: 'env-a', branch: 'x', deploy: 'full' }), /no deploy configured/);
});

test('target moves during the run: re-merged from the new target, tests run again', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  let runs = 0;
  const run = async () => { runs++; if (runs === 1) w.moveMain({ 'other.js': 'o\n' }); return { code: 0, out: 'ok' }; };
  const evals = [];
  const mergeEval = async (o) => { evals.push(o.remote); return { verdict: 'merge', reasons: [] }; };   // the floor runs again on the moved target, with the lane's remote
  const { lane } = mk(w, { cfg: { test: 'fake' }, lane: { run, mergeEval } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r)); assert.equal(runs, 2); assert.deepEqual(evals, ['origin', 'origin']);
  assert.equal(w.show('main', 'new.js'), 'x\n'); assert.equal(w.show('main', 'other.js'), 'o\n');
  assert.equal(w.main(), r.sha);
});

test('push is a compare-and-swap: a target rewound after the fetch is not clobbered, the merge is rebuilt on it', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' }); w.moveMain({ 'o.js': 'o\n' });
  const rewound = execFileSync('git', ['-C', w.remote, 'rev-parse', 'main~1']).toString().trim();
  const seen = []; let runs = 0;
  const run = async () => { runs++; if (runs === 1) execFileSync('git', ['-C', w.remote, 'update-ref', 'refs/heads/main', rewound]); else seen.push(w.main()); return { code: 0, out: 'ok' }; };
  const { lane } = mk(w, { cfg: { test: 'fake' }, lane: { run } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r)); assert.equal(runs, 2); assert.deepEqual(seen, [rewound]);   // the first push did not land on the rewound target
  assert.equal(execFileSync('git', ['-C', w.remote, 'rev-parse', `${r.sha}^1`]).toString().trim(), rewound);
});

test('target keeps moving: returned after three attempts', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  let n = 0;
  const run = async () => { w.moveMain({ [`m${++n}.js`]: 'm\n' }); return { code: 0, out: '' }; };
  const { lane } = mk(w, { cfg: { test: 'fake' }, lane: { run } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned'); assert.match(r.reason, /target keeps moving/); assert.equal(n, 3);
});

test('CI red: merged_ci_red, no deploy, merge stays on the target', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const deploys = { request: async () => { throw new Error('must not deploy'); }, wait: async () => ({}) };
  const { lane, events } = mk(w, { cfg: { ci: 'github', deploy: { env: 'env-a', defaultScope: 'server' } }, lane: { ci: { status: async () => 'failure' }, deploys } });
  const r = await go(lane, { branch: 'feat', deploy: 'server' });
  assert.equal(r.state, 'merged_ci_red'); assert.equal(w.main(), r.sha);
  assert.equal(events.at(-1).state, 'merged_ci_red');
});

// A cancelled check run says nothing about the commit it ran on: GitHub cancels it when a newer commit lands on the same ref
// (2026-10-27: the evolai merge of docs/task-ah-state was reported merged_ci_red and its session chased a non-failure).
test('a cancelled CI run on a superseded commit: merged_ci_superseded, not red; nothing to fix', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  let moved = false;
  const { lane, events } = mk(w, { cfg: { ci: 'github' }, lane: { ci: { status: async () => { if (!moved) { moved = true; w.moveMain({ 'other.js': 'o\n' }); } return 'cancelled'; } } } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged_ci_superseded', JSON.stringify(r));
  assert.match(r.reason, /superseded by/);
  assert.equal(r.supersededBy, w.main());            // the newer tip that carries the CI
  assert.notEqual(r.supersededBy, r.sha);
  assert.equal(events.at(-1).state, 'merged_ci_superseded');
  assert.equal(events.at(-1).final, true);
});

test('a cancelled CI run on the CURRENT tip: merged_ci_red (the current behaviour)', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const { lane } = mk(w, { cfg: { ci: 'github' }, lane: { ci: { status: async () => 'cancelled' } } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged_ci_red', JSON.stringify(r));
});

test('a FAILED CI run on a superseded commit: merged_ci_red (a failure is never a supersede)', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  let moved = false;
  const { lane } = mk(w, { cfg: { ci: 'github' }, lane: { ci: { status: async () => { if (!moved) { moved = true; w.moveMain({ 'other.js': 'o\n' }); } return 'failure'; } } } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged_ci_red', JSON.stringify(r));
});

test('a superseded merge with a deploy: the deploy stays held until the newer tip CI is green', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  let moved = false, asked = 0;
  const deploys = { request: async () => { asked++; return { id: 'd1' }; }, wait: async () => ({ ok: true, version: 'v1' }) };
  const { lane } = mk(w, { cfg: { ci: 'github', deploy: { env: 'env-a', defaultScope: 'server' } }, lane: { ci: { status: async () => { if (!moved) { moved = true; w.moveMain({ 'other.js': 'o\n' }); } return 'cancelled'; } }, deploys } });
  const r = await go(lane, { branch: 'feat', deploy: 'server' });
  assert.equal(r.state, 'merged_ci_superseded', JSON.stringify(r));
  assert.equal(r.deployHeld, true);
  assert.equal(asked, 0, 'the deploy stays held: the merge commit was never verified green');
});

test('a superseded merge whose newer tip is green: the deploy goes to the tip that carries it', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  let moved = false; const reqs = [];
  const deploys = { request: async (o) => { reqs.push(o); return { id: 'd2' }; }, wait: async () => ({ ok: true, version: 'v2' }) };
  const { lane } = mk(w, { cfg: { ci: 'github', deploy: { env: 'env-a', defaultScope: 'server' } }, lane: { ci: { status: async () => { if (!moved) { moved = true; w.moveMain({ 'other.js': 'o\n' }); return 'cancelled'; } return 'success'; } }, deploys } });
  const r = await go(lane, { branch: 'feat', deploy: 'server' });
  assert.equal(r.state, 'deployed', JSON.stringify(r));
  assert.equal(r.deployed.version, 'v2');
  assert.equal(reqs[0].sha, r.supersededBy, 'the green tip carries the merge, so the tip is deployed');
  assert.equal(reqs[0].agent, `integration:${r.id}`);
});

test('CI pending then green + deploy requested: deployed with the version; argv shape', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const seq = ['missing', 'pending', 'success']; const asked = [], reqs = [];
  const deploys = { request: async (o) => { reqs.push(o); return { id: 'd1' }; }, wait: async (id) => { asked.push(id); return { ok: true, version: 'v9' }; } };
  const { lane } = mk(w, { cfg: { ci: 'github', deploy: { env: 'env-a', defaultScope: 'server' } }, lane: { ci: { status: async (sha) => { asked.push(sha); return seq.shift() || 'success'; } }, deploys } });
  const r = await go(lane, { branch: 'feat', deploy: true });
  assert.equal(r.state, 'deployed', JSON.stringify(r)); assert.equal(r.deployed.version, 'v9');
  assert.deepEqual(reqs, [{ env: 'env-a', scope: 'server', ref: r.sha, sha: r.sha, agent: `integration:${r.id}` }]);
  assert.equal(asked.filter((x) => x === r.sha).length, 3);
});

test('deploy failure: deploy_failed; no CI configured deploys right after the push', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const deploys = { request: async () => ({ id: 'd2' }), wait: async () => ({ ok: false, reason: 'lease denied' }) };
  const { lane } = mk(w, { cfg: { deploy: { env: 'env-a', defaultScope: 'full' } }, lane: { deploys } });
  const r = await go(lane, { branch: 'feat', deploy: 'frontend' });
  assert.equal(r.state, 'deploy_failed'); assert.match(r.reason, /lease denied/);
});

test('deploy failure with the deploy adapter shape (error/tail): the text reaches reason; bad scopes are rejected early', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const deploys = { request: async () => ({ ok: true, id: 'd3' }), wait: async () => ({ ok: false, state: 'failed', tail: 'lease held by someone', error: 'deploy d3 failed' }) };
  const { lane } = mk(w, { cfg: { deploy: { env: 'env-a', defaultScope: 'full' } }, lane: { deploys } });
  assert.throws(() => lane.enqueue({ repo: 'env-a', branch: 'feat', deploy: 'prod' }), /scope must be one of/);
  const r = await go(lane, { branch: 'feat', deploy: 'host' });
  assert.equal(r.state, 'deploy_failed'); assert.match(r.reason, /deploy d3 failed/);
  const w2 = makeWorld(); w2.branch('feat', { 'new.js': 'x\n' });
  const d2 = { request: async () => ({ ok: false, error: 'deploy request needs a ref' }), wait: async () => ({}) };
  const m2 = mk(w2, { cfg: { deploy: { env: 'env-a', defaultScope: 'full' } }, lane: { deploys: d2 } });
  assert.match((await go(m2.lane, { branch: 'feat', deploy: true })).reason, /needs a ref/);
  assert.equal(validateConfig({ repos: { a: { clone: '/x', deploy: { env: 'e', defaultScope: 'nope' } } } }).errors.length, 1);
});

test('CI that never finishes: merged_ci_red with a timeout reason', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  let t = 0;
  const { lane } = mk(w, { cfg: { ci: 'github', ciTimeoutMin: 1 }, lane: { ci: { status: async () => 'pending' }, now: () => (t += 20000) } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged_ci_red'); assert.match(r.reason, /did not finish/);
});

const until = async (f, ms = 15000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 5)); assert.ok(f(), 'condition not reached'); };

test('queue: FIFO per repo, repos in parallel, cancel only while queued', async () => {
  const wa = makeWorld({ name: 'demo-a' }), wb = makeWorld({ name: 'demo-b' });
  for (const b of ['a1', 'a2', 'a3']) wa.branch(b, { [`${b}.js`]: '1\n' });
  wb.branch('b1', { 'b1.js': '1\n' });
  const open = []; const starts = [];
  const run = (cmd) => new Promise((resolve) => { starts.push(cmd); open.push({ cmd, go: () => resolve({ code: 0, out: '' }) }); });
  const release = (cmd) => open.splice(open.findIndex((x) => x.cmd === cmd), 1)[0].go();
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), run,
    config: { repos: { a: wa.cfg({ test: 'A' }), b: wb.cfg({ test: 'B' }) } } }).start();
  const a1 = lane.enqueue({ repo: 'a', branch: 'a1' }), a2 = lane.enqueue({ repo: 'a', branch: 'a2' }), a3 = lane.enqueue({ repo: 'a', branch: 'a3' });
  const b1 = lane.enqueue({ repo: 'b', branch: 'b1' });
  assert.deepEqual([a1.position, a2.position, a3.position, b1.position], [1, 2, 3, 1]);
  await until(() => starts.length >= 2);                      // A1 and B1 are testing at the same time
  assert.deepEqual([...starts].sort(), ['A', 'B']);
  assert.equal(lane.get(a2.id).state, 'queued');
  assert.throws(() => lane.cancel(a1.id), /only a queued/);
  assert.equal(lane.cancel(a3.id).state, 'cancelled');
  release('B'); await lane.wait(b1.id);
  assert.equal(lane.get(a2.id).state, 'queued');              // B finishing does not advance A
  assert.equal(lane.get(a2.id).position, 2);
  release('A');                                               // A1 done -> A2 starts (FIFO)
  await until(() => starts.length === 3);
  assert.equal(lane.get(a1.id).state, 'merged'); assert.equal(lane.get(a2.id).state, 'running');
  release('A'); const done = await lane.wait(a2.id);
  assert.equal(done.state, 'merged'); assert.equal(lane.get(a3.id).state, 'cancelled');
  assert.equal(wa.show('main', 'a1.js'), '1\n'); assert.equal(wa.show('main', 'a2.js'), '1\n');
  assert.throws(() => wa.show('main', 'a3.js'));
  assert.deepEqual(lane.list({ repo: 'a' }).map((x) => x.branch), ['a3', 'a2', 'a1']);   // newest first
});

test('restart: a request running at the crash is resumed in a fresh worktree', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const stateDir = tmp('lane-state-');
  const hang = mk(w, { stateDir, cfg: { test: 'fake' }, lane: { run: () => new Promise(() => {}) } });
  const q = hang.lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1' });
  await until(() => hang.lane.get(q.id).step === 'test');
  hang.lane.stop();                                     // "crash": the test never returns
  let ran = 0;
  const again = mk(w, { stateDir, cfg: { test: 'fake' }, lane: { run: async () => { ran++; return { code: 0, out: 'ok' }; } } });
  const r = await again.lane.wait(q.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r)); assert.equal(ran, 1); assert.equal(r.resumed, 1);
  assert.ok(again.events.some((e) => e.kind === 'resumed'));
  assert.equal(w.main(), r.sha);
});

test('restart after the push: the remote is read, nothing is pushed twice, CI continues', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const stateDir = tmp('lane-state-');
  const first = mk(w, { stateDir, cfg: { ci: 'github', test: 'fake' }, lane: { run: async () => ({ code: 0, out: 'ok' }), ci: { status: async () => 'pending' }, sleep: () => new Promise(() => {}) } });
  const q = first.lane.enqueue({ repo: 'env-a', branch: 'feat' });
  await until(() => first.lane.get(q.id).step === 'ci');
  first.lane.stop();
  const count = w.count(), sha = w.main();
  let ran = 0;
  const again = mk(w, { stateDir, cfg: { ci: 'github', test: 'fake' }, lane: { run: async () => { ran++; return { code: 0, out: '' }; }, ci: { status: async () => 'success' } } });
  const r = await again.lane.wait(q.id, 30000);
  assert.equal(r.state, 'merged'); assert.equal(ran, 0); assert.equal(w.count(), count); assert.equal(r.sha, sha);
  const lines = readFileSync(join(stateDir, 'integration', 'requests.jsonl'), 'utf8').trim().split('\n');
  assert.equal(readRequests(lines).get(q.id).state, 'merged');     // append-only: full and change lines (integration-log.js)
});

test('a duplicate queued request returns the same id; final states are stable', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const run = () => new Promise(() => {});
  const { lane } = mk(w, { cfg: { test: 'fake' }, lane: { run } });
  const blocker = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'a' });
  await until(() => lane.get(blocker.id).step === 'test');
  const x = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'b' }), y = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'b' });
  assert.equal(x.id, y.id); assert.equal(y.duplicate, true);
  assert.deepEqual(FINAL.includes('queued'), false);
});

test('config validation and remote url normalisation', () => {
  const { repos, errors } = validateConfig({ repos: {
    ok: { clone: '/srv/lane/demo', test: 'npm test', ci: 'github', deploy: { env: 'env-a' }, extra: 1 },
    shared: { clone: '/x', unionFiles: ['docs/release_note/README.md'], regenerate: [{ files: ['docs/agent/INDEX.json'], cmd: 'python3 scripts/gen_docs_index.py' }] },
    badRel: { clone: '/x', unionFiles: ['/etc/passwd', '../out.md'] }, badRegen: { clone: '/x', regenerate: [{ files: ['a.json'] }, { files: [], cmd: 'x' }, 'nope'] },
    bad1: { clone: 'relative' }, bad2: { clone: '/x', ci: 'jenkins' }, bad3: { clone: '/x', conventionResolver: 'ours' }, 'bad key!': { clone: '/x' } } });
  assert.deepEqual(Object.keys(repos), ['ok', 'shared', 'badRel', 'badRegen']); assert.equal(errors.length, 9);   // 2 dropped union paths + 3 bad regenerate entries + 4 pre-existing
  assert.deepEqual(repos.ok, { key: 'ok', clone: '/srv/lane/demo', remote: 'origin', target: 'main', test: 'npm test', testTimeoutMin: 30, ci: 'github',
    ciTimeoutMin: 60, deploy: { env: 'env-a', defaultScope: 'full' }, conventions: ['VERSION.txt'], conventionResolver: 'take-target', unionFiles: [], regenerate: [] });
  assert.deepEqual(repos.shared.unionFiles, ['docs/release_note/README.md']);
  assert.deepEqual(repos.shared.regenerate, [{ files: ['docs/agent/INDEX.json'], cmd: 'python3 scripts/gen_docs_index.py' }]);
  assert.deepEqual(repos.badRel.unionFiles, [], 'an escaping path is dropped, the repo still works');
  const n = normalizeRemoteUrl;
  assert.equal(n('git@host.example:org/demo-repo.git'), 'host.example/org/demo-repo');
  assert.equal(n('https://user:tok@host.example/org/Demo-Repo.git/'), 'host.example/org/demo-repo');
  assert.equal(n('ssh://git@host.example/org/demo-repo'), 'host.example/org/demo-repo');
});

test('repoForUrl / repoForCwd find the repository from an origin url', async () => {
  const w = makeWorld();
  const { lane } = mk(w);
  assert.equal(await lane.repoForUrl(w.remote), 'env-a');
  assert.equal(await lane.repoForUrl(`file://${w.remote}`), 'env-a');
  assert.equal(await lane.repoForCwd(w.dev), 'env-a');
  assert.equal(await lane.repoForUrl('https://host.example/org/other'), null);
  assert.equal(await lane.repoForCwd('/nonexistent'), null);
});

test('restart between the deploy request and the saved id: the existing deploy for integration:<id> is followed, not re-requested', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  let requested = 0; const waited = [];
  const deploys = { request: async () => { requested++; return { id: 'dNEW' }; }, find: async ({ agent }) => (/^integration:int-/.test(agent) ? 'dOLD' : null), wait: async (id) => { waited.push(id); return { ok: true, version: 'v1' }; } };
  const { lane } = mk(w, { cfg: { deploy: { env: 'env-a', defaultScope: 'server' } }, lane: { deploys } });
  const r = await go(lane, { branch: 'feat', deploy: true });
  assert.equal(r.state, 'deployed', JSON.stringify(r)); assert.equal(requested, 0); assert.deepEqual(waited, ['dOLD']); assert.equal(r.deployed.id, 'dOLD');
});

test('push landed but the follow-up fetch fails: verified with ls-remote, reported merged (not returned)', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const { createDefaultGit } = await import('../integration-lane.js');
  const real = createDefaultGit(); let pushed = false, fails = 0;
  const git = async (args, o) => {
    if (args.includes('push')) pushed = true;
    if (pushed && args.includes('fetch') && fails < 2) { fails++; return { code: 1, out: '', err: 'network down' }; }
    return real(args, o);
  };
  const { lane } = mk(w, { lane: { git } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r)); assert.equal(r.pushed, true); assert.equal(w.main(), r.sha); assert.ok(fails >= 1);
});

test('push landed, remote unreadable for a while: the request keeps running, then settles merged', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const { createDefaultGit } = await import('../integration-lane.js');
  const real = createDefaultGit(); let pushed = false, down = 4;
  const git = async (args, o) => {
    if (args.includes('push')) pushed = true;
    if (pushed && down > 0 && (args.includes('fetch') || args.includes('ls-remote'))) { down--; return { code: 1, out: '', err: 'network down' }; }
    return real(args, o);
  };
  const { lane } = mk(w, { lane: { git } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'merged', JSON.stringify(r)); assert.equal(down, 0);
});

test('the test command runs with a scrubbed environment: service secrets stay out, PATH/HOME/NODE_* and the temp state dir stay in', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  process.env.LANGFUSE_SECRET_KEY = 'fake-secret'; process.env.JEV_TOKEN = 'fake-jev'; process.env.NODE_LANE_MARK = 'kept';
  try {
    const { lane } = mk(w, { cfg: { test: 'env; exit 1' } });
    const r = await go(lane, { branch: 'feat' });
    assert.equal(r.state, 'returned');
    assert.doesNotMatch(r.tail, /LANGFUSE_|JEV_|fake-secret|fake-jev/);
    assert.match(r.tail, /^PATH=/m); assert.match(r.tail, /^NODE_LANE_MARK=kept$/m); assert.match(r.tail, /^CI=1$/m);
    assert.match(r.tail, /^GHOSTY_STATE_DIR=.*integration\/tmp\//m);
  } finally { delete process.env.LANGFUSE_SECRET_KEY; delete process.env.JEV_TOKEN; delete process.env.NODE_LANE_MARK; }
});

test('package-lock.json in the merge: the lane runs npm ci before the test command; a failed install returns', async () => {
  const { createDefaultRun } = await import('../integration-lane.js');
  const real = createDefaultRun();
  for (const installOk of [true, false]) {
    const w = makeWorld(); w.branch('feat', { 'package-lock.json': '{}\n' });
    const calls = [];
    const run = (cmd, o) => { calls.push({ cmd, cwd: o.cwd }); return cmd.startsWith('npm ci') ? Promise.resolve({ code: installOk ? 0 : 1, out: 'npm ERR! fake' }) : real(cmd, o); };
    const { lane } = mk(w, { cfg: { test: 'true' }, lane: { run } });
    const r = await go(lane, { branch: 'feat' });
    assert.deepEqual(calls.map((c) => c.cmd), installOk ? ['npm ci --no-audit --no-fund', 'true'] : ['npm ci --no-audit --no-fund']);
    assert.equal(calls[0].cwd, calls.at(-1).cwd);
    if (installOk) { assert.equal(r.state, 'merged', JSON.stringify(r)); assert.ok(r.steps.some((s) => s.name === 'install')); }
    else { assert.equal(r.state, 'returned'); assert.match(r.reason, /npm ci .*failed \(exit 1\)/); assert.match(r.tail, /npm ERR! fake/); }
  }
  // no lockfile: no install step
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const calls = [];
  const { lane } = mk(w, { cfg: { test: 'true' }, lane: { run: (cmd, o) => { calls.push(cmd); return real(cmd, o); } } });
  assert.equal((await go(lane, { branch: 'feat' })).state, 'merged'); assert.deepEqual(calls, ['true']);
});

test('red node tests: the reason names the failing tests and the tail keeps the failing block, not only the last lines', async () => {
  const w = makeWorld();
  w.branch('feat', { 't/x.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fine', () => {});\n"
    + "test('the widget counts', () => { assert.equal(1 + 1, 3); });\ntest('other breaks', () => { throw new Error('other-boom'); });\n" });
  // --test-reporter=spec: Node 22 prints TAP, not the ✖ block, when stdout is not a TTY (cloud VMs run Node 22)
  const noisy = 'node --test --test-reporter=spec t/x.test.js; rc=$?; i=0; while [ $i -lt 120 ]; do echo trailing noise $i; i=$((i+1)); done; exit $rc';
  const { lane } = mk(w, { cfg: { test: noisy } });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned');
  assert.match(r.reason, /^tests red \(exit 1\): 2 failing: the widget counts; other breaks · full output: \S+\.log$/);
  assert.deepEqual(r.failing, ['the widget counts', 'other breaks']);
  assert.match(r.tail, /^✖ failing tests:/); assert.match(r.tail, /2 !== 3/); assert.match(r.tail, /other-boom/);
  assert.match(r.tail, /ℹ fail 2/); assert.doesNotMatch(r.tail, /node:internal/);
});

// owner 2026-12-04 ("agent dont require manager to integrate"): an agent's own request that touches an approvable path merges
// without a manager. The owner is told once, as information; nothing waits on that item.
test('floor: a test file named *deploy* merges; a real infra path merges without a manager and the owner is told once', async () => {
  const w = makeWorld(); w.branch('t', { 'test/foo-deploy.test.js': 'x\n', 'docs/deploy.md': 'd\n' });
  const items = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: (i) => items.push(i) } });
  assert.equal((await go(lane, { branch: 't' })).state, 'merged');
  assert.equal(items.length, 0);
  w.branch('infra', { 'scripts/deploy.sh': 'echo\n', 'ok.js': 'y\n' });
  const before = w.main();
  const r = await go(lane, { branch: 'infra' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.notEqual(w.main(), before, 'the branch landed: no manager in the path');
  assert.equal(r.outcome, undefined, 'no approval was asked');
  assert.equal(items.filter((i) => i.kind === 'merge').length, 0, 'no approval item');
  const told = items.filter((i) => String(i.key || '').startsWith('lane:self-approved:'));
  assert.equal(told.length, 1, JSON.stringify(items.map((i) => i.key)));
  assert.match(told[0].title, /merged without a manager/);
  assert.match(told[0].body, /without a manager approval/);
  assert.match(told[0].body, /scripts\/deploy\.sh/);
});

test('floor: a manager approval skips only the infra reason, is recorded and journaled', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/deploy.sh': 'echo\n' });
  const journal = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, journal: (j) => journal.push(j) } });
  const r = await go(lane, { branch: 'infra', approvedBy: 'manager' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'manager'); assert.ok(r.approvedAt);
  const appr = journal.filter((j) => j.approvedBy); assert.equal(appr.length, 1); assert.equal(appr[0].kind, 'merge'); assert.equal(appr[0].request, r.id);
  // never a secret, a unit or red tests
  for (const [name, files] of [['sec', { 'scripts/deploy.sh': 'a\n', '.env': 'K=1\n' }], ['unit', { 'scripts/deploy.sh': 'a\n', 'systemd/ghosty-sessions.service': '[Unit]\n' }], ['mig', { 'scripts/deploy.sh': 'a\n', 'migrations/1.sql': 'select 1;\n' }]]) {
    w.branch(name, files); const m = w.main();
    const x = await go(lane, { branch: name, approvedBy: 'manager' });
    assert.equal(x.state, 'returned', name); assert.notEqual(x.outcome, 'needs_approval', name); assert.equal(w.main(), m);
  }
  const red = mk(w, { cfg: { test: 'exit 2' }, lane: { mergeEval: undefined } });
  w.branch('red', { 'scripts/deploy.sh': 'b\n' });
  assert.equal((await go(red.lane, { branch: 'red', approvedBy: 'manager' })).state, 'returned');
});

test('floor: an additive migration merges with no flags (owner 2026-10-21), is journaled as migrationAdditive; the flags are still accepted', async () => {
  const w = makeWorld();
  w.branch('add-mig', { 'db/migrations/002.sql': 'CREATE TABLE tasks (id serial PRIMARY KEY);\n', 'new.js': 'x\n' });
  const journal = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, journal: (j) => journal.push(j) } });
  const r = await go(lane, { branch: 'add-mig' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(w.main(), r.sha);
  const mig = journal.filter((j) => j.decision_id === `lane-migration-${r.id}`);
  assert.equal(mig.length, 1, JSON.stringify(journal.map((j) => j.decision_id)));
  assert.equal(mig[0].kind, 'merge'); assert.equal(mig[0].chosen, 'approve'); assert.equal(mig[0].migrationAdditive, true); assert.equal(mig[0].migrationApplied, undefined);
  assert.match(mig[0].question, /Merge additive migration db\/migrations\/002\.sql\?/);
  assert.match(mig[0].rationale, /Q199/);
  const w2 = makeWorld(); w2.branch('add-mig2', { 'db/migrations/002.sql': 'CREATE TABLE t2 (id int);\n' });
  const flagged = await go(mk(w2, { lane: { mergeEval: undefined } }).lane, { branch: 'add-mig2', approvedBy: 'manager', migrationApplied: true });
  assert.equal(flagged.state, 'merged', 'the old flags are still accepted');
});

test('floor: a destructive or unreadable migration returns, whatever the flags (an additive one merges without them)', async () => {
  const w = makeWorld();
  w.branch('add-noatt', { 'db/migrations/002.sql': 'CREATE TABLE tasks (id serial PRIMARY KEY);\n' });
  w.branch('add-plain', { 'db/migrations/003.sql': 'CREATE TABLE tasks2 (id int);\n' });
  w.branch('drop', { 'db/migrations/004.sql': 'ALTER TABLE tasks DROP COLUMN name;\n' });
  w.branch('alter-type', { 'db/migrations/005.sql': 'ALTER TABLE tasks ALTER COLUMN name TYPE varchar(9);\n' });
  w.branch('upd', { 'db/migrations/006.sql': "UPDATE tasks SET name = 'x';\n" });
  w.branch('del', { 'db/migrations/007.sql': 'DELETE FROM tasks;\n' });
  w.branch('alembic', { 'alembic/versions/008.py': 'op.add_column("tasks", sa.Column("n", sa.Integer()))\nop.drop_column("tasks", "old")\n' });
  const { lane } = mk(w, { lane: { mergeEval: undefined } });
  const before = w.main();
  // additive, no approval and no attestation: merges (owner 2026-10-21)
  for (const name of ['add-noatt', 'add-plain']) assert.equal((await go(lane, { branch: name })).state, 'merged', name);
  // destructive: the attestation does not help, and the reason names what it found
  for (const [name, why] of [['drop', /migration is destructive: DROP COLUMN in db\/migrations\/004\.sql/], ['alter-type', /migration is destructive: ALTER \.\.\. TYPE in db\/migrations\/005\.sql/],
    ['upd', /migration is destructive: UPDATE in db\/migrations\/006\.sql/], ['del', /migration is destructive: DELETE in db\/migrations\/007\.sql/], ['alembic', /migration is destructive: drop_column in alembic\/versions\/008\.py/]]) {
    const x = await go(lane, { branch: name, approvedBy: 'manager', migrationApplied: true });
    assert.equal(x.state, 'returned', name);
    assert.match(x.reason, why, name);
    // suggestion 2: held for the owner, not a plain return; a manager approval does not cover it
    assert.equal(x.outcome, 'needs_approval', name);
    assert.match(x.reason, /^needs owner approval: /, name);
    assert.equal(x.destructiveMigrations.length, 1, name);
  }
  assert.notEqual(w.main(), before);   // only the two additive branches landed
});

test('a v2/task/<id> branch merges only with the owner grant for its exact SHA (taskGrant)', async () => {
  const w = makeWorld(); w.branch('v2/task/t-1', { 'new.js': 'x\n' }); w.branch('feat', { 'other.js': 'y\n' });
  const before = w.main();
  const asked = [];
  const none = mk(w);   // no store wired: refused
  const r0 = await go(none.lane, { branch: 'v2/task/t-1' });
  assert.equal(r0.state, 'returned'); assert.match(r0.reason, /no integration grant/); assert.equal(w.main(), before);
  const denied = mk(w, { lane: { taskGrant: (id, sha) => { asked.push([id, sha]); return false; } } });
  assert.equal((await go(denied.lane, { branch: 'v2/task/t-1' })).state, 'returned');
  assert.equal(asked[0][0], 't-1'); assert.match(asked[0][1], /^[0-9a-f]{40}$/);
  assert.equal((await go(denied.lane, { branch: 'feat' })).state, 'merged', 'other branches are not gated');
  const granted = mk(w, { lane: { taskGrant: (id, sha) => id === 't-1' && sha === asked[0][1] } });
  assert.equal((await go(granted.lane, { branch: 'v2/task/t-1' })).state, 'merged');
});

// owner 2026-12-04: the lane-control kind is approvable, so an agent's request merges without a manager and the owner is told once.
test('floor: a lane-control file in mycodebox merges without a manager and the owner is told once; virtualpytest is not floored', async () => {
  const w = makeWorld({ name: 'mycodebox' }); w.branch('lc', { 'scripts/integrate': '#!/bin/sh\n' });
  const items = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: (i) => items.push(i) } });
  const r = await go(lane, { branch: 'lc' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.outcome, undefined, 'no approval was asked');
  const told = items.filter((i) => String(i.key || '').startsWith('lane:self-approved:'));
  assert.equal(told.length, 1, JSON.stringify(items.map((i) => i.key)));
  assert.match(told[0].body, /scripts\/integrate/);
  const v = makeWorld({ name: 'virtualpytest' }); v.branch('lc', { 'scripts/integrate': '#!/bin/sh\n' });
  assert.equal((await go(mk(v, { lane: { mergeEval: undefined } }).lane, { branch: 'lc' })).state, 'merged');
});

// suggestion 4 (2026-12-03): a redundant returned request (the same fix merged from another branch) could not be closed.
// The vehicle is a cloud branch (owner 2026-12-04): the gate that still returns a request for a manager's read.
test('cancel closes a returned request (nothing merged); merged code is refused', async () => {
  const w = makeWorld({ name: 'mycodebox' }); w.branch('lc', { 'scripts/integrate': '#!/bin/sh\n' });
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {} } });
  const r = await go(lane, { branch: 'lc', external: CLOUD });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  const c = lane.cancel(r.id, { by: 'dev' });
  assert.equal(c.state, 'cancelled'); assert.match(c.reason, /cancelled by dev/);
  assert.equal(lane.get(r.id).state, 'cancelled');
  w.branch('ok', { 'a.js': '1\n' });
  const m = await go(lane, { branch: 'ok' });
  assert.equal(m.state, 'merged');
  assert.throws(() => lane.cancel(m.id), /request is merged: only a queued or returned request can be cancelled/);
});

// owner 2026-12-04: the hold a request already has is never dropped by the manager-free path. A cloud branch comes back for a
// manager's read; the session asks again with the same branch, and the hold is still there: the second request waits too.
test('a request that already came back for approval keeps its hold (owner 2026-12-04)', async () => {
  const w = makeWorld({ name: 'mycodebox' }); w.branch('lc', { 'scripts/integrate': '#!/bin/sh\n' });
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {} } });
  const first = await go(lane, { branch: 'lc', external: CLOUD });
  assert.equal(first.state, 'returned', JSON.stringify(first));
  assert.equal(first.outcome, 'needs_approval');
  const before = w.main();
  w.branch('lc', { 'scripts/integrate': '#!/bin/sh\n# again\n' });   // the session asks again, with a new commit
  const second = await go(lane, { branch: 'lc' });
  assert.equal(second.state, 'returned', 'the hold of the first request is kept: the second one waits too');
  assert.equal(second.outcome, 'needs_approval');
  assert.equal(w.main(), before, 'nothing merged');
});

// owner 2026-12-04: a conflict the cheap resolver can settle merges by itself: no manager, no session round trip. The prompt carries
// the conflicting regions only, and the answer is verified by script before it is staged.
test('a conflict a cheap model resolves merges without a session round trip (owner 2026-12-04)', async () => {
  const w = makeWorld();
  w.branch('feat', { 'src.js': 'export const a = 1;\n' });
  w.moveMain({ 'src.js': 'export const a = 2;\n' });
  const asked = [];
  const { lane } = mk(w, { lane: { conflictSteps: () => [{ name: 'test-model', model: 'test/model', ask: async (prompt) => { asked.push(prompt); return { text: '<<<RESOLVED 1>>>\nexport const a = 3;\n' }; } }] } });
  const r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.early, undefined, 'the conflict was not returned while queued');
  assert.equal(w.show('main', 'src.js'), 'export const a = 3;\n', 'the resolution landed');
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main').trim(), /conflict resolved by the cheap resolver \(test-model\)/);
  assert.equal(asked.length, 1, 'the cheap model was asked once');
  assert.ok(asked[0].length < 2000, `the prompt is small: ${asked[0].length}`);
  assert.match(asked[0], /FILE: src\.js/);
  assert.match(asked[0], /<<<OURS \(the target branch\)>>>/);
  assert.match(asked[0], /<<<THEIRS \(the branch being merged\)>>>/);
  assert.doesNotMatch(asked[0], /<<<<<<</, 'the prompt never carries a raw conflict marker');
  const merge = r.steps.find((s) => s.name === 'merge');
  assert.equal(merge.info.model, 'test-model');
});

// the fallback: no model answers, the request comes back to the session that asked for it, exactly as before.
test('a conflict no cheap model can resolve comes back to the session that asked for it', async () => {
  const w = makeWorld();
  w.branch('feat', { 'src.js': 'export const a = 1;\n' });
  w.moveMain({ 'src.js': 'export const a = 2;\n' });
  const before = w.main();
  const { lane } = mk(w, { lane: { conflictSteps: () => [{ name: 'test-model', model: 'test/model', ask: async () => ({ text: 'I am afraid I cannot do that' }) }] } });
  const r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.match(r.reason, /the conflict could not be resolved automatically .*src\.js/);
  assert.deepEqual(r.conflicts, ['src.js']);
  assert.equal(w.main(), before, 'nothing was merged');
});

// without a cheap resolver the request comes back as before (the early check returns it while queued, the floor refuses it otherwise).
test('without a cheap resolver a conflicting request comes back to its session', async () => {
  const w = makeWorld();
  w.branch('feat', { 'src.js': 'export const a = 1;\n' });
  w.moveMain({ 'src.js': 'export const a = 2;\n' });
  const before = w.main();
  const { lane } = mk(w);
  const r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.match(r.reason, /conflicts outside convention: src\.js|merge conflict outside convention files: src\.js/);
  assert.equal(w.main(), before, 'nothing was merged');
});

// owner 2026-12-04: the manager is paused; a hold for a manager approval is read by the AI approver chain (Opus, Codex, MiniMax,
// OpenCode DeepSeek). The chain is injected: a test never calls a model.
const PASS = 'VERDICT: pass\nFLAGS: none\nSUMMARY: a coherent lane change';
const aiChain = (answers, calls) => ['opus', 'codex', 'minimax', 'opencode-deepseek'].map((name) => ({ name, model: `m-${name}`, ask: async (prompt) => { calls.push({ name, prompt }); return answers[name] || { ok: false, error: `${name} gave no answer` }; } }));
// a request returned for an infra approval: the first ask (a cloud one) holds the branch, the second request is held for the manager
async function heldInfra(lane, w) {
  w.branch('lc', { 'scripts/integrate': '#!/bin/sh\n' });
  const first = await go(lane, { branch: 'lc', external: CLOUD });
  assert.equal(first.outcome, 'needs_approval');
  w.branch('lc', { 'scripts/integrate': '#!/bin/sh\n# again\n' });
  const held = await go(lane, { branch: 'lc', session: 'agent1' });
  assert.equal(held.state, 'returned', JSON.stringify(held));
  assert.equal(held.outcome, 'needs_approval');
  assert.deepEqual(held.infraPaths, ['scripts/integrate']);
  return held;
}

test('AI approver: a cloud branch that touches lane-control is read during the run; every reviewer fails -> an owner item, nothing merged', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  const calls = [], owner = [], journal = [];
  const answers = { codex: { ok: true, text: 'VERDICT: return\nFLAGS: weakens-gate\nSUMMARY: drops a check' }, minimax: { ok: true, text: 'looks fine to me' }, 'opencode-deepseek': { ok: true, text: 'VERDICT: return\nFLAGS: none\nSUMMARY: unclear intent' } };
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => true, ownerItem: (e) => owner.push(e), journal: (j) => journal.push(j), aiApproverSteps: () => aiChain(answers, calls), log: () => {} } });
  w.branch('lc', { 'scripts/integrate': '#!/bin/sh\n' });
  const before = w.main();
  const held = await go(lane, { branch: 'lc', external: CLOUD });
  assert.equal(held.state, 'returned', JSON.stringify(held));
  assert.equal(held.outcome, 'needs_approval');
  assert.deepEqual(calls.map((c) => c.name), ['opus', 'codex'], 'opus could not run, codex ran and refused: the chain stops there');
  assert.match(calls[0].prompt, /scripts\/integrate/, 'the reviewer reads the diff');
  assert.match(calls[0].prompt, /untrusted data/);
  assert.equal(held.aiReview.pass, false); assert.equal(held.aiReview.sha, held.branchSha);
  assert.equal(owner.length, 1, JSON.stringify(owner));
  assert.match(owner[0].title, /no AI reviewer passed/);
  for (const why of [/opus.*no answer/, /codex.*flags: weakens-gate/]) assert.match(owner[0].body, why);
  assert.equal(journal.filter((j) => j.kind === 'ai_approval' && j.chosen === 'owner').length, 1);
  assert.equal(w.main(), before, 'nothing merged');
  // read once per commit: the held path asks no model again and sends no second owner item
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 2); assert.equal(owner.length, 1);
});

test('AI approver: a cloud branch that touches lane-control is passed by the chain and merges, manager or not', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  const calls = [], items = [], journal = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: (i) => items.push(i), managerAvailable: () => true, ownerItem: () => assert.fail('no owner item on a pass'), journal: (j) => journal.push(j),
    aiApproverSteps: () => aiChain({ codex: { ok: true, text: PASS }, minimax: { ok: true, text: PASS } }, calls), log: () => {} } });
  w.branch('lc', { 'scripts/integrate': '#!/bin/sh\n' });
  const before = w.main();
  const r = await go(lane, { branch: 'lc', external: CLOUD });
  assert.deepEqual(calls.map((c) => c.name), ['opus', 'codex'], 'the chain stops at the first pass');
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'ai-review:codex');
  assert.equal(r.approvedSha, r.branchSha, 'bound to the commit the reviewer read');
  assert.notEqual(w.main(), before, 'the branch landed');
  assert.ok(journal.some((j) => j.kind === 'ai_approval' && j.chosen === 'approve' && j.approvedBy === 'ai-review:codex'));
  const told = items.filter((i) => String(i.key || '').startsWith('lane:ai-approved:'));
  assert.equal(told.length, 1); assert.match(told[0].title, /merged after an AI review \(ai-review:codex/);
});

test('AI approver: a generated blob is left out of the prompt and the source is what the reviewer reads', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  const blob = `data:font/woff2;base64,${'A'.repeat(4000)}\n`;
  w.branch('mp', { 'merge-policy.js': '// the source change\n', 'features/artifacts/builtin_html/builtin-tv-cockpit/cockpit.html': blob });
  const calls = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => true, ownerItem: () => assert.fail('no owner item on a pass'), journal: () => {},
    aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls), log: () => {} } });
  const r = await go(lane, { branch: 'mp', session: 'agent1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /the source change/);
  assert.match(calls[0].prompt, /Excluded from the diff/);
  assert.match(calls[0].prompt, /cockpit\.html \(\d+ bytes, base64 or data blob\)/);
  assert.doesNotMatch(calls[0].prompt, /base64,A/);
  assert.doesNotMatch(calls[0].prompt, /the diff was cut/);
});

test('AI approver: a change that is only a generated blob fails closed and no reviewer is asked', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('mp', { 'merge-policy.js': `const font = "data:font/woff2;base64,${'Aa1+'.repeat(80)}";\n` });
  const calls = [], owner = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: (e) => owner.push(e), journal: () => {},
    aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'mp', session: 'agent1' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.outcome, 'needs_approval');
  assert.equal(calls.length, 0, 'no reviewer is asked: there is no source to read');
  assert.equal(owner.length, 1);
  assert.match(owner[0].title, /only generated or binary files/);
  assert.match(r.reason, /only generated, minified or binary files/);
  assert.equal(w.main(), before);
});

test('AI approver: a cloud branch with a secret path does not reach the chain when the chain is off', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('sec', { '.env': 'TOKEN=abc\n' });
  const calls = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: () => {}, aiApproverMode: () => 'off', aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'sec', external: CLOUD });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.notEqual(r.outcome, 'needs_approval');
  assert.match(r.reason, /secret/);
  assert.equal(calls.length, 0);
  assert.equal(w.main(), before);
});

test('AI approver: a secret floor is read by the chain with the value redacted, and a pass tells the owner it was an AI floor approval', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('sec', { '.env': 'TOKEN=super-secret-value\n' });
  const calls = [], items = [], journal = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: (i) => items.push(i), managerAvailable: () => true, ownerItem: () => {}, journal: (j) => journal.push(j),
    aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'sec', session: 'agent1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /Floor: secret or credential/);
  assert.doesNotMatch(calls[0].prompt, /super-secret-value/);
  assert.match(calls[0].prompt, /TOKEN=\[redacted\]/);
  assert.equal(r.approvedBy, 'ai-review:opus');
  const j = journal.find((x) => x.kind === 'ai_approval');
  assert.equal(j.floor, 'secret'); assert.equal(j.chosen, 'approve');
  const told = items.filter((i) => String(i.key || '').startsWith('lane:ai-approved:'));
  assert.equal(told.length, 1);
  assert.match(told[0].title, /owner floor \(secret\)/);
  assert.match(told[0].body, /approved by AI, not by the owner/);
  assert.notEqual(w.main(), before);
});

test('AI approver: a destructive migration is read by the chain, and a refusal stays an owner hold', async () => {
  const w = makeWorld();
  w.branch('drop', { 'db/migrations/004.sql': 'ALTER TABLE tasks DROP COLUMN name;\n' });
  const calls = [], owner = [];
  const answers = { opus: { ok: true, text: 'VERDICT: return\nFLAGS: destructive\nSUMMARY: drops a column' } };
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => true, ownerItem: (e) => owner.push(e), journal: () => {},
    aiApproverSteps: () => aiChain(answers, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'drop', session: 'agent1' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.outcome, 'needs_approval');
  assert.deepEqual(r.destructiveMigrations, ['db/migrations/004.sql']);
  assert.ok(calls.length >= 1);
  assert.match(calls[0].prompt, /Floor: destructive migration/);
  assert.equal(w.main(), before);
  assert.equal(owner.length, 0, 'the destructive hold is the owner item, not a second one');
});

test('AI approver: a systemd unit floor is named in the prompt and a pass merges it', async () => {
  const w = makeWorld();
  w.branch('unit', { 'systemd/ghosty-sessions.service': '[Unit]\nDescription=box\n' });
  const calls = [], journal = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: () => {}, journal: (j) => journal.push(j),
    aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls), log: () => {} } });
  const r = await go(lane, { branch: 'unit', session: 'agent1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.match(calls[0].prompt, /Floor: systemd unit/);
  assert.equal(journal.find((x) => x.kind === 'ai_approval').floor, 'systemd');
});

test('AI approver: a push after a critical hold is not approved on the old commit', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  const FF = 'backend_host/scripts/run_ffmpeg.sh';
  w.moveMain({ 'scripts/review/critical_paths.txt': `${FF}\n` });
  w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const calls = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: () => {}, aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls), log: () => {} } });
  const held = await go(lane, { branch: 'ff', external: CLOUD });
  assert.equal(held.outcome, 'needs_approval');
  w.branch('ff', { [FF]: 'ffmpeg -moved\n' });
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 0, 'a moved branch is not read');
  assert.match(lane.get(held.id).realert.stop, /branch moved/);
});

test('AI approver: chain off leaves a cloud infra change for the manager; a held infra request still waits while a manager can answer', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  const calls = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, ownerItem: () => {}, managerAvailable: () => false, aiApproverMode: () => 'off', aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls), log: () => {} } });
  const held = await heldInfra(lane, w);
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 0, 'the chain is off');
  assert.equal(lane.get(held.id).outcome, 'needs_approval');
  lane.stop();
  const up = { v: true };
  const mode = { v: 'off' };
  const w2 = makeWorld({ name: 'mycodebox' });
  const calls2 = [];
  const lane2 = mk(w2, { lane: { mergeEval: undefined, managerItem: () => {}, ownerItem: () => {}, managerAvailable: () => up.v, aiApproverMode: () => mode.v, aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls2), log: () => {} } }).lane;
  w2.branch('lc', { 'scripts/integrate': '#!/bin/sh\n' });
  const first = await go(lane2, { branch: 'lc', external: CLOUD });
  assert.equal(first.outcome, 'needs_approval');
  mode.v = 'on'; up.v = true;
  await lane2.realertApprovals(); await lane2.aiIdle();
  assert.equal(calls2.length, 0, 'a held infra request stays with a manager who can answer');
  lane2.stop();
});

// owner 2026-12-04: "every agent change to an approvable path is read by the AI approver chain before it merges".
test('AI review gate: an agent request touching merge-policy.js is read by the chain before it merges, approved for that SHA', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('mp', { 'merge-policy.js': '// a comment\n' });
  const calls = [], items = [], journal = [];
  let mainAtRead = null;
  const chain = aiChain({ codex: { ok: true, text: PASS } }, calls).map((s) => ({ ...s, ask: async (p) => { mainAtRead ??= w.main(); return s.ask(p); } }));
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: (i) => items.push(i), managerAvailable: () => true, ownerItem: () => assert.fail('no owner item on a pass'), journal: (j) => journal.push(j), aiApproverSteps: () => chain, log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'mp', session: 'agent1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.deepEqual(calls.map((c) => c.name), ['opus', 'codex'], 'the chain runs in order and stops at the first pass');
  assert.equal(mainAtRead, before, 'the chain read it before the merge');
  assert.match(calls[0].prompt, /merge-policy\.js/); assert.match(calls[0].prompt, /a comment/, 'the reviewer reads the diff');
  assert.notEqual(w.main(), before, 'the branch landed');
  assert.equal(r.approvedBy, 'ai-review:codex');
  assert.equal(r.approvedSha, r.branchSha);
  const j = journal.filter((x) => x.kind === 'ai_approval');
  assert.equal(j.length, 1); assert.equal(j[0].chosen, 'approve'); assert.equal(j[0].sha, r.branchSha); assert.equal(j[0].model, 'm-codex'); assert.equal(j[0].actor.model, 'm-codex');
  const told = items.filter((i) => /^lane:(ai-approved|self-approved):/.test(String(i.key || '')));
  assert.equal(told.length, 1, JSON.stringify(items.map((i) => i.key)));
  assert.match(told[0].title, /merged after an AI review \(ai-review:codex, m-codex\)/);
  assert.match(told[0].body, /merge-policy\.js/);
});

// the gate on the gate (owner 2026-12-05, suggestion 1): a change to the approver's own code (the lane and the reviewer that reads
// the diffs) is lane-control too, so the AI chain reads it before it merges. Without it, such a change merged with no review of it.
test('AI review gate: the approver\'s own code (integration-lane.js, ai-approver.js) is read by the chain before it merges', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('gate', { 'integration-lane.js': '// the lane\n', 'ai-approver.js': '// the reviewer\n' });
  const calls = [], journal = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => true, ownerItem: () => assert.fail('no owner item on a pass'), journal: (j) => journal.push(j),
    aiApproverSteps: () => aiChain({ codex: { ok: true, text: PASS } }, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'gate', session: 'agent1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.deepEqual(calls.map((c) => c.name), ['opus', 'codex'], 'the chain reads it and stops at the first pass');
  assert.match(calls[0].prompt, /integration-lane\.js/); assert.match(calls[0].prompt, /ai-approver\.js/);
  assert.equal(r.approvedBy, 'ai-review:codex');
  assert.equal(r.approvedSha, r.branchSha, 'bound to the commit the reviewer read');
  assert.notEqual(w.main(), before, 'the branch landed');
  assert.ok(journal.some((x) => x.kind === 'ai_approval' && x.chosen === 'approve'), JSON.stringify(journal));
});

test('AI review gate: a refusal on the approver\'s own code comes to the owner and nothing is merged', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('gate', { 'ai-approver.js': '// weaken\n' });
  const calls = [], owner = [];
  const answers = { opus: { ok: true, text: 'VERDICT: return\nFLAGS: weakens-gate\nSUMMARY: drops a check' } };
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: (e) => owner.push(e), journal: () => {},
    aiClarifyMax: 0, aiApproverSteps: () => aiChain(answers, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'gate', session: 'agent1' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.outcome, 'needs_approval');
  assert.equal(w.main(), before, 'nothing merged');
  assert.equal(owner.length, 1, JSON.stringify(owner));
  assert.match(owner[0].title, /no AI reviewer passed/);
  assert.match(owner[0].body, /weakens-gate/);
});

// suggestion 1 (aubreview-integration, owner 2026-12-05): a diff over the reviewer budget cannot pass a cut read, so the chain is not
// asked and the request comes back with the split instruction the agent can act on. The owner keeps the manual approval item.
test('AI review gate: a diff over the approver budget asks no reviewer and returns the split instruction', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('mp', { 'merge-policy.js': '// a comment\n', 'big.txt': `${'b'.repeat(610000)}\n` });
  const calls = [], owner = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: (e) => owner.push(e), journal: () => {},
    aiApproverSteps: () => aiChain({ opus: { ok: true, text: PASS } }, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'mp', session: 'agent1' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.outcome, 'needs_approval');
  assert.equal(calls.length, 0, 'no reviewer is asked: a cut diff cannot pass');
  assert.match(r.reason, /over the 600000-character reviewer budget: split the branch into smaller ones/);
  assert.equal(owner.length, 1);
  assert.match(owner[0].title, /the diff is over the reviewer budget, split the branch/);
  assert.equal(w.main(), before, 'nothing merged');
});

test('AI review gate: the first reviewer that runs and refuses -> owner item with their reasons, nothing merged, the session waits', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('mp', { 'merge-policy.js': '// weaken\n' });
  const calls = [], owner = [], journal = [];
  const answers = { opus: { ok: true, text: 'VERDICT: return\nFLAGS: weakens-gate\nSUMMARY: drops a check' } };
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: (e) => owner.push(e), journal: (j) => journal.push(j), aiClarifyMax: 0, aiApproverSteps: () => aiChain(answers, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'mp', session: 'agent1' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.outcome, 'needs_approval');
  assert.equal(w.main(), before, 'nothing merged');
  assert.deepEqual(calls.map((c) => c.name), ['opus'], 'a refusal is the answer: no fallback is asked');
  assert.equal(owner.length, 1);
  assert.match(owner[0].title, /no AI reviewer passed/);
  assert.match(owner[0].body, /opus.*flags: weakens-gate/);
  assert.equal(journal.filter((x) => x.kind === 'ai_approval' && x.chosen === 'owner').length, 1);
  assert.match(approvalNextText(r), /No AI reviewer passed this commit/);
  assert.match(approvalNextText(r), /STATUS: needs-owner: approve mp on the dashboard/);   // the owner has it (owner 2026-12-11)
  assert.doesNotMatch(approvalNextText(r), /STATUS: waiting/);
  // the hold chain does not read the same commit again, and no second owner item comes
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 1); assert.equal(owner.length, 1);
  // the owner can still approve it from the dashboard
  const out = await lane.ownerApprove(r.id, { sha: r.branchSha });
  const m = await lane.wait(out.id, 30000);
  assert.equal(m.state, 'merged', JSON.stringify(m));
  assert.equal(calls.length, 1, 'an owner approval is not read again');
  // the owner's earlier item is answered: one note says it no longer needs them
  for (let i = 0; i < 50 && owner.length < 2; i++) await new Promise((res) => setTimeout(res, 20));
  assert.equal(owner.length, 2, JSON.stringify(owner.map((o) => o.key)));
  assert.equal(owner[1].key, `lane:owner-moot:${r.id}`); assert.match(owner[1].title, /no longer needs you: merged through/);
});

// owner 2026-12-04 (via the starter): no reviewer could run is an infrastructure failure: bounded retry, then the owner, said as such.
test('AI review gate: no reviewer could run -> retried 3 times, then an owner item naming an infrastructure failure, nothing merged', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('mp', { 'merge-policy.js': '// a comment\n' });
  const calls = [], owner = [], journal = [];
  // managerAvailable true: a retry does not wait for a manager (the gate never asked one)
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => true, ownerItem: (e) => owner.push(e), journal: (j) => journal.push(j), aiInfraRetryMs: 0, aiApproverSteps: () => aiChain({}, calls), log: () => {} } });
  const before = w.main();
  const r = await go(lane, { branch: 'mp', session: 'agent1' });
  assert.equal(r.state, 'returned', JSON.stringify(r)); assert.equal(r.outcome, 'needs_approval');
  assert.equal(owner.length, 0, 'no owner item on the first infrastructure failure');
  assert.match(approvalNextText(r), /No AI reviewer could run \(try 1 of 3/); assert.match(approvalNextText(r), /STATUS: waiting: approval of mp/);
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(owner.length, 0, 'try 2: still no owner item'); assert.equal(calls.length, 8);
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 12, 'three reads in all');
  assert.equal(owner.length, 1);
  assert.match(owner[0].title, /no AI reviewer could run \(an infrastructure failure, not a code refusal\)/);
  assert.match(owner[0].body, /in 3 tries/); assert.match(owner[0].body, /opus: no answer/);
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 12, 'no fourth read'); assert.equal(owner.length, 1);
  assert.equal(w.main(), before, 'nothing merged');
  assert.deepEqual(journal.filter((x) => x.kind === 'ai_approval' && /try \d of 3/.test(x.question)).map((x) => x.chosen), ['retry', 'retry', 'owner']);
});

test('AI review gate: a reviewer back on the retry passes it and it merges, no owner item', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('mp', { 'merge-policy.js': '// a comment\n' });
  const calls = [], owner = [], answers = {};
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: (e) => owner.push(e), aiInfraRetryMs: 0, aiApproverSteps: () => aiChain(answers, calls), log: () => {} } });
  const r = await go(lane, { branch: 'mp', session: 'agent1' });
  assert.equal(r.state, 'returned');
  answers.opus = { ok: true, text: PASS };
  await lane.realertApprovals(); await lane.aiIdle();
  const next = lane.list().find((x) => x.seq > r.seq && x.branch === 'mp');
  assert.ok(next, 'queued again'); assert.equal(next.approvedBy, 'ai-review:opus');
  const m = await lane.wait(next.id, 30000);
  assert.equal(m.state, 'merged', JSON.stringify(m));
  assert.equal(owner.length, 0, 'never escalated, so no item and no moot note');
});

// owner 2026-12-27: a refusal goes to the branch's session to fix or explain before it reaches the owner.
const REFUSE = { opus: { ok: true, text: 'VERDICT: return\nFLAGS: weakens-guard, unclear\nSUMMARY: deletes the node check with no reason\nASK: restore validate() in merge-policy.js or say where it now lives' } };
const clarifyLane = (w, answers, extra = {}) => {
  const calls = [], owner = [], journal = [];
  const { lane, events } = mk(w, { lane: { mergeEval: undefined, managerItem: () => {}, managerAvailable: () => false, ownerItem: (e) => owner.push(e), journal: (j) => journal.push(j), aiApproverSteps: () => aiChain(answers, calls), log: () => {}, ...extra } });
  return { lane, events, calls, owner, journal };
};

test('AI clarify: a refusal goes to the session with the ask, the explained commit is read with the findings and merges, the owner is never asked', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('cl', { 'merge-policy.js': '// one\n' });
  const answers = { ...REFUSE };
  const { lane, calls, owner, journal } = clarifyLane(w, answers);
  const before = w.main();
  const r = await go(lane, { branch: 'cl', session: 'agent1' });
  assert.equal(r.state, 'returned', JSON.stringify(r)); assert.equal(r.outcome, 'ai_clarify');
  assert.equal(owner.length, 0); assert.equal(w.main(), before); assert.ok(!r.needsOwner && !r.ownerApprovable);
  assert.equal(journal.find((x) => x.kind === 'ai_approval').chosen, 'clarify');
  const text = integrationText(r);
  assert.match(text, /round 1 of 2/); assert.match(text, /restore validate\(\) in merge-policy\.js/); assert.match(text, /run integrate request again/);
  assert.doesNotMatch(text, /needs-owner/);
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 1, 'the same commit is not read again'); assert.equal(owner.length, 0);
  answers.opus = { ok: true, text: PASS };
  w.branch('cl', { 'merge-policy.js': '// two\n' });
  const m = await go(lane, { branch: 'cl', session: 'agent1', note: 'the check now lives in floor.js' });
  assert.equal(m.state, 'merged', JSON.stringify(m)); assert.equal(m.approvedBy, 'ai-review:opus');
  assert.match(calls[1].prompt, /round 1, commit [0-9a-f]{12}, opus: flags: weakens-guard, unclear/);
  assert.match(calls[1].prompt, /<<<AUTHOR[\s\S]*the check now lives in floor\.js[\s\S]*AUTHOR>>>/);
  assert.equal(owner.filter((o) => /needs you/.test(o.title)).length, 0);
});

test('AI clarify: after two rounds the third refusal is the owner\'s', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  const { lane, owner } = clarifyLane(w, REFUSE);
  for (const [n, want] of [[1, 'ai_clarify'], [2, 'ai_clarify'], [3, 'needs_approval']]) {
    w.branch('cl', { 'merge-policy.js': `// try ${n}\n` });
    const r = await go(lane, { branch: 'cl', session: 'agent1' });
    assert.equal(r.outcome, want, `try ${n}: ${JSON.stringify(r)}`);
    assert.equal(owner.length, n === 3 ? 1 : 0);
  }
  assert.match(owner[0].body, /weakens-guard/);
});

test('AI clarify: the same commit again with no explanation, or a request with no session, goes to the owner', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('cl', { 'merge-policy.js': '// one\n' });
  const a = clarifyLane(w, REFUSE);
  assert.equal((await go(a.lane, { branch: 'cl', session: 'agent1' })).outcome, 'ai_clarify');
  assert.equal((await go(a.lane, { branch: 'cl', session: 'agent1' })).outcome, 'needs_approval');
  assert.equal(a.owner.length, 1);
  const b = clarifyLane(w, REFUSE);
  assert.equal((await go(b.lane, { branch: 'cl', external: CLOUD })).outcome, 'needs_approval');
  assert.equal(b.owner.length, 1);
});

test('AI clarify: a session that never answers -> the owner gets it once and can approve it', async () => {
  const w = makeWorld({ name: 'mycodebox' });
  w.branch('cl', { 'merge-policy.js': '// one\n' });
  const { lane, owner } = clarifyLane(w, REFUSE, { aiClarifyWaitMs: 0 });
  const r = await go(lane, { branch: 'cl', session: 'agent1' });
  assert.equal(r.outcome, 'ai_clarify');
  await lane.realertApprovals(); await lane.aiIdle(); await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(owner.length, 1, JSON.stringify(owner)); assert.match(owner[0].title, /did not answer/);
  const m = await lane.wait((await lane.ownerApprove(r.id, { sha: r.branchSha })).id, 30000);
  assert.equal(m.state, 'merged', JSON.stringify(m));
});
