// Every script that sends into a session names itself. A send without `by` is read as the owner's, which is how manager-watch.sh and
// manager-fresh.sh typed onto a person's unsent text (2026-11-30). Scripts kept outside this repo are not covered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SEND = /\/api\/send(\/|-many\b)/;
const NAMED = /["']?\bby["']?\s*:/;
const COMMENT = /^\s*(#|\/\/|\*|\/\*)/;
// the URL and `by` belong on one line, so a body built elsewhere cannot slip through
const unnamed = (text) => text.split('\n').flatMap((line, i) => (SEND.test(line) && !COMMENT.test(line) && !NAMED.test(line) ? [i + 1] : []));
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
  ? (['node_modules', '__pycache__'].includes(e.name) ? [] : walk(join(dir, e.name)))
  : [join(dir, e.name)]));

test('the check sees an unnamed send and accepts a named one', () => {
  assert.deepEqual(unnamed(`curl -s -X POST "$BASE/api/send/$S" -d '{"keys":"/exit","enter":true}'`), [1]);
  assert.deepEqual(unnamed(`URL="$BASE/api/send-many"`), [1]);
  assert.deepEqual(unnamed(`curl -s -X POST "$BASE/api/send/$S" -d '{"keys":"x","by":"watch"}'`), []);
  assert.deepEqual(unnamed(`api(f'/api/send/{S}', {'keys': m, 'by': 'wake'})`), []);
  assert.deepEqual(unnamed(`# POST /api/send/<s>\n  // the /api/send/ route\ncurl -X DELETE "$BASE/api/send-queue/$id"`), []);
});

test('no script in this repo sends to a session without naming itself', () => {
  const bad = walk(join(ROOT, 'scripts')).flatMap((f) => unnamed(readFileSync(f, 'utf8')).map((n) => `${relative(ROOT, f)}:${n}`));
  assert.deepEqual(bad, [], 'add "by":"<script name>" on the same line as the /api/send URL');
});
