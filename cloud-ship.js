// Cloud auto ship (owner 2026-12-17, suggestion approved for session cloud-session-permissions): a cloud session cannot reach the lane,
// so its hand-off was by hand (`integrate request claude/<slug> --repo <repo> --mac cloud-<label>`, docs/CLOUD.md). When
// cloud-remote.js reads a cloud session's last STATUS as `done`, codebox files that lane request itself, as auto-ship does for a
// local session. The lane's own gates still decide (a sensitive path is read by the AI approver chain, an owner floor waits for
// the owner), and the result still goes to `<state>/integration/external-results/<id>.txt` plus the manager relay.
// Switch: manager.json `cloudAutoShip` "live" (default) | "dry" | "off". Journal: cloud-ship.jsonl.
// Only the session's own pushed branch is filed: a branch not pushed yet, already on the target, or a head already in
// the lane is skipped, with the reason in the journal. The branch codebox told the session to push (cloud-start's log, `pushBranch`) comes
// first: the API reports the VM's own local branch, which can have another name and never be pushed (2026-12-30, c-20261230-103221: a
// finished change sat unmerged and nothing said why). The external label is `cloud-<label>`, the same cloud-sessions.js History matches.
export const cloudShipModeOf = (v) => (v === 'dry' || v === 'off' ? v : 'live');

const SHA_RE = /^[0-9a-f]{40,64}$/;
const NEXT_BRANCH = new Set(['no cloud branch', 'not a claude/ branch', 'branch not pushed', 'nothing ahead of the target']);
const BRANCH_RE = /^claude\/[A-Za-z0-9._/-]{1,120}$/;

// Pure. One lane label from a cloud-start label (or the branch word), safe for `externalLabel` (the lane sanitises to 60).
export function cloudLabelOf(label, branch) {
  const raw = String(label || '').replace(/^claude\//, '') || String(branch || '').replace(/^claude\//, '');
  const clean = raw.replace(/[^\w.:@-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean ? clean.slice(0, 50) : null;
}

// deps: { repoForUrl: async url => key|null, cloneOf: key => path|null, targetOf: key => name|null, remoteOf: key => name,
//         git: async (cwd, args) => stdout, requests: () => lane list (newest first), enqueue: input => { id },
//         labelOf: branch => label|null, mode: () => 'live'|'dry'|'off', record: entry => void, log: entry => void, now: () => ms }
export function createCloudShip({ repoForUrl, cloneOf, targetOf, remoteOf = () => 'origin', git, requests = () => [], enqueue, labelOf = () => null, mode = () => 'live', record = () => {}, log = () => {}, now = Date.now } = {}) {
  const tried = new Map();   // `${repo}:${branch}:${head}` -> at: one attempt per pushed head per process

  // event: { session (cloud:<label> card), id (cse_...), at, repo, sourceUrl, pushBranch, branch, label } from cloud-remote.js scan.
  // -> { filed: id } | { skipped: reason } ; never throws
  async function check(event = {}) {
    const m = mode();
    if (m === 'off') return { skipped: 'off' };
    const branches = [...new Set([event.pushBranch, event.branch].map((b) => String(b || '').trim()).filter(Boolean))];
    let out = { skipped: 'no cloud branch' }, first = null;
    for (const branch of branches.length ? branches : ['']) {
      out = await checkBranch(event, branch, m);
      first ||= out;
      if (!NEXT_BRANCH.has(out.skipped)) break;   // filed, in the lane, or a reason the other name cannot change
      out = first;
    }
    if (out.skipped && out.skipped !== 'dry') record({ type: 'cloud_ship_skip', session: event.session || null, id: event.id || null, branches, reason: out.skipped });
    return out;
  }

  async function checkBranch(event, branch, m) {
    if (!branch || branch === 'main' || branch === 'master' || branch === 'HEAD') return { skipped: 'no cloud branch' };
    if (!BRANCH_RE.test(branch) || branch.includes('..') || branch.endsWith('/') || branch.endsWith('.lock')) return { skipped: 'not a claude/ branch' };
    if (!event.sourceUrl) return { skipped: 'no repo url' };
    try {
      let repo; try { repo = await repoForUrl(event.sourceUrl); } catch { repo = null; }
      if (!repo) return { skipped: 'repo not on the lane' };
      const clone = cloneOf(repo), target = targetOf(repo), remote = remoteOf(repo) || 'origin';
      if (!clone || !target) return { skipped: 'repo has no clone' };
      const label = cloudLabelOf(event.label || labelOf(branch), branch);
      if (!label) return { skipped: 'no label' };
      // Fetch the pushed branch and the target into the lane's own clone: the cloud VM pushes to GitHub, which codebox reaches here.
      try { await git(clone, ['fetch', '-q', remote, `refs/heads/${branch}:refs/remotes/${remote}/${branch}`, `refs/heads/${target}:refs/remotes/${remote}/${target}`]); }
      catch { return { skipped: 'branch not pushed' }; }
      let head; try { head = String(await git(clone, ['rev-parse', '--verify', `refs/remotes/${remote}/${branch}`])).trim(); } catch { return { skipped: 'branch not pushed' }; }
      if (!SHA_RE.test(head)) return { skipped: 'no head' };
      let ahead; try { ahead = Number(String(await git(clone, ['rev-list', '--count', `refs/remotes/${remote}/${target}..${head}`])).trim()); } catch { return { skipped: 'no target' }; }
      if (!Number.isFinite(ahead) || ahead <= 0) return { skipped: 'nothing ahead of the target' };
      const lane = (requests() || []).filter((r) => r && r.repo === repo && r.branch === branch);
      if (lane.some((r) => r.state === 'queued' || r.state === 'running')) return { skipped: 'in the lane' };
      if (lane.some((r) => r.branchSha === head)) return { skipped: 'this head was already sent' };
      const key = `${repo}:${branch}:${head}`;
      if (tried.has(key)) return { skipped: 'already tried' };
      tried.set(key, now());
      if (tried.size > 500) tried.delete(tried.keys().next().value);
      if (m === 'dry') { record({ type: 'cloud_ship_dry', session: event.session || null, id: event.id || null, repo, branch, head, label, ahead }); return { skipped: 'dry' }; }
      const out = enqueue({ repo, branch, session: null, external: `cloud-${label}`, sha: head, by: 'cloud-ship',
        note: `cloud auto ship: filed by codebox when ${event.session || `cloud:${label}`} ended STATUS done (cloud-${label}, ${ahead} commit${ahead === 1 ? '' : 's'} ahead of ${target})` });
      record({ type: 'cloud_ship', session: event.session || null, id: event.id || null, repo, branch, head, label, ahead, integration: out?.id || null });
      return { filed: out?.id || null };
    } catch (e) {
      log({ type: 'cloud_ship_failed', session: event.session || null, error: String(e?.message || e).slice(0, 200) });
      return { skipped: `error: ${String(e?.message || e).slice(0, 120)}` };
    }
  }
  return { check };
}
