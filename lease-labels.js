// What the owner reads on a lease (owner 2026-11-29: "i want to see the name of the session holding the lease", "the device name not
// device id"): `holder` is the session behind it and `deviceName` the VPT name of its device. Both are display only; `agent` and
// `resource` stay the identity every rule matches on.
// A deploy's own lease is held by the runner, so its holder is whoever asked for that deploy: the lane requests that carry its id
// (several when coalesced), else the deploy entry's agent.
const strip = (agent) => String(agent || '').replace(/^[^:]*:/, '');

export function holderOf(lease, { deploys = [], laneRequests = [] } = {}) {
  const agent = String(lease?.agent || '');
  const id = lease?.deploy_id || lease?.deployId || (/^deploy (\S+)$/.exec(String(lease?.purpose || '')) || [])[1] || null;
  if (id && (lease.system || agent.startsWith('manager:'))) {
    const lane = laneRequests.filter((r) => String(r.deployId || '') === String(id));
    const names = [...new Set(lane.map((r) => r.session || r.forSession || r.mac).filter(Boolean))];
    if (names.length) return names.join(', ');
    const asked = String(deploys.find((d) => String(d.id) === String(id))?.agent || '');
    const viaLane = /^integration:(.+)$/.exec(asked);
    const req = viaLane && laneRequests.find((r) => r.id === viaLane[1]);
    if (req?.session || req?.mac) return req.session || req.mac;
    if (asked && !asked.startsWith('manager:')) return strip(asked);
  }
  return strip(agent) || 'unknown';
}

export const labelLease = (lease, { names = {}, ...ctx } = {}) => {
  const deviceName = names[lease.resource] || null;
  // the Leases view's rows carry a list: each entry is labelled "<host>/<device name>", an unknown one stays as it is
  const resourceNames = lease.resources?.some((r) => names[r]) ? lease.resources.map((r) => (names[r] ? `${r.split('/')[0]}/${names[r]}` : r)) : null;
  return { ...lease, holder: holderOf(lease, ctx), ...(deviceName ? { deviceName } : {}), ...(resourceNames ? { resourceNames } : {}) };
};
