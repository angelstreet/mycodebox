#!/usr/bin/env node
// The check the mycodebox lane runs after a deploy (owner 2026-12-03: "we ship and test afterwards; after the deploy a
// browser check with a screenshot in about a minute; the full suite only when the change is critical").
//
// The lane runs this as its `testAfter` command, in the merged worktree, with V2_BASE_SHA (the base of the covered
// merges), GHOSTY_STATE_DIR (a temp dir) and CI=1. It decides with the repo's own policy (merge-policy.js):
//
//   critical -> the changed-only suite (npm test, exactly what the lane ran before). A change that touches authentication,
//               a database, a deploy, the infrastructure, the lane's own rules, the dependencies or the service core has
//               a blast radius a browser cannot see.
//   normal  -> scripts/lane_browser_check.py: a headless browser on the live dashboard, one screenshot per view the
//               change touches, every write blocked. About a minute instead of eight.
//
// The classification is the repo's own (sensitivePath / laneControlPath), so the fast path can never let through a change
// the merge floor already treats as sensitive. A change the lane cannot classify (no base, no diff) runs the full suite.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sensitivePath, laneControlPath } from '../merge-policy.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// LANE_CONTROL_REPOS: this product's own rule files, under either name (the package is still ghosty-sessions).
const REPO_NAMES = ['mycodebox', 'ghosty-sessions'];
// The service core and the dependencies: a change here reaches every view and every session.
const CORE_FILES = new Set(['server.js', 'package.json', 'package-lock.json']);
// The views of the page map (scripts/ui-pages.json) a changed file can break. The rule is the owning file of the view,
// so a changed file opens the view it belongs to (app.js opens every sheet: it is not a rule of its own).
const VIEW_RULES = [
  [/usage|quota/i, 'usage'],
  [/decided-view/i, 'decided'],
  [/decided|open-questions|tasks-view|parked-view/i, 'decisions'],
  [/leases-view/i, 'leases'],
  [/cloud-view|cloud-note/i, 'cloud'],
  [/integration-view|integration-stats|lane-note/i, 'integration'],
  [/platforms-view|platforms\.js|deployed\.js/i, 'platforms'],
];
const MAX_VIEWS = 4;   // the fast check is about a minute: a wide change does not open every view

// Pure: the changed files that make the change critical. -> { critical, why: [{ file, why }] }
export function classify(files) {
  const why = [];
  for (const f of files || []) {
    const k = sensitivePath(f) || laneControlPath(f, REPO_NAMES);
    if (k) { why.push({ file: f, why: k }); continue; }
    if (CORE_FILES.has(f.split('/').pop())) why.push({ file: f, why: 'core' });
  }
  return { critical: why.length > 0, why };
}

// Pure: the views a changed file can break. -> [view id]
export function viewsFor(files) {
  const out = new Set(['home']);
  for (const f of files || []) {
    if (!f.startsWith('public/')) continue;
    for (const [re, id] of VIEW_RULES) if (re.test(f)) { out.add(id); break; }
  }
  const list = [...out];
  return list.length > MAX_VIEWS ? list.slice(0, MAX_VIEWS) : list;
}

// The files the covered merges changed. -> [path]; throws when git cannot tell (no base: the caller runs the full suite).
export function changedFiles(cwd, base) {
  if (!base) throw new Error('no base commit');
  const out = execFileSync('git', ['-C', cwd, 'diff', '--name-only', `${base}..HEAD`], { encoding: 'utf8', maxBuffer: 4 << 20 });
  return out.split('\n').map((x) => x.trim()).filter(Boolean);
}

// Where the screenshots land: the lane's own directory, named after the request, so the record points at them.
export function outDir(cwd, home = process.env.HOME || os.homedir()) {
  const m = /^(.*)[/\\]integration[/\\]wt[/\\][^/\\]+/.exec(cwd);
  const integ = m ? path.join(m[1], 'integration') : path.join(home, '.local', 'state', 'ghosty', 'integration');
  const id = m ? path.basename(cwd).replace(/-a$/, '') : new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(integ, 'screenshots', id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function main(env = process.env) {
  // The lane runs this from the merged worktree, so the script's own tree IS that tree.
  const base = env.V2_BASE_SHA || '';
  let files = [], known = false;
  try { files = changedFiles(ROOT, base); known = true; } catch { /* no base, no diff: the full suite */ }
  const { critical, why } = classify(files);
  const isCritical = critical || !known || !files.length;

  if (isCritical) {
    const list = why.length ? why.map((w) => `${w.file} (${w.why})`).join(', ') : 'the change could not be classified';
    console.log(`lane-fast-check: critical change (${list}) -> the changed-only suite`);
    const res = spawnSync('npm', ['test'], { cwd: ROOT, stdio: 'inherit', env });
    return res.status == null ? 1 : res.status;
  }

  const views = viewsFor(files);
  const dir = outDir(ROOT, env.HOME);
  console.log(`lane-fast-check: normal change (${files.length} file(s), no critical path) -> browser check on the live dashboard (views: ${views.join(', ')})`);
  const res = spawnSync('python3', [path.join(ROOT, 'scripts', 'lane_browser_check.py'), '--out', dir, '--pages', views.join(',')], { cwd: ROOT, stdio: 'inherit', env });
  return res.status == null ? 1 : res.status;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
