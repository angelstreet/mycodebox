// Who a send comes from (sender-verify.js): the rules on fake input, then the REAL server.js with a client that runs inside a pane of a
// private tmux server. Temp state and HOME: no live state.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { BROWSER_UA } from './helpers/dashboard.js';
import { localSender, recordedSender, serveProxyIdentity, trustedSender } from '../sender-verify.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTools = (() => { try { execFileSync('tmux', ['-V']); execFileSync('ss', ['-V']); execFileSync('curl', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('a caller found in a pane never gets another name; script labels and its own name stay', () => {
  const found = { session: 'demo-work', sessions: ['demo-work', 'demo-other', 'manager', 'x'.repeat(50)] };
  const as = (claimed, f = found) => recordedSender(claimed, f, { managers: ['manager'] });
  for (const claim of ['owner', 'Owner', 'unnamed', 'manager', 'manager-agent', 'demo-other', 'DEMO-OTHER', 'x'.repeat(40), 'mac:laptop']) assert.equal(as(claim), 'demo-work', claim);
  for (const claim of ['demo-work', 'manager-watch', 'quota-resume']) assert.equal(as(claim), claim);
  const mgr = { ...found, session: 'manager' };
  assert.equal(as('manager-agent', mgr), 'manager-agent');
  assert.equal(as('owner', mgr), 'manager', 'the manager is not the owner either');
  assert.equal(as('owner', null), 'owner', 'recordedSender does not judge a missing pane; trustedSender does');
});

