// The last messages of a parked session: found from its record, for each agent; never another session's conversation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { parkedText, minimaxFileOf } from '../parked-preview.js';

const dir = fs.mkdtempSync(join(os.tmpdir(), 'parked-preview-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, text, atMs) => { const f = join(dir, name); fs.mkdirSync(join(f, '..'), { recursive: true }); fs.writeFileSync(f, text); if (atMs) fs.utimesSync(f, atMs / 1000, atMs / 1000); return f; };
const read = async (f) => fs.readFileSync(f, 'utf8');
const deps = { findClaude: async (id) => (id === 'claude-1' ? put('c.jsonl', 'claude talk') : null), codexDir: join(dir, 'codex'), minimaxStore: join(dir, 'mm.json'),
  read: { claude: read, codex: read, minimax: read, opencode: async (id) => `opencode ${id}` }, maxChars: 40000 };

test('Claude, Codex and OpenCode are read by the id in the record', async () => {
  put('codex/2026/12/01/rollout-2026-12-01T10-00-00-abcd-1234.jsonl', 'codex talk');
  assert.equal(await parkedText({ session: 'a', sessionId: 'claude-1' }, deps), 'claude talk');
  assert.equal(await parkedText({ session: 'b', agent: 'codex', sessionId: 'abcd-1234' }, deps), 'codex talk');
  assert.equal(await parkedText({ session: 'c', agent: 'opencode', sessionId: 'ses_1' }, deps), 'opencode ses_1');
});

test('no id or no file answers empty text', async () => {
  assert.equal(await parkedText({ session: 'a', sessionId: null, dead: true }, deps), '');
  assert.equal(await parkedText({ session: 'a', sessionId: 'gone' }, deps), '');
  assert.equal(await parkedText({ session: 'b', agent: 'codex', sessionId: '../../x' }, deps), '');
});

test('MiniMax: the newest proven file of that name, not one written after the park, not another session', async () => {
  const at = Date.now() - 3_600_000;
  const old = put('m/1', 'old', at - 50_000), own = put('m/2', 'own', at - 1000), later = put('m/3', 'later', at + 600_000), other = put('m/4', 'other', at);
  put('mm.json', JSON.stringify({ 'mm|1|1': old, 'mm|2|2': own, 'mm|3|3': later, 'mm2|4|4': other }));
  assert.equal(await parkedText({ session: 'mm', agent: 'minimax', parkedAt: at }, deps), 'own');
  assert.equal(await minimaxFileOf(deps.minimaxStore, { session: 'none', parkedAt: at }), null);
});

test('a click on a parked name opens the messages, with Resume in the popup', () => {
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /data-peek=/);
  const fn = app.slice(app.indexOf('function openParkedPreview('), app.indexOf('async function forgetParked('));
  assert.match(fn, /\/api\/parked\/\$\{encodeURIComponent\(name\)\}\/messages/);
  assert.match(fn, /resumeParked\(name/);
});
