// Hermes bot-gate Discovery ops (Session D): propose / propose_status over the loopback bridge to an isolated
// Discovery server (temp state, synthetic quota, no live service), proposer forced from the listed bot, status
// isolation, gated-out and invalid-input shapes, and the MCP tools' request mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmp } from './helpers-tmp.js';
import * as G from '../scripts/bot-gate.js';
import { createDiscoveryRoutes } from '../discovery-routes.js';
import { readGoalFilesFor } from '../discovery-gate.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');

function quotaFresh() {
  return {
    at: NOW,
    plans: [
      { plan: 'minimax', at: NOW, stale: false, windows: [{ name: '5h', usedPercent: 12 }] },
      { plan: 'codex', at: NOW, stale: false, windows: [{ name: 'week', usedPercent: 8 }] },
    ],
  };
}

async function startDiscovery({ quota = () => quotaFresh() } = {}) {
  const root = tmp('gate-propose-');
  const stateDir = path.join(root, 'state');
  const goalRoot = path.join(root, 'repo');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(goalRoot, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(goalRoot, 'docs', 'GOALS.md'), '# Goals\n\n## G1. Autonomy by default\nSessions act without asking.\n');
  fs.writeFileSync(path.join(stateDir, 'bots.json'), JSON.stringify({
    version: 1,
    bots: [
      { id: 'hermesbot', label: 'Hermes Bot', type: 'hermes' },
      { id: 'otherbot', label: 'Hermes Other', type: 'hermes' },
    ],
  }));
  const routes = createDiscoveryRoutes({
    stateDir,
    quota,
    claudeAccounts: () => ({ accounts: [] }),
    projectRoot: () => goalRoot,
    repoRoot: goalRoot,
    goalFiles: (project, proposal) => readGoalFilesFor(goalRoot, { extraFile: proposal?.goal?.file || null }),
    now: () => NOW,
  });
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url || '/', 'http://localhost').pathname;
    routes.handle(req, res, p);
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  return {
    port,
    routes,
    close: async () => { try { srv.closeAllConnections?.(); } catch { /* ignore */ } await new Promise((r) => srv.close(r)); },
  };
}

const cfg = { bots: { hermesbot: { checkout: '~/repo', lane: 'k' }, otherbot: { checkout: '~/repo2', lane: 'm' } } };

function proposal(over = {}) {
  return {
    project: 'mycodebox',
    kind: 'frontend',
    title: 'Topbar polish',
    summary: 'Tidy the topbar spacing.',
    goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy by default' },
    artifact: { type: 'mockup', mockup: { page: '/p/topbar-demo/', standalone: true } },
    estimate: { poolPct: 1.5, seat: null },
    idempotencyKey: 'idem-gate-1',
    ...over,
  };
}

async function withServer(fn) {
  const env = await startDiscovery();
  const prev = process.env.GHOSTY_PORT;
  process.env.GHOSTY_PORT = String(env.port);
  try { await fn(env); } finally {
    if (prev === undefined) delete process.env.GHOSTY_PORT; else process.env.GHOSTY_PORT = prev;
    await env.close();
  }
}

test('propose: a valid proposal reaches the Discovery gate as the listed Hermes bot (rc 0, id/status/seat)', async () => {
  await withServer(async ({ routes }) => {
    const r = await G.handle({ bot: 'hermesbot', op: 'propose', ...proposal() }, { cfg });
    assert.equal(r.rc, 0);
    assert.equal(r.err, '');
    const out = JSON.parse(r.out);
    assert.deepEqual(Object.keys(out).sort(), ['id', 'seat', 'status']);
    assert.equal(out.status, 'boss_review');
    assert.equal(out.seat, 'minimax');
    const st = await routes.proposeStatusAsBot('hermesbot', { id: out.id });
    assert.equal(st.body.proposals.length, 1);
    const detail = await routes.store.getProposal(out.id);
    assert.deepEqual(detail.proposer, { kind: 'hermes', id: 'hermesbot', label: 'Hermes Bot' });
    assert.equal(detail.project, 'mycodebox');
  });
});

