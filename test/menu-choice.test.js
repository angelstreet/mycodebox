// A tap on a choice in the reader's question panel, and menus without numbers (owner 2026-12-29).
import test from 'node:test';
import assert from 'node:assert/strict';
import { promptBoxOf, promptBoxHtml, cutPromptBox, menuOf } from '../public/reader-prompt.js';
import { chooseOption } from '../menu-choice.js';
import { classifyStall } from '../stall.js';
import { deriveButtons } from '../public/buttons.js';

const rule = '─'.repeat(60);
const trust = (cur = 0) => [
  rule, ' Trust this repository?', '', ' /home/user/app', ' Opened from /home/user/app-review', '',
  ' Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions', '',
  ...['No, exit', 'Yes, I trust this repository'].map((t, i) => ` ${i === cur ? '❯' : ' '} ${t}`), '',
  ' enter to confirm · esc to cancel', '', '',
].join('\n');

test('the trust dialog (no numbers) is a panel with two choices, the cursor on either', () => {
  for (const cur of [0, 1]) {
    const box = promptBoxOf(trust(cur));
    assert.deepEqual(menuOf(box).options, [{ label: 'No, exit', cur: cur === 0 }, { label: 'Yes, I trust this repository', cur: cur === 1 }]);
    const html = promptBoxHtml(box);
    assert.equal((html.match(/data-choose=/g) || []).length, 2);
    assert.ok(!html.includes('rdq-n') && html.includes('Trust this repository?') && html.includes('<div class="rdq-hint">enter to confirm'));
  }
});

test('the flat "You:" copy in a pane reply is replaced, its title too', () => {
  const box = promptBoxOf(trust());
  const text = 'Trust this repository?\n\n /home/user/app\n Opened from /home/user/app-review\n\n Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions\n\n\n**You:** No, exit\n   Yes, I trust this repository\n\n enter to confirm · esc to cancel';
  assert.equal(cutPromptBox(text, box)?.text, '');
});

test('an input box, a typed prompt or a quoted key help is no menu', () => {
  assert.equal(promptBoxOf(`${rule}\n❯ fix the bug\n  and the test\n${rule}\n  ⏵⏵ bypass permissions on`), '');
  assert.equal(promptBoxOf('It says:\n\nenter to confirm · esc to cancel'), '');
  assert.equal(promptBoxOf('❯ only one\n\n enter to confirm'), '');
  assert.equal(promptBoxOf(`${trust(1).trimEnd()}\nStarting…`), '', 'answered: still in the scrollback');
});

// a terminal menu: arrows move, Enter confirms
const terminal = (draw, cur = 0, n = 2) => {
  const t = { keys: [], cur };
  t.deps = { screen: async () => (t.keys.includes('Enter') && !t.deaf ? 'done' : draw(t.cur)), sleep: async () => {}, key: async (k) => { t.keys.push(k); if (k === 'Down') t.cur = Math.min(n - 1, t.cur + 1); if (k === 'Up') t.cur = Math.max(0, t.cur - 1); } };
  return t;
};
const pickOf = (pane, index) => { const m = menuOf(promptBoxOf(pane)); return { index, label: m.options[index].label, ask: m.ask }; };

test('a tap walks the cursor to the choice, then Enter', async () => {
  const down = terminal(trust);
  await chooseOption('a', pickOf(trust(), 1), down.deps);
  assert.deepEqual(down.keys, ['Down', 'Enter']);
  const up = terminal(trust, 1);
  await chooseOption('a', pickOf(trust(), 0), up.deps);
  assert.deepEqual(up.keys, ['Up', 'Enter']);
});

const perm = (cmd, opts = ['Yes', 'No']) => (cur) => [rule, ' Bash command', `   ${cmd}`, '', ' Do you want to proceed?', ...opts.map((t, i) => ` ${i === cur ? '❯' : ' '} ${i + 1}. ${t}`), '', ' Esc to cancel'].join('\n');

test('a stale tap never confirms: another prompt with the same choices, or no menu', async () => {
  const t = terminal(perm('rm -rf build'));
  await assert.rejects(chooseOption('a', pickOf(perm('ls')(0), 0), t.deps), { status: 409 });
  await assert.rejects(chooseOption('a', pickOf(perm('ls')(0), 0), { ...t.deps, screen: async () => 'done' }), { status: 409 });
  assert.deepEqual(t.keys, []);
});

test('a cursor that does not move, or a prompt that changes on the way: no Enter', async () => {
  const keys = [], key = async (k) => { keys.push(k); }, sleep = async () => {};
  await assert.rejects(chooseOption('a', pickOf(perm('ls')(0), 1), { key, sleep, screen: async () => perm('ls')(0) }), { status: 409 });
  await assert.rejects(chooseOption('a', pickOf(perm('ls')(0), 1), { key, sleep, screen: async () => perm(keys.length > 1 ? 'rm x' : 'ls')(0) }), { status: 409 });
  assert.ok(!keys.includes('Enter'));
});

test('two taps at once: the second is refused; the own-words choice is not confirmed empty', async () => {
  const t = terminal(trust);
  const one = chooseOption('a', pickOf(trust(), 1), t.deps);
  await assert.rejects(chooseOption('a', pickOf(trust(), 1), t.deps), { status: 409 });
  await one;
  const draw = perm('ls', ['Yes', 'Type something.']);
  const w = terminal(draw);
  assert.equal((await chooseOption('a', pickOf(draw(0), 1), w.deps)).typing, true);
  assert.deepEqual(w.keys, ['Down']);
});

test('the popup offers the menu\'s own choices, never a typed "Yes, continue"', () => {
  const stall = classifyStall({ plain: trust().split('\n'), state: 'waiting' });
  const { buttons } = deriveButtons({ state: 'waiting', stall });
  assert.deepEqual(buttons.map((b) => b.label), ['No, exit', 'Yes, I trust this repository']);
  assert.deepEqual(buttons[1].choose, pickOf(trust(), 1));
  assert.ok(buttons.every((b) => b.text === undefined));
  const numbered = classifyStall({ plain: perm('ls')(0).split('\n'), state: 'waiting' });
  assert.ok(!numbered.menu && numbered.options.length === 2);
});

test('an Enter the terminal did not take is reported, never pressed again', async () => {
  const t = terminal(trust); t.deaf = true;
  assert.equal((await chooseOption('a', pickOf(trust(), 0), t.deps)).stillOpen, true);
  assert.deepEqual(t.keys, ['Enter']);
  assert.equal((await chooseOption('b', pickOf(trust(), 0), terminal(trust).deps)).stillOpen, undefined);
});
