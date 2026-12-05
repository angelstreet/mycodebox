// Auto ship (owner 2026-12-05, session cliboard-verlay): a low-risk change has no integration step for the agent. The agent commits,
// pushes and ends `STATUS: done`; on that stop the harness files the lane request itself. The lane merges and deploys in the background, and
// tells the session nothing unless the change comes back (integration-notify.js: a routine merged / deployed result never wakes a
// session that said done). Before this, a one-line CSS fix asked `integrate request`, ended `waiting`, then was woken four times about
// a dashboard restart a `public/` file never needs (server.js serveStatic reads public/ from disk on every request).
// A protected file or a risky operation keeps the agent's own `integrate request` (AGENTS.md "Integration lane"): this module never files one.
// Switch: manager.json `autoShip` "live" (default) | "dry" (journal only) | "off"; repos: manager.json `autoShipRepos` (default ["mycodebox"]).
import { sensitivePath, laneControlPath, isRuntimeDoc, isDocFile } from './merge-policy.js';

export const DEFAULT_AUTO_SHIP_REPOS = ['mycodebox'];
export const autoShipModeOf = (v) => (v === 'dry' || v === 'off' ? v : 'live');

const TEST_RE = /^(?:tests?)\//;
// the agents' own rules in this repo: a change there changes how every session works, so it keeps the agent's integration step
const AGENT_RULES_RE = /^(?:AGENTS\.md|CLAUDE\.md|[\w-]*instructions\.md|docs\/(?:[\w-]*RULES?[\w-]*|REFERENCE|CONTRACT|STATUS-TABLE)\.md|\.claude\/.*|claude-plugin\/.*)$/;
const PUBLIC_RE = /^public\//;

// Pure. files: repo-relative paths changed on the branch (vs the target); serverImports: public/ files the server itself imports
// (a change there needs a restart and can change a harness check, e.g. public/reader-summary.js in done-check.js).
// -> { low: true } | { low: false, why: '<file>: <reason>' }
export function lowRiskOf(files, { serverImports = [] } = {}) {
  const list = (files || []).map(String).filter(Boolean);
  if (!list.length) return { low: false, why: 'no changed files' };
  const imported = new Set(serverImports.map((f) => String(f).replace(/^\.\//, '')));
  for (const f of list) {
    const s = sensitivePath(f);
    if (s) return { low: false, why: `${f}: ${s}` };
    const lc = laneControlPath(f, DEFAULT_AUTO_SHIP_REPOS);
    if (lc) return { low: false, why: `${f}: ${lc}` };
    if (isRuntimeDoc(f) || AGENT_RULES_RE.test(f)) return { low: false, why: `${f}: agent rules` };
    if (imported.has(f)) return { low: false, why: `${f}: loaded by the server` };
    if (PUBLIC_RE.test(f) || TEST_RE.test(f) || isDocFile(f)) continue;
    return { low: false, why: `${f}: server or script code` };
  }
  return { low: true };
}

// Pure. `git grep` lines of `from './public/x.js'` / import('./public/x.js') -> ['public/x.js', ...]
export function serverImportsOf(grepOut) {
  const out = new Set();
  for (const m of String(grepOut || '').matchAll(/['"]\.\/(public\/[\w./-]+)['"]/g)) out.add(m[1]);
  return [...out];
}

// git: (cwd, args) => stdout (throws on a non-zero exit); repoForCwd: async cwd => repo key | null; requests: () => lane requests (newest first);
// enqueue: (input) => { id }; mode: () => 'live'|'dry'|'off'; repos: () => [repo keys]; record: (journal entry) => void.
export function createAutoShip({ git, repoForCwd, requests = () => [], enqueue, mode = () => 'live', repos = () => DEFAULT_AUTO_SHIP_REPOS, record = () => {}, log = () => {} } = {}) {
  const tried = new Map();   // `${repo}:${branch}:${head}` -> at: one attempt per pushed head per process (the lane record covers restarts)

  // -> { filed: id } | { skipped: reason } ; never throws
  async function check({ name, cwd }) {
    const m = mode();
    if (m === 'off') return { skipped: 'off' };
    if (!cwd) return { skipped: 'no cwd' };
    try {
      const repo = await repoForCwd(cwd);
      if (!repo || !repos().includes(repo)) return { skipped: `repo ${repo || '?'} not on auto ship` };
      const branch = (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      if (!branch || branch === 'HEAD' || branch === 'main' || branch === 'master') return { skipped: `branch ${branch || '?'}` };
      if ((await git(cwd, ['status', '--porcelain', '--untracked-files=no'])).trim()) return { skipped: 'uncommitted tracked files' };
      await git(cwd, ['fetch', '-q', 'origin', 'main', branch]).catch(() => {});
      const head = (await git(cwd, ['rev-parse', 'HEAD'])).trim();
      const remote = (await git(cwd, ['rev-parse', `origin/${branch}`]).catch(() => '')).trim();
      if (remote !== head) return { skipped: 'not pushed' };
      if (!Number((await git(cwd, ['rev-list', '--count', `origin/main..${head}`])).trim())) return { skipped: 'already on main' };
      const key = `${repo}:${branch}:${head}`;
      if (tried.has(key)) return { skipped: 'already tried' };
      const lane = (requests() || []).filter((r) => r.repo === repo && r.branch === branch);
      if (lane.some((r) => r.state === 'queued' || r.state === 'running')) return { skipped: 'in the lane' };
      if (lane.some((r) => r.branchSha === head)) return { skipped: 'this head was already sent' };
      const files = (await git(cwd, ['diff', '--name-only', `origin/main...${head}`])).split('\n').map((s) => s.trim()).filter(Boolean);
      const imports = serverImportsOf(await git(cwd, ['grep', '-h', '-E', "['\"]\\./public/", head, '--', '*.js', ':!public/**', ':!test/**']).catch(() => ''));
      const risk = lowRiskOf(files, { serverImports: imports });
      if (!risk.low) { record({ type: 'auto_ship_skip', session: name, repo, branch, head, why: risk.why }); return { skipped: `risky: ${risk.why}` }; }
      tried.set(key, Date.now());
      if (tried.size > 500) tried.delete(tried.keys().next().value);
      if (m === 'dry') { record({ type: 'auto_ship_dry', session: name, repo, branch, head, files: files.slice(0, 20) }); return { skipped: 'dry' }; }
      const out = enqueue({ repo, branch, session: name, worktree: cwd, sha: head, by: 'auto-ship', note: 'auto ship: low-risk change, filed by the harness on STATUS done' });
      record({ type: 'auto_ship', session: name, repo, branch, head, id: out?.id || null, files: files.slice(0, 20) });
      return { filed: out?.id || null };
    } catch (e) {
      log({ type: 'auto_ship_failed', session: name, error: String(e?.message || e).slice(0, 200) });
      return { skipped: `error: ${String(e?.message || e).slice(0, 120)}` };
    }
  }
  return { check };
}
