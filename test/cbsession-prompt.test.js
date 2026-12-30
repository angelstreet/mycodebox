// The -H prompt heredoc in scripts/cbsession is unquoted (it interpolates $DIR/$HANDOVER), so any ` ... ` in it was
// run as a command substitution: on 2026-10-20 `integrate request <branch> ...` and `STATUS: waiting: integration <id>`
// executed and reached the session as empty text. These tests render the prompt with -x (dry run: no tmux, no agent)
// and assert the commands survive as literal text.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cbsession');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { goalOf } = await import('../status-honesty.js');
const { taskPartsOf, taskLinesOf, fullLinesOf } = await import('../goal-check.js');
const { testerBrief } = await import('../tester-worker.js');
const home = tmp('cbp-');
const work = path.join(home, 'work'); fs.mkdirSync(work);
const handover = path.join(home, 'handover.md'); fs.writeFileSync(handover, '# handover\nGoal: do it.\nDone when:\n1. the check passes with a run id\n');

// tmux shim: records every call and fails, so has-session reports "no session" and nothing can be started.
const bin = path.join(home, 'bin'); fs.mkdirSync(bin);
const tmuxLog = path.join(home, 'tmux.log');
fs.writeFileSync(path.join(bin, 'tmux'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${tmuxLog}"\nexit 1\n`, { mode: 0o755 });

const env = { CBSESSION_BY: 'owner', PATH: `${bin}:${process.env.PATH}`, HOME: home, GHOSTY_STATE_DIR: path.join(home, 'state') };
const run = (...args) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env });
const promptOf = (name) => fs.readFileSync(path.join(home, 'handovers', `${name}.prompt.md`), 'utf8');

