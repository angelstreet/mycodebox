// found-bug --resolve closes the repo's bug record once the fix is confirmed deployed (fix-deployed.js + scripts/found-bug).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { confirmDeployed } from '../fix-deployed.js';
import { tmp } from './helpers-tmp.js';

const BIN = join(resolve(dirname(new URL(import.meta.url).pathname), '..'), 'scripts', 'found-bug');
const FIX = 'a'.repeat(40), MERGE = 'b'.repeat(40), BASE = 'c'.repeat(40), LATER = 'd'.repeat(40), LATERBASE = MERGE;

// history: BASE -> (FIX) -> MERGE -> LATER
const HAS = { [MERGE]: [FIX, BASE, MERGE], [BASE]: [BASE], [LATER]: [FIX, BASE, MERGE, LATER] };
const git = { fullSha: async (ref) => [FIX, MERGE, BASE, LATER].find((s) => s.startsWith(ref)) || '', isAncestor: async (a, b) => !!HAS[b]?.includes(a) };
const req = (id, over = {}) => ({ id, state: 'deployed', branchSha: FIX, mergeSha: MERGE, targetBase: BASE, deployed: { version: 'main-1' }, ...over });
const confirm = (commit, requests, extra = {}) => confirmDeployed({ commit, requests, ...git, ...extra });

test('a deployed integration that carried the fix confirms it, by integration id, short sha or merge sha', async () => {
  for (const commit of ['int-1a', FIX.slice(0, 10), MERGE]) {
    const r = await confirm(commit, [req('int-1a')]);
    assert.equal(r.closable, true, `${commit}: ${r.why}`); assert.equal(r.id, 'int-1a'); assert.equal(r.version, 'main-1');
  }
});

test('not confirmed: merged without a deploy, a later deploy of other work, a waiting restart, unknown ids and text', async () => {
  const merged = req('int-1a', { state: 'merged', deployed: null });
  const other = req('int-2b', { branchSha: LATER, mergeSha: LATER, targetBase: LATERBASE });   // deployed, but the fix was already on main
  const r = await confirm(FIX, [other, merged]);
  assert.equal(r.closable, false); assert.match(r.why, /int-1a carries it and is merged, not deployed/);
  assert.match((await confirm('int-1a', [merged])).why, /not deployed/);
  assert.match((await confirm(FIX, [req('int-1a')], { liveOf: async () => ({ state: 'pending' }) })).why, /not live yet/);
  assert.equal((await confirm(FIX, [req('int-1a', { state: 'returned_after_deploy' })])).closable, false);
  assert.match((await confirm('int-9f', [merged])).why, /no integration int-9f/);
  assert.match((await confirm('the fix', [])).why, /not a git sha/);
  assert.match((await confirm('e'.repeat(40), [])).why, /not in the integration clone/);
});

test('the same branch re-requested with a deploy confirms a fix first merged without one', async () => {
  const again = req('int-3c', { mergeSha: null, targetBase: MERGE });
  const r = await confirm('int-1a', [again, req('int-1a', { state: 'merged' })]);
  assert.equal(r.closable, true); assert.equal(r.id, 'int-3c');
});

const record = (status = 'Fixed (pending deploy)') => `# BUG-0abc1234: x\n\n| Field     | Value |\n|-----------|-------|\n| Status    | ${status}  |\n| Fixed in  | Unreleased |\n| Commit    | TBD |\n\nStatus | Commit stay in prose.\n`;
function worktree() {
  const root = join(tmp('br-'), 'virtualpytest-fix'), bugs = join(root, 'docs', 'bugs');
  mkdirSync(bugs, { recursive: true });
  execFileSync('git', ['init', '-q', root]);
  const mine = join(bugs, 'BUG-0abc1234-2026-01-01-x.md'), other = join(bugs, 'BUG-0def5678-2026-01-01-old.md');
  writeFileSync(mine, record()); writeFileSync(other, record());
  return { root, mine, other };
}
async function stub(answer) {
  const seen = [];
  const srv = http.createServer(async (rq, res) => {
    let body = ''; for await (const c of rq) body += c;
    const b = body ? JSON.parse(body) : {}; seen.push(b);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, ...(b.recordRepo ? answer : {}) }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => new Promise((r) => srv.close(r)) };
}
const cli = (args, cwd, url) => new Promise((res) => execFile('sh', [BIN, ...args], { cwd, timeout: 30000, env: { PATH: process.env.PATH, HOME: tmp('br-home-'), GHOSTY_URL: url, GHOSTY_STATE_DIR: tmp('br-state-'), FOUND_BUG_SESSION: 's' } },
  (e, stdout, stderr) => res({ code: e ? e.code : 0, stdout, stderr })));
const DEPLOYED = { closable: true, fixSha: FIX, fixIn: 'int-1a', fixVersion: 'main-1', notDeployed: '' };

test('resolve closes the record of a deployed fix and fills in the fixing change; no other record changes', async () => {
  const w = worktree(), s = await stub(DEPLOYED);
  try {
    const r = await cli(['--resolve', 'bug-0abc1234', '--commit', 'int-1a'], w.root, s.url);
    assert.equal(r.code, 0, r.stderr); assert.match(r.stdout, /resolved bug-0abc1234 \(fixed\)\nbug record closed: docs\/bugs\/BUG-0abc1234/);
    assert.equal(s.seen[0].recordRepo, 'virtualpytest');
    assert.equal(readFileSync(w.mine, 'utf8'), record('x').replace('| x  |', '| Closed |').replace('| Commit    | TBD |', `| Commit    | \`${FIX.slice(0, 10)}\` (int-1a, deployed in main-1) |`));
    assert.equal(readFileSync(w.other, 'utf8'), record());
    assert.match((await cli(['--resolve', 'bug-0abc1234', '--commit', 'int-1a'], w.root, s.url)).stdout, /already closed/);
  } finally { await s.close(); }
});

test('resolve leaves the record alone when not deployed, in the shared checkout, or not state fixed', async () => {
  const w = worktree(), s = await stub({ closable: false, notDeployed: 'integration int-1a carries it and is merged, not deployed' });
  try {
    const r = await cli(['--resolve', 'bug-0abc1234', '--commit', 'int-1a'], w.root, s.url);
    assert.equal(r.code, 0); assert.match(r.stdout, /left unchanged: integration int-1a carries it and is merged, not deployed\. Once the fix is deployed, run the same --resolve again/);
    assert.equal(readFileSync(w.mine, 'utf8'), record());
    await cli(['--resolve', 'bug-0abc1234', '--state', 'wontfix', '--note', 'n'], w.root, s.url);
    assert.equal(s.seen.at(-1).recordRepo, undefined);
    assert.equal(readFileSync(w.mine, 'utf8'), record());
  } finally { await s.close(); }
  const s2 = await stub(DEPLOYED);
  try {
    execFileSync('git', ['-C', w.root, 'config', 'vpt.sharedCheckout', 'true']);
    assert.match((await cli(['--resolve', 'bug-0abc1234', '--commit', 'int-1a'], w.root, s2.url)).stdout, /shared checkout/);
    assert.equal(readFileSync(w.mine, 'utf8'), record());
    const none = await cli(['--resolve', 'bug-77777777', '--commit', 'int-1a'], w.root, s2.url);
    assert.equal(none.stdout.trim(), 'resolved bug-77777777 (fixed)');
  } finally { await s2.close(); }
});
