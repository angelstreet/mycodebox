// Done-check (O) (owner, 2026-11-13): a done line after a code fix integration needs release-note evidence and a bug id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { evidenceGapOf, evidenceGapMessage, createDoneCheck } from '../done-check.js';

const RN = 'docs/release_note/README.md';
const fixInt = (over = {}) => ({ id: 'int-1', repo: 'virtualpytest', branch: 'fix/token-cap', files: ['backend/a.py'], subjects: ['fix(ai): token cap'], ...over });
const line = (docs, bugs) => `STATUS: done — merged · closing review: docs ${docs} · leftovers none · unverified none · bugs: ${bugs}`;

test('evidenceGapOf: a code fix without release-note diff or bug id is a gap; both present passes', () => {
  const g = evidenceGapOf(line('REFERENCE.md updated', 'none'), [fixInt()]);
  assert.deepEqual(g.releaseNote, ['virtualpytest']);
  assert.deepEqual(g.bug, { ids: ['int-1'] });
  assert.equal(evidenceGapOf(line('release note updated', 'fixed bug-1a2b3c4d'), [fixInt({ files: ['backend/a.py', RN] })]), null);
  // an in-task fix said in words (2026-11-26: the push made a session file a bug found-bug says is never filed)
  assert.equal(evidenceGapOf(line('release note updated', 'fixed — a reply of numbers alone was not recorded'), [fixInt({ files: ['backend/a.py', RN] })]), null);
  assert.deepEqual(evidenceGapOf(line('release note updated', 'fixed'), [fixInt({ files: ['backend/a.py', RN] })]).bug, { ids: ['int-1'] }, 'a bare "fixed" says nothing');
  assert.equal(evidenceGapOf(line('REFERENCE.md', 'none — a feature, nothing was broken'), [fixInt({ files: ['backend/a.py', RN], branch: 'feat/x', subjects: ['feat: x'] })]), null);
});

test('evidenceGapOf: words alone do not count as a release note; "none needed: <reason>" does; docs-only and non-fix pass', () => {
  assert.deepEqual(evidenceGapOf(line('release note updated', 'fixed bug-1a2b3c4d'), [fixInt()]).releaseNote, ['virtualpytest']);
  assert.equal(evidenceGapOf(line('release note none needed: internal harness change, no user-visible effect', 'fixed bug-1a2b3c4d'), [fixInt()]), null);
  assert.equal(evidenceGapOf(line('REFERENCE.md', 'none'), [fixInt({ files: ['docs/REFERENCE.md'] })]), null, 'docs-only');
  const feat = evidenceGapOf(line('REFERENCE.md', 'none'), [fixInt({ branch: 'feat/x', subjects: ['feat: x'], repo: 'mycodebox', files: ['server.js'] })]);
  assert.equal(feat, null, 'mycodebox has no release notes (owner 2026-12-03), and a feature owes no bug record');
  assert.equal(evidenceGapOf(line('x', 'none'), []), null);
  assert.equal(evidenceGapOf('STATUS: waiting: integration int-1', [fixInt()]), null);
  assert.equal(evidenceGapOf(line('release note none needed: nothing user-visible here', 'none: no bug existed, a refactor'), [fixInt({ subjects: ['fix typo'] })]), null);
});

test('evidenceGapMessage names both asks and the resolve command', () => {
  const m = evidenceGapMessage(evidenceGapOf(line('REFERENCE.md', 'none'), [fixInt()]));
  for (const re of [/release note/i, /docs\/release_note\/README\.md/, /never filed: write `bugs: fixed — <what was broken>`/, /--resolve <id> --commit <integration id>/, /bugs: fixed <id>/]) assert.match(m, re);
  assert.doesNotMatch(m, /RELEASE-NOTES/, 'mycodebox is not asked for a release note (owner 2026-12-03)');
  assert.doesNotMatch(m, /found-bug --title/, 'an in-task bug is never filed: the push does not ask for a filing');
});

