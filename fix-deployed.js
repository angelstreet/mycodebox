// Is a bug's fix really deployed? (2026-11-29: bug records stayed "Fixed (pending deploy)" after the deploy.) Read by
// `found-bug --resolve`, which closes the repo's bug record only on a yes. Confirmed = an integration request that CARRIED the
// fix (its branch tip is the fix, or its merge brought it in) ended `deployed` and has no host restart still waiting. A later
// deploy of another scope does not count: it may not have touched the part that was fixed.
const INT_ID = /^int-[0-9a-f]+$/i;

// requests: the lane's own shape, newest first. fullSha(ref) -> 40 hex | ''. isAncestor(a, b) -> bool (a is in b's history).
// liveOf(request) -> { state } | null. -> { closable: true, sha, id, version } | { closable: false, why }
export async function confirmDeployed({ commit, requests, fullSha, isAncestor, liveOf = async () => null }) {
  const asked = String(commit || '').trim();
  const no = (why) => ({ closable: false, why });
  let ref = asked;
  if (INT_ID.test(asked)) {
    const r = requests.find((x) => x.id === asked);
    if (!r) return no(`no integration ${asked} for this repository`);
    if (!r.branchSha) return no(`integration ${asked} is ${r.state}: nothing of it is merged`);
    ref = r.branchSha;
  } else if (!/^[0-9a-f]{7,40}$/i.test(ref)) return no('--commit is not a git sha or an integration id');
  const sha = await fullSha(ref);
  if (!sha) return no(`commit ${ref.slice(0, 12)} is not in the integration clone of this repository`);
  let carrier = null;
  for (const r of requests) {
    let carries = r.branchSha === sha;
    if (!carries && r.mergeSha && r.targetBase) carries = (await isAncestor(sha, r.mergeSha)) && !(await isAncestor(sha, r.targetBase));
    if (!carries) continue;
    if (r.state === 'deployed') {
      const live = await liveOf(r);
      if (live?.state === 'pending') return no(`integration ${r.id} is deployed but not live yet (a host restart is waiting)`);
      return { closable: true, sha, id: r.id, version: String(r.deployed?.version || '') };
    }
    carrier = carrier || r;   // the newest one that did not get there names the reason
  }
  return no(carrier ? `integration ${carrier.id} carries it and is ${carrier.state}, not deployed` : 'no integration request carries it yet');
}
