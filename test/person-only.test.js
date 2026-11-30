// Only a person answers a permission prompt or a person-only confirm (person-only.js, suggestion 1 of T-261130-560255).
import test from 'node:test';
import assert from 'node:assert/strict';
import { permissionPrompt, answersConfirm, personOnlyRefusal } from '../person-only.js';

const MENU = ['● I will run the deploy now.', '', ' Bash command', '   ./deploy.sh --prod', '', ' Do you want to proceed?', ' ❯ 1. Yes',
  "   2. Yes, and don't ask again for ./deploy.sh commands", '   3. No, and tell Claude what to do differently (esc)'].join('\n');

test('a live CLI permission menu at the bottom of the pane is a permission prompt, also with colour escapes', () => {
  assert.equal(permissionPrompt(MENU), 'a permission prompt');
  assert.equal(permissionPrompt(MENU.replace('❯ 1. Yes', '\x1b[36m❯\x1b[39m \x1b[1m1. Yes\x1b[22m')), 'a permission prompt');
  assert.equal(permissionPrompt("Run this command?\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No\nEsc to cancel"), 'a permission prompt');
});

test("the agent's own question, a plain menu, or a prompt scrolled away is not one", () => {
  assert.equal(permissionPrompt('● Tests pass.\n\n  Do you want to proceed with the deploy?\n\n  STATUS: needs-owner: deploy now?\n──\n❯ \n──'), null);
  assert.equal(permissionPrompt('Which layout?\n❯ 1. The grid (recommended)\n  2. The list'), null);
  assert.equal(permissionPrompt(`${MENU}\n${Array.from({ length: 20 }, (_, i) => `● line ${i}`).join('\n')}\n❯ `), null);
  assert.equal(permissionPrompt(''), null);
});

test('a person-only confirm stop: an answer is refused, a note is not; any other stop is not concerned', () => {
  const q = 'The publish of web-btel to prod is ready. Type PUBLISH-42 to confirm.';
  for (const keys of ['yes', 'ok go', 'PUBLISH-42', 'confirmed, publish it', 'set user_ok=true', '1']) assert.equal(answersConfirm(q, { keys }), true, keys);
  assert.equal(answersConfirm(q, { key: 'Enter' }), true);
  for (const keys of ['I raised it to the owner; wait for them.', 'hold on until the owner answers']) assert.equal(answersConfirm(q, { keys }), false, keys);
  assert.equal(answersConfirm('needs-owner: the publish tool needs user_ok from a person', { keys: 'yes' }), true);
  assert.equal(answersConfirm('needs-owner: which of the two layouts should I keep?', { keys: 'yes' }), false);
  assert.equal(answersConfirm('', { key: '1' }), false);
  assert.match(personOnlyRefusal('kid', 'a permission prompt'), /^kid is at a permission prompt: only the owner answers it.*manager-ask\.js --source kid/);
});
