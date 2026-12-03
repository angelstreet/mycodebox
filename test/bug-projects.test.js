// Read-side grouping of GET /api/bugs records. The store is not written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupBugs, projectOfBug, projectFromPath, UNASSIGNED } from '../public/bug-projects.js';

const bug = (over) => ({ title: 'a real bug', state: 'open', blocking: false, repo: '', endpoint: '', session: 's', ...over });

test('explicit repo wins, and known aliases map to the two checkouts', () => {
  assert.equal(projectOfBug(bug({ repo: 'virtualpytest', session: 's' }), { s: 'mycodebox' }), 'virtualpytest');
  assert.equal(projectOfBug(bug({ repo: 'virtualpytest-internal' })), 'virtualpytest');
  assert.equal(projectOfBug(bug({ repo: 'VPT' })), 'virtualpytest');
  assert.equal(projectOfBug(bug({ repo: 'ghosty-sessions' })), 'mycodebox');
  assert.equal(projectOfBug(bug({ repo: 'other-tool' })), 'other-tool');
});

test('an empty repo is derived from the endpoint, then the live session cwd, else Unassigned', () => {
  assert.equal(projectOfBug(bug({ endpoint: 'layout in virtualpytest themeEngine.ts' })), 'virtualpytest');
  assert.equal(projectOfBug(bug({ endpoint: 'GET /api/health' }), { s: '/home/u/ghosty-sessions-bug-drain' }), 'mycodebox');
  assert.equal(projectFromPath('/home/u/virtualpytest/.claude/worktrees/task'), 'virtualpytest');
  assert.equal(projectOfBug(bug({ session: 's' }), { s: '/home/u/virtualpytest/.claude/worktrees/task (deleted)' }), 'virtualpytest');
  assert.equal(projectOfBug(bug({ endpoint: 'GET /api/health', session: 'gone' })), UNASSIGNED);
  assert.equal(projectOfBug(bug({ repo: '', endpoint: '', session: 'notes' }), { notes: '/home/u/notes' }), UNASSIGNED);
});

test('ideas stay out of the open and blocking counts, including a title that only starts with idea', () => {
  const g = groupBugs([
    bug({ id: 'b1', title: 'parser drops a line', repo: 'mycodebox', blocking: true, at: '2026-12-01T00:00:00.000Z' }),
    bug({ id: 'b2', title: 'idea: move the colours', repo: 'mycodebox', blocking: true, at: '2026-12-02T00:00:00.000Z' }),
    bug({ id: 'b3', title: 'idea move the palette', repo: 'virtualpytest', at: '2026-12-03T00:00:00.000Z' }),
    bug({ id: 'b4', title: 'ideal cache is wrong', repo: 'virtualpytest', blocking: 'yes', at: '2026-12-04T00:00:00.000Z' }),
    bug({ id: 'b5', title: 'test report', repo: 'mycodebox', test: true }),
    bug({ id: 'b6', title: 'already fixed', repo: 'mycodebox', state: 'fixed', resolved: true }),
    bug({ id: 'b7', title: 'no home', endpoint: 'GET /api/health' }),
  ]);
  assert.deepEqual(g.totals, { open: 3, blocking: 2, ideas: 2 });
  const mine = g.projects.find((p) => p.project === 'mycodebox');
  const vpt = g.projects.find((p) => p.project === 'virtualpytest');
  const none = g.projects.find((p) => p.project === UNASSIGNED);
  assert.equal(mine.open, 1); assert.equal(mine.blocking, 1); assert.equal(mine.ideas, 1);
  assert.equal(vpt.open, 1); assert.equal(vpt.blocking, 1); assert.equal(vpt.ideas, 1);
  assert.equal(none.open, 1); assert.equal(none.bugs[0].id, 'b7');
  assert.deepEqual(mine.ideaBugs.map((b) => b.id), ['b2']);
  assert.ok(g.projects.findIndex((p) => p.project === UNASSIGNED) > g.projects.findIndex((p) => p.project === 'mycodebox'));
});

test('blocking rows lead their project, and a project with more blocking bugs leads the list', () => {
  const g = groupBugs([
    bug({ id: 'late', repo: 'mycodebox', at: '2026-12-02T00:00:00.000Z' }),
    bug({ id: 'block', repo: 'mycodebox', blocking: true, at: '2026-12-01T00:00:00.000Z' }),
    bug({ id: 'v1', repo: 'virtualpytest', blocking: true, at: '2026-12-01T00:00:00.000Z' }),
    bug({ id: 'v2', repo: 'virtualpytest', blocking: true, at: '2026-12-03T00:00:00.000Z' }),
  ]);
  assert.deepEqual(g.projects.map((p) => p.project), ['virtualpytest', 'mycodebox']);
  assert.deepEqual(g.projects[1].bugs.map((b) => b.id), ['block', 'late']);
});
