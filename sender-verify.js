// Which name a send is recorded under. `by` is only a claim (2026-11-30, tightened 2026-12-03).
// A local connection (loopback, the TLS port, any address of this host) is walked with `ss` up to the tmux pane it runs in.
// That pane is the sender: it cannot take the owner's name, another session's, or the manager's unless it is a manager session.
// Everyone else keeps a name only when something other than the claim proves it:
//   - the owner's screen (owner-peer.js: the phone or laptop browser, an approved device, a plain local install), or
//   - Tailscale Serve's Tailscale-User-Login, and only when the peer is the local root proxy and the forwarded client is not this host.
// A session on this host that reaches the dashboard through the Serve URL is the proxy's connection, so it is not a pane and not the owner.
// It is recorded as `unnamed` when it claims the owner, the manager, or a live session; a script label (`manager-watch`) stays.
// Root on this box can still pretend to be the proxy. A per-session token would not help: every session runs as the same user and can read it.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import { ACTOR_MAX, DEFAULT_ACTOR, UNNAMED_ACTOR } from './api-extras.js';
import { MANAGER_ACTOR } from './manager-owned.js';

const bare = (a) => String(a || '').replace(/[[\]]/g, '').replace(/%[^:]*/, '').replace(/^::ffff:(?=\d+\.)/i, '');
const low = (s) => String(s).toLowerCase();
const ownAddresses = () => Object.values(networkInterfaces()).flat().map((i) => bare(i?.address));
// This box is every 127/8 address, ::1 and every address of its own interfaces, not just 127.0.0.1 (the tester sent through the others).
const isLocal = (from, to, own) => from === '::1' || from.startsWith('127.') || from === to || own().includes(from);
const headerMap = (headers = {}) => {
  const h = {};
  for (const [k, v] of Object.entries(headers || {})) h[String(k).toLowerCase()] = v;
  return h;
};
const run = async (bin, args) => (await promisify(execFile)(bin, args, { encoding: 'utf8', timeout: 3000 })).stdout;
const parentPid = async (pid) => { const s = await readFile(`/proc/${pid}/stat`, 'utf8'); return Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[1]); };

// -> { session, sessions: [every live name] } for a request from this box whose client sits in a pane, else null. Never throws.
export async function localSender(socket, { exec = run, ppidOf = parentPid, tmux = 'tmux', own = ownAddresses } = {}) {
  try {
    const { remoteAddress, localAddress, remotePort, localPort } = socket;
    const from = bare(remoteAddress);
    if (!from || !remotePort || !isLocal(from, bare(localAddress), own)) return null;
    // both ends of the connection are listed: the caller's is the one whose own port is our remotePort
    const line = String(await exec('ss', ['-Htnp', 'sport', '=', `:${remotePort}`, 'and', 'dport', '=', `:${localPort}`])).split('\n')
      .find((l) => /pid=\d+/.test(l) && bare(l.trim().split(/\s+/)[3]?.replace(/:\d+$/, '')) === from);   // two local addresses can share a port
    let pid = Number(/pid=(\d+)/.exec(line || '')?.[1]);
    if (!pid) return null;
    const panes = new Map(), sessions = [];
    for (const l of String(await exec(tmux, ['list-panes', '-a', '-F', '#{pane_pid} #{session_name}'])).split('\n').filter(Boolean)) {
      const [p, ...name] = l.split(' ');   // a space, not a tab: without a UTF-8 locale tmux prints a tab as `_`
      panes.set(Number(p), name.join(' '));
      sessions.push(name.join(' '));
    }
    for (let d = 0; pid > 1 && d < 30; d++, pid = await ppidOf(pid)) if (panes.has(pid)) return { session: panes.get(pid), sessions };
    return null;
  } catch { return null; }
}

// True when `claimed` is a name someone else already has: the owner, `unnamed`, a mac: row, the manager, or a live session.
export function claimTaken(claimed, { managers = [], sessions = [] } = {}) {
  const c = low(claimed);
  const managerNames = [low(MANAGER_ACTOR), ...managers.map(low)];
  return c === DEFAULT_ACTOR || c === UNNAMED_ACTOR || c.startsWith('mac:') || managerNames.includes(c)
    || (sessions || []).some((s) => low(s) === c || low(s).slice(0, ACTOR_MAX) === c);
}

// The name to record for a caller found in a pane. A session keeps a script label ('manager-watch') and its own name; it never
// gets the owner's, the manager's or another session's. Only a manager session is the manager. No pane: the claim is returned
// unchanged — trustedSender decides that case.
export function recordedSender(claimed, found, { managers = [] } = {}) {
  if (!found?.session) return claimed;
  const c = low(claimed), me = low(found.session), mine = managers.map(low);
  if (c === me) return claimed;
  const managerNames = [low(MANAGER_ACTOR), ...mine];
  if (mine.includes(me) && managerNames.includes(c)) return claimed;
  return claimTaken(claimed, { managers, sessions: found.sessions }) ? found.session.slice(0, ACTOR_MAX) : claimed;
}

// Tailscale Serve's identity headers, or null when they must not be believed.
// Trusted only for a local connection whose peer uid is root (tailscaled) and that carries Tailscale-User-Login.
// `localClient`: the forwarded client is missing or is this host, so a session that curled the Serve URL is not a tailnet user.
// `uids(clientPort, serverPort)` is owner-peer.js peerUids. A user process that sets the header itself has a non-root uid and gets null.
export function serveProxyIdentity({ remoteAddress, localAddress, remotePort, localPort, headers = {} } = {}, { uids = () => null, own = ownAddresses } = {}) {
  const h = headerMap(headers);
  const from = bare(remoteAddress);
  if (!from || !remotePort || !localPort || !isLocal(from, bare(localAddress), own)) return null;
  const login = h['tailscale-user-login'];
  if (typeof login !== 'string' || !login.trim()) return null;
  const found = uids(remotePort, localPort);
  if (!found?.length || found.some((u) => u !== 0)) return null;
  const forwarded = String(h['x-forwarded-for'] || '').split(',').map((s) => bare(s.trim())).filter(Boolean);
  const localClient = !forwarded.length || forwarded.some((a) => isLocal(a, bare(localAddress), own));
  return { login: login.trim().slice(0, 80), localClient };
}

// The name to record, and `claimed` when the request's name was not kept. `via` is the tailnet login when that is what proved it.
// `owner` is the existing owner-screen proof (the phone or laptop browser, an approved device, a plain local install).
// `sessions` null means the live names could not be listed: every claim is dropped. `[]` means there are no live sessions.
export function trustedSender(claimed, found, { managers = [], owner = false, proxy = null, sessions = [], ownerLogins = [] } = {}) {
  if (found?.session) {
    const by = recordedSender(claimed, found, { managers });
    return { by, ...(by !== claimed ? { claimed } : {}) };
  }
  const logins = ownerLogins.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  const remote = proxy && !proxy.localClient ? proxy : null;
  if (owner || (remote && logins.includes(low(remote.login)))) {
    return { by: DEFAULT_ACTOR, ...(remote ? { via: remote.login } : {}), ...(low(claimed) !== DEFAULT_ACTOR ? { claimed } : {}) };
  }
  if (remote) {
    const by = `ts:${remote.login}`.slice(0, ACTOR_MAX);
    return { by, via: remote.login, ...(low(claimed) !== low(by) ? { claimed } : {}) };
  }
  if (sessions == null || claimTaken(claimed, { managers, sessions })) {
    return { by: UNNAMED_ACTOR, ...(low(claimed) !== UNNAMED_ACTOR ? { claimed } : {}) };
  }
  return { by: claimed };
}
