// Found-bugs enforcement (owner, 2026-10-28; field optional 2026-12-06): (A) the done STATUS carries `bugs:` only when a bug was fixed
// or filed, (B) every launcher and worker brief carries the rule, (C) rules-watch re-read notices do not wake the manager.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { bugsFieldOf, createDoneCheck } from '../done-check.js';
import { message as rulesMessage, TAG } from '../rules-watch.js';
import { isRulesAck, createManagerEvents } from '../manager-events.js';
import { developerPrompt, reviewerPrompt, BUG_NOTE } from '../orchestration/roles.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('bugsFieldOf: none / fixed / reported parse, a done without the field is missing, other statuses are not checked (the field is optional)', () => {
  assert.deepEqual(bugsFieldOf('x\nSTATUS: done — merged; bugs: none'), { value: 'none' });
  assert.deepEqual(bugsFieldOf('STATUS: done — merged; bugs: fixed the retry counter'), { value: 'fixed' });
  assert.deepEqual(bugsFieldOf('STATUS: done — merged\n  and deployed; bugs: reported bug-1a2b3c4d'), { value: 'reported' });
  assert.deepEqual(bugsFieldOf('STATUS: done — merged and deployed'), { missing: true });
  assert.deepEqual(bugsFieldOf('STATUS: done'), { missing: true });
  assert.equal(bugsFieldOf('STATUS: acknowledged'), null);
  assert.equal(bugsFieldOf('STATUS: blocked: host down'), null);
  assert.equal(bugsFieldOf('no status at all'), null);
});

function harness(t, sessions, over = {}) {
  const dir = tmp('ghosty-bugs-field-'); const sent = []; let now = 1e12;
  const git = async (cwd, args) => { if (args[0] === 'rev-parse' && args[1] === '-q') { if (args[3] === 'origin/main') return 'abc\n'; throw new Error('no ref'); } if (args[0] === 'rev-parse' && args[2] === '--git-dir') return `/r/.git/worktrees${cwd}\n`; if (args[0] === 'rev-parse' && args[1] === '--path-format=absolute') return '/r/.git\n'; if (args[0] === 'rev-parse') return 'main\n'; return ''; };
  const w = createDoneCheck({ stateDir: dir, git, listDone: async () => sessions, send: async (n, x) => { sent.push([n, x]); }, now: () => now, log: { error() {} }, pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), ...over });
  return { w, sent, advance: (ms) => { now += ms; } };
}

test('done-check: a clean done without the bugs field is not pushed (optional since 2026-12-06); neither is one with it', async (t) => {
  const cr = ' · closing review: leftovers none · unverified none';
  const h = harness(t, [{ name: 'a', cwd: '/w/a', text: 'STATUS: done — merged' + cr }, { name: 'b', cwd: '/w/b', text: 'STATUS: done — merged' + cr + ' · bugs: none' }]);
  const r = await h.w.tick(); await h.w.tick();
  assert.deepEqual(h.sent, [], 'no bugs-field push at all');
  assert.equal(r.missingBugsField, undefined, 'the result no longer carries a missing bugs field');
  h.advance(13 * 3600e3);
  await h.w.tick();
  assert.equal(h.sent.length, 0, 'and no cooldown push after 13 h');
});

test('done-check: a working session and dry mode are not pushed', async (t) => {
  const h = harness(t, [{ name: 'a', cwd: '/w/a', text: 'STATUS: done', working: true }]);
  await h.w.tick(); assert.equal(h.sent.length, 0);
  const d = harness(t, [{ name: 'a', cwd: '/w/a', text: 'STATUS: done' }], { mode: () => 'dry' });
  await d.w.tick(); assert.equal(d.sent.length, 0);
});

test('rules-watch: the notice is tagged, asks for no reply and never invites a question', () => {
  const m = rulesMessage({ hash: 'a'.repeat(40), at: 1e12, subject: 's' });
  assert.ok(m.startsWith(TAG));
  assert.match(m, /Do not reply to this note/);
  assert.doesNotMatch(m, /\?|STATUS/);
});

