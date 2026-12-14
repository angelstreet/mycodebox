// Platforms view model (TASK-44): who holds which lease, deploy-wait signals, chip text. Pure: used by server.js and the page.
// A lease belongs to a session iff its agent names one (case- and punctuation-insensitive, or a unique long prefix): the usual
// form is `<machine>:<tmux session name>`, where <machine> is `codebox` or this machine's hostname. Agents should use
// AGENT="codebox:$(tmux display-message -p '#S')" (see the deploy skill). A holder that names a session without the machine
// prefix is a session too (holderSession): vpt-lease accepts that (it warns, it does not refuse).

const PENDING = ['awaiting-approval', 'queued'];            // a deploy waiting for the platform; `running` already owns it
const ACTIVE = ['awaiting-approval', 'queued', 'running'];

export const machinesOf = (hostname) => {
  const m = new Set(['codebox']);
  const h = String(hostname || '').toLowerCase().split('.')[0];
  if (h) m.add(h);
  return m;
};

// Tolerant name form: case, dashes, underscores and dots do not matter (TASK-28-videos == TASK28-videos).
export const normName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const PREFIX_MIN = 8;   // a shorter normalised name must be at least this long to match as a prefix (TASK28-videos <-> TASK-28-videos-sw)

// The part after `<machine>:` when the machine is one of ours, else null.
export function agentLocalName(agent, machines) {
  const a = String(agent || '');
  const i = a.indexOf(':');
  if (i <= 0 || !machines.has(a.slice(0, i).toLowerCase())) return null;
  return a.slice(i + 1) || null;
}

// The session a name means: exact (case-insensitive) first, then the same name ignoring punctuation,
// then a unique prefix match either way (the shorter side >= 8 characters, so `qualiai` does not match `qualiai-pipeline`).
function matchSession(rest, sessionNames, strict = false) {
  const want = rest.toLowerCase();
  const exact = sessionNames.find((n) => n === rest) ?? sessionNames.find((n) => n.toLowerCase() === want);
  if (exact) return exact;
  const w = normName(rest);
  if (!w) return null;
  const same = sessionNames.filter((n) => normName(n) === w);
  if (same.length === 1) return same[0];
  if (same.length > 1) return null;
  if (strict) return null;   // destructive callers (release of a lease): irtoy-ours2 is not the ended session irtoy-ours
  const pre = sessionNames.filter((n) => { const x = normName(n); return x && Math.min(x.length, w.length) >= PREFIX_MIN && (x.startsWith(w) || w.startsWith(x)); });
  return pre.length === 1 ? pre[0] : null;
}

// session name for an agent id of one of our machines (`<machine>:<session>`), or null.
export function agentSession(agent, sessionNames, machines) {
  const rest = agentLocalName(agent, machines);
  if (!rest) return null;
  return matchSession(rest, sessionNames);
}

// The session a lease holder names: `codebox:<session>` (our machines) or a bare session name. Another machine's
// prefix (`mac:`, another host) is never a session here.
export function holderSession(agent, sessionNames, machines, { strict = false } = {}) {
  const a = String(agent || '');
  if (a.indexOf(':') <= 0) return matchSession(a, sessionNames, strict);   // no machine prefix: the whole id is the name
  const local = agentLocalName(a, machines);
  return local ? matchSession(local, sessionNames, strict) : null;
}

// Every session name the agent could mean (exact, normalised or by prefix): more than one is ambiguous, not "none".
export function agentSessionCandidates(agent, sessionNames, machines) {
  const rest = agentLocalName(agent, machines);
  if (!rest) return [];
  const w = normName(rest);
  return sessionNames.filter((n) => n === rest || n.toLowerCase() === rest.toLowerCase() || (w && normName(n) === w)
    || (w && normName(n) && Math.min(normName(n).length, w.length) >= PREFIX_MIN && (normName(n).startsWith(w) || w.startsWith(normName(n)))));
}

// Does a deploy of this scope disturb a lease on res? Same table as vpt-lease scope_touches.
export function scopeTouches(scope, res) {
  if (res === '*' || scope === 'server' || scope === 'server+frontend' || scope === 'full') return true;
  if (scope === 'frontend') return res === 'frontend';
  return res !== 'frontend';
}
// A queued / awaiting-approval deploy on this env that the lease is in the way of.
export function blocksDeploy(lease, deploys) {
  return (deploys || []).some((d) => PENDING.includes(d.state) && d.env === lease.env && scopeTouches(d.scope, lease.resource));
}

const slim = (l, deploys) => ({ id: l.id, env: l.env, resource: l.resource, ...(l.deviceName ? { deviceName: l.deviceName } : {}), agent: l.agent, ttlLeftMin: l.ttlLeftMin, purpose: l.purpose || '', blocksDeploy: blocksDeploy(l, deploys) });

// the resources a session holds: [{env, resource, ttlLeftMin, purpose, blocksDeploy}]
export function holdingsOf(session, leases, deploys, sessionNames, machines) {
  return (leases || []).filter((l) => agentSession(l.agent, sessionNames, machines) === session)
    .map((l) => slim(l, deploys)).sort((a, b) => a.env.localeCompare(b.env) || a.resource.localeCompare(b.resource));
}

