import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Owner 2026-12-29 (suggestion from dark-theme-windows-fix): any change under desktop/ must raise `version` in
// desktop/package.json, because an installed app is only offered an update for a higher number. 310daddf's dark-theme
// change shipped without raising 0.1.4, so installed apps saw no update; this test fails if that happens again.
// These quoted paths make scripts/test-run.js pick this test when a desktop file changes:
// `desktop/main.cjs` `desktop/preload.cjs` `desktop/lib/config.cjs` `desktop/lib/links.cjs` `desktop/lib/log.cjs`
// `desktop/pages/setup.html` `desktop/scripts/make-icns.mjs` `desktop/package.json` `desktop/.gitignore`

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = 'desktop/';
const PKG = 'desktop/package.json';
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 << 20 });
}

function parseVersion(text) {
  try {
    const m = VERSION_RE.exec(String(JSON.parse(text)?.version ?? '').trim());
    return m ? m.slice(1).map(Number) : null;
  } catch { return null; }
}

function isNewer(after, before) {
  for (let i = 0; i < 3; i++) if (after[i] !== before[i]) return after[i] > before[i];
  return false;
}

function bumpProblem(beforeText, afterText) {
  const before = parseVersion(beforeText), after = parseVersion(afterText);
  if (!after) return `${PKG} has no x.y.z version`;
  if (!before) return null; // first desktop package: nothing installed to update
  if (isNewer(after, before)) return null;
  return `${PKG} version must rise: ${before.join('.')} -> ${after.join('.')}`;
}

function at(root, rev, path) {
  try { return git(root, ['show', `${rev}:${path}`]); } catch { return null; }
}

function baseRev(root, env) {
  if (env.V2_BASE_SHA) {
    try { git(root, ['rev-parse', '--verify', '--quiet', `${env.V2_BASE_SHA}^{commit}`]); return env.V2_BASE_SHA; } catch { /* stale base */ }
  }
  for (const ref of ['origin/main', 'main']) {
    try { return git(root, ['merge-base', 'HEAD', ref]).trim() || null; } catch { /* no ref */ }
  }
  try { return git(root, ['rev-parse', 'HEAD']).trim(); } catch { return null; }
}

function changedSince(root, base) {
  const out = [
    git(root, ['diff', '--name-only', '--no-renames', base]),
    git(root, ['ls-files', '--others', '--exclude-standard']),
  ].join('\n');
  return [...new Set(out.split('\n').map((s) => s.trim()).filter(Boolean))];
}

function desktopFail(files, problem) {
  return { ok: false, files, message: `${files.join(', ')} changed without a version bump: ${problem}` };
}

// The last first-parent commit that touched desktop/ is the check on a clean main (or a branch with no desktop change):
// the lane runs no tests itself, so a bad merge must be caught by the daily full run too. A merge's first-parent diff
// carries the whole branch's desktop change and its bump.
function checkLatestCommit(root) {
  let commit;
  try { commit = git(root, ['rev-list', '--first-parent', '-1', 'HEAD', '--', 'desktop']).trim(); } catch { return { ok: true }; }
  if (!commit) return { ok: true };
  try { git(root, ['rev-parse', '--verify', '--quiet', `${commit}^`]); } catch { return { ok: true }; } // root commit
  const files = git(root, ['diff', '--name-only', '--no-renames', `${commit}^`, commit, '--', 'desktop'])
    .split('\n').map((s) => s.trim()).filter(Boolean);
  if (!files.length) return { ok: true };
  const problem = bumpProblem(at(root, `${commit}^`, PKG), at(root, commit, PKG));
  return problem ? desktopFail(files, `${problem} (commit ${commit.slice(0, 8)})`) : { ok: true };
}

// -> { ok, files?, message? }. The change set is base..working tree (committed + staged + unstaged + untracked).
export function checkDesktopBump(root, env = process.env) {
  const base = baseRev(root, env);
  if (!base) return checkLatestCommit(root);
  const changed = changedSince(root, base);
  const desktopFiles = changed.filter((f) => f === DESKTOP.slice(0, -1) || f.startsWith(DESKTOP));
  if (!desktopFiles.length) return checkLatestCommit(root);
  let afterText = null;
  try { afterText = readFileSync(join(root, PKG), 'utf8'); } catch { /* deleted */ }
  const problem = bumpProblem(at(root, base, PKG), afterText);
  return problem ? desktopFail(desktopFiles, problem) : { ok: true };
}

test('the repository raises desktop/package.json version when desktop/ changes', () => {
  const r = checkDesktopBump(ROOT);
  assert.equal(r.ok, true, r.message);
});

function tempRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-bump-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = (...a) => git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a]);
  g('init', '-q', '-b', 'main');
  const write = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const commit = (file, text) => {
    write(file, text);
    g('add', '-A');
    g('commit', '-q', '-m', file);
    return g('rev-parse', 'HEAD').trim();
  };
  return { dir, g, write, commit };
}

const pkg = (version) => JSON.stringify({ name: 'mycodebox-desktop', version, private: true }, null, 2) + '\n';

