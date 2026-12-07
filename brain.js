// The map of this repository: what runs on a timer, what the agent owns, and how those things link.
//
// Every edge is read from a real file, never typed in by hand: a systemd ExecStart, an import statement, a
// test that imports the module it covers, a doc that names a file. The areas come from docs/MAP.md, the
// repository's own signpost, so a fact about a file lives in exactly one place (the map) and the map cannot
// drift from the code without the build saying so.
//
// Pure over the checkout on disk: buildBrain({root}) reads a tree and returns plain data, so the dashboard
// can draw it and a test can assert on it without a server running.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, basename, extname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { readAgentSkills, skillDescription, skillUses, SKILL_AREA } from './agent-skills.js';

export const KINDS = ['harness', 'routine', 'skill', 'script', 'module', 'view', 'test', 'doc', 'session', 'root'];
export const LAYERS = ['harness', 'routines', 'skills', 'scripts', 'core', 'views', 'tests', 'docs', 'runtime'];
export const HOWS = ['runs', 'ships', 'imports', 'covers', 'documents', 'works in', 'governs', 'uses'];

// Directories that never belong in the map: dependencies, build output, the private keys, the test
// fixtures (sample data, not code) and the design images.
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '.venv', 'venv', 'coverage', '.cache', '.DS_Store', 'certs', 'fixtures', 'design', '.claude']);
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts']);
const DOC_EXT = new Set(['.md']);
const KEEP_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.md', '.json', '.sh', '.py', '.html', '.css', '.txt', '.yml', '.yaml', '.timer', '.service']);

// The layer a node is drawn in. One band per layer, so the picture reads top to bottom: what runs, what the
// agent owns, what the code does, and what proves it.
const LAYER_OF = { harness: 'harness', routine: 'routines', skill: 'skills', script: 'scripts', module: 'core', view: 'views', test: 'tests', doc: 'docs', session: 'runtime', root: 'core' };
const KIND_OF_DIR = { scripts: 'script', public: 'view', test: 'test', docs: 'doc', orchestration: 'module', usage: 'module', systemd: 'routine', 'claude-plugin': 'module' };

export const ROOT_ID = 'mycodebox';
// The harness: the documents that say how an agent works here. They govern the repository, so they are a
// node of their own in the map, not three anonymous documents. The list lives in harness.js, with the page.
export { HARNESS_ID, HARNESS_LABEL, HARNESS_NOTE, HARNESS_FILES, HARNESS_AREA } from './harness.js';
import { HARNESS_ID, HARNESS_LABEL, HARNESS_NOTE, HARNESS_FILES, HARNESS_AREA } from './harness.js';