test('the handover prompt keeps the backticked commands as literal text', () => {
  const r = run('-x', '-n', 'cbp-h', '-d', work, '-H', handover);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /command substitution/, 'bash executed something in the prompt heredoc');
  const p = promptOf('cbp-h');
  assert.match(p, /run `integrate request <branch> \[--deploy <scope>\]`/);
  assert.match(p, /end the turn with `STATUS: waiting: integration <id>`/);
  assert.ok(p.includes('STATUS: waiting: integration <id>'), 'the STATUS line keeps the <id> placeholder');
  assert.match(p, /end the turn with `STATUS: waiting:/, 'the multi-line backtick pair is literal too');
  assert.match(p, new RegExp(`Read the handover: ${handover.replace(/[/.]/g, '\\$&')},`), 'the handover path is interpolated');
  assert.match(p, new RegExp(`Working directory: ${work.replace(/[/.]/g, '\\$&')}\\.`), 'the working directory is interpolated');
});

test('rendering the prompt starts no tmux session', () => {
  const r = run('-x', '-n', 'cbp-x', '-d', work, '-H', handover);
  assert.equal(r.status, 0, r.stderr);
  const calls = (fs.existsSync(tmuxLog) ? fs.readFileSync(tmuxLog, 'utf8') : '').trim().split('\n').filter(Boolean);
  assert.ok(calls.length > 0 && calls.every((c) => c.startsWith('has-session ')), `only existence checks, no new-session: ${calls}`);
  assert.ok(promptOf('cbp-x').length > 500);
});
test('integrate CLI message says keep working, wait only when nothing else is left (2026-11-01)', async () => {
  const { readFileSync } = await import('node:fs');
  const s = readFileSync(new URL('../scripts/integrate', import.meta.url), 'utf8');
  assert.match(s, /Keep working on anything that does not depend on it; end the turn with STATUS: waiting: integration %s only when nothing else is left\./);
  assert.doesNotMatch(s, /End your turn with: STATUS/);
});

test('every prompt kind (-H, -t, -f) opens with the ship rule in its first lines (owner 2026-11-11)', () => {
  const pf = path.join(home, 'p.md'); fs.writeFileSync(pf, 'do the thing\nDone when:\n1. the check passes with a run id\n');
  for (const [n, args] of [['cbp-s1', ['-H', handover]], ['cbp-s2', ['-t', 'do the thing']], ['cbp-s3', ['-f', pf]]]) {
    const r = run('-x', '-n', n, '-d', work, ...args);
    assert.equal(r.status, 0, r.stderr);
    const top = promptOf(n).split('\n').slice(0, 4).join('\n');
    assert.match(top, /Ship rule[\s\S]*`integrate request <branch> \[--deploy \.\.\.\]`[\s\S]*never ask permission[\s\S]*vpt-headless-verify/);
  }
});

// bug-3ac8b59c: a brief written straight to ~/handovers/<NAME>.prompt.md was truncated to the preamble and no session started.
test('a -f brief that already is ~/handovers/<NAME>.prompt.md keeps its text (bug-3ac8b59c)', () => {
  fs.mkdirSync(path.join(home, 'handovers'), { recursive: true });
  const own = path.join(home, 'handovers', 'cbp-own.prompt.md');
  fs.writeFileSync(own, 'review the thing, read-only\nDone when:\n1. the report exists with a run id\n');
  const r = run('-x', '-n', 'cbp-own', '-d', work, '-f', own);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /input file is output file/);
  const p = promptOf('cbp-own');
  assert.match(p.split('\n')[0], /^Ship rule/);
  assert.match(p, /review the thing, read-only\nDone when:\n1\. the report exists with a run id/);
});

// Owner 2026-12-04: "opencode deepseek is too wordy"; the rule travels in every prompt kind, like the Summary rule.
test('every prompt kind (-H, -t, -f) carries the answer-at-the-size rule (owner 2026-12-04)', () => {
  const pf = path.join(home, 'p2.md'); fs.writeFileSync(pf, 'do the thing\nDone when:\n1. the check passes with a run id\n');
  for (const [n, args] of [['cba-s1', ['-H', handover]], ['cba-s2', ['-t', 'do the thing']], ['cba-s3', ['-f', pf]]]) {
    const r = run('-x', '-n', n, '-d', work, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(promptOf(n), /Answer at the size of the question \(owner 2026-12-04\): a simple question gets one to three sentences/);
  }
});

// The stb-orchtnet audit (2026-12-08): the eight token rules travel in every prompt kind too, not only in the repo docs.
test('every prompt kind (-H, -t, -f) carries the token-discipline rules (owner 2026-12-08)', () => {
  const pf = path.join(home, 'p3.md'); fs.writeFileSync(pf, 'do the thing\nDone when:\n1. the check passes with a run id\n');
  for (const [n, args] of [['cbt-s1', ['-H', handover]], ['cbt-s2', ['-t', 'do the thing']], ['cbt-s3', ['-f', pf]]]) {
    const r = run('-x', '-n', n, '-d', work, ...args);
    assert.equal(r.status, 0, r.stderr);
    const p = promptOf(n);
    assert.match(p, /Token discipline \(owner 2026-12-08, stb-orchtnet-ui-link audit\)/);
    for (const m of ['Batch: several reads or greps', 'Start lean: grep or rg first', 'Cap output at the source',
      'Hand a long verification to a subagent', 'Do not use tools this task does not need',
      'Compact or hand over before a long verification tail', 'first done message', 'Do not blind-retry']) {
      assert.ok(p.includes(m), `missing token rule: ${m}`);
    }
  }
});

// The lean brief points at this repo's AGENTS.md, so the sheet itself has to carry the rules the brief no longer repeats.
test('the mycodebox AGENTS.md carries the token-discipline rules the lean brief points at (owner 2026-12-08)', () => {
  const sheet = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
  assert.match(sheet, /\*\*Token discipline\*\* \(owner 2026-12-08, stb-orchtnet-ui-link audit\)/);
  for (const m of ['Batch reads and edits', 'grep first', 'cap output at the source', 'hand a long verification to a subagent',
    'only the tools the task needs', 'compact or hand over before a long verification tail', 'first done message',
    'never blind-retry']) {
    assert.ok(sheet.includes(m), `missing token rule in AGENTS.md: ${m}`);
  }
});

test('the handover prompt has one merge rule: ship through auto ship in mycodebox, `integrate request` in another repo, never "merge your own tested work" (2026-11-11; auto ship 2026-12-06)', () => {
  const r = run('-x', '-n', 'cbp-m', '-d', work, '-H', handover);
  assert.equal(r.status, 0, r.stderr);
  const p = promptOf('cbp-m');
  assert.doesNotMatch(p, /merge your own tested work/);
  assert.match(p, /ship\s+your own tested work \(commit, push your branch, then end STATUS done: the harness ships it in mycodebox/);
  assert.match(p, /never\s+merge into the target, push the target or run the deploy script yourself/i);
  assert.match(p, /force-push or history rewrites/);
});

// goal first, verification last (owner 2026-11-11, docs/GOAL-RULE.md)
test('cbsession: a handover / prompt file with no checkable Done-when line is refused (exit 2); -D, -A and a -t one-liner start', () => {
  const bare = path.join(home, 'bare.md'); fs.writeFileSync(bare, '# bare\nGoal: do it.\n');
  let r = run('-x', '-n', 'cbg-1', '-d', work, '-H', bare);
  assert.equal(r.status, 2); assert.match(r.stderr, /refused: the brief has no checkable 'Done when:' line/);
  r = run('-x', '-n', 'cbg-2', '-d', work, '-f', bare);
  assert.equal(r.status, 2);
  r = run('-x', '-n', 'cbg-3', '-d', work, '-H', bare, '-D', 'run 7 passes with a report link', '-D', 'bug-1 is resolved', '-T', '90 min');
  assert.equal(r.status, 0, r.stderr);
  const p = promptOf('cbg-3');
  assert.match(p, /\nDone when:\n1\. run 7 passes with a report link\n2\. bug-1 is resolved\n/); assert.match(p, /\nTime box: 90 min\n/);
  r = run('-x', '-n', 'cbg-4', '-d', work, '-f', bare, '-A', '--local', '--local-reason', 'test');
  assert.equal(r.status, 0, r.stderr); assert.match(promptOf('cbg-4'), /1\. The goal is reached, and the result carries evidence another party can open/);
  r = run('-x', '-n', 'cbg-5', '-d', work, '-t', 'Fix the lease thing');
  assert.equal(r.status, 0, r.stderr); assert.match(r.stderr, /a -t one-liner has no Done-when line/);
  assert.match(promptOf('cbg-5'), /Time box: [26] h/);
});
test('cbsession: the handover Goal / Done when / Time box lines reach the prompt; a fix name gets 2 h, a feature 6 h; the rule text is in every prompt', () => {
  const h = path.join(home, 'h2.md'); fs.writeFileSync(h, 'Goal: ship it.\nDone when:\n1. merged, integration id\n2. deployed, live sha\n');
  run('-x', '-n', 'bug-cbg-fix', '-d', work, '-H', h); run('-x', '-n', 'cbg-feat', '-d', work, '-H', h);
  assert.match(promptOf('bug-cbg-fix'), /\nTime box: 2 h\n/); assert.match(promptOf('cbg-feat'), /\nTime box: 6 h\n/);
  for (const n of ['bug-cbg-fix', 'cbg-feat']) { const p = promptOf(n); assert.match(p, /\n2\. deployed, live sha\n/); assert.match(p, /\*\*Goal first, verification last/); }
  const r = run('-x', '-n', 'cbg-h3', '-d', work, '-H', h, '-T', '3 h'); assert.match(promptOf('cbg-h3'), /\nTime box: 3 h\n/);
});
test('cbsession: the brief makes suggestions optional, so the harness opens no reflection round (owner 2026-12-05; approved suggestion 3, 2026-12-06)', () => {
  const h = path.join(home, 'h4.md'); fs.writeFileSync(h, 'Goal: ship it.\nDone when:\n1. merged, integration id\n');
  const rules2 = path.join(home, 'rules2'); fs.mkdirSync(rules2);
  fs.writeFileSync(path.join(rules2, 'AGENTS.md'), '**The seven STATUS words**\n**Goal first, verification last**\nfound-bug --why-not-fixed\n## Closing Review\n');
  // the handover brief names the optional suggestions, with or without a rules sheet in the repo
  for (const [name, dir] of [['cbp-ref-h', work], ['cbp-ref-hr', rules2]]) {
    const r = run('-x', '-N', '-n', name, '-d', dir, '-H', h);
    assert.equal(r.status, 0, r.stderr);
    assert.match(promptOf(name), /Above it: `Suggestions:` only if you recommend some/, `${name} carries the closing block`);
  }
  // a repo without a rules sheet gets the whole rule in the prompt itself
  for (const [name, args] of [['cbp-ref-f', ['-f', h]], ['cbp-ref-t', ['-t', 'Fix the lease thing']]]) {
    const r = run('-x', '-n', name, '-d', work, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(promptOf(name), /\*\*Reflection after an accepted done\*\* \(owner 2026-11-26, 12-05; optional 2026-12-06/, `${name} carries the optional-suggestions rule`);
    assert.match(promptOf(name), /the harness asks no question after the done/, `${name} says nothing is asked`);
  }
});
test('cbsession: -f and -t briefs retain one Goal, including wrapped text and an explicit -g override', () => {
  const goal = 'Build the approved improvements for the session.';
  const brief = `Goal: ${goal}\nDone when:\n1. merged, integration id\nTime box: 2 h\n`;
  const file = path.join(home, 'single-goal.md'); fs.writeFileSync(file, brief);
  for (const [name, args] of [['cbg-file', ['-f', file]], ['cbg-text', ['-t', brief]]]) {
    const r = run('-x', '-n', name, '-d', work, ...args);
    assert.equal(r.status, 0, r.stderr);
    const p = promptOf(name);
    assert.equal((p.match(/^Goal: /gm) || []).length, 1, name);
    assert.equal(goalOf(p), goal);
    assert.match(p, /\nDone when:\n1\. merged, integration id\n/);
  }
  fs.writeFileSync(file, `Goal: ${goal}\n\nGoal: ${goal}\nDone when:\n1. merged, integration id\n`);
  const duplicated = run('-x', '-n', 'cbg-double', '-d', work, '-f', file);
  assert.equal(duplicated.status, 0, duplicated.stderr);
  assert.equal((promptOf('cbg-double').match(/^Goal: /gm) || []).length, 1);
  fs.writeFileSync(file, `Goal: the old goal\nwrapped onto another line\nDone when:\n1. merged, integration id\n`);
  const r = run('-x', '-n', 'cbg-override', '-d', work, '-f', file, '-g', goal);
  assert.equal(r.status, 0, r.stderr);
  const p = promptOf('cbg-override');
  assert.equal((p.match(/^Goal: /gm) || []).length, 1);
  assert.equal(goalOf(p), goal);
  assert.doesNotMatch(p, /the old goal|wrapped onto another line/);
});

test('cbsession: a hand-wrapped Goal and Done-when lines reach the prompt, the stored goal and the tester brief whole', () => {
  const goal = `a widget goes from request to shelf in one minute, however many are ${'queued '.repeat(40)}because only one step is serial, and a failed check reopens it.`;
  const h = path.join(home, 'hwrap.md');
  fs.writeFileSync(h, `# h\n\nGoal: ${goal.replace(' because', '\nbecause').replace(' and a failed', '\nand a failed')}\n\n## Why\nbackground text\n\nDone when:\n1. one line, run id\n2. a request merges without a review in the turn, and main\n   moving never restarts it: shown\n\t  on a real request.\n3. last one\n\nTime box: 1 h\n`);
  const r = run('-x', '-n', 'cbg-wrap', '-d', work, '-H', h);
  assert.equal(r.status, 0, r.stderr);
  const p = promptOf('cbg-wrap'), second = 'a request merges without a review in the turn, and main moving never restarts it: shown on a real request.';
  assert.ok(p.includes(`\nGoal: ${goal}\n`), 'the whole goal paragraph, nothing after it');
  assert.ok(p.includes(`\n2. ${second}\n3. last one\n`));
  assert.equal(goalOf(p), goal);
  assert.deepEqual(taskLinesOf(p), ['one line, run id', second, 'last one']);
  const brief = testerBrief({ id: 'int-fake' }, { goal: goalOf(p), parts: fullLinesOf({ parts: taskPartsOf(p) }, [p]), url: 'http://example.invalid' });
  assert.ok(brief.includes(goal) && brief.includes(second));
  assert.ok(p.includes('file with `found-bug` only'), 'a rule text in an unquoted heredoc must not run its backticked word');
  assert.doesNotMatch(r.stderr, /found-bug/);
  // a following label ends the paragraph
  fs.writeFileSync(h, 'Goal: do the thing\nacross two lines\nOwner: someone\nDone when:\n1. merged\n');
  run('-x', '-n', 'cbg-label', '-d', work, '-H', h);
  assert.ok(promptOf('cbg-label').includes('\nGoal: do the thing across two lines\n'));
});
test('cbsession: a docs* task gets a 30 min box and the no-lease / no-deploy line; a brief Time box still wins (owner 2026-11-14)', () => {
  const h = path.join(home, 'hdocs.md'); fs.writeFileSync(h, 'Goal: fix the docs.\nDone when:\n1. merged, integration id\n');
  run('-x', '-n', 'docs-cbg-a', '-d', work, '-H', h);
  const p = promptOf('docs-cbg-a');
  assert.match(p, /\nTime box: 30 min\n/); assert.match(p, /Docs-only task: no lease and no deploy are needed/);
  run('-x', '-n', 'cbg-feat2', '-d', work, '-H', h); assert.doesNotMatch(promptOf('cbg-feat2'), /Docs-only task/);
  fs.writeFileSync(h, 'Goal: fix the docs.\nDone when:\n1. merged\nTime box: 10 min\n');
  run('-x', '-n', 'docs-cbg-b', '-d', work, '-H', h); assert.match(promptOf('docs-cbg-b'), /Time box: 10 min/); assert.doesNotMatch(promptOf('docs-cbg-b'), /Time box: 30 min/);
});

