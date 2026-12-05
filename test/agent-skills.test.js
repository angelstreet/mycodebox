// agent-skills.js: the skill packages the agents have, read from the agent home (they live outside the
// checkout, so the map's tree walk never saw them), and the repo files each SKILL.md names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { skillDescription, skillUses, readAgentSkills, SKILL_AREA } from '../agent-skills.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const HOME = makeTmp('agent-skills-home-');
const write = (rel, text) => {
  const f = join(HOME, rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, text);
};

test('the description is the front matter of the SKILL.md, quotes and all', () => {
  assert.equal(skillDescription('---\nname: x\ndescription: "Writes a thing, fast"\n---\nbody'), 'Writes a thing, fast');
  assert.equal(skillDescription('---\ndescription: plain words\n---\n'), 'plain words');
  assert.equal(skillDescription('no front matter here'), '');
});

test('a skill uses the repo files it names, and only those that exist', () => {
  const files = new Set(['scripts/one.js', 'docs/two.md']);
  const uses = skillUses('see `scripts/one.js` and `scripts/missing.js` and `docs/two.md`', files);
  assert.deepEqual(uses.sort(), ['docs/two.md', 'scripts/one.js']);
  assert.deepEqual(skillUses('nothing here', files), []);
});

test('every skill of every root is read, with its agent, its name and its description', () => {
  write('.claude/skills/alpha/SKILL.md', '---\nname: alpha\ndescription: the alpha skill\n---\nuses `scripts/one.js`\n');
  write('.minimax/skills/beta/SKILL.md', '---\nname: beta\ndescription: the beta skill\n---\n');
  write('.claude/skills/not-a-skill/readme.md', 'no SKILL.md here\n');
  const skills = readAgentSkills({ home: HOME, files: new Set(['scripts/one.js']) });
  const byId = new Map(skills.map((s) => [s.id, s]));
  assert.equal(skills.length, 2);
  assert.equal(byId.get('skill/claude/alpha').agent, 'claude');
  assert.equal(byId.get('skill/claude/alpha').name, 'alpha');
  assert.equal(byId.get('skill/claude/alpha').note, 'the alpha skill');
  assert.deepEqual(byId.get('skill/claude/alpha').uses, ['scripts/one.js']);
  assert.equal(byId.get('skill/minimax/beta').note, 'the beta skill');
  rmSync(HOME, { recursive: true, force: true });
});

test('a root that does not exist is not an error: the map still builds', () => {
  assert.deepEqual(readAgentSkills({ home: join(HOME, 'nowhere'), files: [] }), []);
});

test('the map carries the agent skills, in their own area, linked to the files they use', async () => {
  const { buildBrain } = await import('../brain.js');
  const home = makeTmp('agent-skills-map-home-');
  const dir = join(home, '.claude/skills/one');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: one\ndescription: the one skill\n---\nsee `docs/MAP.md`\n');
  const brain = buildBrain({ root: process.cwd(), home });
  const skill = brain.nodes.find((n) => n.id === 'skill/claude/one');
  assert.ok(skill, 'the skill is in the map');
  assert.equal(skill.kind, 'skill');
  assert.equal(skill.area, SKILL_AREA);
  assert.equal(skill.note, 'the one skill');
  assert.equal(skill.path, null, 'a skill outside the checkout has no path in this tree');
  const uses = brain.links.filter((l) => l.how === 'uses' && l.s === 'skill/claude/one');
  assert.deepEqual(uses.map((l) => l.t), ['docs/MAP.md']);
  assert.ok(brain.areas.some((a) => a.name === SKILL_AREA), 'the area is there');
});