function harness(text, ints, over = {}) {
  const dir = tmp('ghosty-evidence-'); const sent = []; const sessions = [{ name: 'a', cwd: '/w/a', text }];
  const git = async (cwd, args) => { if (args[0] === 'rev-parse' && args[1] === '-q') { if (args[3] === 'origin/main') return 'abc\n'; throw new Error('no ref'); } if (args[0] === 'rev-parse' && args[2] === '--git-dir') return `/r/.git/worktrees${cwd}\n`; if (args[0] === 'rev-parse' && args[1] === '--path-format=absolute') return '/r/.git\n'; if (args[0] === 'rev-parse') return 'main\n'; return ''; };
  const w = createDoneCheck({ stateDir: dir, git, listDone: async () => sessions, send: async (n, x) => { sent.push([n, x]); }, integrationsOf: async () => ints, now: () => Date.parse('2026-11-13T08:00:00Z'), log: { error() {} }, pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), ...over });
  return { w, sent, sessions };
}

test('done-check: pushed back once after a fix integration without evidence; none with both; not for non-merged work', async () => {
  const h = harness(line('REFERENCE.md updated', 'none'), [fixInt()]);
  await h.w.tick(); await h.w.tick();
  assert.equal(h.sent.length, 1); assert.match(h.sent[0][1], /release note/i); assert.match(h.sent[0][1], /bugs field does not say what/);
  h.sessions[0].text = line('REFERENCE.md updated, rewritten', 'none');   // same gap, new line: not pushed again
  await h.w.tick(); assert.equal(h.sent.length, 1);
  const ok = harness(line('release note updated', 'fixed bug-1a2b3c4d'), [fixInt({ files: ['backend/a.py', RN] })]);
  await ok.w.tick(); assert.equal(ok.sent.length, 0);
  const none = harness(line('REFERENCE.md', 'none'), []);
  await none.w.tick(); assert.equal(none.sent.length, 0);
  const dry = harness(line('REFERENCE.md', 'none'), [fixInt()], { mode: () => 'dry' });
  await dry.w.tick(); assert.equal(dry.sent.length, 0);
});

test('a runtime skill .md owes a release note like code', async () => {
  const { evidenceGapOf } = await import('../done-check.js');
  const g = evidenceGapOf('STATUS: done — x · closing review: docs none needed · bugs: none', [{ id: 'i1', repo: 'virtualpytest', files: ['backend_server/src/agent/skills/definitions/system-ops/SKILL.md'] }]);
  assert.deepEqual(g.releaseNote, ['virtualpytest']);
});

// ---- the bug record looks at this round only (suggestion 15, 2026-11-29) ----
const START = '2026-11-13T07:00:00.000Z';
const earlier = (over = {}) => fixInt({ id: 'int-old', mergedAt: '2026-11-13T06:00:00Z', files: ['backend/a.py', RN], ...over });
const mine = (over = {}) => fixInt({ id: 'int-new', mergedAt: '2026-11-13T07:30:00Z', files: ['backend/b.py', RN], ...over });
const bare = line('release note updated', 'none');

test('bug record by round: an earlier round\'s fix asks nothing; this round\'s does, and names only its own; no start keeps the wider check', () => {
  assert.equal(evidenceGapOf(bare, [earlier()], '', { since: START }), null);
  assert.equal(evidenceGapOf(bare, [earlier(), mine({ branch: 'feat/x', subjects: ['feat: x'] })], '', { since: START }), null, 'this round fixed nothing');
  assert.deepEqual(evidenceGapOf(bare, [earlier(), mine()], '', { since: START }).bug, { ids: ['int-new'] });
  assert.deepEqual(evidenceGapOf(bare, [earlier(), mine({ mergedAt: null })], '', { since: START }).bug, { ids: ['int-new'] }, 'unreadable merge time: kept');
  for (const since of [null, undefined, 'not a date']) assert.deepEqual(evidenceGapOf(bare, [earlier()], '', { since }).bug, { ids: ['int-old'] }, `start ${since}`);
  assert.equal(evidenceGapOf(bare, [earlier()], 'fix the menu', { since: START }), null, 'a fix goal with nothing merged this round');
});

