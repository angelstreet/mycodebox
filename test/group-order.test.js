// The group sections of the left list can be sorted: on hover, the header of a group shows the up / down arrows (owner
// 2026-12-03). Pinned stays on top, the rest stays at the bottom, and the phone layout has no arrows (no hover there).
// The order is saved with the layout (groupOrder), so it is the same on the next visit and on the other devices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

import { normalizeLayout, createLayoutStore } from '../layout.js';
import { tmp } from './helpers-tmp.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const fn = (name) => { const i = app.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return app.slice(i, app.indexOf('\n}\n', i) + 2); };

test('layout: the group order is kept, deduped and free of junk', () => {
  assert.deepEqual(normalizeLayout({ groupOrder: ['b', 'a', 'b', 5, '', ' c '] }).groupOrder, ['b', 'a', 'c']);
  assert.deepEqual(normalizeLayout(null).groupOrder, []);
  assert.deepEqual(normalizeLayout({ groupOrder: 'x' }).groupOrder, []);
});

test('layout: a PUT that does not carry the group order keeps it', async () => {
  const s = createLayoutStore({ file: join(tmp('layout-'), 'layout.json') });
  await s.set({ groupOrder: ['b', 'a'] });
  await s.set({ pins: ['x'] });
  const l = await s.get();
  assert.deepEqual(l.groupOrder, ['b', 'a']);
  assert.deepEqual(l.pins, ['x']);
});

test('the list shows the groups in the saved order, then the new ones by name', () => {
  const body = fn('groupSections');
  const run = (layout, names) => runInNewContext(`${body}\nJSON.stringify(groupSections())`, {
    state: { layout, sessions: names.map((n) => ({ name: n })) },
    autoGroupOf: (n) => ({ a: 'alpha', b: 'beta', c: 'gamma' }[n] || ''),
  });
  assert.deepEqual(JSON.parse(run({ groupBy: 'project' }, ['a', 'b', 'c'])), ['alpha', 'beta', 'gamma'], 'no saved order: by name');
  assert.deepEqual(JSON.parse(run({ groupBy: 'project', groupOrder: ['gamma', 'alpha'] }, ['a', 'b', 'c'])), ['gamma', 'alpha', 'beta'], 'the saved order first, the new group last');
  assert.deepEqual(JSON.parse(run({ groupBy: 'project', groupOrder: ['gone', 'beta'] }, ['a', 'b'])), ['beta', 'alpha'], 'a group that is gone is dropped');
  assert.deepEqual(JSON.parse(run({ groupNames: ['zzz'] }, [])), ['zzz'], 'a manual group');
});

test('the arrows move a group one step and save the new order', () => {
  const body = fn('moveGroup');
  const run = (layout, name, dir) => {
    const saved = [];
    const ctx = { state: { layout }, groupSections: () => ctx.state.layout.groupOrder, saveLayout: () => saved.push(layout.groupOrder), layoutSide: () => saved.push('drawn') };
    runInNewContext(`${body}\nmoveGroup(${JSON.stringify(name)}, ${dir});`, ctx);
    return { order: ctx.state.layout.groupOrder, saved };
  };
  const up = run({ groupOrder: ['alpha', 'beta', 'gamma'] }, 'gamma', -1);
  assert.deepEqual(up.order, ['alpha', 'gamma', 'beta'], 'gamma goes above beta');
  assert.deepEqual(up.saved, [['alpha', 'gamma', 'beta'], 'drawn'], 'the order is saved and the list redrawn');
  assert.deepEqual(run({ groupOrder: ['alpha', 'beta', 'gamma'] }, 'beta', 1).order, ['alpha', 'gamma', 'beta']);
  assert.deepEqual(run({ groupOrder: ['alpha', 'beta'] }, 'alpha', -1).order, ['alpha', 'beta'], 'the first group stays on top');
  assert.deepEqual(run({ groupOrder: ['alpha', 'beta'] }, 'beta', 1).order, ['alpha', 'beta'], 'the last group stays last');
  assert.deepEqual(run({ groupOrder: ['alpha'] }, 'nope', 1).order, ['alpha'], 'an unknown group changes nothing');
});

test('the arrows of a header: the first group cannot go up, the last cannot go down', () => {
  const body = fn('groupMoveState');
  const run = (key, names) => runInNewContext(`${body}\nJSON.stringify(groupMoveState(${JSON.stringify(key)}, ${JSON.stringify(names)}))`, {});
  assert.deepEqual(JSON.parse(run('g:alpha', ['alpha', 'beta'])), { up: false, down: true });
  assert.deepEqual(JSON.parse(run('g:beta', ['alpha', 'beta'])), { up: true, down: false });
  assert.deepEqual(JSON.parse(run('g:alpha', ['alpha'])), { up: false, down: false }, 'one group: nowhere to go');
  assert.equal(JSON.parse(run('pin', ['alpha'])), null, 'pinned has no arrows');
  assert.equal(JSON.parse(run('other', ['alpha'])), null, 'the rest has no arrows');
});

