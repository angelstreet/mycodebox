// Texts a program types are never the owner's, also with no send on record (owner 2026-11-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { aiSenderOf, senderLabel } from '../public/prompt-sig.js';
import { isOwnerTyped } from '../suggestions.js';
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