test('a desktop change without a version bump fails, in a commit and in the working tree', (t) => {
  const { dir, commit } = tempRepo(t);
  const base = commit('desktop/package.json', pkg('0.1.4'));
  assert.equal(checkDesktopBump(dir, { V2_BASE_SHA: base }).ok, true);

  commit('desktop/main.cjs', 'console.log(1);\n');
  const committed = checkDesktopBump(dir, { V2_BASE_SHA: base });
  assert.equal(committed.ok, false);
  assert.match(committed.message, /desktop\/main\.cjs.*0\.1\.4/);
  assert.equal(checkDesktopBump(dir, {}).ok, false, 'clean main is checked by its latest desktop commit too');

  // A package.json edit that is not a version bump still fails.
  const r2 = tempRepo(t);
  r2.commit('desktop/package.json', pkg('0.1.4'));
  r2.commit('desktop/main.cjs', 'console.log(1);\n');
  r2.write('desktop/package.json', JSON.stringify({ name: 'mycodebox-desktop', version: '0.1.4', description: 'x' }, null, 2) + '\n');
  const edited = checkDesktopBump(r2.dir, { V2_BASE_SHA: r2.g('rev-list', '--max-parents=0', 'HEAD').trim() });
  assert.equal(edited.ok, false);
  assert.match(edited.message, /desktop\/package\.json/);
});

test('a higher version passes, whether uncommitted, in a separate commit, or as a merge', (t) => {
  const { dir, g, write, commit } = tempRepo(t);
  const base = commit('desktop/package.json', pkg('0.1.4'));
  assert.equal(checkDesktopBump(dir, { V2_BASE_SHA: base }).ok, true);

  write('desktop/main.cjs', 'console.log(2);\n');
  write('desktop/package.json', pkg('0.1.5'));
  assert.equal(checkDesktopBump(dir, { V2_BASE_SHA: base }).ok, true, 'uncommitted change and bump pass');
  g('add', '-A'); g('commit', '-q', '-m', 'dark theme');
  assert.equal(checkDesktopBump(dir, { V2_BASE_SHA: base }).ok, true);
  assert.equal(checkDesktopBump(dir, {}).ok, true, 'latest desktop commit is the change committed with the bump');

  // Desktop change committed first, bump in a later commit: combined branch diff passes; so does the later bump commit.
  const r2 = tempRepo(t);
  const b2 = r2.commit('desktop/package.json', pkg('0.1.4'));
  r2.commit('desktop/main.cjs', 'console.log(2);\n');
  assert.equal(checkDesktopBump(r2.dir, { V2_BASE_SHA: b2 }).ok, false);
  r2.commit('desktop/package.json', pkg('0.1.5'));
  assert.equal(checkDesktopBump(r2.dir, { V2_BASE_SHA: b2 }).ok, true);
  assert.equal(checkDesktopBump(r2.dir, {}).ok, true);

  // A branch merge: its first-parent diff carries both the desktop change and the bump.
  const r3 = tempRepo(t);
  const m0 = r3.commit('desktop/package.json', pkg('0.1.4'));
  r3.g('checkout', '-q', '-b', 'feat/dark');
  r3.write('desktop/main.cjs', 'console.log(3);\n');
  r3.write('desktop/package.json', pkg('0.1.5'));
  r3.g('add', '-A'); r3.g('commit', '-q', '-m', 'dark + bump');
  r3.g('checkout', '-q', 'main');
  r3.commit('other.txt', 'x\n');
  r3.g('merge', '-q', '--no-ff', '-m', 'merge feat/dark', 'feat/dark');
  assert.equal(checkDesktopBump(r3.dir, {}).ok, true);
  assert.equal(checkDesktopBump(r3.dir, { V2_BASE_SHA: m0 }).ok, true);
});

test('a new untracked desktop file, a non-desktop change, and a version decrease', (t) => {
  const { dir, write, commit } = tempRepo(t);
  const base = commit('desktop/package.json', pkg('0.1.4'));
  commit('README.md', 'hi\n');
  assert.equal(checkDesktopBump(dir, { V2_BASE_SHA: base }).ok, true, 'outside desktop/ needs no bump');

  write('desktop/lib/new.cjs', 'module.exports = 1;\n');
  const added = checkDesktopBump(dir, { V2_BASE_SHA: base });
  assert.equal(added.ok, false);
  assert.match(added.message, /desktop\/lib\/new\.cjs/);

  write('desktop/package.json', pkg('0.1.3'));
  const lowered = checkDesktopBump(dir, { V2_BASE_SHA: base });
  assert.equal(lowered.ok, false);
  assert.match(lowered.message, /0\.1\.4 -> 0\.1\.3/);
});

test('the guard reads a real repo without throwing when there is no base ref', (t) => {
  const { dir, commit } = tempRepo(t);
  commit('desktop/package.json', pkg('0.1.4'));
  assert.equal(checkDesktopBump(dir, { V2_BASE_SHA: 'not-a-sha' }).ok, true);
});
