// Auto ship (owner 2026-12-05, session cliboard-verlay; every mycodebox change, owner 2026-12-06, session codebox-integration-gate):
// a change has no integration step for the agent. The agent commits, pushes and ends `STATUS: done`; on that stop the harness files the
// lane request itself. The lane merges and deploys in the background, and tells the session nothing unless the change comes back
// (integration-notify.js: a routine merged / deployed result never wakes a session that said done). Before this, a one-line CSS fix
// asked `integrate request`, ended `waiting`, then was woken four times about a dashboard restart a `public/` file never needs
// (server.js serveStatic reads public/ from disk on every request), and every server-code change paid the same waiting turn
// (owner 2026-12-06: "when there is nothing to approve, no gate, the agent must commit, merge and done, without AI there").
// The lane keeps its own gates (merge-policy.js): a change that touches none of them merges without a word, one that hits a gate (a
// secret, a migration, a sudoers or systemd file, a CI/deploy/infra path, a lane-control or guard/auth file) is read by the AI
// approver chain before it merges and the owner decides when no reviewer passes. This module never files a request for another repo,
// and never decides what is gated: the gate list is computed here only to name it in the request note.
// Switch: manager.json `autoShip` "live" (default) | "dry" | "off"; repos: manager.json `autoShipRepos` (default ["mycodebox"]).
// Docs only (owner 2026-12-14, session task327-offline-map): a repo on `autoShipDocsRepos` (default ["virtualpytest"]) gets its lane
// request from the harness only when every changed file is a plain doc (docsOnlyOf). A task document committed there used to end
// `STATUS: done`, be sent back by the done check ("git disagrees"), and pay a second turn to file a request that deploys nothing.
// A change with any code in it is still the agent's own `integrate request`, with its deploy scope.
import { sensitivePath, laneControlPath, isRuntimeDoc, isDocFile } from './merge-policy.js';

export const DEFAULT_AUTO_SHIP_REPOS = ['mycodebox'];
export const DEFAULT_AUTO_SHIP_DOCS_REPOS = ['virtualpytest'];
export const autoShipModeOf = (v) => (v === 'dry' || v === 'off' ? v : 'live');

const TEST_RE = /^(?:tests?)\//;
// the agents' own rules in this repo: a change there changes how every session works
const AGENT_RULES_RE = /^(?:AGENTS\.md|CLAUDE\.md|[\w-]*instructions\.md|docs\/(?:[\w-]*RULES?[\w-]*|REFERENCE|CONTRACT|STATUS-TABLE)\.md|\.claude\/.*|claude-plugin\/.*)$/;
const PUBLIC_RE = /^public\//;

// Pure. A cosmetic change (public/, docs/, test/ only) owes no bug record (done-check.js, owner 2026-12-05: a CSS nudge was woken for
// one). This is not the ship filter any more (owner 2026-12-06): every mycodebox change goes out through auto ship, whatever it touches.
// -> boolean
export function cosmeticOf(files) {
  const list = (files || []).map(String).filter(Boolean);
  if (!list.length) return false;
  for (const f of list) {
    if (sensitivePath(f)) return false;
    if (laneControlPath(f, DEFAULT_AUTO_SHIP_REPOS)) return false;
    if (isRuntimeDoc(f) || AGENT_RULES_RE.test(f)) return false;
    if (PUBLIC_RE.test(f) || TEST_RE.test(f) || isDocFile(f)) continue;
    return false;
  }
  return true;
}

// Pure. Every changed file is a plain doc: no runtime doc, no agent rule, no secret path, no lane-control file. -> boolean
export function docsOnlyOf(files, names = DEFAULT_AUTO_SHIP_DOCS_REPOS) {
  const list = (files || []).map(String).filter(Boolean);
  return list.length > 0 && list.every((f) => isDocFile(f) && !isRuntimeDoc(f) && !AGENT_RULES_RE.test(f) && !sensitivePath(f) && !laneControlPath(f, names));
}

// Pure. The gates a change touches (the lane's own floors, merge-policy.js): a secret/credential path, a migration, sudoers, a systemd
// unit, a CI/deploy/infra path, a lane-control file, a guard/auth file. A change that touches none of them merges without a word.
// -> [{ kind, file }]
export function gatesOf(files, names = DEFAULT_AUTO_SHIP_REPOS) {
  const out = [];
  for (const f of (files || []).map(String).filter(Boolean)) {
    const s = sensitivePath(f);
    if (s) out.push({ kind: s, file: f });
    const lc = laneControlPath(f, names);
    if (lc) out.push({ kind: lc, file: f });
  }
  return out;
}

// git: (cwd, args) => stdout (throws on a non-zero exit); repoForCwd: async cwd => repo key | null; requests: () => lane requests (newest first);
// enqueue: (input) => { id }; mode: () => 'live'|'dry'|'off'; repos: () => [repo keys]; record: (journal entry) => void.
export function createAutoShip({ git, repoForCwd, requests = () => [], enqueue, mode = () => 'live', repos = () => DEFAULT_AUTO_SHIP_REPOS, docsRepos = () => DEFAULT_AUTO_SHIP_DOCS_REPOS, record = () => {}, log = () => {} } = {}) {
  const tried = new Map();   // `${repo}:${branch}:${head}` -> at: one attempt per pushed head per process (the lane record covers restarts)

  // -> { filed: id } | { skipped: reason } ; never throws
  async function check({ name, cwd }) {
    const m = mode();
    if (m === 'off') return { skipped: 'off' };
    if (!cwd) return { skipped: 'no cwd' };
    try {
      const repo = await repoForCwd(cwd);
      const docsOnly = !!repo && !repos().includes(repo) && docsRepos().includes(repo);   // this repo ships docs only
      if (!repo || (!repos().includes(repo) && !docsOnly)) return { skipped: `repo ${repo || '?'} not on auto ship` };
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
      if (docsOnly && !docsOnlyOf(files, [repo])) return { skipped: 'not docs only' };
      // the gate list is the lane's own (merge-policy.js): it holds the change for review, this note only names it
      const gates = gatesOf(files, [repo]);
      const gateNote = gates.length ? `gates: ${gates.map((g) => `${g.kind}:${g.file}`).join(', ')}` : 'no gate';
      tried.set(key, Date.now());
      if (tried.size > 500) tried.delete(tried.keys().next().value);
      if (m === 'dry') { record({ type: 'auto_ship_dry', session: name, repo, branch, head, files: files.slice(0, 20), gates }); return { skipped: 'dry' }; }
      const out = enqueue({ repo, branch, session: name, worktree: cwd, sha: head, by: 'auto-ship', note: `auto ship: filed by the harness on STATUS done (${docsOnly ? 'docs only, ' : ''}${gateNote})` });
      record({ type: 'auto_ship', session: name, repo, branch, head, id: out?.id || null, files: files.slice(0, 20), gates });
      return { filed: out?.id || null };
    } catch (e) {
      log({ type: 'auto_ship_failed', session: name, error: String(e?.message || e).slice(0, 200) });
      return { skipped: `error: ${String(e?.message || e).slice(0, 120)}` };
    }
  }
  return { check };
}
