// One list of token-discipline rules for sessions and bots (token-rules.js): these checks fail when a copy drifts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TOKEN_RULES, BOT_ONLY_RULES, sessionRules, botRules } from '../token-rules.js';
import { COST_BLOCK } from '../bots-shared.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('a session prompt carries the list as written in token-rules.js: the full text and the gist', () => {
  const sh = read('scripts/cbsession');
  assert.ok(sh.includes(`'${sessionRules()}'`), 'scripts/cbsession: the full list differs from sessionRules()');
  assert.ok(sh.includes(`'${sessionRules({ gist: true })}'`), 'scripts/cbsession: the gist differs from sessionRules({ gist: true })');
  assert.equal(TOKEN_RULES.length, 8);
  assert.match(sessionRules(), /\(8\) Do not blind-retry/);
});

test('the two hand-written sheets hold every rule of the list', () => {
  const agents = read('AGENTS.md'), opencode = read('opencode-instructions.md');
  for (const r of TOKEN_RULES) {
    assert.ok(agents.includes(r.sheet), `AGENTS.md lacks the ${r.id} rule ("${r.sheet}")`);
    assert.ok(opencode.includes(r.opencode), `opencode-instructions.md lacks the ${r.id} rule ("${r.opencode}")`);
  }
});

test('a bot gets the same rules in its SOUL.md, minus the two Hermes does itself, plus its own two', () => {
  const lines = botRules();
  // tools (loaded on demand) and compaction (TURN_LIMITS.compressAtTokens) are Hermes's work, not the bot's
  assert.deepEqual(TOKEN_RULES.filter((r) => !r.bot).map((r) => r.id), ['tools', 'compact']);
  assert.equal(lines.length, TOKEN_RULES.length - 2 + BOT_ONLY_RULES.length);
  assert.match(lines[0], /^Never poll\./);
  for (const l of lines) assert.ok(COST_BLOCK.includes(`- ${l}\n`), `the cost block lacks: ${l.slice(0, 40)}`);
  assert.ok(COST_BLOCK.length < 2600, `${COST_BLOCK.length} characters: the block is read on every call, keep it short`);
});
