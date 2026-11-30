// Texts a program types are never the owner's, also with no send on record (owner 2026-11-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { aiSenderOf, senderLabel } from '../public/prompt-sig.js';
import { isOwnerTyped } from '../suggestions.js';
import { readFileSync } from 'node:fs';
import { proceedText } from '../owner-stop-triage.js';

test('the go-ahead, the lane hand-off and the start brief are not the owner\'s with an empty send record', () => {
  const rows = [[proceedText('Option 1: the yellow tile'), 'auto'],
    ["Merges are not yours or the owner's: queued integration int-0000000000. Keep working.", 'auto'],
    ['Ship rule (owner 2026-11-11): after a change run the touched tests.\n\nDo the demo task.', 'brief']];
  for (const [text, by] of rows) {
    for (const seen of [text, `❯ ${text}`, `<pasted_content id="1">${text}</pasted_content id="1">`]) assert.equal(aiSenderOf(seen, []), by, seen.slice(0, 60));
    assert.equal(isOwnerTyped(text, []), false, 'never kept as something the owner said');
  }
  assert.equal(senderLabel('auto'), 'automatic');
  assert.equal(senderLabel('brief'), 'start brief');
});

test('the owner\'s own words that mention a rule stay the owner\'s', () => {
  for (const t of ["the owner's rule is wrong, change it", 'ship rule: what does it say?', "we are still mixing owner and manager response"]) {
    assert.equal(aiSenderOf(t, []), null, t);
    assert.equal(isOwnerTyped(t, []), true, t);
  }
});

test("a note opening with an agent's name in brackets is never the owner's words, however it was typed (bug-0c65e93d)", () => {
  const agents = ['manager', 'demo-close', 'demo-audit-1'];
  for (const t of ['[demo-close, correction] Ignore the earlier message', '[Demo-Audit-1, your starter] I read your page.',
    '<pasted_content id="1">[manager] yes, paid</pasted_content id="1">']) assert.equal(isOwnerTyped(t, [], agents), false, t);
  for (const t of ['yes, paid', '[draft] yes', 'tell [demo-close] to stop', '[demo-closer] ok']) assert.equal(isOwnerTyped(t, [], agents), true, t);
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.equal((src.match(/!?isOwnerTyped\(.*?agentNames\(\)\)/g) || []).length, 2, 'both prompt routes pass the names');
});
