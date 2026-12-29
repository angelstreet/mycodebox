import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { trustClaude, trustCodex, claudeConfigFile } from '../trust.js';
import { tmp as mkTmp } from './helpers-tmp.js';
import { makeTmpAsync } from '../scripts/tmp-mark.js';

const tmp = async () => mkTmp('trust-');

test('trustClaude adds a trusted project and keeps everything else', async () => {
  const f = join(await tmp(), 'claude.json');
  await fs.writeFile(f, JSON.stringify({ numStartups: 3, projects: { '/a': { hasTrustDialogAccepted: false, lastCost: 2 } } }), { mode: 0o600 });
  assert.equal(await trustClaude('/b', f), true);
  assert.equal(await trustClaude('/a', f), true);
  assert.equal(await trustClaude('/a', f), false);   // already trusted: untouched
  const c = JSON.parse(await fs.readFile(f, 'utf8'));
  assert.equal(c.numStartups, 3);
  assert.equal(c.projects['/b'].hasTrustDialogAccepted, true);
  assert.equal(c.projects['/a'].hasTrustDialogAccepted, true);
  assert.equal(c.projects['/a'].lastCost, 2);
  assert.equal((await fs.stat(f)).mode & 0o777, 0o600);
});

test('trustClaude does nothing when Claude has never run', async () => {
  assert.equal(await trustClaude('/x', join(await tmp(), 'missing.json')), false);
});

test('trustCodex appends a trusted block once', async () => {
  const f = join(await tmp(), 'config.toml');
  await fs.writeFile(f, 'model = "x"');
  assert.equal(await trustCodex('/home/u/p', f), true);
  assert.equal(await trustCodex('/home/u/p', f), false);
  const t = await fs.readFile(f, 'utf8');
  assert.match(t, /\[projects\."\/home\/u\/p"\]\ntrust_level = "trusted"/);
  assert.match(t, /^model = "x"/);
});

test('trustCodex refuses control characters in the folder and writes atomically', async () => {
  const { writeFile, readFile, readdir, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { trustCodex } = await import('../trust.js');
  const root = await makeTmpAsync('trust-ctl-');
  try {
    const f = join(root, 'config.toml');
    await writeFile(f, 'model = "x"\n');
    for (const d of ['/h/a\nb\t\x01c', '/h/a\n[projects."/x"]', '/h/\x7f']) assert.equal(await trustCodex(d, f), false);
    assert.equal(await readFile(f, 'utf8'), 'model = "x"\n');
    assert.equal(await trustCodex('/h/ok', f), true);
    assert.match(await readFile(f, 'utf8'), /\[projects\."\/h\/ok"\]\ntrust_level = "trusted"/);
    assert.deepEqual((await readdir(root)).filter((n) => n.endsWith('.tmp')), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('claudeConfigFile picks the account config, else CLAUDE_JSON_FILE, else ~/.claude.json', () => {
  assert.equal(claudeConfigFile({ CLAUDE_CONFIG_DIR: '/c/team2' }), '/c/team2/.claude.json');
  assert.equal(claudeConfigFile({ CLAUDE_CONFIG_DIR: '/c/team2', CLAUDE_JSON_FILE: '/tmp/x.json' }), '/c/team2/.claude.json');
  assert.equal(claudeConfigFile({ CLAUDE_JSON_FILE: '/tmp/x.json' }, '/home/u'), '/tmp/x.json');
  assert.equal(claudeConfigFile({}, '/home/u'), '/home/u/.claude.json');
});

test('trustClaude writes the chosen account config only, keeping other settings and mode', async () => {
  const root = await tmp();
  const a = join(root, 'team1', '.claude.json'), b = join(root, 'team2', '.claude.json');
  await fs.mkdir(join(root, 'team1'), { recursive: true }); await fs.mkdir(join(root, 'team2'), { recursive: true });
  await fs.writeFile(a, JSON.stringify({ numStartups: 4, theme: 'dark', projects: { '/old': { hasTrustDialogAccepted: true } } }), { mode: 0o600 });
  await fs.writeFile(b, JSON.stringify({ projects: {} }), { mode: 0o600 });
  assert.equal(await trustClaude('/home/u/wt-new', a), true);
  const c = JSON.parse(await fs.readFile(a, 'utf8'));
  assert.equal(c.projects['/home/u/wt-new'].hasTrustDialogAccepted, true);
  assert.equal(c.projects['/old'].hasTrustDialogAccepted, true);
  assert.equal(c.theme, 'dark'); assert.equal(c.numStartups, 4);
  assert.equal((await fs.stat(a)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await fs.readFile(b, 'utf8')).projects, {});
});
