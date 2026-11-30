// Where a request that looks like the dashboard really came from. Browser headers are text any script can send (2026-11-30: a copied
// user agent and Origin closed a money question). The connection is not: a program on this host connects from one of the host's own
// addresses as its own user. So the owner's screen is another machine, or a root-run proxy (Tailscale Serve) passing on one.
// This stops a script on this host that imitates the dashboard. It is no login: root, another machine allowed to reach the
// dashboard, or a program that edits the state files directly is not stopped.
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { isLoopback } from './reporter.js';

const bare = (a) => String(a || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '').replace(/%.*$/, '');
export const hostAddresses = () => new Set(Object.values(networkInterfaces()).flat().filter(Boolean).map((i) => bare(i.address)));

// GHOSTY_OWNER_LOCAL: `refuse` | `allow` a dashboard on this host to answer as the owner. Unset: refused once the server listens
// beyond loopback or is reached through a proxy; a plain local install (loopback, browser on the same machine) keeps working.
export const localRule = (value) => (['allow', 'refuse'].includes(value) ? value : 'auto');

// Pure given its readers. The uids that own the client end of this connection, from /proc/net/tcp and tcp6. null: cannot be read.
export function peerUids(clientPort, serverPort, read = (f) => readFileSync(f, 'utf8')) {
  const uids = [];
  let readAny = false;
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text; try { text = read(f); } catch { continue; }
    readAny = true;
    for (const line of text.split('\n').slice(1)) {
      const c = line.trim().split(/\s+/);
      if (c.length > 7 && c[3] === '01' && parseInt(c[1].split(':')[1], 16) === clientPort && parseInt(c[2].split(':')[1], 16) === serverPort) uids.push(Number(c[7]));
    }
  }
  return readAny ? uids : null;
}

// -> { ok, why }. `req`: { remoteAddress, remotePort, localPort, headers }.
export function ownerPeer(req, { rule = 'auto', loopbackOnly = false, own = hostAddresses(), uids = peerUids } = {}) {
  if (rule === 'allow') return { ok: true, why: 'same-host dashboards allowed' };
  const local = (a) => isLoopback(a) || own.has(bare(a));
  if (!local(req.remoteAddress)) return { ok: true, why: 'another machine' };
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (rule === 'auto' && loopbackOnly && !forwarded.length) return { ok: true, why: 'local install' };
  const found = uids(req.remotePort, req.localPort);
  if (!found?.length) return { ok: false, why: 'a connection from this host whose user cannot be read' };
  if (found.some((u) => u !== 0)) return { ok: false, why: 'sent by a program on this host, not by a proxy for the owner' };
  if (!forwarded.length) return { ok: false, why: 'from this host with no forwarded client address' };
  if (forwarded.some(local)) return { ok: false, why: 'forwarded for this host itself' };
  return { ok: true, why: 'root-run proxy for another machine' };
}