test('propose: proposer and bot are forced from the gate bot, never from the payload', async () => {
  await withServer(async ({ routes }) => {
    const r = await G.handle({
      bot: 'hermesbot',
      op: 'propose',
      botId: 'otherbot',
      bot_id: 'otherbot',
      proposer: { kind: 'grokbot', id: 'codegrok' },
      ...proposal({ idempotencyKey: 'idem-spoof' }),
    }, { cfg });
    assert.equal(r.rc, 0);
    const id = JSON.parse(r.out).id;
    const detail = await routes.store.getProposal(id);
    assert.deepEqual(detail.proposer, { kind: 'hermes', id: 'hermesbot', label: 'Hermes Bot' });
    // the other bot cannot see it, even by id
    const other = await G.handle({ bot: 'otherbot', op: 'propose_status', id }, { cfg });
    assert.equal(other.rc, 0);
    assert.deepEqual(JSON.parse(other.out), { proposals: [] });
    // bridge payload keeps only the validated bot id
    const seen = [];
    await G.handle({ bot: 'hermesbot', op: 'propose', ...proposal({ idempotencyKey: 'idem-spoof-2' }), proposer: { kind: 'boss', id: 'boss' } },
      { cfg, bridge: async (p, payload) => { seen.push([p, payload]); return { status: 201, body: { ok: true, proposal: { id: 'dsc-x', status: 'boss_review', seat: 'minimax' } } }; } });
    assert.equal(seen[0][0], '/api/discovery/bot/propose');
    assert.equal(seen[0][1].bot, 'hermesbot');
    assert.equal('proposer' in seen[0][1], false);
    assert.equal('botId' in seen[0][1], false);
  });
});

test('propose: gated out answers rc 3 with the gate code and stage, invalid input answers rc 2', async () => {
  await withServer(async ({ routes }) => {
    const gated = await G.handle({ bot: 'hermesbot', op: 'propose', ...proposal({ idempotencyKey: 'idem-gated', artifact: null }) }, { cfg });
    assert.equal(gated.rc, 3);
    const out = JSON.parse(gated.out);
    assert.equal(out.status, 'gated_out');
    assert.equal(out.code, 'MISSING_PROOF');
    assert.equal(out.stage, 1);
    assert.match(out.id, /^dsc-/);
    assert.ok(gated.err.length > 0);
    const stored = await routes.store.getProposal(out.id);
    assert.equal(stored.status, 'gated_out');

    for (const bad of [
      proposal({ idempotencyKey: 'idem-bad-1', title: '' }),
      proposal({ idempotencyKey: 'idem-bad-2', kind: 'mobile' }),
      proposal({ idempotencyKey: 'idem-bad-3', estimate: { poolPct: 0 } }),
    ]) {
      const r = await G.handle({ bot: 'hermesbot', op: 'propose', ...bad }, { cfg });
      assert.equal(r.rc, 2, JSON.stringify(bad));
      assert.equal(r.out, '');
      assert.ok(r.err.length > 0);
    }
  });
});

test('propose and propose_status: only a bot listed in bots-gate.json is allowed', async () => {
  await withServer(async () => {
    await assert.rejects(G.handle({ bot: 'stranger', op: 'propose', ...proposal() }, { cfg }), /no codebox tools/);
    await assert.rejects(G.handle({ bot: 'stranger', op: 'propose_status' }, { cfg }), /no codebox tools/);
    await assert.rejects(G.handle({ bot: '../evil', op: 'propose', ...proposal() }, { cfg }), /invalid bot id/);
  });
});

test('propose_status: own proposals only, id of another bot\'s proposal returns none, limit and invalid input', async () => {
  await withServer(async () => {
    const a = await G.handle({ bot: 'hermesbot', op: 'propose', ...proposal() }, { cfg });
    const idA = JSON.parse(a.out).id;
    const b = await G.handle({ bot: 'otherbot', op: 'propose', ...proposal({ idempotencyKey: 'idem-other', title: 'Other idea', summary: 'A different idea.' }) }, { cfg });
    assert.equal(b.rc, 0);
    const idB = JSON.parse(b.out).id;
    assert.notEqual(idA, idB);

    const mine = await G.handle({ bot: 'hermesbot', op: 'propose_status' }, { cfg });
    assert.equal(mine.rc, 0);
    const mineOut = JSON.parse(mine.out);
    assert.deepEqual(mineOut.proposals.map((p) => p.id), [idA]);
    assert.equal(mineOut.proposals[0].status, 'boss_review');
    assert.equal('proposer' in mineOut.proposals[0], false);

    const theirs = await G.handle({ bot: 'otherbot', op: 'propose_status', id: idA }, { cfg });
    assert.equal(theirs.rc, 0);
    assert.deepEqual(JSON.parse(theirs.out), { proposals: [] });

    const own = await G.handle({ bot: 'hermesbot', op: 'propose_status', id: idA }, { cfg });
    assert.deepEqual(JSON.parse(own.out).proposals.map((p) => p.id), [idA]);

    const limited = await G.handle({ bot: 'hermesbot', op: 'propose_status', limit: 1 }, { cfg });
    assert.equal(JSON.parse(limited.out).proposals.length, 1);

    await assert.rejects(G.handle({ bot: 'hermesbot', op: 'propose_status', id: 42 }, { cfg }), /invalid id/);
    await assert.rejects(G.handle({ bot: 'hermesbot', op: 'propose_status', limit: 0 }, { cfg }), /positive integer/);
  });
});