// "pi1/stb4" for "vpt-pi1/stb4", the device's VPT name instead of its id when known ("pi1/Phone A"); the env name stands for "*"
export const shortResource = (l) => {
  if (l.resource === '*') return l.env;
  const s = l.resource.replace(/^(vpt-|host-)/, '');
  return l.deviceName ? `${s.split('/')[0]}/${l.deviceName}` : s;
};
// Free text (a deployment's title, a lease purpose) with every "<host>/<deviceN>" it holds written with the device's VPT name, long or short
// host form (owner 2026-12-01: "all bars must show device name not device id"). Display only; names: {"<host>/<deviceN>": name}; an unknown one stays.
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function nameDevices(text, names) {
  let out = String(text ?? '');
  if (!out.includes('/')) return out;
  for (const [id, name] of Object.entries(names || {})) {
    const [host, dev] = id.split('/');
    if (!dev || !name) continue;
    const short = host.replace(/^(vpt-|host-)/, '');
    // a "(S7) " right before it would then say the name twice
    const re = new RegExp(`(?:\\(${reEsc(name)}\\) )?(?<![\\w-])(?:${reEsc(host)}|${reEsc(short)})/${reEsc(dev)}(?!\\w)`, 'g');
    out = out.replace(re, () => `${short}/${name}`);
  }
  return out;
}
// the sessions holding these leases, each once, in first-seen order
export const holderName = (l) => l.holder || String(l.agent || '').replace(/^[^:]*:/, '') || 'unknown';
export const leaseHolders = (leases) => [...new Set((leases || []).map(holderName))].join(' \u00b7 ');
// a commit id is cut to 7 characters in the alert row (the full one stays in the tooltip); branch names pass through
export const shortRef = (ref) => (/^[0-9a-f]{12,40}$/i.test(String(ref || '')) ? String(ref).slice(0, 7) : String(ref || ''));
export function ttlText(min) {
  if (min == null || isNaN(min)) return '';
  if (min < 1) return '<1m';
  if (min < 60) return `${min}m`;
  return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
}
// "🔒 pi1/stb4 · 1h40" (+1 when more); the one that blocks a deploy, else the soonest to expire, leads. null = no chip.
export function chipModel(holdings) {
  if (!holdings || !holdings.length) return null;
  const first = [...holdings].sort((a, b) => (b.blocksDeploy - a.blocksDeploy) || ((a.ttlLeftMin ?? 1e9) - (b.ttlLeftMin ?? 1e9)))[0];
  const blocks = holdings.some((h) => h.blocksDeploy);
  const t = ttlText(first.ttlLeftMin);
  const more = holdings.length > 1 ? ` +${holdings.length - 1}` : '';
  return { text: `\u{1F512} ${shortResource(first)}${t ? ` · ${t}` : ''}${more}${blocks ? ' · blocks deploy' : ''}`, blocks, env: first.env, resource: first.resource };
}

// 'waiting_deploy' is the rules' name for every other STATUS waiting too (a quota reset, a peer, a named time): words say "deploy" only when
// the stop does (2026-12-01: a quota-reset wait read "waits for a deploy"). A stop with no text keeps the case's word.
export const saysDeploy = (stall) => !!stall?.deployHint?.id || !stall?.question || /deploy|restart|update_core/i.test(stall.question);

// Is this session blocked on a deploy? null, or { kind: requested|waiter|said, id, state, env, blocking[], text }.
export function deployWaitOf(session, { deploys = [], waiters = [], stall = null, sessionNames, machines }) {
  const mine = (a) => agentSession(a, sessionNames, machines) === session;
  const req = deploys.filter((d) => ACTIVE.includes(d.state) && mine(d.agent)).sort((a, b) => a.created - b.created)[0];
  if (req) {
    const blocking = (req.blocking || []).map((l) => `${shortResource(l)}${l.agent ? ` (${l.agent})` : ''}`);
    const stateTxt = req.state === 'awaiting-approval' ? 'awaiting your approval' : req.state;
    return { kind: 'requested', id: req.id, state: req.state, env: req.env, blocking,
      text: `requested deploy #${req.id} (${stateTxt}${blocking.length ? `, blocked by ${blocking.join(', ')}` : ''})` };
  }
  const w = waiters.find((x) => mine(x.agent));
  if (w) {
    const d = deploys.find((x) => ACTIVE.includes(x.state) && (w.deployId ? x.id === w.deployId : x.env === w.env));
    return { kind: 'waiter', id: d?.id || w.deployId || '', state: d?.state || '', env: d?.env || w.env, blocking: [],
      text: d ? `waiting on deploy #${d.id}` : 'waiting on a deploy' };
  }
  if (stall && stall.case === 'waiting_deploy' && saysDeploy(stall)) return { kind: 'said', id: '', state: '', env: '', blocking: [], text: 'said it waits for a deploy' };
  return null;
}
