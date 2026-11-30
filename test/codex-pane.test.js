import test from 'node:test';
import assert from 'node:assert/strict';
import { codexBoxStart, codexMenuStart } from '../codex-pane.js';

const REPLY = ['› check the demo', '', '• Done.', '', '  STATUS: done — demo checked', '', '  Worked for 1m 1s • 18:29'];
const WARN = `${' '.repeat(80)}⚠ weekly limit: only 2% left · /status`;
const FOOT = ['', '  GPT-6.1-Sol high · ~/demo-repo · Check the demo', '  ← for agents · ? for shortcuts      ⚠ 2 warnings · f2 to view'];

test('the input box, its footer and the limit warning are outside the conversation', () => {
  for (const box of ['› Ask Codex to do anything', '› a draft not sent yet']) {
    const lines = [...REPLY, WARN, '', box, ...FOOT];
    assert.deepEqual(lines.slice(0, codexBoxStart(lines)), REPLY);
    assert.equal(codexMenuStart(lines), -1);
  }
});

test('an open menu is found from its first choice, also with the cursor lower; it is no input box', () => {
  for (const menu of [['› 1. Switch model    Cheaper.', '  2. Keep current model'], ['  1. Switch model', '› 2. Keep current model']]) {
    const lines = [...REPLY, '', '  Approaching rate limits', '', ...menu, '', '  enter select · esc back'];
    assert.equal(codexMenuStart(lines), lines.indexOf(menu[0]));
    assert.equal(codexBoxStart(lines), -1);
  }
});

test('a numbered prompt in the history, and another agent screen, are left alone', () => {
  const sent = ['› 1. fix the demo', '  2. test it', '', '• Working on it.'];
  assert.equal(codexMenuStart(sent), -1);
  assert.equal(codexBoxStart(sent), -1);
  const claude = ['⏺ Done.', '────────', '❯ ', '────────', '  ? for shortcuts'];
  assert.equal(codexBoxStart(claude), -1);
});