// TASK-239 audit 2026-11-15: rules once. A repo whose AGENTS.md carries the four rule blocks gets a pointer, not a second copy.
test('cbsession: a repo whose AGENTS.md carries the harness rules gets a pointer instead of the STATUS table and the goal rule; any other repo keeps the full text', () => {
  const rules = path.join(home, 'rules'); fs.mkdirSync(rules);
  fs.writeFileSync(path.join(rules, 'AGENTS.md'), '**The seven STATUS words**\n**Goal first, verification last**\nfound-bug --why-not-fixed\n## Closing Review\n');
  const partial = path.join(home, 'partial'); fs.mkdirSync(partial);
  fs.writeFileSync(path.join(partial, 'AGENTS.md'), '**The seven STATUS words**\n');
  const words = (p) => p.split(/\s+/).filter(Boolean).length;
  for (const [n, args] of [['cbr-h', ['-H', handover]], ['cbr-t', ['-t', 'do the thing']]]) {
    assert.equal(run('-x', '-N', '-n', n, '-d', rules, ...args).status, 0);
    const p = promptOf(n);
    assert.match(p.split('\n').slice(0, 4).join('\n'), /Ship rule/);
    assert.match(p, /The rules the harness checks are in the AGENTS\.md of this repo: read it before your first message/);
    assert.doesNotMatch(p, /\| 7 \| `failed` \|/); assert.doesNotMatch(p, /\*\*Goal first, verification last \(owner/);
    assert.match(p, /Token discipline \(owner 2026-12-08, stb-orchtnet-ui-link audit\): batch reads and edits/);
    assert.match(p, /\nDone when:\n1\. /); assert.match(p, /\*\*No workers\*\*/); assert.match(p, /found-bug --claim <id>/);
    assert.ok(words(p) <= 775, `${n}: ${words(p)} words`);   // 720 until 2026-12-08: the lean brief gained the one-line token-discipline gist (the sheet carries the detail); the sheet is 15.6 KB, the brief stays a summary
    assert.equal((p.match(/`integrate request <branch> \[--deploy/g) || []).length, 1, 'the ship rule is stated once');
  }
  assert.match(promptOf('cbr-h'), /`vpt-lease claim <env> --any <group> --wait`/);
  for (const [n, dir] of [['cbr-p', partial], ['cbr-n', work]]) {
    assert.equal(run('-x', '-N', '-n', n, '-d', dir, '-H', handover).status, 0);
    const p = promptOf(n);
    assert.match(p, /\| 7 \| `failed` \|/); assert.match(p, /\*\*Goal first, verification last \(owner/); assert.match(p, /cause: <what you found> · plan: <next approach, who does it>/);
  }
});

// Owner 2026-12-04: the detector matched the words "seven STATUS words", so the mycodebox sheet (which says "eight") was
// not recognised and every brief repeated the rules the session reads in its AGENTS.md anyway (15.6 KB instead of 3.5 KB).
test('cbsession: the mycodebox AGENTS.md itself is recognised whatever the word count says, so the brief points at it', () => {
  const real = path.join(home, 'mycodebox'); fs.mkdirSync(real);
  fs.copyFileSync(path.join(ROOT, 'AGENTS.md'), path.join(real, 'AGENTS.md'));
  assert.equal(run('-x', '-N', '-n', 'cbr-real', '-d', real, '-H', handover).status, 0);
  const p = promptOf('cbr-real');
  assert.match(p, /The rules the harness checks are in the AGENTS\.md of this repo: read it before your first message/);
  assert.doesNotMatch(p, /\| 7 \| `failed` \|/, 'the STATUS table is not repeated in the brief');
  assert.doesNotMatch(p, /\*\*Goal first, verification last \(owner/, 'the goal rule is not repeated in the brief');
  assert.match(p, /Token discipline \(owner 2026-12-08, stb-orchtnet-ui-link audit\): batch reads and edits/, 'the lean brief carries the one-line gist');
  assert.doesNotMatch(p, /\(1\) Batch: several reads or greps/, 'the full token list is left to the sheet');
  assert.ok(p.split(/\s+/).filter(Boolean).length <= 775, 'the brief stays short');
});

test('a brief for a session the manager started says needs-manager; an owner-started one does not (manager-owned.js)', () => {
  const brief = (name, by) => {
    const r = spawnSync('bash', [SCRIPT, '-x', '-n', name, '-d', work, '-H', handover, '--local', '--local-reason', 'test'], { encoding: 'utf8', env: { ...env, CBSESSION_BY: by } });
    assert.equal(r.status, 0, r.stderr);
    return promptOf(name);
  };
  assert.match(brief('cbp-mgr', 'manager'), /The manager started your session.*never end `STATUS: needs-owner`/);
  assert.doesNotMatch(brief('cbp-own', 'dashboard'), /The manager started your session/);
});

test('cbsession -R keeps a reopened task id: the new session gets it and its tester pass closes the reopen', async () => {
  const { createGoalStore } = await import('../goal-check.js');
  const { createTasks, newTaskId } = await import('../tasks.js');
  const tasks = createTasks({ stateDir: env.GHOSTY_STATE_DIR });
  const id = 'T-261130-aaaaaa';
  const brief = path.join(home, 'reopen.md');
  fs.writeFileSync(brief, `Goal: fix the thing.\nIt takes over ${id}.\nDone when:\n1. the check passes with a run id\n`);

  const refused = run('-x', '-n', 'cbp-r0', '-d', work, '-R', id, '-f', brief);
  assert.equal(refused.status, 2, 'no open reopen: refused, never a quiet new task');
  assert.match(refused.stderr, /no open reopen/);
  assert.equal(run('-x', '-n', 'cbp-r1', '-d', work, '-R', 'nonsense', '-f', brief).status, 2);

  tasks.reopen(id, { session: 'old', request: 'int-1', cause: 'tester', line: '1', lineText: 'the old wording', detail: 'not met' });
  const long = path.join(home, 'reopen-long.md');
  fs.writeFileSync(long, `${fs.readFileSync(brief, 'utf8')}\n${'background text. '.repeat(2000)}\n`);
  const r = run('-x', '-n', 'cbp-r2', '-d', work, '-R', id, '-f', long);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(promptOf('cbp-r2').indexOf(`Reopens task: ${id}`) < 2000, 'near the top: the server reads the first 20000 characters');
  const goals = createGoalStore({ stateDir: tmp('goals-r-'), newTask: newTaskId, isReopened: (t) => !!tasks.openReopen(t) });
  assert.equal(goals.capture('cbp-r2', promptOf('cbp-r2'), 'cbsession').task, id);

  // without -R a brief that only mentions the id is a new task
  assert.equal(run('-x', '-n', 'cbp-r3', '-d', work, '-f', brief).status, 0);
  assert.notEqual(goals.capture('cbp-r3', promptOf('cbp-r3'), 'cbsession').task, id);

  tasks.record(id, 'tested', { verdict: 'pass', request: 'int-2' });
  assert.equal(tasks.openReopen(id), null);
});

// 2026-12-06 (goalcheck-answer-test): a read-and-explain one-liner could never close under "the goal is reached".
test('cbsession: a -t question or read-and-explain one-liner gets an answer-shaped auto Done-when line; a work one-liner keeps the usual one', () => {
  let r = run('-x', '-n', 'cbq-1', '-d', work, '-t', 'read ~/handovers/next.md and explain in short if you understood the goal');
  assert.equal(r.status, 0, r.stderr);
  assert.match(promptOf('cbq-1'), /\nDone when:\n1\. The question is answered in the reply itself/);
  assert.doesNotMatch(promptOf('cbq-1'), /The goal is reached, and the result carries/);
  r = run('-x', '-n', 'cbq-2', '-d', work, '-t', 'why is the wall red? fix it and explain');
  assert.equal(r.status, 0, r.stderr);
  assert.match(promptOf('cbq-2'), /1\. The goal is reached, and the result carries evidence another party can open/);
});
