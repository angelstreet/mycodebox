// HTTP front of the integration lane: /api/integration/* (docs/v2/INTEGRATION-LANE.md). server.js only calls handle() for paths
// under PREFIX. Who may call: (a) a loopback peer with the reporter token (sessions on the codebox), or (b) a bearer token of a
// clients.json client flagged `integrate` (lease-token.js add <name> --integrate) from the tailnet/loopback range (the Mac).
//   POST /requests                    { repo?, origin?, cwd?, branch, session?, forSession? (wake this session instead of the requester; unknown -> requester, `forNote` says so), deploy?, note?, mac? (label: the branch belongs to a Mac/cloud session, the result goes to the external-result relay), approvedBy? (manager only, else 403), migrationApplied? (manager only, else 403) } -> { ok, id, position, repo }
//   GET  /requests?repo=&state=&limit=                                                          -> { ok, requests: [...] }
//   GET  /requests/:id                                                                          -> { ok, request, ...summary }
//   GET  /requests/:id/wait?timeout=30   long-poll (max 30 s) until a final state               -> { ok, request, final, ...summary }
//   POST /requests/:id/cancel            only while queued                                      -> { ok, request }
//   POST /requests/:id/owner-approve  { sha }  the OWNER's browser only (no token of any kind; ownerOnly below): approve a request held
//                                     as "needs approval", for that commit only                  -> { ok, id (the new request), position, repo, approvedSha }
//   POST /external-results/:id/ack    manager only: the result of an external-origin request was relayed (external-result.js)
//   GET  /client-scripts                 { version, <name>.sha256 .. } of scripts/integrate + scripts/found-bug (any authorised client; `integrate self-update`)
//   GET  /client-scripts/:name           the script itself (text/plain)
//   GET  /live                          integrations deployed but NOT live (host restart deferred): { ok, pending: [{ id, deployId, branch, text, hosts }] } (deploy-live.js)
//   GET  /repos                          configured repositories + queue depth                  -> { ok, repos: [...] }
//   GET  /stats                          integration time per repo, last 24 h and 7 days (min, median, avg, 90%, max) -> { ok, at, windows }
// `?format=kv` answers key=value lines (+ `---` and the output tail) for the POSIX-sh CLI, which has no JSON parser.
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CIDRS, parseCidrs, addrAllowed, readClients, clientOf, readBody } from './lease-routes.js';
import { FINAL, isCloudRequest } from './integration-lane.js';
import { integrationText, timeline } from './integration-notify.js';
import { pendingText } from './deploy-live.js';
import { approvalAheadOf, approvalAheadText } from './approval-ahead.js';
import { integrationStats } from './public/integration-stats.js';
import { requestIdentity } from './lease-source.js';
import * as clientScripts from './client-scripts.js';

export const PREFIX = '/api/integration';
export const MAX_WAIT_S = 30;
const bare = (a) => String(a || '').trim().toLowerCase().replace(/^::ffff:/, '').replace(/%.*$/, '');
// This machine's own non-loopback addresses (its LAN and tailnet ones).
export const hostAddresses = () => Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal).map((i) => bare(i.address));
const STATUS = { E_INVALID: 400, E_NOT_FOUND: 404, E_STATE: 409 };
export const EXIT = { merged: 0, deployed: 0, returned: 3, cancelled: 3, merged_ci_red: 4, merged_ci_superseded: 0, deploy_failed: 4, returned_after_deploy: 3 };

