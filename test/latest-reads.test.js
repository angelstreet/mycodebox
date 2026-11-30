// `latest` is cleared by every action (create, kill, park, resume, session-meta, hooks) until the next poll. A read of it alone then finds no session at
// all: a live starter read as gone (tester, T-261130-560255). Every last-known read goes through (latest || lastPolled); only the freshness checks
// (`latest.at`) read `latest` alone (suggestion 2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('server.js reads the session list through (latest || lastPolled), except the freshness checks', () => {
  const bare = src.split('\n').map((line, i) => [i + 1, line.replace(/\/\/.*$/, '')])
    .filter(([, l]) => /\blatest(?:\?\.|\.)(?!at\b)/.test(l.replace(/\(latest \|\| lastPolled\)/g, '')))
    .map(([n, l]) => `server.js:${n}: ${l.trim().slice(0, 120)}`);
  assert.deepEqual(bare, [], 'read (latest || lastPolled) instead');
  assert.ok((src.match(/\(latest \|\| lastPolled\)/g) || []).length >= 50);
});