test('the header of a group carries the two arrows, and only a group has them', () => {
  const body = fn('layoutSide');
  assert.match(body, /const move = p\.hdr\.key\.startsWith\('g:'\) \? `<span class="gmove">/);
  assert.match(body, /class="gup" aria-label="Move group up"/);
  assert.match(body, /class="gdn" aria-label="Move group down"/);
  const click = app.slice(app.indexOf('list.addEventListener(\'click\''), app.indexOf('function moveGroup('));
  assert.match(click, /closest\('\.gup, \.gdn'\)/, 'the click on an arrow is caught before the fold');
  assert.match(click, /moveGroup\(key\.slice\(2\), e\.target\.closest\('\.gup'\) \? -1 : 1\);/);
});

test('the arrows are shown on hover and are not on the phone layout', () => {
  assert.match(css, /\.session-list li\.grp \.gmove\{[^}]*opacity:0/);
  assert.match(css, /\.session-list li\.grp:hover \.gmove\{[^}]*opacity:1/);
  assert.match(css, /\.session-list li\.grp:focus-within \.gmove\{[^}]*opacity:1/);
  assert.match(css, /@media \(max-width: 720px\), \(hover: none\) and \(pointer: coarse\)\{ \.session-list li\.grp \.gmove\{ display:none; \} \}/);
});

test('a removed group leaves the saved order too', () => {
  const click = app.slice(app.indexOf('list.addEventListener(\'click\''), app.indexOf('function moveGroup('));
  assert.match(click, /L\.groupOrder = \(L\.groupOrder \|\| \[\]\)\.filter\(\(x\) => x !== g\);/);
});

// The + on a project group's header (owner 2026-12-05): New session opens with that project already chosen, so creating
// one there is one click less. Only a group whose title is a project carries it; Pinned, Other and groups that are not a
// project keep it hidden. The project is found by the group's own checkout, then by the folder that carries its name.
test('projectDirFor: the group checkout first, then the folder named like the project, never a worktree', () => {
  const body = fn('projectDirFor');
  const dirs = [
    { path: '/home/u/virtualpytest', name: 'virtualpytest', git: true, worktree: false },
    { path: '/home/u/ghosty-sessions', name: 'mycodebox', git: true, worktree: false },
    { path: '/home/u/ghosty-sessions-wt', name: 'ghosty-sessions-wt', git: true, worktree: true },
  ];
  const run = (target) => runInNewContext(`${body}\nJSON.stringify(projectDirFor(dirs, target))`, {
    dirs, target,
    projectDirs: (d) => (d || []).filter((x) => x.git !== false && !x.worktree),
    baseName: (p) => String(p || '').replace(/\/+$/, '').split('/').pop() || '',
  });
  assert.equal(JSON.parse(run({ project: 'mycodebox' }))?.path, '/home/u/ghosty-sessions', 'the folder named like the project');
  assert.equal(JSON.parse(run({ project: 'virtualpytest', cwd: '/home/u/virtualpytest' }))?.path, '/home/u/virtualpytest', 'the group checkout');
  assert.equal(JSON.parse(run({ cwd: '/home/u/virtualpytest' }))?.path, '/home/u/virtualpytest', 'a cwd alone is enough');
  assert.equal(JSON.parse(run({ project: 'ghosty-sessions-wt' })), null, 'a worktree is not a project to start in');
  assert.equal(JSON.parse(run({ project: 'nothing-here' })), null, 'an unknown project invents no path');
});

test('the + sits on the right of the header, after the title and count, and only on a project group', () => {
  const body = fn('layoutSide');
  assert.match(body, /const isProj = p\.hdr\.key\.startsWith\('g:'\) && \(names\.some\(\(n\) => secOfName\(n\) === p\.hdr\.key && projectOf\(n\) === p\.hdr\.title\) \|\| listBots\(\)\.some\(\(b\) => b\.project === p\.hdr\.title\)\)/);   // a bot's project group too (TASK-280)
  assert.match(body, /const add = p\.hdr\.key\.startsWith\('g:'\) \? `<button class="gnew"/);
  assert.match(body, /<span class="grow"><\/span>\$\{add\}\$\{move\}/, 'the + comes after the grow spacer, on the right side');
  assert.ok(!body.includes('`${add}<i class="uch">'), 'the + is not on the left, before the fold arrow');
  assert.match(body, /add\.hidden = !isProj/);
  const click = app.slice(app.indexOf('list.addEventListener(\'click\''), app.indexOf('function moveGroup('));
  assert.match(click, /closest\('\.gnew'\)/, 'the + is caught before the fold');
  assert.match(click, /openNewSessionForGroup\(key, h\.querySelector\('\.gt'\)\.textContent\)/);
  assert.match(app, /function openNewSession\(want\) \{\n  const target = want &&/);
  assert.match(app, /const preselect = \(\) => \{\n      if \(cwdIn\.value && projects\(\)\.some/);
});

test('the + is always visible, not only on hover, and the phone keeps it', () => {
  assert.match(css, /\.session-list li\.grp \.gnew\{[^}]*opacity:\.65/);
  assert.match(css, /\.session-list li\.grp \.gnew:hover\{ opacity:1/);
  assert.match(css, /\.session-list li\.grp \.gnew\[hidden\]\{ display:none; \}/, 'hidden wins over the rule\'s display');
});