test('bug record by round: the release note is judged as before', () => {
  assert.deepEqual(evidenceGapOf(line('REFERENCE.md', 'none'), [earlier({ files: ['backend/a.py'] })], '', { since: START }), { releaseNote: ['virtualpytest'], bug: null });
});

test('done-check (O) by round: the stored goal\'s start is used', async () => {
  for (const [ints, entry, pushes, why] of [
    [[earlier()], { since: START }, 0, 'earlier round only'],
    [[earlier(), mine()], { since: START }, 1, 'this round fixed something and says nothing'],
    [[earlier()], { source: 'handover', at: START }, 1, 'no round start'],
    [[earlier()], null, 1, 'no stored goal'],
  ]) {
    const h = harness(bare, ints, { goalEntryOf: () => entry });
    await h.w.tick();
    assert.equal(h.sent.length, pushes, why);
  }
});

test('mycodebox owes no release note (owner 2026-12-03: only VirtualPyTest has them); its bug record is still asked', async () => {
  const { evidenceGapOf } = await import('../done-check.js');
  const fix = { id: 'int-mc', repo: 'mycodebox', branch: 'fix/dock', files: ['stall.js'], subjects: ['fix: dock token line'] };
  assert.equal(evidenceGapOf('STATUS: done — dock aligned · closing review: docs none needed · leftovers none · unverified none · bugs: fixed — the token line sat left of the message box', [fix]), null, 'no note, no push');
  assert.deepEqual(evidenceGapOf(line('docs none needed', 'none'), [fix]).bug, { ids: ['int-mc'] }, 'a fix that says nothing about its bug is still asked');
  assert.equal(evidenceGapOf(line('docs none needed', 'fixed — the token line sat left of the message box'), [fix]), null, 'nothing is asked: no note, the bug is said in words');
});

test('a low-risk mycodebox fix (public/, docs, tests only: auto-ship.js) owes no bug record (owner 2026-12-05)', async () => {
  const { evidenceGapOf } = await import('../done-check.js');
  const css = { id: 'int-css', repo: 'mycodebox', branch: 'fix/pill', files: ['public/style.css', 'test/pill.test.js'], subjects: ['fix(css): move the pill'] };
  assert.equal(evidenceGapOf('STATUS: done — pill moved · closing review: docs none needed · leftovers none · unverified none · bugs: none', [css]), null);
});

test('evidenceGapMessage asks for the Summary and Verification blocks in the same rewrite, so no later check sends the session back', async () => {
  const { evidenceGapMessage } = await import('../done-check.js');
  const m = evidenceGapMessage({ releaseNote: ['int-1'], bug: null });
  assert.match(m, /One rewrite answers every later check: put the `Summary:` block .* the `Verification:` block/);
});

test('integrations an earlier done line already recorded are not asked about again (handover turn, 2026-12-14)', () => {
  const ints = [{ id: 'int-a', repo: 'mycodebox', branch: 'fix/task327-web-skeleton', files: ['backend/map.js'], subjects: ['fix(map): web tab'] }];
  const text = 'Summary\n- handover written\nSTATUS: done — exploration handover written · closing review: leftovers none · unverified none';
  assert.ok(evidenceGapOf(text, ints, '')?.bug, 'an unrecorded fix is still asked about');
  assert.equal(evidenceGapOf(text, ints, '', { recorded: ['int-a'] }), null);
  const more = [...ints, { id: 'int-b', repo: 'mycodebox', branch: 'fix/other', files: ['backend/x.js'], subjects: ['fix: x'] }];
  assert.deepEqual(evidenceGapOf(text, more, '', { recorded: ['int-a'] }).bug.ids, ['int-b']);
});