test('idempotency: same bot replays its own key; another bot with the same key never sees the first proposal', async () => {
  await withServer(async () => {
    const first = await G.handle({ bot: 'hermesbot', op: 'propose', ...proposal() }, { cfg });
    const idFirst = JSON.parse(first.out).id;
    const replay = await G.handle({ bot: 'hermesbot', op: 'propose', ...proposal() }, { cfg });
    assert.equal(replay.rc, 0);
    assert.equal(JSON.parse(replay.out).id, idFirst);

    // same key, different bot and a different idea: a new proposal of its own, never the first bot's record
    const other = await G.handle({ bot: 'otherbot', op: 'propose', ...proposal({ idempotencyKey: 'idem-gate-1', title: 'Other idea', summary: 'Another small change.' }) }, { cfg });
    assert.equal(other.rc, 0);
    assert.notEqual(JSON.parse(other.out).id, idFirst);

    // same idea from another bot under another key: blocked as a duplicate, still not the first bot's id
    const dup = await G.handle({ bot: 'otherbot', op: 'propose', ...proposal({ idempotencyKey: 'idem-gate-2' }) }, { cfg });
    assert.equal(dup.rc, 3);
    assert.equal(JSON.parse(dup.out).code, 'DUPLICATE_PROPOSAL');
    assert.notEqual(JSON.parse(dup.out).id, idFirst);
  });
});

test('loopback bridge: proxied requests and bad bodies are refused without touching the store', async () => {
  const env = await startDiscovery();
  try {
    const url = `http://127.0.0.1:${env.port}/api/discovery/bot/propose`;
    const body = JSON.stringify({ bot: 'hermesbot', ...proposal() });
    const proxied = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' }, body });
    assert.equal(proxied.status, 403);
    const fwd = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', forwarded: 'for=203.0.113.9' }, body });
    assert.equal(fwd.status, 403);
    const tail = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'tailscale-user-login': 'owner@example.test' }, body });
    assert.equal(tail.status, 403);
    const noBot = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...proposal() }) });
    assert.equal(noBot.status, 400);
    const get = await fetch(url);
    assert.equal(get.status, 405);
    assert.equal((await env.routes.store.proposals()).length, 0);
  } finally {
    await env.close();
  }
});

test('the bot-side MCP server exposes propose and propose_status and maps only allowed arguments', { skip: spawnSync('python3', ['--version']).status === 0 ? false : 'needs python3' }, () => {
  const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
import mcb_codebox_mcp as m
args = {
  'bot': 'someoneelse', 'proposer': {'kind': 'grokbot', 'id': 'evil'},
  'project': 'mycodebox', 'kind': 'frontend', 'title': 'Topbar polish', 'summary': 'Tidy it.',
  'goal': {'file': 'docs/GOALS.md', 'bullet': 'G1'}, 'artifact': {'type': 'mockup', 'mockup': {'page': '/p/x/', 'standalone': True}},
  'estimate': {'poolPct': 1.5}, 'idempotency_key': 'k1',
}
req = m.request('vpt', 'propose', args)
status = m.request('vpt', 'propose_status', {'bot': 'other', 'id': 'dsc-1', 'limit': 5, 'proposer': {'kind': 'boss', 'id': 'boss'}})
print(json.dumps({'req': req, 'status': status, 'tools': [t['name'] for t in m.TOOLS],
  'props': {t['name']: sorted(t['inputSchema']['properties']) for t in m.TOOLS if t['name'] in ('propose', 'propose_status')}}))
`;
  const out = JSON.parse(execFileSync('python3', ['-I', '-c', py, new URL('../scripts/hermes', import.meta.url).pathname], { encoding: 'utf8' }));
  assert.deepEqual(out.tools, ['run_command', 'lease', 'ship_branch', 'start_session', 'close_session', 'propose', 'propose_status']);
  assert.deepEqual(out.req, {
    bot: 'vpt', op: 'propose',
    project: 'mycodebox', kind: 'frontend', title: 'Topbar polish', summary: 'Tidy it.',
    goal: { file: 'docs/GOALS.md', bullet: 'G1' },
    artifact: { type: 'mockup', mockup: { page: '/p/x/', standalone: true } },
    estimate: { poolPct: 1.5 }, idempotencyKey: 'k1',
  });
  assert.deepEqual(out.status, { bot: 'vpt', op: 'propose_status', id: 'dsc-1', limit: 5 });
  assert.deepEqual(out.props.propose, ['artifact', 'estimate', 'goal', 'idempotency_key', 'kind', 'project', 'summary', 'title']);
  assert.deepEqual(out.props.propose_status, ['id', 'limit']);
});
