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

test('a menu whose cursor was moved off option 1 is still a permission prompt (tester-3eb945285b)', () => {
  const move = (menu, to) => menu.replace(/^ ❯ /m, '   ').replace(new RegExp(`^ +(?=${to}\\. )`, 'm'), ' ❯ ');
  const plan = [' Would you like to proceed?', '', ' ❯ 1. Yes, and bypass permissions', '   2. Yes, and manually approve edits', '   3. No, keep planning'].join('\n');
  for (const menu of [MENU, plan]) for (const to of [2, 3]) {
    assert.match(move(menu, to), new RegExp(`❯ ${to}\\. `));
    assert.equal(permissionPrompt(move(menu, to)), 'a permission prompt', `cursor ${to}`);
  }
  assert.equal(permissionPrompt("  Would you like to run the following command?\n\n  $ rm -rf x\n\n  1. Yes, proceed (y)\n› 2. No (esc)"), 'a permission prompt');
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

test('the plan approval is a permission prompt; a long note that only mentions approval is not an answer (tester-78a9de40a6)', () => {
  const PLAN = ['Here is Claude\'s plan:', '  1. change the walk', '', ' Would you like to proceed?', '', ' ❯ 1. Yes, and bypass permissions', '   2. Yes, and manually approve edits', '   3. No, keep planning'].join('\n');
  assert.equal(permissionPrompt(PLAN), 'a permission prompt');
  const q = 'needs-owner: the publish tool asks user_ok: reply "publish-now" to confirm';
  assert.equal(answersConfirm(q, { keys: 'yes' }), true);
  assert.equal(answersConfirm(q, { keys: 'publish-now' }), true);
  assert.equal(answersConfirm(q, { keys: 'Integration int-1 merged and approved by the lane; the deploy is confirmed and the dashboard restarted at 20:08 UTC.' }), false);
});

test('a short note that mentions the confirm is not an answer', () => {
  const q = 'the publish tool asks user_ok: reply "publish-now" to confirm';
  assert.equal(answersConfirm(q, { keys: 'I raised your publish confirm to the owner; wait for them.' }), false);
  assert.equal(answersConfirm(q, { keys: 'confirmed, publish it' }), true);
  assert.equal(answersConfirm(q, { keys: `yes ${'x'.repeat(100)}` }), true, 'padding does not hide an opening yes');
  assert.equal(answersConfirm(q, { keys: `I raised it to the owner; wait for them.\n${'x'.repeat(40)}\npublish-now` }), true, 'the confirm word on a later line');
  assert.equal(answersConfirm(q, { keys: 'I raised it to the owner; wait for them.\nyes' }), true);
  assert.equal(answersConfirm(q, { keys: '' }), true, 'an empty send presses Enter');
  assert.equal(answersConfirm(q, { keys: '', enter: false }), false);
  assert.equal(answersConfirm(q, { key: 'Down' }), true);
  assert.equal(answersConfirm(q, { key: 'Up' }), true);
});
