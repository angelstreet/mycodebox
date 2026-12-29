// A waiting session's question must be in the reader, in the whole-conversation view too (owner 2026-11-29).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { promptBoxOf, promptBoxHtml, promptBoxInText, cutPromptBox } from '../public/reader-prompt.js';

const rule = '─'.repeat(60);
const question = [
  '  Estimate: about a day.', rule, '←  ☒ First  ☐ Second  ✔ Submit  →', '', 'Which hosts may run it?', '',
  '❯ 1. Every host (Recommended)', '     Any host.', '  2. Only the clones', '     Two hosts.', '  3. Type something.', rule,
  '  4. Chat about this', '', 'Enter to select · Esc to cancel', `${rule} demo-session ─`, '', '',
].join('\n');

test('a question box: header, question, every choice and the keys, without the text above it or the rules', () => {
  const box = promptBoxOf(question);
  assert.ok(box.startsWith('←  ☒ First  ☐ Second'));
  for (const s of ['Which hosts may run it?', '❯ 1. Every host', '2. Only the clones', '4. Chat about this', 'Esc to cancel']) assert.ok(box.includes(s), s);
  assert.ok(!box.includes('Estimate') && !box.includes('─────'));
});

test('the cursor further down still gives the whole box', () => {
  const box = promptBoxOf(question.replace('❯ 1.', '  1.').replace('  2. Only', '❯ 2. Only'));
  assert.ok(box.includes('Which hosts may run it?') && box.includes('1. Every host'));
});