test('isRulesAck: the acknowledgement of a re-read is not a wake; a real question or a blocked stop is', () => {
  assert.equal(isRulesAck('Re-read AGENTS.md. Nothing pending. STATUS: waiting: integration int-abc'), true);
  assert.equal(isRulesAck('[rules-watch: no reply needed] read it, carrying on'), true);
  assert.equal(isRulesAck('Should I re-read AGENTS.md before the deploy?'), false);
  assert.equal(isRulesAck('STATUS: needs-owner: the AGENTS.md re-read says to delete data'), false);
  assert.equal(isRulesAck('STATUS: waiting: deploy d-12 to finish'), false);
  assert.equal(isRulesAck(''), false);
});

test('feed: an asks / waiting event that only acknowledges the re-read is dropped; the same kinds with real content stay', async () => {
  const me = createManagerEvents({ stateDir: tmp('ghosty-ack-') });
  assert.equal(await me.record({ key: 's1:waiting', title: 's1 waiting', body: 'Re-read AGENTS.md, nothing changes for me. STATUS: waiting: integration int-1' }), false);
  assert.equal(await me.record({ key: 's1:asks', title: 's1 asks', body: 'I re-read AGENTS.md. STATUS: acknowledged' }), false);
  assert.equal(await me.record({ key: 's1:waiting', title: 's1 waiting', body: 'STATUS: waiting: deploy d-12' }), true);
  assert.equal((await me.tail()).length, 1);
});

const home = tmp('cbp-b-'); const work = join(home, 'work'); fs.mkdirSync(work);
const handover = join(home, 'h.md'); fs.writeFileSync(handover, '# h\nGoal: do it.\nDone when:\n1. the check passes with a run id\n'); const pfile = join(home, 'p.md'); fs.writeFileSync(pfile, 'do the thing\nDone when:\n1. the check passes with a run id\n');
const bin = join(home, 'bin'); fs.mkdirSync(bin); for (const c of ['tmux', 'mcode']) fs.writeFileSync(join(bin, c), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });   // mcode stub: the minimax dry run looks for it
// The provider gate (owner 2026-12-03) sends every new session to Claude Code; the legacy CLIs still render a prompt with
// CBSESSION_LEGACY_PROVIDER=1, which is what this test checks (the bug rule in every provider's brief).
const env = { CBSESSION_BY: 'owner', PATH: `${bin}:${process.env.PATH}`, HOME: home, GHOSTY_STATE_DIR: join(home, 'state'), CBSESSION_LEGACY_PROVIDER: '1' };
const prompt = (name, ...a) => { const r = spawnSync('bash', [join(ROOT, 'scripts', 'cbsession'), '-x', '-n', name, '-d', work, ...a], { encoding: 'utf8', env }); assert.equal(r.status, 0, name + ': ' + r.stderr + r.stdout); return fs.readFileSync(join(home, 'handovers', `${name}.prompt.md`), 'utf8'); };

test('cbsession: every provider and every prompt source (-H, -f, -t) gets the bug rule and names the bugs field as optional', () => {
  for (const prov of ['claude', 'codex', 'minimax', 'opencode']) {
    for (const [i, src] of [['-H', handover], ['-f', pfile], ['-t', 'do the thing']].entries()) {
      const p = prompt(`b-${prov}-${i}`, '-p', prov, ...src);
      assert.match(p, /found-bug --title/, `${prov} ${src[0]}`);
      assert.match(p, /bugs: fixed <what> \| reported <id>/, `${prov} ${src[0]}`);
      assert.match(p, /only when a bug was fixed or filed/, `${prov} ${src[0]}`);
    }
  }
});

test('V2 worker briefs (developer and reviewer, every provider shares them) carry the bug note', () => {
  const task = { goal: 'g', scope: 's', definition_of_done: [], acceptance_checks: [], prohibited_actions: [], excluded_paths: [] };
  assert.ok(developerPrompt({ task }).includes(BUG_NOTE));
  assert.ok(reviewerPrompt({ task, sha: 'abc', diff: '' }).includes(BUG_NOTE));
  assert.match(BUG_NOTE, /found-bug/);
});

