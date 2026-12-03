// boards-config.js (Phase 0, criterion A6): the committed examples validate; invalid configs fail with a precise message;
// a secret in boards.json / bots.json is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { loadBoards, loadBots, validateBoards, validateBots } from '../boards-config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ex = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'config', n), 'utf8'));

test('A6: the example configs validate', () => {
  assert.deepEqual(validateBoards(ex('boards.example.json')), []);
  assert.deepEqual(validateBots(ex('bots.example.json')), []);
});

test('A6: invalid boards fail with the exact field', () => {
  const c = ex('boards.example.json');
  c.boards[1].id = c.boards[0].id; c.boards[0].repo = 'no-slash'; c.boards[0].number = 0; c.boards[0].owner.type = 'team';
  delete c.boards[0].statusAliases['In review']; c.boards[0].statusAliases.Doing = ['x'];
  c.boards[1].statusAliases['Done'] = ['Todo'];
  const e = validateBoards(c);
  for (const re of [/boards\.1\.id: duplicate id/, /boards\.0\.repo: must be owner\/name/, /boards\.0\.number: must be a positive integer/,
    /boards\.0\.owner\.type: must be "user" or "org"/, /"In review": must be a list/, /"Doing": unknown column/, /option "todo" is mapped to both "To do" and "Done"/]) {
    assert.ok(e.some((x) => re.test(x)), `missing ${re} in ${JSON.stringify(e)}`);
  }
  assert.deepEqual(validateBoards({ version: 2, boards: [] }), ['version: must be 1 (got 2)']);
});

test('A6: bots — type rules, OpenClaw must not use the owner main agent, no secrets in the file', () => {
  const c = ex('bots.example.json');
  c.bots[2].remoteAgent = 'main'; c.bots[3].secretRef = 'nocolon'; c.bots[3].replyChannel = 'email'; c.bots[1].type = 'grok';
  const e = validateBots(c);
  for (const re of [/bots\.2\.remoteAgent: "main" is the owner's own chat session/, /bots\.3\.secretRef: required/, /bots\.3\.replyChannel: must be one of/, /bots\.1\.type: must be one of/]) {
    assert.ok(e.some((x) => re.test(x)), `missing ${re} in ${JSON.stringify(e)}`);
  }
  const leak = ex('bots.example.json'); leak.bots[3].key = 'anything'; leak.bots[0].note = 'Bearer abcdefgh12345678';
  const le = validateBots(leak);
  assert.ok(le.some((x) => /bots\.3\.key: secrets never live in this file/.test(x)));
  assert.ok(le.some((x) => /bots\.0\.note: looks like a secret/.test(x)));
});

test('loaders: missing file = empty valid config; bad JSON and bad content name the file', () => {
  const st = tmp('cfg-');
  assert.deepEqual(loadBoards(st), { ok: true, config: { version: 1, refreshSeconds: 60, boards: [] }, missing: true });
  fs.writeFileSync(path.join(st, 'boards.json'), '{nope');
  assert.match(loadBoards(st).errors[0], /^boards\.json: not valid JSON/);
  fs.writeFileSync(path.join(st, 'bots.json'), JSON.stringify({ version: 1, bots: [{ id: 'X', label: '', type: 'local' }] }));
  const r = loadBots(st);
  assert.equal(r.ok, false); assert.ok(r.errors.every((x) => x.startsWith('bots.json: bots.0.')));
});