// One line for a session / the CLI: the notify path's own wording (integrationText) for a final state.
export function describe(r) {
  const t = integrationText({ ...r, version: r.deployed?.version, env: r.deployed?.env });
  if (t) return t.split('\n')[0];
  const base = `Integration ${r.id}`;
  return r.state === 'queued' ? `${base}: queued${r.position ? ` (position ${r.position})` : ''}.` : `${base}: running${r.step ? ` (${r.step})` : ''}.`;
}
export const summary = (r) => ({ id: r.id, repo: r.repo, branch: r.branch, target: r.target, state: r.state, final: FINAL.includes(r.state),
  // The lane still has work for this request: it is deployed but its test after the deploy has not run yet. A session
  // waiting on the lane waits for that result instead of reading the status again (owner 2026-12-02).
  pending: r?.testAfter === 'pending' ? 1 : 0,
  exit: FINAL.includes(r.state) ? EXIT[r.state] : null, sha: r.sha || null, version: r.deployed?.version ?? null, reason: r.reason || null,
  outcome: r.outcome || null, aiApprover: r.aiApprover ? 1 : 0, step: r.step || null, position: r.position ?? null, text: describe(r), timeline: timeline(r).text, times: { createdAt: r.createdAt || null, startedAt: r.startedAt || null, endedAt: r.endedAt || null, ...(r.times || {}) } });
const one = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ');
// A Mac / cloud request: the CLI must not tell its reader "the lane wakes you" (external-result.js).
const externalKv = (r) => (r?.origin === 'external' ? { external: r.externalLabel || 'external' } : {});
export const describeAfter = (a) => {
  const n = (list) => `${list.length} merge${list.length === 1 ? '' : 's'}`;
  if (!a.running) return `Test after the deploy (${a.repo}): not started yet, ${n(a.waiting)} waiting for it.`;
  const { headId, startedAt, limitMin, covers } = a.running;
  return `Test after the deploy (${a.repo}): running since ${startedAt || 'an unknown time'}${limitMin ? ` (limit ${limitMin} min)` : ''}, started at ${headId}, covers ${n(covers)}; ${a.waiting.length} more waiting for the next run.`;
};
// A finished run left no line on a green request (2026-11-30): passed or failed is read from testAfterResult
export const afterState = (r) => (r?.testAfterResult ? (r.testAfterResult.ok ? 'passed' : 'failed') : r?.testAfter === 'pending' ? 'pending' : null);
// the list line: a red run that a later one cleared must not read as still failed
const afterMark = (r) => { const s = afterState(r); return s ? ` · test after the deploy: ${s}${s === 'failed' && r.clearedBy ? ', later marked landed' : s === 'failed' && r.testAfterResult?.fixedOn ? ', already fixed on the target' : ''}` : ''; };
// an open hold is still a question, even though its state is `returned`
const waitingMark = (r) => (r?.needsOwner ? ' · needs you' : r?.ownerApprovable ? ' · waiting for approval' : '');
export const describeAfterResult = (r) => {
  const x = r.testAfterResult;
  return `Test after the deploy: ${afterState(r)} at ${x.at}, tested ${String(x.sha).slice(0, 12)}, in a run covering ${x.covers.length} merge${x.covers.length === 1 ? '' : 's'}${!x.ok && x.log ? `; output: ${x.log}` : ''}.${r.clearedBy ? ` A later run passed its failed file(s) (started at ${r.clearedBy.headId}): marked landed.` : ''}${x.fixedOn ? ` Its failing tests pass on the target ${String(x.fixedOn.sha).slice(0, 12)}: a later merge fixed them, nothing to fix (not returned).` : ''}`;
};
export const kv = (o, tail = '') => `${Object.entries(o).map(([k, v]) => `${k}=${one(v)}`).join('\n')}\n${tail ? `---\n${tail}\n` : ''}`;

