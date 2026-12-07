// scripts/agent-skills-link.js: every agent on a host reads the same skills through links into the shared repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { skillsIn, planTarget, applyTarget, defaultTargets } from '../scripts/agent-skills-link.js';
import { tmp } from './helpers-tmp.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'agent-skills-link.js');

const mkSkill = (base, name, text = '---\nname: x\n---\n') => {
  fs.mkdirSync(path.join(base, name), { recursive: true });
  fs.writeFileSync(path.join(base, name, 'SKILL.md'), text);
  return path.join(base, name);
};

test('skillsIn: a folder (or a link to one) with a SKILL.md, never a hidden, synced or plain folder', () => {
  const from = path.join(tmp('askl-from-'), 'skills');
  mkSkill(from, 'alpha'); mkSkill(from, 'beta');
  mkSkill(path.join(from, '.system'), 'builtin');      // Codex's own skills: not ours
  mkSkill(path.join(from, 'synced'), 'account');       // claude.ai account skills: not synced on purpose
  mkSkill(path.join(from, '.trash'), 'old');
  fs.mkdirSync(path.join(from, 'notes'));              // no SKILL.md
  fs.writeFileSync(path.join(from, 'README.md'), 'x');
  const real = mkSkill(path.join(tmp('askl-real-'), 'vpt'), 'custom');
  fs.symlinkSync(real, path.join(from, 'custom'), 'dir');   // vpt-custom-page style: a symlinked skill
  assert.deepEqual(skillsIn(from).map((s) => s.name), ['alpha', 'beta', 'custom']);
  assert.deepEqual(skillsIn(path.join(from, 'nowhere')), []);
});

test('planTarget and applyTarget: links the missing, keeps a real folder, --replace backs it up', () => {
  const home = tmp('askl-home-');
  const from = path.join(home, 'skills'); mkSkill(from, 'one'); mkSkill(from, 'two');
  const target = path.join(home, 'agent', 'skills'); fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(path.join(target, 'two'));                 // a stale real copy of `two`
  const skills = skillsIn(from);

  let plan = planTarget(target, skills);
  assert.deepEqual(plan.missing.map((m) => m.name), ['one']);
  assert.deepEqual(plan.conflicts.map((c) => [c.name, c.kind]), [['two', 'folder']]);

  let r = applyTarget(plan, { now: new Date('2026-12-07T05:30:00Z') });
  assert.equal(r.linked.length, 1);
  assert.equal(r.kept.length, 1);
  assert.equal(fs.realpathSync(path.join(target, 'one')), fs.realpathSync(path.join(from, 'one')));

  // idempotent: a second run has nothing to do
  plan = planTarget(target, skills);
  assert.deepEqual(plan.missing, []);
  assert.deepEqual(plan.conflicts.map((c) => c.name), ['two']);

  r = applyTarget(plan, { replace: true, now: new Date('2026-12-07T05:30:00Z') });
  assert.equal(r.replaced.length, 1);
  assert.ok(fs.existsSync(path.join(target, 'two.local-bak-20261207-053000')), 'the old folder is kept');
  assert.equal(fs.realpathSync(path.join(target, 'two')), fs.realpathSync(path.join(from, 'two')));
});

test('a link that points elsewhere is a conflict, and --replace moves it aside', () => {
  const home = tmp('askl-oth-');
  const from = path.join(home, 'skills'); mkSkill(from, 'one');
  const target = path.join(home, 'agent', 'skills'); fs.mkdirSync(target, { recursive: true });
  const other = mkSkill(path.join(home, 'elsewhere'), 'old', 'x');
  fs.symlinkSync(other, path.join(target, 'one'), 'dir');
  let plan = planTarget(target, skillsIn(from));
  assert.deepEqual(plan.conflicts.map((c) => c.kind), ['link']);
  applyTarget(plan, { replace: true, now: new Date('2026-12-07T05:30:00Z') });
  assert.equal(fs.realpathSync(path.join(target, 'one')), fs.realpathSync(path.join(from, 'one')));
});

test('defaultTargets: only agents whose home exists; the Hermes dir can be given by env', () => {
  const home = tmp('askl-def-');
  fs.mkdirSync(path.join(home, '.codex', 'skills'), { recursive: true });
  fs.mkdirSync(path.join(home, '.minimax'));              // the home is there, the skills folder is not: it is created
  assert.deepEqual(defaultTargets(home, {}).map((t) => path.relative(home, t.dir)),
    [path.join('.codex', 'skills'), path.join('.minimax', 'skills')]);
  const hermes = path.join(home, 'h', 'shared', 'skills'); fs.mkdirSync(path.dirname(hermes), { recursive: true });
  assert.ok(defaultTargets(home, { GHOSTY_HERMES_SKILLS: hermes }).some((t) => t.dir === hermes));
});

test('CLI: --check names the missing links, --apply creates them, a second --check passes', () => {
  const home = tmp('askl-cli-');
  mkSkill(path.join(home, '.claude', 'skills'), 'one');
  fs.mkdirSync(path.join(home, '.codex', 'skills'), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home };
  let r = spawnSync('node', [SCRIPT], { encoding: 'utf8', env });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /missing in .*\.codex\/skills: one/);
  r = spawnSync('node', [SCRIPT, '--apply'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.realpathSync(path.join(home, '.codex', 'skills', 'one')),
    fs.realpathSync(path.join(home, '.claude', 'skills', 'one')));
  r = spawnSync('node', [SCRIPT], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ok .*\.codex\/skills: 1 skill\(s\) linked/);
});

test('CLI reached through a symlink (macOS /tmp): the guard still runs main', () => {
  const home = tmp('askl-link-');
  mkSkill(path.join(home, '.claude', 'skills'), 'one');
  fs.mkdirSync(path.join(home, '.codex', 'skills'), { recursive: true });
  const link = path.join(tmp('askl-bin-'), 'agent-skills-link.js');
  fs.symlinkSync(SCRIPT, link);
  const r = spawnSync('node', [link], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(r.status, 1, r.stderr);   // a dry run with one missing link exits 1 by design
  assert.match(r.stdout, /missing in .*\.codex\/skills: one/, 'a symlinked entry path must not make the script do nothing');
});
