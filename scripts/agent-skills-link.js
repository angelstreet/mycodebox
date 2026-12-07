#!/usr/bin/env node
// Give every agent on a host the same skills (shared-infra phase 1): link each skill of the shared skills repo
// into the folders the other agents read, so Codex, MiniMax and Hermes see exactly what Claude sees. The shared
// repo stays the one source; a link is never a copy, so a new skill or an edit reaches every agent on the next sync.
//
//   node agent-skills-link.js                     list what is missing or in the way, change nothing
//   node agent-skills-link.js --apply             create the missing links
//   node agent-skills-link.js --replace           also move a real folder of the same name to *.local-bak-<date>
//   node agent-skills-link.js --from DIR --to DIR [--to DIR ...]
//
// Defaults: from ~/.claude/skills; to ~/.codex/skills, ~/.minimax/skills, and $GHOSTY_HERMES_SKILLS else
// ~/hermes/shared/skills. A target whose agent home does not exist is skipped (that agent is not on this host).
// A skill is a folder that holds a SKILL.md; dot folders, synced/ and .trash/ are skipped. Idempotent: a link
// that already points at the skill is left alone. The exit code is 1 when --check finds a missing link or a
// conflict, 0 otherwise (a conflict is reported, never overwritten without --replace).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_TARGETS = ['.codex/skills', '.minimax/skills', path.join('hermes', 'shared', 'skills')];
const SKIP = new Set(['synced', '.trash']);

// The skill folders under `from`: a folder (a symlink to one counts) that holds a SKILL.md. Sorted by name.
export function skillsIn(from) {
  let names;
  try { names = fs.readdirSync(from, { withFileTypes: true }).map((e) => e.name); } catch { return []; }
  const out = [];
  for (const name of names.sort()) {
    if (name.startsWith('.') || SKIP.has(name)) continue;
    const dir = path.join(from, name);
    let isDir = false;
    try { isDir = fs.statSync(dir).isDirectory(); } catch { continue; }   // stat, not lstat: a symlinked skill counts
    if (!isDir) continue;
    try { if (!fs.statSync(path.join(dir, 'SKILL.md')).isFile()) continue; } catch { continue; }
    out.push({ name, src: path.resolve(dir) });
  }
  return out;
}

// What one target folder needs: `linked` (already right), `missing` (no entry), `conflicts` ({name, kind}).
// kind is 'folder' (a real folder or file of that name) or 'link' (a link somewhere else).
export function planTarget(target, skills) {
  const links = [], missing = [], conflicts = [];
  for (const { name, src } of skills) {
    const dst = path.join(target, name);
    let st;
    try { st = fs.lstatSync(dst); } catch { missing.push({ name, src, dst }); continue; }
    if (st.isSymbolicLink()) {
      let real = '';
      try { real = fs.realpathSync(dst); } catch { real = ''; }
      let want = '';
      try { want = fs.realpathSync(src); } catch { want = src; }
      if (real && real === want) links.push({ name, src, dst }); else conflicts.push({ name, src, dst, kind: 'link' });
      continue;
    }
    if (st.isDirectory() || st.isFile()) { conflicts.push({ name, src, dst, kind: 'folder' }); continue; }
    conflicts.push({ name, src, dst, kind: 'other' });
  }
  return { target, links, missing, conflicts };
}

// Create the missing links; with `replace`, move a conflicting folder (and a link pointing elsewhere) to
// `<dst>.local-bak-<date>` first. Returns the target's plan plus what was linked, replaced, kept and failed.
export function applyTarget(plan, { replace = false, now = new Date() } = {}) {
  fs.mkdirSync(plan.target, { recursive: true });
  const linked = [], replaced = [], kept = [], failed = [];
  for (const m of plan.missing) {
    try { fs.symlinkSync(m.src, m.dst, 'dir'); linked.push(m); } catch (e) { failed.push({ ...m, error: e.message }); }
  }
  for (const c of plan.conflicts) {
    if (!replace) { kept.push(c); continue; }
    const bak = `${c.dst}.local-bak-${now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}`;
    try {
      fs.renameSync(c.dst, bak);
      fs.symlinkSync(c.src, c.dst, 'dir');
      replaced.push({ ...c, bak });
    } catch (e) { failed.push({ ...c, error: e.message }); }
  }
  return { ...plan, linked, replaced, kept, failed };
}

