// Raw tmux typing by another session is read from its session file and never shown as the owner's (owner 2026-11-30, third report).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { typedTexts, createRawTypingScanner } from '../raw-typings.js';
import { createPromptSenders } from '../prompt-senders.js';
import { aiSenderOf, promptSig, senderLabel } from '../public/prompt-sig.js';
import { makeTmp } from '../scripts/tmp-mark.js';

test('typedTexts: send-keys -l, plain words, set-buffer + paste-buffer; keys and private servers are not text', () => {
  assert.deepEqual(typedTexts(`tmux send-keys -t demo-mgr -l "[fake-sender] Thanks, both items go to the other one"; tmux send-keys -t demo-mgr Enter`),
    [{ target: 'demo-mgr', text: '[fake-sender] Thanks, both items go to the other one' }]);
  assert.deepEqual(typedTexts(`tmux send-keys -t =demo-a:0.1 'reply with the single word ok' Enter`), [{ target: 'demo-a', text: 'reply with the single word ok' }]);
  assert.deepEqual(typedTexts(`tmux set-buffer -b x -- "a pasted note for you" && tmux paste-buffer -b x -t demo-b`), [{ target: 'demo-b', text: 'a pasted note for you' }]);
  assert.deepEqual(typedTexts('tmux -L private send-keys -t demo-c "hello there friend" Enter'), []);
  assert.deepEqual(typedTexts('tmux send-keys -t demo-d Escape C-c Enter'), []);
  assert.deepEqual(typedTexts('git log --oneline'), []);
});

test('scanner: a Claude Bash call and a Codex shell call that typed into a pane are recorded for that pane, also when appended later', async () => {
  const root = makeTmp('raw-typings-');
  try {
    mkdirSync(join(root, 'claude', '-home-u-repo-fake-typer'), { recursive: true });
    mkdirSync(join(root, 'codex', '2026', '01', '02'), { recursive: true });
    const cf = join(root, 'claude', '-home-u-repo-fake-typer', 'a.jsonl');
    const bash = (cmd) => JSON.stringify({ type: 'assistant', cwd: '/home/u/ghosty-sessions-fake-typer', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }] } }) + '\n';
    writeFileSync(cf, bash(`tmux send-keys -t demo-mgr -l "manager decision: close it as done now"; tmux send-keys -t demo-mgr Enter`));
    writeFileSync(join(root, 'codex', '2026', '01', '02', 'r.jsonl'), JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', `tmux send-keys -t demo-mgr 'orchestrator: the folder is not served' Enter`] }) } }) + '\n');
    const senders = createPromptSenders();
    const s = createRawTypingScanner({ roots: [join(root, 'claude'), join(root, 'codex')], onTyped: (t, x, by) => senders.note(t, by, x) });
    await s.scan();
    assert.equal(aiSenderOf('manager decision: close it as done now', senders.shown('demo-mgr')), 'fake-typer');
    assert.equal(aiSenderOf('orchestrator: the folder is not served', senders.shown('demo-mgr')), 'another session');
    appendFileSync(cf, bash(`tmux send-keys -t demo-mgr -l "untagged note typed later on"; tmux send-keys -t demo-mgr Enter`));
    await s.scan();
    assert.equal(aiSenderOf('untagged note typed later on', senders.shown('demo-mgr')), 'fake-typer');
    assert.equal(aiSenderOf('untagged note typed later on', senders.shown('demo-other')), null, 'only for the pane it was typed into');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a prompt that opens with a sender tag is the AI side\'s and names the sender, whatever route typed it', () => {
  const t = '[fake-audit-2026] Thanks. Both follow-ups go to the other session, after this merge.';
  assert.equal(aiSenderOf(t, []), 'fake-audit-2026');
  assert.equal(senderLabel(aiSenderOf(t, [])), 'fake-audit-2026');
  assert.equal(aiSenderOf(`<pasted_content id="1">${t}</pasted_content id="1">`, []), 'fake-audit-2026');
  assert.equal(aiSenderOf('[note from fake-tester] fyi: overlap on the same file', []), 'fake-tester');
  assert.equal(aiSenderOf('[fake-tester, correction] ignore my last message', []), 'fake-tester');
});