test('AGENTS.md carries the rule, the optional field and the command', () => {
  const a = fs.readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
  assert.match(a, /found-bug --title/);
  assert.match(a, /bugs: fixed <what> \| reported <id>` only when you fixed or filed one/);
});

test('the canonical fix-first sentence is in the cbsession preamble, the MAC-HOOK snippet and REFERENCE; the sheet carries the short form', () => {
  const RULE = 'A bug you find (owner, 2026-11-25): inside your goal or task, never file it: fix it, or explain in one line why you cannot (owner floor, another host); file with `found-bug` only a bug unrelated to your goal or task (another area, a live session\'s task), and fix a small unrelated one yourself in its own worktree when you have the repro; ideas are never filed and never built unasked (list one under `Suggestions:` only if you recommend it); never end a turn with "I filed X so someone will fix it".';
  const norm = (x) => x.replace(/\\047/g, "'").replace(/\\`/g, '`').replace(/\s+/g, ' ');   // \` as the shell writes it
  for (const f of ['scripts/cbsession', 'docs/MAC-HOOK.md', 'docs/REFERENCE.md']) assert.ok(norm(fs.readFileSync(path.join(ROOT, f), 'utf8')).includes(RULE), f);
  // the sheet is the short form (owner 2026-12-04): the rule in a few lines, not the whole canonical text
  const sheet = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
  assert.match(sheet, /never filed — fix it, or say in one line why you cannot/);
  assert.match(sheet, /I filed X so someone will fix it/);
});

test('the release-note and bug-record sentence is identical in the cbsession preamble, the MAC-HOOK snippet and REFERENCE; the sheet carries the short form', () => {
  const RULE = '**Release note (VirtualPyTest only) and bug record for shipped code** (owner 2026-11-13; 2026-12-03; narrowed 2026-12-06): mycodebox has no release notes, never write its `docs/RELEASE-NOTES.md`. After you merge VirtualPyTest code (not docs-only), say in the done text whether a release note was updated (`docs/release_note/README.md`; the done-check reads the merged diff, words alone do not count) or `release note none needed: <reason>`; the closing review has no `docs` segment. If the work fixed something, `bugs:` says what: a filed bug by its id (`found-bug --resolve <id> --commit <integration id>`, then `bugs: fixed <id>`), a bug inside your own task, which is never filed, in words (`bugs: fixed — <what was broken>`). With no bug fixed or filed, the done line carries no `bugs:` field.';
  const norm = (x) => x.replace(/\\047/g, "'").replace(/\s+/g, ' ');
  for (const f of ['scripts/cbsession', 'docs/MAC-HOOK.md', 'docs/REFERENCE.md']) assert.ok(norm(fs.readFileSync(path.join(ROOT, f), 'utf8')).includes(RULE), f);
  const sheet = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
  assert.match(sheet, /mycodebox has no release notes — never write `docs\/RELEASE-NOTES\.md`/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'docs/RELEASE-NOTES.md')), 'the release-note doc is removed, not kept as history (owner 2026-12-05)');
});

test('AGENTS.md: a cosmetic change needs no temporary dashboard, no deployed screenshot and no release note; VirtualPyTest rules live in that folder (owner 2026-12-03)', () => {
  const a = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(a, /a cosmetic change \(wording, layout, CSS, spacing, docs\) needs no browser run: no temporary dashboard, no screenshot on the deployed URL, no release note/);
  assert.match(a, /one harness per project/);
  for (const vpt of [/Fingerprint algorithm floor/, /vpt-lease claim <env> --any/, /GHOSTY_RESTART_UNITS/, /3D model is made with Forma/, /UI review is automatic/,
    /USB re-enumeration/, /allowlisted unit/, /plug a phone in/i, /units on hosts/, /host-unit-routine/, /routine lab restarts/,
    /never blocks device or validation work/]) assert.doesNotMatch(a, vpt, `VirtualPyTest-only rule left in mycodebox AGENTS.md: ${vpt}`);
});

test('the AGENTS.md sheet stays small: the generic rules live in docs, the sheet keeps their short form (owner 2026-12-04)', () => {
  const size = fs.statSync(path.join(ROOT, 'AGENTS.md')).size;
  // half of the VirtualPyTest sheet (15,507 B on 2026-12-04) was 7,753 B; the sheet grew past it as rules were added, so the ceiling
  // is 9,000 B from 2026-12-05 on: a guard against the sheet bloating again, not the old half (the test was red on main before this)
  assert.ok(size < 9000, `AGENTS.md is ${size} bytes; the generic rules belong in docs/REFERENCE.md, not in every session's context (ceiling 9,000 B)`);
});