// Default targets: keep the ones whose agent home exists; create the skills folder under it when only the home is there.
export function defaultTargets(home = os.homedir(), env = process.env) {
  const out = [];
  const hermes = env.GHOSTY_HERMES_SKILLS || path.join(home, 'hermes', 'shared', 'skills');
  for (const rel of DEFAULT_TARGETS) {
    const dir = path.join(home, rel);
    const agentHome = path.dirname(dir);
    const isHermes = rel === path.join('hermes', 'shared', 'skills');
    const target = isHermes ? hermes : dir;
    if (isHermes) { if (fs.existsSync(path.dirname(hermes))) out.push({ dir: hermes }); continue; }
    if (fs.existsSync(agentHome)) out.push({ dir });
  }
  return out;
}

function parseArgs(argv) {
  const o = { apply: false, check: true, replace: false, from: path.join(os.homedir(), '.claude', 'skills'), targets: null };
  const tos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') { o.apply = true; o.check = false; }
    else if (a === '--check') { o.check = true; o.apply = false; }
    else if (a === '--replace') o.replace = true;
    else if (a === '--from') o.from = path.resolve(argv[++i] || '');
    else if (a === '--to') tos.push(path.resolve(argv[++i] || ''));
    else if (a === '-h' || a === '--help') { o.help = true; }
    else { o.bad = a; }
  }
  if (tos.length) o.targets = tos.map((dir) => ({ dir }));
  return o;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || o.bad) {
    console.error('usage: agent-skills-link.js [--check|--apply] [--replace] [--from DIR] [--to DIR ...]');
    process.exitCode = o.bad ? 2 : 0;
    return;
  }
  const skills = skillsIn(o.from);
  if (!skills.length) { console.error(`agent-skills-link: no skill (folder with a SKILL.md) under ${o.from}`); process.exitCode = 2; return; }
  const targets = o.targets || defaultTargets();
  let bad = 0;
  for (const t of targets) {
    if (!o.apply && !fs.existsSync(t.dir) && !fs.existsSync(path.dirname(t.dir))) { console.log(`skip ${t.dir}: ${path.dirname(t.dir)} does not exist`); continue; }
    const plan = planTarget(t.dir, skills);
    if (!o.apply) {
      if (plan.missing.length) { console.log(`missing in ${t.dir}: ${plan.missing.map((m) => m.name).join(' ')}`); bad++; }
      if (plan.conflicts.length) { console.log(`in the way in ${t.dir}: ${plan.conflicts.map((c) => `${c.name} (${c.kind})`).join(' ')}`); bad++; }
      if (!plan.missing.length && !plan.conflicts.length) console.log(`ok ${t.dir}: ${plan.links.length} skill(s) linked`);
      continue;
    }
    const r = applyTarget(plan, { replace: o.replace });
    console.log(`linked ${r.linked.length}, replaced ${r.replaced.length}, kept ${r.kept.length}, failed ${r.failed.length} in ${t.dir}`);
    if (r.replaced.length) console.log(`  backed up: ${r.replaced.map((x) => `${x.name} -> ${path.basename(x.bak)}`).join(', ')}`);
    if (r.kept.length) console.log(`  in the way (use --replace): ${r.kept.map((x) => `${x.name} (${x.kind})`).join(', ')}`);
    if (r.failed.length) { for (const f of r.failed) console.error(`  failed ${f.name}: ${f.error}`); bad++; }
  }
  process.exitCode = bad ? 1 : 0;
}

// The installed copy is one file (~/.local/bin/agent-skills-link.mjs), so the entry guard lives here rather than in
// is-entry.js: on macOS /tmp is a symlink to /private/tmp, and only the real path of the entry matches.
function isMain() {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; }
}
if (isMain()) main();