test('the owner\'s own messages stay blue: composer, phone and voice (dashboard sends), terminal typing, image placeholders', () => {
  const senders = createPromptSenders();
  senders.note('demo', 'owner', 'this should not be blue, fix it please');   // a by:'owner' send is never an AI sender
  senders.noteOwner('demo', '[fake-audit-2026] forwarded by me: please read this');   // the owner pasted another session's note from their dashboard
  const ai = senders.shown('demo');
  assert.equal(aiSenderOf('this should not be blue, fix it please', ai), null, 'composer / phone / voice');
  assert.equal(aiSenderOf('why is the agent waiting, cant he trigger you', ai), null, 'typed in the terminal: no record, no tag');
  assert.equal(aiSenderOf('[Image #1] look at this screenshot please', ai), null);
  assert.equal(aiSenderOf('[x] done with the first step of it', ai), null, 'a one-letter checkbox is not a sender');
  assert.equal(aiSenderOf('please fix [this] in the reader now', ai), null);
  assert.equal(aiSenderOf('[fake-audit-2026] forwarded by me: please read this', ai), null, 'the owner\'s dashboard send is the proof');
  assert.equal(senders.of('demo').length, 0, 'owner proofs are not AI sends (suggestions.js reads of())');
});

test('long harness texts that open with a bracket are the harness\'s, not the owner\'s', () => {
  const ask = '[mycodebox: shared-ui-vpt (you started it) needs you: how should the reopened refactor task be closed, given the link failure does not reproduce? 1 manager accepts the re-run and closes it (recommended) / 2 I make the review check links without downloading the file, then redeploy / 3 I redeploy with a trivial change to trigger a new review [answer it: POST /api/send/shared-ui-vpt {"keys":"<your answer>","by":"optitoken"}]. Never answer a person-only confirm (user_ok) or a hard-floor item (money, customers, publishing, credentials, data deletion, a physical action) for it: raise it to the owner from your own session (scripts/manager-ask.js --source shared-ui-vpt, or your own needs-owner line). If you do not answer within 30 min it goes on without you.]';
  assert.equal(aiSenderOf(ask, []), 'mycodebox', 'the "]" is far past the short-tag limit');
  assert.equal(aiSenderOf('❯ ' + ask, []), 'mycodebox');
  assert.equal(aiSenderOf('[mycodebox] Your queued message to demo was NOT sent', []), 'mycodebox');
  const ownerPasted = [{ sig: promptSig(ask), by: 'owner' }];
  assert.equal(aiSenderOf(ask, ownerPasted), null, 'the owner\'s own dashboard send is still the proof');
  assert.equal(aiSenderOf('my note about [mycodebox] itself', []), null, 'only an OPENING tag counts');
});

test('the start brief of cbsession is not the owner\'s', () => {
  assert.equal(aiSenderOf('You are picking up work in a fresh session on this host. Working directory: /tmp/x.', []), 'brief');
});

test('seed: an owner send counts as proof only when it came from the owner\'s screen', async () => {
  const dir = makeTmp('senders-seed-');
  try {
    const f = join(dir, 'stalls.jsonl');
    writeFileSync(f, [
      { type: 'send', session: 'demo', by: 'owner', ownerScreen: true, text: '[fake-x] the owner pasted this one' },
      { type: 'send', session: 'demo', by: 'owner', text: '[fake-y] a curl that claimed to be the owner' },
      { type: 'send', session: 'demo', by: 'manager-agent', text: 'go on with part two of the task' },
    ].map((o) => JSON.stringify(o)).join('\n') + '\n');
    const s = createPromptSenders(); await s.seed(f);
    assert.equal(aiSenderOf('[fake-x] the owner pasted this one', s.shown('demo')), null);
    assert.equal(aiSenderOf('[fake-y] a curl that claimed to be the owner', s.shown('demo')), 'fake-y');
    assert.equal(aiSenderOf('go on with part two of the task', s.shown('demo')), 'manager-agent');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