const CODE_RE = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
const TOKEN_RE = /[\w@./-]*[\w-]+\.[A-Za-z0-9]{1,5}/g;
const BACKTICK_RE = /`([^`]+)`/g;

// Every file in the checkout, repo-relative, forward slashes. Skips build and dependency trees.
export function walk(root, { skip = SKIP_DIRS } = {}) {
  const out = [];
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let entries = [];
    try { entries = readdirSync(join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.claude' && e.name !== '.ai') continue;   // .git, .github, .claude/worktrees
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!skip.has(e.name)) stack.push(child); continue; }
      if (!e.isFile()) continue;
      if (!KEEP_EXT.has(extname(e.name))) continue;    // pictures, archives and binaries are not part of the map
      out.push(child);
    }
  }
  return out.sort();
}

// A skill the repository ships: a SKILL.md package, or a YAML definition in a skills/definitions/ folder.
export const PROJECT_SKILL_AREA = 'Project skills';
const PROJECT_SKILL_RE = /(?:^|\/)(?:SKILL\.md|skills\/definitions\/[^/]+\.ya?ml)$/;

// A copy of a skill in a folder git ignores (a build snapshot) is not a skill of the project. Outside a git
// checkout nothing is ignored.
function gitIgnored(root, paths) {
  if (!paths.length) return new Set();
  const r = spawnSync('git', ['-C', root, 'check-ignore', '-z', '--stdin'], { input: paths.join('\0'), encoding: 'utf8' });
  return new Set(String(r.stdout || '').split('\0').filter(Boolean));
}

export function classify(rel) {
  if (PROJECT_SKILL_RE.test(rel)) return 'skill';
  const top = rel.includes('/') ? rel.split('/')[0] : '';
  if (rel.startsWith('systemd/')) {
    if (/\.(timer|service)$/.test(rel) && !rel.includes('.d/')) return 'routine';
    return null;                       // slices and drop-ins are systemd plumbing, not routines
  }
  if (rel.startsWith('docs/') || rel === 'AGENTS.md' || rel === 'README.md') return DOC_EXT.has(extname(rel)) ? 'doc' : null;
  if (rel.startsWith('claude-plugin/')) return 'module';
  if (rel.startsWith('test/')) return rel.endsWith('.test.js') ? 'test' : 'module';   // helpers are code too
  const kind = KIND_OF_DIR[top];
  if (kind) return kind;
  if (CODE_EXT.has(extname(rel))) return 'module';
  if (DOC_EXT.has(extname(rel))) return 'doc';
  return null;
}

// The first comment line of a source file: our files open with one line saying what they are. Free context
// for the card, and a cheap way to spot a file whose header drifted from its job.
export function headNote(rel, root) {
  let text = '';
  try { text = readFileSync(join(root, rel), 'utf8').slice(0, 1200); } catch { return ''; }
  const m = /^\s*(?:\/\/|#)\s*(.+)$/m.exec(text);
  return m ? m[1].trim().slice(0, 160) : '';
}

// The areas of the repository, parsed from the "Code ownership map" table of docs/MAP.md. The first column is
// the concern, the second the entry points, the third the tests. A directory entry point (scripts/) claims
// every file under it. Only that one table is read: MAP.md holds other tables (state, boundaries) whose
// columns are not areas.
export function parseAreas(mapMd, files) {
  const set = new Set(files);
  const byBase = new Map();
  for (const f of files) {
    const b = basename(f);
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(f);
  }
  const areas = [];
  const areaOf = new Map();
  const lines = String(mapMd || '').split('\n');
  let inTable = false;
  for (const line of lines) {
    if (/^##\s/.test(line)) { inTable = /code ownership map/i.test(line); continue; }
    if (!inTable) continue;
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 2) continue;
    const concern = cells[0];
    if (!concern || /^-+$/.test(concern) || /^concern$/i.test(concern)) continue;
    const name = concern.split(/\s+\(/)[0].trim();
    if (!name) continue;
    const tokens = [...(cells[1] || '').matchAll(BACKTICK_RE), ...(cells[2] || '').matchAll(BACKTICK_RE)].map((m) => m[1]);
    const claimed = new Set();
    for (const tok of tokens) {
      const t = tok.trim();
      if (!t) continue;
      if (t.endsWith('/')) { for (const f of files) if (f.startsWith(t)) claimed.add(f); continue; }
      if (set.has(t)) { claimed.add(t); continue; }
      const b = basename(t);
      const hits = byBase.get(b);
      if (hits && hits.length === 1) claimed.add(hits[0]);
    }
    if (!claimed.size) continue;
    areas.push({ name, label: shortLabel(name), files: [...claimed].sort() });
    for (const f of claimed) if (!areaOf.has(f)) areaOf.set(f, name);
  }
  return { areas, areaOf };
}

// A concern can be a long sentence ("Shared pages: `page publish` / `page rm` -> ..."). The map draws a
// short label and keeps the full name as the note.
export function shortLabel(name, max = 28) {
  const s = String(name || '').split(/[:;]/)[0].trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// The scheduled things: every systemd timer and service in systemd/. A timer points at a service, the service
// names the script it runs. The deployed path differs from the checkout path, so the script is found by
// matching the longest suffix that exists here.
export function parseRoutines(root, files) {
  const set = new Set(files);
  const units = files.filter((f) => f.startsWith('systemd/') && /\.(timer|service)$/.test(f));
  const read = (f) => { try { return readFileSync(join(root, f), 'utf8'); } catch { return ''; } };
  const field = (text, key) => {
    const m = new RegExp(`^${key}=(.*)$`, 'm').exec(text);
    return m ? m[1].trim() : '';
  };
  const resolveTarget = (cmd) => {
    const parts = cmd.split(/\s+/).filter(Boolean);
    const cands = [];
    for (const p of parts) {
      const clean = p.replace(/^["']|["']$/g, '');
      if (!clean.startsWith('/')) continue;
      const segs = clean.split('/').filter(Boolean);
      for (let i = 0; i < segs.length; i++) {
        const suffix = segs.slice(i).join('/');
        if (set.has(suffix)) { cands.push(suffix); break; }
      }
    }
    return cands[0] || null;
  };
  const routines = [];
  const unitsByBase = new Map();
  for (const u of units) {
    const base = u.replace(/\.(timer|service)$/, '');
    const e = unitsByBase.get(base) || {};
    e[u.endsWith('.timer') ? 'timer' : 'service'] = u;
    unitsByBase.set(base, e);
  }
  for (const u of units) {
    const text = read(u);
    const isTimer = u.endsWith('.timer');
    const base = u.replace(/\.(timer|service)$/, '');
    const pair = unitsByBase.get(base) || {};
    const service = pair.service && pair.service !== u ? pair.service : null;
    const svcText = service ? read(service) : '';
    const cmd = field(svcText || text, 'ExecStart');
    routines.push({
      unit: u,
      kind: isTimer ? 'timer' : 'service',
      description: field(text, 'Description') || field(svcText, 'Description') || '',
      schedule: field(text, 'OnCalendar') || (isTimer ? '' : 'always'),
      exec: cmd,
      target: cmd ? resolveTarget(cmd) : null,
      service,
    });
  }
  return routines;
}

// The files a source file imports, as repo-relative paths. Bare specifiers (npm packages) are not part of
// this repository and are left out.
export function importsOf(rel, text, files) {
  const set = new Set(files);
  const out = [];
  const dir = dirname(rel);
  for (const m of String(text || '').matchAll(CODE_RE)) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue;
    const abs = join(dir, spec).split('\\').join('/').replace(/^\.\//, '');
    const norm = abs.startsWith('/') ? abs.slice(1) : abs;
    if (set.has(norm)) out.push(norm);
    else {
      const b = basename(norm);
      const hit = files.find((f) => basename(f) === b && f.startsWith(dir === '.' ? '' : dir));
      if (hit) out.push(hit);
    }
  }
  return [...new Set(out)];
}

// The module a test covers: it imports it, or the name says so (test/foo.test.js -> foo.js,
// test/v2-foo.test.js -> orchestration/foo.js).
export function coveredBy(testRel, imports, files) {
  const out = new Set();
  for (const i of imports) if (!i.endsWith('.test.js') && i !== testRel) out.add(i);
  if (out.size) return [...out];
  const base = basename(testRel).replace(/\.test\.js$/, '');
  const stripped = base.replace(/^v2-/, '');
  const set = new Set(files);
  const cands = [
    `orchestration/${stripped}.js`, `${base}.js`, `scripts/${stripped}.js`, `public/${stripped}.js`,
    `orchestration/${stripped}.mjs`, `${base}.mjs`,
  ];
  for (const c of cands) if (set.has(c)) out.add(c);
  return [...out];
}

// Which repo files a document talks about. One pass over the text, then a lookup per token.
export function mentions(docRel, text, index) {
  const out = new Map();
  for (const m of String(text || '').matchAll(TOKEN_RE)) {
    const tok = m[0];
    const hit = index.resolve(tok);
    if (!hit || hit === docRel) continue;
    out.set(hit, (out.get(hit) || 0) + 1);
  }
  return out;
}

// The live layer: the sessions that are running right now, and the script each one runs.
//
// A session is not a file, so it cannot be read out of the tree. What can be linked honestly is the script
// whose name the session carries (a routine run by hand, a daily job) and the checkout it works in. A session
// whose name matches no script of this repository still shows up: it is a session, and the owner should see it.
export function mergeSessions(map, sessions) {
  const nodes = map.nodes, links = map.links;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const scripts = nodes.filter((n) => n.kind === 'script');
  const addNode = (id, kind, extra) => {
    if (byId.has(id)) return byId.get(id);
    const node = { id, kind, layer: LAYER_OF[kind], label: extra.label, area: extra.area || '', path: extra.path || null, note: extra.note || '', changed: null, degree: 0 };
    nodes.push(node); byId.set(id, node);
    return node;
  };
  const addLink = (s, t, how) => {
    if (!s || !t || s === t) return;
    if (!byId.has(s)) addNode(s, 'module', { label: s, path: s });
    if (!byId.has(t)) addNode(t, 'module', { label: t, path: t });
    if (links.some((l) => l.s === s && l.t === t && l.how === how)) return;
    links.push({ s, t, how });
  };

  for (const s of sessions || []) {
    const name = String(s.name || '').trim();
    if (!name) continue;
    const id = `session:${name}`;
    const note = [s.agent, s.branch, s.state].filter(Boolean).join(' · ');
    addNode(id, 'session', { label: name, area: 'running now', note });
    // the script this session runs, when its name says so: the script carries the session's name
    // (scripts/mm-manager.sh) or lives in a folder named after it (scripts/rtsp-nightly/run.sh).
    // A mere substring is not enough: the session "manager" would then match manager-accounts-used-up.js
    const stem = name.replace(/[.:]/g, '_');
    const script = scripts.find((n) => basename(n.id).replace(/\.[a-z]+$/, '') === stem)
      || scripts.find((n) => n.id.startsWith(`scripts/${name}/`) && /\/(run|main)\.[a-z]+$/.test(n.id))
      || scripts.find((n) => n.id.startsWith(`scripts/${name}/`));
    if (script) addLink(id, script.id, 'runs');
    // the checkout it works in
    if (s.cwd || s.repo) addLink(id, ROOT_ID, 'works in');
  }

  // degrees and the counts again: the live layer changed them
  for (const n of nodes) n.degree = 0;
  for (const l of links) {
    const a = byId.get(l.s), b = byId.get(l.t);
    if (!a || !b) continue;
    a.degree++; b.degree++;
  }
  const byKind = {}, byArea = {};
  for (const n of nodes) {
    byKind[n.kind] = (byKind[n.kind] || 0) + 1;
    const a = n.area || '(not in MAP.md)';
    byArea[a] = (byArea[a] || 0) + 1;
  }
  map.stats = { nodes: nodes.length, links: links.length, byKind, byArea };
  return map;
}

// The whole map. Nodes are files (and the routines and skills that are not files), links are the relations
// between them, and every link says how it was found.
export function buildBrain({ root = process.cwd(), now = Date.now(), maxDocLinks = 60, home = homedir(), skills = true } = {}) {
  const files = walk(root);
  const kinds = new Map();
  for (const f of files) {
    const k = classify(f);
    if (k) kinds.set(f, k);
  }
  for (const f of gitIgnored(root, files.filter((x) => kinds.get(x) === 'skill'))) kinds.set(f, 'doc');

  let mapMd = '';
  try { mapMd = readFileSync(join(root, 'docs/MAP.md'), 'utf8'); } catch { /* no signpost: everything is unmapped */ }
  const { areas, areaOf } = parseAreas(mapMd, files);

  // One owner per file. The "Documentation links" row of the ownership table claims everything under
  // docs/, so it would take the harness documents too. The harness keeps its own three documents:
  // they are the rules, not anonymous documentation. The area holds exactly those three; the page
  // code and the test the table row names belong to their own concerns.
  const harnessDocs = HARNESS_FILES.map((f) => f.rel).filter((rel) => files.includes(rel));
  let harnessArea = areas.find((a) => a.name === HARNESS_AREA);
  if (!harnessArea) { harnessArea = { name: HARNESS_AREA, label: shortLabel(HARNESS_AREA), files: [] }; areas.push(harnessArea); }
  harnessArea.files = harnessDocs.slice();
  for (const rel of harnessDocs) {
    areaOf.set(rel, HARNESS_AREA);
    for (const a of areas) if (a !== harnessArea) a.files = a.files.filter((x) => x !== rel);
  }

  // The skills: an agent capability package. Today that is the reporter plugin (and any other plugin dir).
  const skillDirs = new Map();
  for (const f of files) {
    const m = /^(claude-plugin\/[^/]+)\//.exec(f);
    if (m) {
      if (!skillDirs.has(m[1])) skillDirs.set(m[1], []);
      skillDirs.get(m[1]).push(f);
    }
  }

  const routines = parseRoutines(root, files);
  const nodes = [];
  const links = [];
  const addNode = (id, kind, extra = {}) => {
    if (nodes.some((n) => n.id === id)) return null;
    const rel = extra.path || id;
    let changed = null;
    try { changed = new Date(statSync(join(root, rel)).mtimeMs).toISOString(); } catch { /* a virtual node (a skill) has no file */ }
    const node = {
      id,
      kind,
      layer: LAYER_OF[kind],
      label: extra.label || basename(rel),
      area: extra.area || areaOf.get(rel) || '',
      path: extra.path || null,
      note: extra.note || '',
      changed,
      degree: 0,
    };
    nodes.push(node);
    return node;
  };
  const addLink = (s, t, how) => {
    if (!s || !t || s === t) return;
    // an edge always has two ends: a file that the walk skipped still gets a node, so the picture never
    // shows a line to nothing
    if (!nodes.some((n) => n.id === s)) addNode(s, 'module', { path: s });
    if (!nodes.some((n) => n.id === t)) addNode(t, 'module', { path: t });
    if (links.some((l) => l.s === s && l.t === t && l.how === how)) return;
    links.push({ s, t, how });
  };

  // 1. every file first, so a file that a routine or a skill links to keeps its own kind
  const texts = new Map();
  const readText = (f) => {
    if (!texts.has(f)) { try { texts.set(f, readFileSync(join(root, f), 'utf8')); } catch { texts.set(f, ''); } }
    return texts.get(f);
  };
  for (const f of files) {
    const kind = kinds.get(f);
    if (!kind) continue;
    if (kind === 'skill') {
      const text = readText(f);
      const md = basename(f) === 'SKILL.md';
      // a YAML definition has no frontmatter fence: it is read as if the whole file were one
      addNode(f, kind, { path: f, area: PROJECT_SKILL_AREA, label: md ? basename(dirname(f)) : basename(f, extname(f)), note: skillDescription(md ? text : `---\n${text}\n---`) });
      continue;
    }
    const isCode = CODE_EXT.has(extname(f));
    addNode(f, kind, { path: f, area: areaOf.get(f) || '', note: isCode ? headNote(f, root) : '' });
  }

  // 2. the routines: a timer and the service it fires, and the script the service runs
  for (const r of routines) {
    addNode(r.unit, 'routine', { path: r.unit, label: r.unit.replace(/^systemd\//, ''), note: `${r.description}${r.schedule ? ` · ${r.schedule}` : ''}` });
    if (r.service) addLink(r.unit, r.service, 'runs');
    if (r.target) addLink(r.unit, r.target, 'runs');
  }

  // 3. the root of the map: the repository itself, the one thing every file belongs to
  addNode(ROOT_ID, 'root', { path: null, label: 'mycodebox', area: 'the repository', note: 'this checkout' });

  // 3b. the harness: the documents that govern how an agent works here, and the checkout they govern
  addNode(HARNESS_ID, 'harness', { path: null, label: HARNESS_LABEL, area: HARNESS_AREA, note: HARNESS_NOTE });
  addLink(HARNESS_ID, ROOT_ID, 'governs');
  for (const f of HARNESS_FILES) if (files.includes(f.rel)) addLink(HARNESS_ID, f.rel, 'governs');

  // 4. the skills: a plugin directory and the files it ships
  for (const [dir, owned] of skillDirs) {
    addNode(dir, 'skill', { label: basename(dir), note: `${owned.length} files`, area: 'skills' });
    for (const f of owned) { addNode(f, kinds.get(f) || 'module', { area: 'skills' }); addLink(dir, f, 'ships'); }
  }

  // 4b. the skills the agents actually have: the capability packages in the agent home, outside this
  // checkout. The map walks the tree, so it never saw them: the Skills column was one repo plugin. They
  // are read from the home folder, and the edges are the repo files each SKILL.md names.
  const agentSkills = skills ? readAgentSkills({ home, files }) : [];
  if (agentSkills.length) {
    let skillArea = areas.find((a) => a.name === SKILL_AREA);
    if (!skillArea) { skillArea = { name: SKILL_AREA, label: shortLabel(SKILL_AREA), files: [] }; areas.push(skillArea); }
    for (const s of agentSkills) {
      addNode(s.id, 'skill', { label: s.name, note: s.note, area: SKILL_AREA, path: null });
      for (const rel of s.uses) addLink(s.id, rel, 'uses');
    }
  }

  // 4c. the skills of the repository: one area holds them, and each links to the files it names
  const projectSkills = files.filter((f) => kinds.get(f) === 'skill');
  if (projectSkills.length) {
    for (const a of areas) a.files = a.files.filter((f) => kinds.get(f) !== 'skill');
    areas.push({ name: PROJECT_SKILL_AREA, label: PROJECT_SKILL_AREA, files: projectSkills });
    for (const f of projectSkills) for (const rel of skillUses(readText(f), files)) addLink(f, rel, 'uses');
  }

  // 5. the imports between the files
  for (const f of files) {
    const kind = kinds.get(f);
    if (!kind || !CODE_EXT.has(extname(f))) continue;
    for (const target of importsOf(f, readText(f), files)) addLink(f, target, 'imports');
  }

  // 4. the tests cover the modules they import (or the one their name says)
  for (const f of files) {
    if (kinds.get(f) !== 'test') continue;
    const imports = importsOf(f, readText(f), files);
    for (const target of coveredBy(f, imports, files)) addLink(f, target, 'covers');
  }

  // 5. the docs document the files they name
  const codeFiles = files.filter((f) => ['module', 'script', 'view', 'test'].includes(kinds.get(f)) && f !== 'package.json');
  const byBase = new Map();
  for (const f of codeFiles) { const b = basename(f); if (!byBase.has(b)) byBase.set(b, []); byBase.get(b).push(f); }
  const index = {
    resolve(tok) {
      const t = tok.replace(/^['"`]|['"`]$/g, '');
      if (!t) return null;
      if (codeFiles.includes(t)) return t;
      const b = basename(t);
      const hits = byBase.get(b);
      return hits && hits.length === 1 ? hits[0] : null;
    },
  };
  for (const f of files) {
    if (kinds.get(f) !== 'doc') continue;
    const found = mentions(f, readText(f), index);
    const kept = [...found.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, maxDocLinks);
    for (const [target] of kept) addLink(f, target, 'documents');
  }

  // 6. degrees, so the card can say how central a node is
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const l of links) {
    const s = byId.get(l.s), t = byId.get(l.t);
    if (!s || !t) continue;
    s.degree++; t.degree++;
  }

  const byKind = {};
  const byArea = {};
  for (const n of nodes) {
    byKind[n.kind] = (byKind[n.kind] || 0) + 1;
    const a = n.area || '(not in MAP.md)';
    byArea[a] = (byArea[a] || 0) + 1;
  }
  return {
    generatedAt: new Date(now).toISOString(),
    areas: areas.map((a) => ({ name: a.name, label: a.label, files: a.files.length })),
    nodes,
    links,
    stats: { nodes: nodes.length, links: links.length, byKind, byArea },
  };
}