test('an unproven claim cannot be the owner, the manager or a live session, on any path', () => {
  const pane = { session: 'demo-work', sessions: ['demo-work', 'box'] };
  const phone = { login: 'Owner@Example.com', localClient: false };
  const own = () => ['192.0.2.2'];
  const root = () => [0];
  const proxy = (headers, uids = root) => serveProxyIdentity({ remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', remotePort: 4000, localPort: 7777, headers }, { uids, own });
  assert.deepEqual(proxy({ 'tailscale-user-login': 'Owner@Example.com', 'x-forwarded-for': '198.51.100.9' }), { login: 'Owner@Example.com', localClient: false });
  assert.equal(proxy({ 'tailscale-user-login': 'Owner@Example.com', 'x-forwarded-for': '198.51.100.9' }, () => [1000]), null, 'a user process that sets the header is not Serve');
  assert.equal(proxy({ 'x-forwarded-for': '198.51.100.9' }), null, 'no login header');
  assert.equal(proxy({ 'tailscale-user-login': 'Owner@Example.com' }, root).localClient, true, 'no forwarded client: treat as this host');
  const here = proxy({ 'tailscale-user-login': 'Owner@Example.com', 'x-forwarded-for': '192.0.2.2' });
  assert.equal(here.localClient, true, 'the Serve URL from this host is not a tailnet user');
  assert.deepEqual(trustedSender('owner', null, { proxy: here, ownerLogins: ['owner@example.com'], sessions: ['box'] }), { by: 'unnamed', claimed: 'owner' });
  assert.deepEqual(trustedSender('box', null, { proxy: here, sessions: ['box'] }), { by: 'unnamed', claimed: 'box' });
  assert.deepEqual(trustedSender('manager-agent', null, { proxy: here, managers: ['manager'], sessions: ['box'] }), { by: 'unnamed', claimed: 'manager-agent' });
  assert.deepEqual(trustedSender('manager-watch', null, { proxy: here, sessions: ['box'] }), { by: 'manager-watch' });
  assert.deepEqual(trustedSender('owner', null, { proxy: phone, ownerLogins: ['owner@example.com'] }), { by: 'owner', via: 'Owner@Example.com' });
  assert.deepEqual(trustedSender('box', null, { proxy: phone, ownerLogins: ['owner@example.com'], sessions: ['box'] }), { by: 'owner', via: 'Owner@Example.com', claimed: 'box' });
  assert.deepEqual(trustedSender('owner', null, { proxy: { login: 'guest@example.com', localClient: false }, ownerLogins: ['owner@example.com'] }), { by: 'ts:guest@example.com', via: 'guest@example.com', claimed: 'owner' });
  assert.deepEqual(trustedSender('owner', null, { sessions: ['box'] }), { by: 'unnamed', claimed: 'owner' }, 'loopback or the TLS port, no pane and no owner screen');
  assert.deepEqual(trustedSender('box', null, { sessions: ['box'] }), { by: 'unnamed', claimed: 'box' });
  assert.deepEqual(trustedSender('mac:laptop', null, { sessions: [] }), { by: 'unnamed', claimed: 'mac:laptop' });
  assert.deepEqual(trustedSender('manager-watch', null, { sessions: ['box'] }), { by: 'manager-watch' });
  assert.deepEqual(trustedSender('manager-watch', null, { sessions: null }), { by: 'unnamed', claimed: 'manager-watch' }, 'tmux could not be listed');
  assert.deepEqual(trustedSender('owner', null, { owner: true }), { by: 'owner' }, 'the phone browser');
  assert.equal(trustedSender('owner', pane, { owner: true, proxy: phone, ownerLogins: ['owner@example.com'] }).by, 'demo-work', 'a pane wins over every header');
  assert.equal(trustedSender('manager-agent', { session: 'manager', sessions: ['manager'] }, { managers: ['manager'] }).by, 'manager-agent');
});

test('only a loopback caller with a pane above it is found; any failure leaves it unverified', async () => {
  const exec = async (bin) => (bin === 'ss' ? 'ESTAB 0 0 127.0.0.1:5000 127.0.0.1:7777 users:(("curl",pid=30,fd=5))\n' : '10 demo work\n');
  const sock = { remoteAddress: '127.0.0.1', remotePort: 5000, localPort: 7777 };
  const ppidOf = async (p) => ({ 30: 20, 20: 10, 10: 1 })[p];
  assert.deepEqual(await localSender(sock, { exec, ppidOf }), { session: 'demo work', sessions: ['demo work'] });
  assert.equal(await localSender({ ...sock, remoteAddress: '192.0.2.7' }, { exec, ppidOf }), null);
  // every address of this box counts, not only 127.0.0.1: another 127/8 one, the address the server was reached on, an interface's own
  for (const [from, to, own] of [['127.0.0.2', '127.0.0.1', []], ['192.0.2.7', '::ffff:192.0.2.7', []], ['192.0.2.7', '192.0.2.9', ['192.0.2.7']]]) {
    const run = async (bin) => (bin === 'ss' ? `ESTAB 0 0 ${from}:5000 ${to}:7777 users:(("curl",pid=30,fd=5))\n` : '10 demo work\n');
    assert.equal((await localSender({ ...sock, remoteAddress: from, localAddress: to }, { exec: run, ppidOf, own: () => own }))?.session, 'demo work', from);
  }
  assert.equal(await localSender({ ...sock, remoteAddress: '127.0.0.2' }, { exec, ppidOf }), null, "another address's line is not this caller");
  assert.equal(await localSender(sock, { exec, ppidOf: async () => 1 }), null, 'no pane above it');
  assert.equal(await localSender(sock, { exec: async () => { throw new Error('timed out'); }, ppidOf }), null);
});

test('server: a note sent from inside a pane is recorded under that session, whatever it claims', { timeout: 120_000, skip: !hasTools && 'no tmux, ss or curl' }, async () => {
  const base = tmp('sender-verify-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', routerShadow: false, wakeShadow: false, askReply: 'off', suggestionTriage: 'off' }));
  const socket = `senderverify${process.pid}`, tmuxBin = join(bin, 'tmux');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  writeFileSync(join(bin, 'claude'), '#!/bin/bash\nwhile IFS= read -r line; do :; done\n'); chmodSync(join(bin, 'claude'), 0o755);
  const tmux = (...a) => execFileSync(tmuxBin, a);
  tmux('new-session', '-d', '-s', 'box', '-x', '200', '-y', '50', join(bin, 'claude'));
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log);
  await sleep(1500);
  let n = 0;
  // curl run by a script in the pane of session `sender`, with the headers a copied dashboard request would carry
  const fromPane = async (body, path = '/api/send/box', via = '') => {
    const out = join(base, `out-${++n}`), script = join(base, `send-${n}.sh`);
    writeFileSync(script, `curl -s ${via} -X POST ${url}${path} -H 'content-type: application/json' -H 'origin: ${url}' -A '${BROWSER_UA}' -d '${JSON.stringify(body)}' > ${out}.part\nmv ${out}.part ${out}\nsleep 60\n`);
    tmux('new-session', '-d', '-s', 'sender', `sh ${script}`);
    for (let i = 0; i < 100 && !existsSync(out); i++) await sleep(100);
    tmux('kill-session', '-t', '=sender');
    return JSON.parse(readFileSync(out, 'utf8'));
  };
  for (const claim of [{ by: 'owner' }, { by: 'box' }, { by: 'manager-agent' }, {}]) {
    const r = await fromPane({ keys: 'a note', ...claim });
    assert.equal(r.by, 'sender', JSON.stringify([claim, r, log.slice(-500)]));
    assert.equal(r.claimed, claim.by || 'owner');
  }
  // the tester's way round (tester-84ec05838f x3): the same pane, connecting from another 127/8 address
  const other = await fromPane({ keys: 'from another loopback address', by: 'owner' }, '/api/send/box', '--interface 127.0.0.2');
  assert.deepEqual([other.by, other.claimed], ['sender', 'owner'], JSON.stringify(other));
  assert.equal((await fromPane({ keys: 'a label stays', by: 'demo-watch' })).claimed, undefined);
  await fromPane({ sessions: ['box'], keys: 'a note to many', by: 'owner' }, '/api/send-many');
  const direct = await new Promise((done, fail) => {   // this test process sits in no pane of that tmux server
    const r = request(`${url}/api/send/box`, { method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => done(JSON.parse(t))); });
    r.on('error', fail); r.end(JSON.stringify({ keys: 'outside any pane', by: 'owner' }));
  });
  assert.deepEqual([direct.by, direct.claimed], ['unnamed', 'owner'], JSON.stringify(direct));
  const ask = (body, extra = {}) => new Promise((done, fail) => {
    const r = request(`${url}/api/send/box`, { method: 'POST', headers: { 'content-type': 'application/json', ...extra } }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => done(JSON.parse(t))); });
    r.on('error', fail); r.end(JSON.stringify(body));
  });
  const dash = await ask({ keys: 'from the local dashboard' }, { origin: url, 'user-agent': BROWSER_UA });
  assert.equal(dash.claimed, undefined, JSON.stringify(dash));
  const spoof = await ask({ keys: 'spoofed login', by: 'owner' }, { 'tailscale-user-login': 'owner@example.com', 'x-forwarded-for': '203.0.113.50' });
  assert.notEqual(spoof.by, 'owner', JSON.stringify(spoof));
  const asBox = await ask({ keys: 'as the other session', by: 'box' });
  assert.deepEqual([asBox.by, asBox.claimed], ['unnamed', 'box'], JSON.stringify(asBox));
  const label = await ask({ keys: 'a detached label', by: 'manager-watch' });
  assert.equal(label.claimed, undefined, JSON.stringify(label));
  await sleep(500);
  const sends = readFileSync(join(state, 'stalls.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter((e) => e.type === 'send');
  const seen = sends.map((e) => [e.text, e.by, e.from || null, e.claimed || null]);
  assert.deepEqual(seen.find((s) => s[0] === 'a note to many'), ['a note to many', 'sender', 'sender', 'owner'], JSON.stringify(seen));
  assert.deepEqual(seen.find((s) => s[0] === 'a label stays'), ['a label stays', 'demo-watch', 'sender', null]);
  assert.deepEqual(seen.find((s) => s[0] === 'outside any pane'), ['outside any pane', 'unnamed', null, 'owner']);
  assert.deepEqual(seen.find((s) => s[0] === 'from the local dashboard'), ['from the local dashboard', 'owner', null, null]);
  assert.deepEqual(seen.find((s) => s[0] === 'as the other session'), ['as the other session', 'unnamed', null, 'box']);
  assert.deepEqual(seen.find((s) => s[0] === 'a detached label'), ['a detached label', 'manager-watch', null, null]);
  assert.notEqual(seen.find((s) => s[0] === 'spoofed login')?.[1], 'owner');
});
