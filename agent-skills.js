// The skills the agents on this host actually have. A skill is a capability package: a folder with a
// SKILL.md. They live in the agent home (~/.claude/skills, ~/.minimax/skills, ~/.codex/skills), not in the
// checkout, so the map reads them from the home folder and never from the tree it walks.
//
// The edges are read from the real file: a skill names the repo files it uses, and only the names that
// exist in this checkout become edges. Nothing is guessed.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const SKILL_AREA = 'Agent skills';
export const SKILL_ROOTS = [
  { agent: 'claude', dir: '.claude/skills' },
  { agent: 'minimax', dir: '.minimax/skills' },
  { agent: 'codex', dir: '.codex/skills' },
];
export const SKILL_ID_PREFIX = 'skill/';

// A repo-relative path in the text of a SKILL.md. The known top folders keep it from matching a word.
const PATH_RE = /(?:^|[\s`'"(])((?:scripts|docs|test|public|orchestration|tasks|server|client|shared)\/[\w./-]+\.[A-Za-z0-9]{1,8})/g;

export function skillDescription(text) {
  const fm = /^---\n([\s\S]*?)\n---/.exec(String(text || ''));
  if (!fm) return '';
  const m = /^description:\s*(.+)$/m.exec(fm[1]);
  if (!m) return '';
  const line = m[1].trim().replace(/^["']|["']$/g, '').replace(/\\(["'])/g, '$1').replace(/\s+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

// The repo files a skill names. Only names that exist in the checkout count, and the list is capped so
// one long skill cannot flood the map.
export function skillUses(text, files, limit = 12) {
  const set = files instanceof Set ? files : new Set(files || []);
  const out = new Set();
  const src = String(text || '');
  PATH_RE.lastIndex = 0;
  let m;
  while ((m = PATH_RE.exec(src))) {
    const rel = m[1];
    if (!set.has(rel)) continue;
    out.add(rel);
    if (out.size >= limit) break;
  }
  return [...out];
}

// Every skill package under the agent roots. `home` is the agent home (the server runs as the owner).
export function readAgentSkills({ home = homedir(), roots = SKILL_ROOTS, files = [] } = {}) {
  const set = files instanceof Set ? files : new Set(files || []);
  const out = [];
  for (const root of roots) {
    const dir = join(home, root.dir);
    let names;
    try { names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { continue; }
    for (const name of names) {
      const file = join(dir, name, 'SKILL.md');
      try { if (!existsSync(file) || !statSync(file).isFile()) continue; } catch { continue; }
      let text = '';
      try { text = readFileSync(file, 'utf8'); } catch { continue; }
      out.push({
        id: `${SKILL_ID_PREFIX}${root.agent}/${name}`,
        name,
        agent: root.agent,
        note: skillDescription(text),
        uses: skillUses(text, set),
      });
    }
  }
  return out;
}