export function createIntegrationRoutes({ deployLive = null, dashboardLoad = async () => null, lane, stateDir, isLoopback, reporterOk, sessionCwd = async () => null, sessionKnown = async () => true, remoteResolve = () => null, externalResult = null, scriptsDir = undefined, cidrs = process.env.LEASE_ALLOW_CIDRS, peerSession = null, ownAddresses = hostAddresses, approvalAhead = approvalAheadOf } = {}) {
  const allow = parseCidrs([...DEFAULT_CIDRS, ...String(cidrs || '').split(',')].join(','));
  const clientsFile = join(stateDir, 'leases', 'clients.json');
  let cache = { key: '', clients: [] };
  const clients = () => {
    try { const st = fs.statSync(clientsFile); const key = `${st.mtimeMs}:${st.size}`; if (key !== cache.key) cache = { key, clients: readClients(clientsFile) }; } catch { cache = { key: '', clients: [] }; }
    return cache.clients;
  };
  const send = (res, code, obj, fmt) => {
    if (fmt === 'kv') {
      const body = obj.ok === false ? kv({ ok: 0, error: obj.error }) : kv({ ok: 1, ...(obj.flat || {}) }, obj.tail || '');
      res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(body); return;
    }
    const { flat: _f, ...rest } = obj;
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(rest));
  };

  // -> { by } | null (already answered)
  // The dashboard (same origin, no token; Tailscale is the gate) may list, read, wait and cancel; creating a request stays token-gated.
  // 'same' | 'cross' | null (no browser signal). Browsers send Origin on same-origin writes and Sec-Fetch-Site on every fetch.
  const originOf = (req) => {
    const o = req.headers.origin, sf = req.headers['sec-fetch-site'];
    if (o) { try { return new URL(o).host === req.headers.host ? 'same' : 'cross'; } catch { return 'cross'; } }
    if (sf) return sf === 'same-origin' ? 'same' : 'cross';
    // plain http on a tailnet IP is not a secure context: Chrome sends no Sec-Fetch-Site and a GET no Origin. A custom header cannot be
    // sent cross-site without a CORS preflight this server never grants, so it marks the dashboard's own fetch (owner 2026-11-29)
    if (req.headers['x-ghosty-dashboard'] === '1') return 'same';
    return null;
  };
  function authorize(req, res, fmt, sub = '') {
    const addr = req.socket?.remoteAddress;
    const auth = /^Bearer\s+(\S{8,512})$/i.exec(req.headers.authorization || '');
    if (auth) {
      if (!addrAllowed(addr, allow)) { send(res, 403, { ok: false, error: 'source address not allowed' }, fmt); return null; }
      const c = clientOf(clients(), auth[1]);
      if (!c) { send(res, 401, { ok: false, error: 'missing or invalid bearer token' }, fmt); return null; }
      if (!c.integrate) { send(res, 403, { ok: false, error: 'this client may not use the integration lane (lease-token.js add <name> --integrate)' }, fmt); return null; }
      return { by: `client:${c.name}`, client: c.name, manager: c.manager === true, loopback: isLoopback(addr) };
    }
    const dashOp = (req.method === 'GET' && /^\/(requests|repos|live|stats)/.test(sub)) || (req.method === 'POST' && /^\/requests\/[\w-]{1,64}\/cancel$/.test(sub));
    if (!req.headers['x-ghosty-reporter-token'] && dashOp) {
      const o = originOf(req);
      if (o === 'cross') { send(res, 403, { ok: false, error: 'cross-origin request refused' }, fmt); return null; }
      if (o === 'same') return { by: 'dashboard', manager: false, loopback: false };
    }
    if (!isLoopback(addr)) { send(res, 403, { ok: false, error: 'loopback only without a bearer token' }, fmt); return null; }
    if (!reporterOk(req.headers['x-ghosty-reporter-token'])) { send(res, 401, { ok: false, error: 'bad token' }, fmt); return null; }
    return { by: 'loopback', manager: process.env.INTEGRATION_MANAGER_CLIENT_ONLY !== '1', loopback: true };   // INTEGRATION_MANAGER_CLIENT_ONLY=1: --approved-by needs a manager client, not the shared reporter token
  }

  async function resolveRepo(body, who) {
    if (body.repo) return String(body.repo);
    if (body.origin) { const k = await lane.repoForUrl(String(body.origin)); if (k) return k; }
    if (who.loopback && body.cwd) { const k = await lane.repoForCwd(String(body.cwd)); if (k) return k; }
    if (body.session && !who.by.startsWith('client:')) { const cwd = await sessionCwd(String(body.session)).catch(() => null); const k = cwd ? await lane.repoForCwd(cwd) : null; if (k) return k; }
    const keys = lane.repoKeys();
    return keys.length === 1 ? keys[0] : null;
  }

  // Who may write to /api/v2 (server.js): a manager client (bearer) or the dashboard (same-origin browser signal, no token) may decide;
  // a loopback reporter-token session may create/cancel only. A credential-less same-origin request whose loopback peer process runs inside a
  // tmux pane (peerSession) is that session and may not decide either, whatever headers it sends. Unconfigured or failing peerSession: the
  // dashboard case is unchanged. -> async { actor, mayDecide } | null.
  async function callerOf(req) {
    const addr = req.socket?.remoteAddress;
    const auth = /^Bearer\s+(\S{8,512})$/i.exec(req.headers.authorization || '');
    if (auth) {
      const c = addrAllowed(addr, allow) ? clientOf(clients(), auth[1]) : null;
      return c && c.manager === true ? { actor: `manager:${c.name}`, mayDecide: true } : null;
    }
    if (req.headers['x-ghosty-reporter-token']) return isLoopback(addr) && reporterOk(req.headers['x-ghosty-reporter-token']) ? { actor: 'loopback', mayDecide: false } : null;
    if (originOf(req) !== 'same') return null;
    if (peerSession && isLoopback(addr)) {
      const session = await Promise.resolve().then(() => peerSession(req)).catch(() => null);
      if (session) return { actor: String(session), mayDecide: false };
    }
    return { actor: 'owner', mayDecide: true };
  }

  // Stricter than callerOf: an approval of a held request is the owner's alone (a manager client approves with --approved-by).
  // The dashboard has no login (Tailscale is the gate), so "the owner" is a browser on the dashboard's own origin that is not
  // an agent: no token, not a headless browser, not a process in a tmux pane, not a direct local call (Tailscale Serve marks
  // what it forwards, so an unmarked one is a process on this box, detached ones included) and not a call from this box to its
  // own LAN or tailnet address (which would hide the pane behind the proxy). A check that cannot run refuses. -> { identity } | { error }
  async function ownerOnly(req) {
    const no = (why) => ({ error: `only the owner approves, from the dashboard (${why}). A manager uses: integrate request <branch> --approved-by manager --sha <commit>` });
    const h = req.headers, addr = req.socket?.remoteAddress;
    if (h.authorization !== undefined || h['x-ghosty-reporter-token'] !== undefined) return no('a request with a token is not the owner');
    if (!addrAllowed(addr, allow)) return no('source address not allowed');
    if (originOf(req) !== 'same') return no('not a same-origin browser request');
    if (/HeadlessChrome/i.test(String(h['user-agent'] || ''))) return no('headless browser');
    try {
      const local = isLoopback(addr);
      if (local && h['x-forwarded-for'] === undefined) return no('a direct call on the dashboard host');
      const from = local ? String(h['x-forwarded-for']).split(',') : [addr];
      const own = new Set((await ownAddresses()).map(bare));
      if (from.some((a) => own.has(bare(a)))) return no('the call comes from the dashboard host itself');
      const session = local && peerSession ? await peerSession(req, { strict: true }) : null;
      if (session) return no(`the call comes from session ${session}`);
    } catch { return no('the caller could not be checked'); }
    return { identity: requestIdentity(h) };
  }
  async function ownerApprove(req, res, fmt, id) {
    const who = await ownerOnly(req);
    if (who.error) { send(res, 403, { ok: false, error: who.error }, fmt); return; }
    // this route skips server.js's content-type rule for writes, so it keeps it itself
    if (!/application\/json/i.test(req.headers['content-type'] || '')) { send(res, 415, { ok: false, error: 'content-type must be application/json' }, fmt); return; }
    try {
      let body; try { body = await readBody(req, 4 * 1024); } catch (e) { send(res, 400, { ok: false, code: 'E_INVALID', error: e.message }, fmt); return; }
      const out = await lane.ownerApprove(id, { sha: body?.sha, identity: who.identity });
      send(res, 200, { ok: true, ...out, flat: { id: out.id, position: out.position, repo: out.repo, ...(out.task ? { task: out.task } : {}), approvedSha: out.approvedSha } }, fmt);
    } catch (e) {
      if (STATUS[e.code]) send(res, STATUS[e.code], { ok: false, code: e.code, error: e.message }, fmt);
      else { console.error('[integration] owner approve', e?.message); send(res, 500, { ok: false, error: 'internal error' }, fmt); }
    }
  }

  const clientScriptsVersion = () => { try { return clientScripts.manifest(scriptsDir).version; } catch { return 0; } };

  // -> true when the request belonged to the integration API (and has been answered)
  async function handle(req, res) {
    const url = new URL(req.url, 'http://integration.local');
    if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return false;
    const fmt = url.searchParams.get('format') === 'kv' ? 'kv' : 'json';
    const sub = url.pathname.slice(PREFIX.length) || '/';
    const oa = req.method === 'POST' && /^\/requests\/([\w-]{1,64})\/owner-approve$/.exec(sub);
    if (oa) { await ownerApprove(req, res, fmt, oa[1]); return true; }
    const who = authorize(req, res, fmt, sub);
    if (!who) return true;
    const fail = (code, error) => send(res, STATUS[code] || 400, { ok: false, code, error }, fmt);
    try {
      let m;
      if (req.method === 'GET' && (sub === '/client-scripts' || (m = /^\/client-scripts\/([\w][\w.-]{0,31})$/.exec(sub)))) {
        if (m) {
          const buf = clientScripts.read(m[1], scriptsDir);
          if (!buf) { fail('E_NOT_FOUND', 'no such client script'); return true; }
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(buf); return true;
        }
        const mf = clientScripts.manifest(scriptsDir);
        send(res, 200, { ok: true, ...mf, flat: { version: mf.version, ...Object.fromEntries(Object.entries(mf.files).map(([n, f]) => [`${n}.sha256`, f.sha256])) } }, fmt);
      } else if (req.method === 'POST' && sub === '/requests') {
        let body; try { body = await readBody(req, 64 * 1024); } catch (e) { fail('E_INVALID', e.message); return true; }
        // --approved-by: only the manager (a client flagged `manager`) or the loopback reporter token may approve; an integrate client may not
        if (body.approvedBy != null && !who.manager) { send(res, 403, { ok: false, error: 'approved-by needs the manager (a client added with --manager) or the loopback reporter token' }, fmt); return true; }
        // --migration-applied: the same gate (it is the manager's attestation), and only read together with the approval
        if (body.migrationApplied != null && !who.manager) { send(res, 403, { ok: false, error: 'migration-applied needs the manager (a client added with --manager) or the loopback reporter token' }, fmt); return true; }
        const repo = await resolveRepo(body, who);
        if (!repo) { fail('E_INVALID', `repo not recognised: name it (--repo) — configured: ${lane.repoKeys().join(', ') || 'none'}`); return true; }
        // A remote (client:*) caller's session name is the Mac's: it resolves to ONE registered `mac:` session of that same client (exact or by slug prefix), else null; never a local tmux one.
        const session = who.by.startsWith('client:') ? (typeof body.session === 'string' ? remoteResolve(body.session, who.client) : null) : body.session;
        // --for <session>: the wake goes to that session; a name that is not a live session falls back to the requester and the answer says so
        let forSession = null, forNote = null;
        if (body.forSession != null && body.forSession !== '') {
          const name = String(body.forSession).slice(0, 120);
          if (/^[\w.:@-]{1,120}$/.test(name) && await Promise.resolve(sessionKnown(name)).catch(() => false)) forSession = name;
          else forNote = `--for ${name.replace(/[^\w.:@-]/g, '?')}: no such session, the result goes to the requester`;
        }
        // external origin (Mac/cloud branch queued by the manager or loopback): `mac` label, or a --for name that is not a live session
        const macLabel = typeof body.mac === 'string' && body.mac.trim() ? body.mac.trim() : null;
        // A client token (Mac) has no session the server can wake: it is always external, labelled by --mac, else the per-request session name, else the client name (review 2026-11-11 item 4).
        const clientSession = typeof body.session === 'string' && body.session.trim() ? body.session.trim().slice(0, 60) : null;
        const external = who.by.startsWith('client:') ? (macLabel || clientSession || who.client) : macLabel || (forNote && body.forSession ? String(body.forSession) : null);
        // An approval claim on the loopback token is made by the session the request really comes from (peerSession), not by the name in the body.
        const claimant = peerSession && who.by === 'loopback' && (body.approvedBy != null || body.migrationApplied != null) ? { claimant: await Promise.resolve(peerSession(req)).catch(() => null) } : {};
        const out = lane.enqueue({ ...claimant, repo, branch: body.branch, session, forSession, external, worktree: who.loopback && typeof body.worktree === 'string' ? body.worktree : null, deploy: body.deploy || null, note: body.note, sha: body.sha, approveSha: body.approvedBy != null ? body.approveSha : undefined, task: typeof body.task === 'string' ? body.task : undefined, followUp: body.followUp === true, by: who.by, approvedBy: body.approvedBy != null ? (who.by === 'loopback' ? String(body.approvedBy) : `${String(body.approvedBy)} (${who.by})`) : undefined, migrationApplied: body.migrationApplied === true ? true : undefined });
        // suggestion 4: a branch the lane will return for a manager approval says so now, not 2 s after the session stopped (approval-ahead.js)
        let ahead = '';
        if (body.approvedBy == null) {
          const q = lane.get?.(out.id);
          const wt = q?.worktree || (who.loopback && typeof body.worktree === 'string' ? body.worktree : null);
          // owner 2026-12-04: an agent's own request merges without a manager, so this hint would send the session to wait for an
          // approval nobody asks for. A cloud branch keeps the manager's read: the hint still fires there.
          if (q && wt && isCloudRequest(q)) ahead = approvalAheadText(await Promise.resolve(approvalAhead({ worktree: wt, branch: q.branch, target: q.target, names: [out.repo, q.repo].filter(Boolean) })).catch(() => []), { branch: q.branch, repo: out.repo });
        }
        send(res, 200, { ok: true, ...out, ...(ahead ? { approvalAhead: ahead } : {}), flat: { id: out.id, position: out.position, repo: out.repo, ...(ahead ? { approvalAhead: ahead } : {}), clientScripts: clientScriptsVersion(), ...(out.task ? { task: out.task } : {}), ...(out.ignoredTask ? { ignoredTask: out.ignoredTask } : {}), ...externalKv(lane.get?.(out.id)), ...(out.coalesced ? { coalesced: 1 } : {}), ...(forSession ? { forSession } : {}), ...(forNote ? { forNote } : {}), ...(out.approvalIgnored ? { approvalIgnored: 1, approvalRefused: JSON.stringify(out.approvalRefused) } : {}) } }, fmt);
      } else if (req.method === 'GET' && sub === '/requests') {
        const q = url.searchParams;
        const requests = lane.list({ repo: q.get('repo') || undefined, state: q.get('state') || undefined, limit: q.get('limit') || 50 });
        const testAfter = lane.afterRuns?.(q.get('repo') || undefined) || [];
        send(res, 200, { ok: true, requests, testAfter, flat: { count: requests.length }, tail: [...requests.map((r) => `${r.id} ${r.state} ${r.repo} ${r.branch}${r.session ? ` (${r.session})` : ''}${r.state === 'queued' ? ` position ${r.position}` : ''}${waitingMark(r)}${afterMark(r)}`), ...testAfter.map(describeAfter)].join('\n') }, fmt);
      } else if (req.method === 'GET' && (m = /^\/requests\/([\w-]{1,64})(\/wait)?$/.exec(sub))) {
        let r;
        if (m[2]) {
          const t = Math.min(MAX_WAIT_S, Math.max(0, Number(url.searchParams.get('timeout')) || 0));
          r = await lane.wait(m[1], t * 1000);
        } else r = lane.get(m[1]);
        if (!r) { fail('E_NOT_FOUND', 'no such request'); return true; }
        const lt = deployLive ? await deployLive.forRequest(r).catch(() => null) : null;   // live truth: a deferred host restart is not live
        const live = lt ? { live: lt.state, ...(lt.state === 'pending' ? { notLiveText: pendingText(lt), pendingHosts: lt.hosts.map((h) => h.host).join(',') } : {}) } : {};
        const dash = await dashboardLoad(r).catch(() => null);
        const sum = summary(dash ? { ...r, dashboard: dash } : r);
        const after = r.testAfter === 'pending' ? lane.afterRuns?.(r.repo)?.[0] : null;
        if (after) sum.text = `${sum.text} ${describeAfter(after)}`;
        else if (r.testAfterResult) sum.text = `${sum.text} ${describeAfterResult(r)}`;
        const loaded = dash ? { dashboardLoaded: dash.loaded === null ? 'unknown' : dash.loaded ? 'yes' : 'no' } : {};
        send(res, 200, { ok: true, request: r, ...(lt ? { liveTruth: lt } : {}), ...sum, ...live, ...loaded, flat: { ...(({ times: _t, ...f }) => f)(sum), ...externalKv(r), ...live, ...loaded }, tail: r.tail || '' }, fmt);
      } else if (req.method === 'POST' && (m = /^\/requests\/([\w-]{1,64})\/cancel$/.exec(sub))) {
        const r = lane.cancel(m[1], { by: who.by });
        send(res, 200, { ok: true, request: r, ...summary(r), flat: summary(r) }, fmt);
      } else if (req.method === 'POST' && (m = /^\/external-results\/([\w-]{1,64})\/ack$/.exec(sub))) {
        if (!who.manager) { send(res, 403, { ok: false, error: 'only the manager acknowledges an external result' }, fmt); return true; }
        const ok = externalResult ? externalResult.ack(m[1]) : false;
        if (!ok) { fail('E_NOT_FOUND', 'no such external result'); return true; }
        send(res, 200, { ok: true, flat: { id: m[1], acked: 1 } }, fmt);
      } else if (req.method === 'GET' && sub === '/live') {
        const pending = deployLive ? await deployLive.pendingOf(lane.list({ state: 'deployed', limit: 60 })).catch(() => []) : [];
        send(res, 200, { ok: true, pending: pending.map((p) => ({ id: p.id, deployId: p.deployId, branch: p.branch, text: pendingText(p.truth), hosts: p.truth.hosts })), flat: { count: pending.length }, tail: pending.map((p) => `${p.id} ${pendingText(p.truth)}`).join('\n') }, fmt);
      } else if (req.method === 'GET' && sub === '/stats') {
        // owner 2026-11-29: min / median / average / 90% / max integration time per repo, last 24 h and 7 days
        const stats = integrationStats(lane.records ? lane.records() : [], { now: Date.now() });
        send(res, 200, { ok: true, ...stats, tail: stats.windows.flatMap((w) => w.repos.map((g) => `${w.days}d ${g.repo} n=${g.n} total median ${g.total?.median ?? '-'}m avg ${g.total?.avg ?? '-'}m p90 ${g.total?.p90 ?? '-'}m max ${g.total?.max ?? '-'}m`)).join('\n') }, fmt);
      } else if (req.method === 'GET' && sub === '/repos') {
        const repos = lane.repoKeys().map((key) => ({ key, queued: lane.list({ repo: key, state: 'queued', limit: 500 }).length, running: lane.list({ repo: key, state: 'running' }).length }));
        send(res, 200, { ok: true, repos }, fmt);
      } else send(res, /^\/(requests|repos)/.test(sub) ? 405 : 404, { ok: false, code: 'E_NOT_FOUND', error: 'no such route' }, fmt);
    } catch (e) {
      if (STATUS[e.code]) fail(e.code, e.message);
      else { console.error('[integration]', e?.message); send(res, 500, { ok: false, error: 'internal error' }, fmt); }
    }
    return true;
  }
  // found-bug from another machine (server.js /api/bugs): a bearer token of an `integrate` client from the tailnet/loopback range. -> client name | null
  function bugClient(req) {
    const auth = /^Bearer\s+(\S{8,512})$/i.exec(req.headers.authorization || '');
    if (!auth || !addrAllowed(req.socket?.remoteAddress, allow)) return null;
    const c = clientOf(clients(), auth[1]);
    return c && c.integrate ? c.name : null;
  }
  return { handle, clients, callerOf, bugClient };
}