test('a permission box keeps the command that is asked about', () => {
  const box = promptBoxOf([rule, ' Bash command', '   ls /tmp', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n'));
  assert.ok(box.includes('ls /tmp') && box.includes('Do you want to proceed?'));
});

test('no open box: nothing, also for a numbered list in a reply or one numbered line at the input', () => {
  assert.equal(promptBoxOf('Options:\n1. one\n2. two\nSTATUS: needs-owner'), '');
  assert.equal(promptBoxOf(`text\n${rule}\n❯ 1. typed by someone\n${rule}`), '');
  assert.equal(promptBoxOf(''), '');
});

test('app wiring: the box goes after whatever the reader shows, and a waiting reader repaints on new terminal text', () => {
  const s = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(s, /if \(full && c\.full\) text = c\.full;[^\n]*\n\s*let boxHtml = '';\s*\n[\s\S]{0,400}else if \(stateOf\(n\) === 'waiting'\)/);
  assert.match(s, /const box = promptBoxOf\(pane\)/);
  assert.match(s, /boxHtml = promptBoxHtml\(box\);/);
  assert.match(s, /closest\('\[data-choose\]'\);\s*\n\s*if \(o\) \{ e\.stopPropagation\(\); await chooseClick\(cell, n, o\)/);
  assert.match(s, /const cut = cutPromptBox\(text, box\)/);
  assert.match(s, /\$\{top\}\$\{more\}\$\{body\}\$\{boxHtml\}\$\{actions\}/);
  assert.match(s, /createLiveSync\(\(n\) => \{[\s\S]{0,200}stateOf\(n\) === 'waiting'\) repaintReader\(n\)/);
});

// ------ the same box, laid out for the reader (owner 2026-12-04) ------
const phone = [
  '□ Phone prompt', '',
  ' G14 is blocked at the Android authorization step. The P4 reaches the phone over USB ADB (interface claimed,',
  ' 512-byte bulk endpoints fixed), the phone asks for authorization twice, and the P4 sends its key. For 60 s',
  ' the phone neither shows a prompt nor answers. What should I do?', '',
  " ❯ 1. I'll check the phone, then retry",
  '     You check Settings > Security and privacy > Auto Blocker (turn it off, it blocks USB commands) and',
  '     Developer options (USB debugging on; Revoke USB debugging authorizations), unplug and replug the phone,',
  '     then tell me. I re-claim the lease and retry.',
  '   2. Stop and report the blocker',
  '     I write up G14 as blocked (no phone authorization).',
  '   3. Type something.',
  '   4. Chat about this', '',
  ' Enter to select · ↑/↓ to navigate · Esc to cancel', '',
].join('\n');

test('the open box is drawn as the terminal draws it: tab, quoted question, choices, dim keys', () => {
  const html = promptBoxHtml(promptBoxOf(phone));
  assert.ok(html.startsWith('<div class="rdq">') && html.endsWith('</div>'));
  assert.match(html, /<div class="rdq-tab">□ Phone prompt<\/div>/);
  assert.match(html, /<div class="rdq-q"><div class="rdq-ql">/);
  assert.match(html, /<div class="rdq-opts">/);
  assert.match(html, /<div class="rdq-hint">Enter to select · ↑\/↓ to navigate · Esc to cancel<\/div>/);
  for (const s of ['I&#39;ll check the phone, then retry', 'Stop and report the blocker', 'Type something.', 'Chat about this']) assert.ok(html.includes(s), s);
});

test('the cursor option is the blue one, once', () => {
  const html = promptBoxHtml(promptBoxOf(phone));
  assert.equal((html.match(/class="rdq-opt cur"/g) || []).length, 1);
  assert.equal((html.match(/<span class="rdq-ptr">❯<\/span>/g) || []).length, 1);
  assert.equal((html.match(/class="rdq-ptr"/g) || []).length, 4);
});

test('the terminal line wrap is undone: the question is one line', () => {
  const html = promptBoxHtml(promptBoxOf(phone));
  assert.ok(html.includes('<div class="rdq-ql">G14 is blocked at the Android authorization step. The P4 reaches the phone over USB ADB (interface claimed, 512-byte bulk endpoints fixed), the phone asks for authorization twice, and the P4 sends its key. For 60 s the phone neither shows a prompt nor answers. What should I do?</div>'));
  assert.ok(html.includes('<div class="rdq-desc">You check Settings &gt; Security and privacy &gt; Auto Blocker (turn it off, it blocks USB commands) and Developer options (USB debugging on; Revoke USB debugging authorizations), unplug and replug the phone, then tell me. I re-claim the lease and retry.</div>'));
});

test('a permission box keeps its command and question on their own lines', () => {
  const box = promptBoxOf([rule, ' Bash command', '   ls /tmp', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n'));
  const html = promptBoxHtml(box);
  assert.ok(html.includes('<div class="rdq-ql">Bash command</div>'));
  assert.ok(html.includes('<div class="rdq-ql">ls /tmp</div>'));
  assert.ok(html.includes('<div class="rdq-ql">Do you want to proceed?</div>'));
  assert.match(html, /class="rdq-opt cur">.*Yes/);
  assert.match(html, /class="rdq-opt">.*No/);
});

test('text from the terminal is escaped, never markup', () => {
  const html = promptBoxHtml(['□ Ask', '', ' Copy <img src=x onerror=alert(1)>?', '', ' ❯ 1. <script>bad()</script>', '   2. &amp;', '', ' Esc to cancel'].join('\n'));
  assert.ok(!html.includes('<img') && !html.includes('<script>'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;script&gt;bad()&lt;/script&gt;'));
  assert.ok(html.includes('&amp;amp;'));
});

test('the pane transcript form of the box is recognised, so the reader does not show it twice', () => {
  const box = promptBoxOf(phone);
  const asText = promptBoxInText(box);
  assert.match(asText, /^\*\*You:\*\* 1\. I'll check the phone, then retry$/m);
  assert.ok(!asText.includes('❯'));
  assert.ok(asText.includes('   2. Stop and report the blocker'));
});

test('a pane reply that already holds the box gets it cut, and the reply above it stays', () => {
  const box = '● I will run the deploy.\n\n Bash command\n   ./deploy.sh --prod\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n   3. Maybe';
  const text = 'I will run the deploy.\n\n Bash command\n   ./deploy.sh --prod\n\n Do you want to proceed?\n**You:** 1. Yes\n   2. No\n   3. Maybe';
  const cut = cutPromptBox(text, box);
  assert.ok(cut);
  assert.equal(cut.text, 'I will run the deploy.');
  assert.ok(cut.box.startsWith(' Bash command'));
  assert.ok(!cut.box.includes('I will run the deploy'));
  assert.equal(cutPromptBox('a reply with no box in it', box), null);
});
