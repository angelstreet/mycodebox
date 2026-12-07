import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';

import { join } from 'node:path';
import { normalizeLayout, createLayoutStore } from '../layout.js';
import { tmp } from './helpers-tmp.js';

test('normalizeLayout drops junk, dedupes and derives group names', () => {
  const n = normalizeLayout({ order: ['a', 'b', 'a', 5, '', ' c '], pins: 'x', groups: { a: 'G', b: '', '': 'Z', c: 7 }, collapsed: ['pin'] });
  assert.deepEqual(n.order, ['a', 'b', 'c']);
  assert.deepEqual(n.pins, []);
  assert.deepEqual(n.groups, { a: 'G' });
  assert.deepEqual(n.groupNames, ['G']);
  assert.deepEqual(n.collapsed, ['pin']);
  assert.deepEqual(normalizeLayout(null), { order: [], pins: [], botPins: [], groups: {}, groupNames: [], groupOrder: [], collapsed: [], hidden: [], groupBy: '', favDirs: [], renames: {} });
  assert.equal(normalizeLayout({ groupBy: 'project' }).groupBy, 'project');
  assert.equal(normalizeLayout({ groupBy: 'x' }).groupBy, '');
});

test('store persists to disk, merges partial PUTs, survives a restart', async () => {
  const dir = tmp('layout-');
  const file = join(dir, 'nested', 'layout.json');
  const s = createLayoutStore({ file });
  assert.deepEqual((await s.get()).order, []);
  await s.set({ order: ['b', 'a'], pins: ['a'] });
  await s.set({ groups: { b: 'Work' } });           // other keys keep their value
  const s2 = createLayoutStore({ file });
  const l = await s2.get();
  assert.deepEqual(l.order, ['b', 'a']);
  assert.deepEqual(l.pins, ['a']);
  assert.deepEqual(l.groups, { b: 'Work' });
  assert.deepEqual(l.groupNames, ['Work']);
});

test('store keeps the previous version as layout.json.bak', async () => {
  const dir = tmp('layout-');
  const file = join(dir, 'layout.json');
  const s = createLayoutStore({ file });
  await s.set({ order: ['a', 'b'] });
  await s.set({ order: [] });                       // a wipe
  const bak = JSON.parse(await fs.readFile(`${file}.bak`, 'utf8'));
  assert.deepEqual(bak.order, ['a', 'b']);
});

test('hidden sessions are kept as a list of names', () => {
  assert.deepEqual(normalizeLayout({ hidden: ['a', 'a', ' b ', 3] }).hidden, ['a', 'b']);
});

test('favorite projects keep their whole path and survive a PUT that does not carry them', async () => {
  const long = `/home/u/${'a'.repeat(120)}`;
  assert.deepEqual(normalizeLayout({ favDirs: [long, long, 'relative', 3, `/${'x'.repeat(600)}`] }).favDirs, [long]);
  const s = createLayoutStore({ file: join(tmp('layout-'), 'layout.json') });
  await s.set({ favDirs: [long] });
  await s.set({ order: ['a'] });
  assert.deepEqual((await s.get()).favDirs, [long]);
});

test('typed names are shared: a PUT changes only its own entries and an empty name removes one', async () => {
  const file = join(tmp('layout-'), 'layout.json');
  const s = createLayoutStore({ file });
  await s.set({ renames: { firetvvega: 'pi4' } });               // the Mac
  await s.set({ renames: { botbug: 'bots' } });                  // another browser keeps the first one
  await s.set({ order: ['botbug'] });                            // a layout save carries no names
  assert.deepEqual((await createLayoutStore({ file }).get()).renames, { firetvvega: 'pi4', botbug: 'bots' });
  await s.set({ renames: { botbug: '' } });
  assert.deepEqual((await s.get()).renames, { firetvvega: 'pi4' });
});
