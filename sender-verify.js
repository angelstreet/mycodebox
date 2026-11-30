// Which local tmux session is on the other end of a send? `by` is only a claim (2026-11-30): the connecting process is found with `ss`
// and walked up to a tmux pane. A caller that is no pane's child (the owner's browser through the tailnet proxy, a service, a detached
// job, another box) stays unverified and keeps its claim.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import { ACTOR_MAX, DEFAULT_ACTOR, UNNAMED_ACTOR } from './api-extras.js';
import { MANAGER_ACTOR } from './manager-owned.js';

const bare = (a) => String(a || '').replace(/[[\]]/g, '').replace(/%[^:]*/, '').replace(/^::ffff:(?=\d+\.)/i, '');
const ownAddresses = () => Object.values(networkInterfaces()).flat().map((i) => bare(i?.address));
// This box is every 127/8 address, ::1 and every address of its own interfaces, not just 127.0.0.1 (the tester sent through the others).
const isLocal = (from, to, own) => from === '::1' || from.startsWith('127.') || from === to || own().includes(from);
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

// The name to record. A session keeps a script label ('manager-watch') and its own name; it never gets the owner's, the manager's or
// another session's. Only a manager session is the manager.
export function recordedSender(claimed, found, { managers = [] } = {}) {
  if (!found) return claimed;
  const low = (s) => String(s).toLowerCase();
  const c = low(claimed), me = low(found.session), mine = managers.map(low);
  if (c === me) return claimed;
  const managerNames = [low(MANAGER_ACTOR), ...mine];
  if (mine.includes(me) && managerNames.includes(c)) return claimed;
  const taken = c === DEFAULT_ACTOR || c === UNNAMED_ACTOR || c.startsWith('mac:') || managerNames.includes(c) || found.sessions.some((s) => low(s) === c || low(s).slice(0, ACTOR_MAX) === c);
  return taken ? found.session.slice(0, ACTOR_MAX) : claimed;
}
