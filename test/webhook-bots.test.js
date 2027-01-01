// Webhook bots (webhook-bots.js, a Grok Bot agent as a bot of the session list): config validation, the signed POST out,
// delivery failures, the /reply callback's bearer auth and thread persistence, and where the row sits in the list.
// Temp state only; fake URLs and fake secrets; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers-tmp.js';
import { validateBots } from '../boards-config.js';
import { createBotsService } from '../bots-service.js';
import { createBoardsBotsRoutes } from '../boards-bots-routes.js';
import { createSecretsStore } from '../secrets-store.js';
import { sidePlan } from '../public/side-plan.js';
import { chatHeadHtml, hasPanel } from '../public/bots-view.js';
import * as W from '../webhook-bots.js';
import * as M from '../bots-model.js';

const URL1 = 'https://hooks.example.test/grok/fake-hook-1';
const SECRET = 'test-signing-secret-0001';
const TOKEN = 'test-callback-token-0001';
const BOTS = [
  { id: 'hermes', label: 'Hermes', type: 'hermes' },
  { id: 'grokbot-boss', label: 'Boss (Grok Bot)', type: 'webhook', project: null, model: 'Grok Bot', secretRef: 'grokbot-webhooks:grokbot-boss' },
  { id: 'grokbot-mycodebox', label: 'mycodebox (Grok Bot)', type: 'webhook', project: 'mycodebox', model: 'Grok Bot', secretRef: 'grokbot-webhooks:grokbot-mycodebox' },
];

function setup({ url = URL1, fetchImpl, now, bots = BOTS, scoring, projectRoot } = {}) {
  const state = tmp('webhook-bots-');
  fs.writeFileSync(path.join(state, 'bots.json'), JSON.stringify({ version: 1, bots }));
  const secrets = createSecretsStore(state);
  secrets.write('grokbot-webhooks', { callbackToken: TOKEN, 'grokbot-boss': { url: '<boss webhook url>', secret: 'test-signing-secret-0002' }, 'grokbot-mycodebox': { url, secret: SECRET } });
  const posts = [], changes = [], notes = [];
  const fake = fetchImpl || (async (u, opts) => { posts.push({ url: u, ...opts }); return { status: 200 }; });
  const svc = createBotsService({ stateDir: state, run: async () => ({ stdout: '', stderr: '', sshCode: 0 }), notify: (n) => notes.push(n), secrets, fetchImpl: fake,
    publicUrl: 'https://dashboard.example.test', onChange: (e) => changes.push(e), ...(now ? { now } : {}), ...(scoring ? { scoring } : {}), ...(projectRoot ? { projectRoot } : {}) });
  return { state, secrets, svc, posts, changes, notes };
}
const settle = (svc, id) => svc.inflight.get(id);

test('config: a webhook bot validates with project null or a project, badge/model labels, an optional callbackUrl', () => {
  assert.deepEqual(validateBots({ version: 1, bots: BOTS }), []);
  const bad = (over) => validateBots({ version: 1, bots: [{ ...BOTS[2], ...over }] });
  assert.match(bad({ secretRef: undefined }).join(), /secretRef: required/);
  assert.match(bad({ project: '' }).join(), /project: null or a project name/);
  assert.match(bad({ model: 'x'.repeat(41) }).join(), /model: a short label/);
  assert.match(bad({ callbackUrl: 'ftp://x' }).join(), /callbackUrl: an http\(s\) URL/);
  assert.deepEqual(bad({ callbackUrl: 'https://dashboard.example.test/api/bots/grokbot-mycodebox/reply', badge: 'Grok Bot' }), []);
  assert.match(bad({ url: URL1 }).join(), /secrets never live in this file/);   // the URL itself is refused in bots.json
});

test('signature: t=<unix s>,v1=<hex sha256 of "t.body">, verifiable, and refused when stale or tampered', () => {
  const body = JSON.stringify({ a: 1 });
  const h = W.signHeader(SECRET, body, 1_700_000_000_123);
  assert.match(h, /^t=1700000000,v1=[0-9a-f]{64}$/);
  assert.equal(W.verifySignature(h, SECRET, body, { nowMs: 1_700_000_010_000 }), true);
  assert.equal(W.verifySignature(h, SECRET, body + ' ', { nowMs: 1_700_000_010_000 }), false);
  assert.equal(W.verifySignature(h, 'other-secret-xyz', body, { nowMs: 1_700_000_010_000 }), false);
  assert.equal(W.verifySignature(h, SECRET, body, { nowMs: 1_700_001_000_000 }), false);
  assert.equal(W.bearerOk(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(W.bearerOk('Bearer nope', TOKEN), false);
  assert.equal(W.bearerOk('', TOKEN), false);
  assert.equal(W.bearerOk(`Bearer ${TOKEN}`, ''), false);
  assert.deepEqual(W.parseSecretRef('grokbot-webhooks:grokbot-boss'), { file: 'grokbot-webhooks', entry: 'grokbot-boss' });
  assert.equal(W.callbackUrlOf({ id: 'b1' }, 'https://h.example.test/'), 'https://h.example.test/api/bots/b1/reply');
});

test('send: the owner message is stored, the bot is working, a signed JSON POST goes to the URL with the payload', async () => {
  const { svc, posts } = setup();
  const r = svc.send('grokbot-mycodebox', { text: 'hello bot' });
  assert.equal(r.msg.from, 'owner');
  assert.equal(svc.list().bots.find((b) => b.id === 'grokbot-mycodebox').status, 'working');
  await settle(svc, 'grokbot-mycodebox');
  assert.equal(posts.length, 1);
  const p = posts[0];
  assert.equal(p.url, URL1); assert.equal(p.method, 'POST');
  assert.equal(p.headers['Content-Type'], 'application/json');
  assert.equal(W.verifySignature(p.headers[W.SIGNATURE_HEADER], SECRET, p.body), true);
  assert.deepEqual(JSON.parse(p.body), { botId: 'grokbot-mycodebox', threadId: r.thread, messageId: r.msg.id, text: 'hello bot',
    callbackUrl: 'https://dashboard.example.test/api/bots/grokbot-mycodebox/reply' });
  // still waiting for the reply after the POST
  assert.deepEqual(svc.list().bots.find((b) => b.id === 'grokbot-mycodebox').runningThreads, [r.thread]);
});

test('delivery errors: HTTP 500, network error and a placeholder URL each fail the turn in the thread (never stuck)', async () => {
  for (const [opts, re] of [
    [{ fetchImpl: async () => ({ status: 500 }) }, /HTTP 500/],
    [{ fetchImpl: async () => { throw Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }); } }, /could not be reached \(ECONNREFUSED\)/],
    [{ url: '<mycodebox webhook url>' }, /URL is not set/],
  ]) {
    const { svc, notes } = setup(opts);
    const r = svc.send('grokbot-mycodebox', { text: 'hi' });
    await settle(svc, 'grokbot-mycodebox');
    const b = svc.list().bots.find((x) => x.id === 'grokbot-mycodebox');
    assert.equal(b.status, 'failed'); assert.deepEqual(b.runningThreads, []);
    const last = svc.thread('grokbot-mycodebox', r.thread).at(-1);
    assert.equal(last.from, 'system'); assert.match(last.text, re);
    assert.doesNotMatch(JSON.stringify(svc.thread('grokbot-mycodebox', r.thread)), /fake-hook-1|test-signing/);
    assert.equal(notes.at(-1).title, 'mycodebox (Grok Bot) failed');
  }
});

test('reply: appended to the waiting thread, state done + unread, pushed; replyTo / threadId / new thread routing', async () => {
  const { svc, changes } = setup();
  const r = svc.send('grokbot-mycodebox', { text: 'hello' });
  await settle(svc, 'grokbot-mycodebox');
  const out = svc.webhookReply('grokbot-mycodebox', `Bearer ${TOKEN}`, { replyTo: r.msg.id, text: 'hi Joachim' });
  assert.equal(out.thread, r.thread);
  const msgs = svc.thread('grokbot-mycodebox', r.thread);
  assert.deepEqual(msgs.map((m) => [m.from, m.text]), [['owner', 'hello'], ['bot', 'hi Joachim']]);
  assert.equal(msgs[1].turnId, r.msg.id); assert.equal(msgs[1].model, 'Grok Bot');
  const b = svc.list().bots.find((x) => x.id === 'grokbot-mycodebox');
  assert.equal(b.status, 'done'); assert.equal(b.unread, 1); assert.deepEqual(b.runningThreads, []);
  assert.deepEqual(changes.at(-1), { bot: 'grokbot-mycodebox', thread: r.thread });
  // a later note on the same thread by threadId; a message with no thread and nothing waiting opens a new thread
  svc.webhookReply('grokbot-mycodebox', `Bearer ${TOKEN}`, { threadId: r.thread, text: 'one more thing' });
  assert.equal(svc.thread('grokbot-mycodebox', r.thread).length, 3);
  const n = svc.webhookReply('grokbot-mycodebox', `Bearer ${TOKEN}`, { text: 'heads-up: deploy done' });
  assert.notEqual(n.thread, r.thread);
  assert.equal(svc.threads('grokbot-mycodebox').length, 2);
  // an error reply fails the turn
  const r2 = svc.send('grokbot-mycodebox', { text: 'do x', thread: r.thread });
  await settle(svc, 'grokbot-mycodebox');
  svc.webhookReply('grokbot-mycodebox', `Bearer ${TOKEN}`, { replyTo: r2.msg.id, text: '', error: 'routine failed' });
  assert.match(svc.thread('grokbot-mycodebox', r.thread).at(-1).text, /Failed: routine failed/);
});

test('reply guards: 401 missing or wrong token, 404 unknown or non-webhook bot, 400 empty body, 404 unknown thread', () => {
  const { svc } = setup();
  const st = (fn) => { try { fn(); return 200; } catch (e) { return e.status; } };
  assert.equal(st(() => svc.webhookReply('grokbot-mycodebox', '', { text: 'x' })), 401);
  assert.equal(st(() => svc.webhookReply('grokbot-mycodebox', 'Bearer wrong-token-000', { text: 'x' })), 401);
  assert.equal(st(() => svc.webhookReply('ghost', `Bearer ${TOKEN}`, { text: 'x' })), 404);
  assert.equal(st(() => svc.webhookReply('hermes', `Bearer ${TOKEN}`, { text: 'x' })), 404);
  assert.equal(st(() => svc.webhookReply('grokbot-mycodebox', `Bearer ${TOKEN}`, { text: '  ' })), 400);
  assert.equal(st(() => svc.webhookReply('grokbot-mycodebox', `Bearer ${TOKEN}`, { threadId: 'nope', text: 'x' })), 404);
});

test('stop ends the wait; no reply past the deadline fails the turn; a webhook bot has no Hermes setup routes', async () => {
  let t = Date.parse('2026-12-11T10:00:00Z');
  const { svc } = setup({ now: () => t });
  const r = svc.send('grokbot-mycodebox', { text: 'a' });
  await settle(svc, 'grokbot-mycodebox');
  assert.deepEqual(await svc.stop('grokbot-mycodebox', r.thread), { stopped: true });
  assert.equal(svc.thread('grokbot-mycodebox', r.thread).at(-1).text, 'Stopped.');
  const r2 = svc.send('grokbot-mycodebox', { text: 'b', thread: r.thread });
  await settle(svc, 'grokbot-mycodebox');
  assert.equal((await svc.progress('grokbot-mycodebox', r.thread)).running, true);
  t += (W.REPLY_TIMEOUT_S + 1) * 1000;
  const b = svc.list().bots.find((x) => x.id === 'grokbot-mycodebox');
  assert.equal(b.status, 'failed'); assert.match(b.error, /no reply from the bot/);
  assert.ok(r2);
  await assert.rejects(() => svc.memory('grokbot-mycodebox'), (e) => e.status === 400);
});

// ---- the routes ----
function routes(opts = {}) {
  const s = setup(opts);
  const r = createBoardsBotsRoutes({ stateDir: s.state, publicUrl: 'https://dashboard.example.test', json: (res, status, body) => { res.status = status; res.body = body; },
    readJsonBody: async (req) => req.body, notify: () => {}, fetchImpl: async () => ({ status: 200 }), onBotsChange: () => {},
    ...(opts.scoring ? { scoring: opts.scoring } : {}), ...(opts.projectRoot ? { projectRoot: opts.projectRoot } : {}) });
  const call = async (method, url, { headers = {}, body } = {}) => {
    const res = { setHeader() {} };
    await r.handle({ method, url, headers: { host: 'dashboard.example.test', ...headers }, body }, res, url.split('?')[0]);
    return res;
  };
  return { ...s, r, call };
}

test('route POST /api/bots/:id/reply: bearer auth instead of Origin; 401/404/200 and the reply is in the thread', async () => {
  const { call, r } = routes();
  const origin = { origin: 'https://dashboard.example.test' };
  const sent = await call('POST', '/api/bots/grokbot-mycodebox/send', { headers: origin, body: { text: 'hello' } });
  assert.equal(sent.status, 200);
  await r.bots.inflight.get('grokbot-mycodebox');
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/send', { body: { text: 'x' } })).status, 403);   // other writes keep the Origin check
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/reply', { body: { text: 'x' } })).status, 401);
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/reply', { headers: { authorization: 'Bearer bad-token-123' }, body: { text: 'x' } })).status, 401);
  assert.equal((await call('POST', '/api/bots/hermes/reply', { headers: { authorization: `Bearer ${TOKEN}` }, body: { text: 'x' } })).status, 404);
  assert.equal((await call('POST', '/api/bots/nobody/reply', { headers: { authorization: `Bearer ${TOKEN}` }, body: { text: 'x' } })).status, 404);
  assert.equal((await call('GET', '/api/bots/grokbot-mycodebox/reply')).status, 405);
  const ok = await call('POST', '/api/bots/grokbot-mycodebox/reply', { headers: { authorization: `Bearer ${TOKEN}` }, body: { threadId: sent.body.thread, text: 'hi there' } });
  assert.equal(ok.status, 200); assert.equal(ok.body.thread, sent.body.thread);
  const th = await call('GET', `/api/bots/grokbot-mycodebox/thread?thread=${sent.body.thread}`);
  assert.deepEqual(th.body.messages.map((m) => m.text), ['hello', 'hi there']);
  // the list never shows a secret, and the webhook bots are enabled rows with their badge
  const list = await call('GET', '/api/bots');
  assert.doesNotMatch(JSON.stringify(list.body), /fake-hook-1|test-signing|test-callback/);
  const wb = list.body.bots.find((b) => b.id === 'grokbot-mycodebox');
  assert.equal(wb.disabled, undefined); assert.equal(wb.badge, 'Grok Bot'); assert.equal(wb.ready, true);
  assert.equal(list.body.bots.find((b) => b.id === 'grokbot-boss').ready, false);   // its URL is still a placeholder
});

test('sidebar: project null sits under Bots (after Hermes), a project bot first in its project group; the card has no settings gear', () => {
  const bots = [{ id: 'hermes', project: null }, { id: 'grokbot-boss', project: null }, { id: 'grokbot-mycodebox', project: 'mycodebox' }];
  const layout = { pins: [], botPins: [], collapsed: [], groupBy: 'project' };
  const plan = sidePlan({ names: ['s1'], layout, secOf: () => 'g:mycodebox', groupNames: ['mycodebox'], bots });
  const view = plan.map((p) => (p.hdr ? `#${p.hdr.title}` : p.bot ? `bot:${p.bot}` : p.name));
  assert.deepEqual(view, ['#Bots', 'bot:hermes', 'bot:grokbot-boss', '#mycodebox', 'bot:grokbot-mycodebox', 's1']);
  const card = chatHeadHtml({ id: 'grokbot-mycodebox', type: 'webhook', status: 'idle', label: 'VirtualGrok', badge: 'Grok Bot' }, [], { asCard: true });
  assert.match(card, /bt-chip grok[^>]*>VirtualGrok</); assert.doesNotMatch(card, />\s*Grok Bot|data-panel-toggle|data-health/);   // the head names the bot, not the generic badge
  assert.equal(hasPanel({ type: 'webhook' }), false); assert.equal(hasPanel({ type: 'hermes' }), true);
});

// ---- the history mirror: POST /api/bots/:id/sync ----
test('sync: creates grokbot-mirror, imports messages in time order, re-sync is idempotent, keeps local messages, never posts out', async () => {
  const { svc, posts, changes } = setup();
  const st = (fn) => { try { fn(); return 200; } catch (e) { return e.status; } };
  assert.equal(st(() => svc.webhookSync('grokbot-mycodebox', '', { messages: [] })), 401);
  assert.equal(st(() => svc.webhookSync('grokbot-mycodebox', 'Bearer wrong-token-000', { messages: [] })), 401);
  assert.equal(st(() => svc.webhookSync('hermes', `Bearer ${TOKEN}`, { messages: [] })), 404);
  assert.equal(st(() => svc.webhookSync('ghost', `Bearer ${TOKEN}`, { messages: [] })), 404);
  assert.equal(st(() => svc.webhookSync('grokbot-mycodebox', `Bearer ${TOKEN}`, { messages: [{ id: 'a', role: 'robot', text: 'x' }] })), 400);
  assert.equal(st(() => svc.webhookSync('grokbot-mycodebox', `Bearer ${TOKEN}`, {})), 400);
  const auth = `Bearer ${TOKEN}`;
  const T = Date.parse('2026-12-11T09:00:00Z');
  const hist = [
    { id: 'gb-pos-2', role: 'assistant', text: 'Hello Joachim', ts: T + 2000 },
    { id: 'gb-pos-1', role: 'user', text: 'hi', ts: T + 1000 },
    { id: 'gb-pos-3', role: 'user', text: 'status?', ts: T + 3000 },
  ];
  assert.deepEqual(svc.webhookSync('grokbot-mycodebox', auth, { messages: hist }), { threadId: 'grokbot-mirror', added: 3, updated: 0, total: 3 });
  assert.deepEqual(svc.threads('grokbot-mycodebox').map((t) => [t.id, t.title]), [['grokbot-mirror', 'mycodebox (Grok Bot) chat']]);   // the bot's own name, not "Grok Bot chat"
  assert.deepEqual(svc.thread('grokbot-mycodebox', 'grokbot-mirror').map((m) => [m.id, m.from, m.text]),
    [['gb-pos-1', 'owner', 'hi'], ['gb-pos-2', 'bot', 'Hello Joachim'], ['gb-pos-3', 'owner', 'status?']]);
  assert.equal(posts.length, 0);
  assert.deepEqual(changes.at(-1), { bot: 'grokbot-mycodebox', thread: 'grokbot-mirror' });
  const n = changes.length;
  // the same sync again: nothing added, nothing changed, no push
  assert.deepEqual(svc.webhookSync('grokbot-mycodebox', auth, { messages: hist }), { threadId: 'grokbot-mirror', added: 0, updated: 0, total: 3 });
  assert.equal(changes.length, n);
  // a changed text is updated in place
  assert.deepEqual(svc.webhookSync('grokbot-mycodebox', auth, { messages: [{ ...hist[0], text: 'Hello Joachim!' }] }), { threadId: 'grokbot-mirror', added: 0, updated: 1, total: 3 });
  // a message sent from mycodebox in the mirror thread stays, and a later mirrored message lands after it
  const sent = svc.send('grokbot-mycodebox', { text: 'from the dashboard', thread: 'grokbot-mirror' });
  await settle(svc, 'grokbot-mycodebox');
  assert.equal(posts.length, 1);   // only the owner's send goes out
  svc.webhookReply('grokbot-mycodebox', auth, { replyTo: sent.msg.id, text: 'dashboard reply' });
  svc.webhookSync('grokbot-mycodebox', auth, { messages: [...hist, { id: 'gb-pos-9', role: 'assistant', text: 'later', ts: Date.now() + 60000 }] });
  const ids = svc.thread('grokbot-mycodebox', 'grokbot-mirror').map((m) => m.text);
  assert.deepEqual(ids, ['hi', 'Hello Joachim', 'status?', 'from the dashboard', 'dashboard reply', 'later']);
  // a mirrored message older than the rest is placed by its time
  svc.webhookSync('grokbot-mycodebox', auth, { messages: [{ id: 'gb-pos-0', role: 'user', text: 'first ever', ts: T }] });
  assert.equal(svc.thread('grokbot-mycodebox', 'grokbot-mirror')[0].text, 'first ever');
});

test('sync: an older mirror thread still on "Grok Bot chat" takes the bot name; a title the owner chose stays', async () => {
  const { svc, state } = setup();
  const id = 'grokbot-mycodebox', auth = `Bearer ${TOKEN}`, T = Date.parse('2026-12-11T09:00:00Z');
  const dir = path.join(state, 'bots', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'threads.json'), JSON.stringify({ threads: [{ id: 'grokbot-mirror', title: 'Grok Bot chat', sessionId: null, createdAt: '2026-12-10T09:00:00.000Z', lastAt: '2026-12-10T09:00:00.000Z', mirror: true }] }));
  svc.webhookSync(id, auth, { messages: [{ id: 'a', role: 'assistant', text: 'hi', ts: T }] });
  assert.deepEqual(svc.threads(id).map((t) => [t.id, t.title]), [['grokbot-mirror', 'mycodebox (Grok Bot) chat']]);
  svc.renameThread(id, 'grokbot-mirror', 'Release notes');
  svc.webhookSync(id, auth, { messages: [{ id: 'b', role: 'assistant', text: 'later', ts: T + 1000 }] });
  assert.deepEqual(svc.threads(id).map((t) => [t.id, t.title]), [['grokbot-mirror', 'Release notes']]);
  // an explicit title in the sync body still wins
  fs.writeFileSync(path.join(dir, 'threads.json'), JSON.stringify({ threads: [{ id: 'grokbot-mirror', title: 'Grok Bot chat', mirror: true }] }));
  svc.webhookSync(id, auth, { title: 'Named by the watcher', messages: [] });
  assert.deepEqual(svc.threads(id).map((t) => [t.id, t.title]), [['grokbot-mirror', 'Named by the watcher']]);
});

test('sync: new bot answers count as unread; first import, old history, re-sync, answered and copied replies do not', async () => {
  let clock = Date.parse('2026-12-11T09:00:00Z');
  const { svc } = setup({ now: () => clock });
  const id = 'grokbot-mycodebox', auth = `Bearer ${TOKEN}`, T = clock;
  const sync = (...l) => svc.webhookSync(id, auth, { messages: l.map(([mid, role, s, text = mid]) => ({ id: mid, role, text, ts: T + s * 1000 })) });
  const bot = () => svc.list().bots.find((b) => b.id === id);
  sync(['a', 'user', 1], ['b', 'assistant', 2]);
  assert.equal(bot().unread, 0);   // the first import is history
  sync(['c', 'assistant', 3], ['d', 'assistant', 4]);
  assert.deepEqual([bot().unread, bot().status], [2, 'done']);
  sync(['c', 'assistant', 3], ['d', 'assistant', 4]);
  sync(['old', 'assistant', 0]);
  assert.equal(bot().unread, 2);
  clock = T + 4500;   // opened after these messages
  svc.seen(id);
  assert.equal(bot().unread, 0);
  sync(['e', 'assistant', 5], ['f', 'user', 6], ['g', 'assistant', 7]);
  assert.equal(bot().unread, 1);   // e was answered in Grok Bot
  svc.seen(id);
  const sent = svc.send(id, { text: 'q', thread: 'grokbot-mirror' });
  await settle(svc, id);
  svc.webhookReply(id, auth, { replyTo: sent.msg.id, text: 'the answer' });
  svc.webhookSync(id, auth, { messages: [{ id: 'gb-copy', role: 'assistant', text: 'the answer', ts: clock + 60000 }] });
  assert.equal(bot().unread, 1);   // counted once (copy within the dupe window of the /reply)
  // the same text much later is a new answer, not a copy of the old reply
  svc.seen(id);
  clock += 2 * 3600 * 1000;
  svc.webhookSync(id, auth, { messages: [{ id: 'gb-later', role: 'assistant', text: 'the answer', ts: clock }] });
  assert.equal(bot().unread, 1);
});

test('route POST /api/bots/:id/sync: webhook bot uses the bearer; Hermes bot keeps the Origin-checked profile sync', async () => {
  const { call } = routes();
  const body = { messages: [{ id: 'gb-1', role: 'user', text: 'yo', ts: 1765450000000 }] };
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/sync', { body })).status, 401);
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/sync', { headers: { authorization: 'Bearer nope-12345' }, body })).status, 401);
  assert.equal((await call('POST', '/api/bots/nobody/sync', { headers: { authorization: `Bearer ${TOKEN}` }, body })).status, 404);
  const ok = await call('POST', '/api/bots/grokbot-mycodebox/sync', { headers: { authorization: `Bearer ${TOKEN}` }, body });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { ok: true, threadId: 'grokbot-mirror', added: 1, updated: 0, total: 1 });
  const list = await call('GET', '/api/bots/grokbot-mycodebox/threads');
  assert.equal(list.body.threads[0].id, 'grokbot-mirror');
  // Hermes: no bearer, no Origin -> refused by the Origin check as before (never the bearer path)
  assert.equal((await call('POST', '/api/bots/hermes/sync', { body: {} })).status, 403);
});

test('empty webhook thread says "Write a message below", the sidebar gear stays hidden by CSS', async () => {
  const { messagesHtml } = await import('../public/bots-view.js');
  assert.match(messagesHtml([], { empty: 'Write a message below to chat with mycodebox (Grok Bot).' }), /Write a message below to chat with mycodebox \(Grok Bot\)\./);
  assert.match(messagesHtml([]), /new Hermes session/);
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.session-list li\.bot-row \.bgear\[hidden\]\{ display:none; \}/);
});

// ---- sidebar usage share + Grok Bot look ----
test('usage share: /api/bots gives each webhook bot its share (thisWeek > 0, else last7Days, else 0% wk), matched by id, project or label', async () => {
  const bots = [...BOTS,
    { id: 'grokbot-virtualpytest', label: 'VirtualGrok', type: 'webhook', project: 'virtualpytest', model: 'Grok Bot', secretRef: 'grokbot-webhooks:x' },
    { id: 'grokbot-voicebox', label: 'VoiceGrok', type: 'webhook', project: 'voicebox', model: 'Grok Bot', secretRef: 'grokbot-webhooks:y' }];
  const { state, svc } = setup({ bots });
  const share = (id) => svc.list().bots.find((b) => b.id === id).share;
  assert.equal(share('grokbot-mycodebox'), null);   // no snapshot pushed yet
  fs.writeFileSync(path.join(state, 'grokbot-usage.json'), JSON.stringify({ windows: {
    thisWeek: [{ bot: 'voicebox', sharePct: 40 }, { bot: 'Boss', sharePct: 10 }],
    last7Days: [{ bot: 'voicebox', sharePct: 50 }, { bot: 'mycodebox', sharePct: 20 }, { bot: 'virtualpytest', sharePct: '<1' }],
    last30Days: [] } }));
  assert.deepEqual(share('grokbot-boss'), { pct: 10, window: 'thisWeek', text: '10% wk' });
  assert.deepEqual(share('grokbot-mycodebox'), { pct: 20, window: 'last7Days', text: '20% wk' });
  assert.deepEqual(share('grokbot-virtualpytest'), { pct: '<1', window: 'last7Days', text: '<1% wk' });
  assert.deepEqual(share('grokbot-voicebox'), { pct: 40, window: 'thisWeek', text: '40% wk' });
  fs.writeFileSync(path.join(state, 'grokbot-usage.json'), JSON.stringify({ windows: { thisWeek: [], last7Days: [], last30Days: [] } }));
  assert.deepEqual(share('grokbot-boss'), { pct: 0, window: null, text: '0% wk' });
  assert.equal(svc.list().bots.find((b) => b.id === 'hermes').share, undefined);
  assert.deepEqual(W.usageShareOf({ windows: { thisWeek: [{ bot: 'CodeGrok', sharePct: 3 }] } }, { id: 'x1', label: 'CodeGrok' }).pct, 3);
});

test('CSS hooks: webhook rows and the webhook chat view are marked, and the Grok Bot styles stay scoped', async () => {
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const view = fs.readFileSync(new URL('../public/bots-view.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(app, /li\.classList\.toggle\('webhook', grok\)/);
  assert.match(app, /li\.dataset\.botType = b\.type/);
  assert.match(app, /paintEstimateChip\(li\.querySelector\('\.tok'\), b\.usage, b\.share\)/);
  assert.match(app, /Estimated tokens from mirrored messages \(~4 chars\/token; Grok Bot does not report raw token counts\)/);
  assert.doesNotMatch(app, /paintShareChip/);
  // Grok Bot bubbles keep the bot chat's font (JetBrains Mono, S / M / L through --tf): no sans-serif override
  const grokCss = css.slice(css.indexOf('Grok Bot look (owner'));
  assert.doesNotMatch(grokCss, /font-family/);
  assert.match(css, /\.bt-m\{[^\n]*\n?[^}]*font-size:max\(11px, calc\(var\(--tf, 12\) \* 1px\)\)/);
  assert.match(view, /root\.classList\.toggle\('is-webhook', b\?\.type === 'webhook'\)/);
  // the accent is the Grok Bot magenta unless bots.json sets a colour (the automatic palette colour is not an override)
  assert.match(view, /b\.accent \|\| '#d81b75'/);
  assert.equal(setup().svc.list().bots.find((b) => b.id === 'grokbot-mycodebox').accent, null);
  const { chatHeadHtml } = await import('../public/bots-view.js');
  assert.match(chatHeadHtml({ id: 'g', type: 'webhook', status: 'idle' }, [], { asCard: true }), /bt-chip grok/);
  // the hidden gear keeps its slot (alignment), and every Grok Bot chat rule is scoped to .is-webhook
  assert.match(css, /\.session-list li\.bot-row \.bgear\[hidden\]\{ display:inline-flex; visibility:hidden;/);
  const grokRules = css.split('\n').filter((l) => /--gb-|\.bt-m\.me\{[^}]*gb/.test(l) && l.includes('{'));
  for (const l of grokRules) assert.match(l, /webhook/, l);
  assert.match(css, /\.bots-view\.is-webhook \.bt-msgs \.bt-m\.me\{[^}]*border-radius:18px 18px 4px 18px/);
});

test('token estimate: a webhook bot reports estimated tokens from its stored messages (~4 chars/token), Hermes unchanged', async () => {
  const { svc } = setup();
  const u0 = svc.list().bots.find((b) => b.id === 'grokbot-mycodebox').usage;
  assert.equal(u0, null);
  svc.webhookSync('grokbot-mycodebox', `Bearer ${TOKEN}`, { messages: [
    { id: 'gb-1', role: 'user', text: 'a'.repeat(100) }, { id: 'gb-2', role: 'assistant', text: 'b'.repeat(300) }] });
  const u = svc.list().bots.find((b) => b.id === 'grokbot-mycodebox').usage;
  assert.equal(u.estimated, true); assert.equal(u.totalTokens, 100); assert.equal(u.windowDays, 14);
  svc.webhookSync('grokbot-mycodebox', `Bearer ${TOKEN}`, { messages: [{ id: 'gb-3', role: 'assistant', text: 'c'.repeat(40) }] });
  assert.equal(svc.list().bots.find((b) => b.id === 'grokbot-mycodebox').usage.totalTokens, 110);
});

// ---- sync on open: POST /api/bots/:id/sync-request ----
test('sync-request: signed {action:"sync"} POST with syncUrl and since; cooldown vs force; no thread message; non-webhook refused', async () => {
  let t = Date.parse('2026-12-11T10:00:00Z');
  const { svc, posts, state } = setup({ now: () => t });
  const st = async (fn) => { try { await fn(); return 200; } catch (e) { return e.status; } };
  assert.equal(await st(() => svc.webhookSyncRequest('hermes', {})), 400);
  assert.equal(await st(() => svc.webhookSyncRequest('ghost', {})), 404);
  svc.webhookSync('grokbot-mycodebox', `Bearer ${TOKEN}`, { messages: [{ id: 'gb-1', role: 'user', text: 'hi', ts: t - 60000 }] });
  const before = svc.thread('grokbot-mycodebox', 'grokbot-mirror').length;
  assert.deepEqual(await svc.webhookSyncRequest('grokbot-mycodebox', { base: 'https://dash.example.test' }), { status: 'requested', threadId: 'grokbot-mirror' });
  assert.equal(posts.length, 1);
  const p = posts[0];
  assert.equal(p.url, URL1);
  assert.equal(W.verifySignature(p.headers[W.SIGNATURE_HEADER], SECRET, p.body, { nowMs: t }), true);
  assert.deepEqual(JSON.parse(p.body), { action: 'sync', botId: 'grokbot-mycodebox', threadId: 'grokbot-mirror',
    syncUrl: 'https://dashboard.example.test/api/bots/grokbot-mycodebox/sync', since: new Date(t - 60000).toISOString(), limit: 40 });
  assert.equal(svc.thread('grokbot-mycodebox', 'grokbot-mirror').length, before);   // no fake message
  // cooldown: 30 s for a plain request, force bypasses it but not a 3 s double-click guard
  t += 5000;
  assert.equal((await svc.webhookSyncRequest('grokbot-mycodebox', {})).status, 'throttled');
  assert.equal((await svc.webhookSyncRequest('grokbot-mycodebox', { force: true })).status, 'requested');
  assert.equal((await svc.webhookSyncRequest('grokbot-mycodebox', { force: true })).status, 'throttled');
  t += 31000;
  assert.equal((await svc.webhookSyncRequest('grokbot-mycodebox', {})).status, 'requested');
  assert.equal(posts.length, 3);
  // a bot with no thread yet: since null
  assert.equal((await svc.webhookSyncRequest('grokbot-boss', {})).status, 'failed');   // placeholder URL
  assert.equal(W.syncUrlOf({ id: 'b', callbackUrl: 'https://h.example.test/api/bots/b/reply' }), 'https://h.example.test/api/bots/b/sync');
  assert.ok(state);
});

test('route POST /api/bots/:id/sync-request: Origin check, webhook only', async () => {
  const { call } = routes();
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/sync-request', { body: {} })).status, 403);
  const ok = await call('POST', '/api/bots/grokbot-mycodebox/sync-request', { headers: { origin: 'https://dashboard.example.test' }, body: {} });
  assert.equal(ok.status, 200); assert.equal(ok.body.status, 'requested');
  assert.equal((await call('POST', '/api/bots/hermes/sync-request', { headers: { origin: 'https://dashboard.example.test' }, body: {} })).status, 400);
});

test('UI hooks: no sync on open/select (zero tokens); the manual refresh button alone sends the sync-request', () => {
  const view = fs.readFileSync(new URL('../public/bots-view.js', import.meta.url), 'utf8');
  assert.match(view, /data-gb-sync/);
  assert.match(view, /if \(e\.target\.closest\('\[data-gb-sync\]'\)\) \{ requestSync\(true\); return; \}/);
  assert.match(view, /sync-request`, \{ method: 'POST', body: force \? \{ force: true \} : \{\} \}/);
  assert.doesNotMatch(view, /requestSync\(false\)/);
  assert.doesNotMatch(view, /syncPending/);
  // requestSync appears only in its definition and the button handler
  assert.equal((view.match(/requestSync\(/g) || []).length, 2);
});

test('a bot card whose list has not loaded says Loading, not "This bot is gone"; no open-sync waits for the list', () => {
  const view = fs.readFileSync(new URL('../public/bots-view.js', import.meta.url), 'utf8');
  assert.match(view, /asCard && v\.sel && !v\.loaded \? '<span class="bt-dim">Loading…<\/span>/);
  assert.match(view, /v\.loaded = true;/);
  assert.doesNotMatch(view, /syncPending/);
});

// ---- Grok Bot right panel: GET/POST /api/bots/:id/panel and the panel fields of /sync ----
test('panel GET: project goals from the repo on disk + bot goals, mapped bot-scoring row, routines and needsYou', async () => {
  const repo = tmp('panel-repo-');
  fs.mkdirSync(path.join(repo, 'docs', 'goals'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'GOALS.md'), '# Goals\n\n## G0. First goal\nStatus: active\n\nFirst goal does things.\n\n## G1. Second goal\nStatus: done\n');
  fs.writeFileSync(path.join(repo, 'docs', 'goals', 'GOAL-1.md'), '---\nstatus: open\n---\n# GOAL-1: From the goal file\n\nGoal file paragraph.\n');
  const scoreRow = { id: 'mycodebox', name: 'mycodebox', weekly: { score: 80, pillars: { delivery: 20, usage: 20, autonomy: 20, alignment: 20 }, delta: 1 } };
  const view = { bots: [scoreRow, { id: 'boss', name: 'boss', weekly: { score: 50 } }] };
  let called = 0;
  const { svc } = setup({ scoring: async () => { called++; return view; }, projectRoot: async (p) => (p === 'mycodebox' ? repo : null) });
  const auth = `Bearer ${TOKEN}`;
  await assert.rejects(() => svc.webhookPanel('hermes'), (e) => e.status === 404);
  await assert.rejects(() => svc.webhookPanel('ghost'), (e) => e.status === 404);
  svc.webhookPanelSet('grokbot-mycodebox', auth, { goals: [{ title: 'Bot goal', status: 'open' }], routines: [{ name: 'Daily', schedule: '0 9 * * *' }], needsYou: [{ title: 'Approve deploy', kind: 'approval', detail: 'v1' }] });
  const p = await svc.webhookPanel('grokbot-mycodebox');
  assert.equal(p.botId, 'grokbot-mycodebox');
  assert.deepEqual(p.goals.projectGoals, [{ id: 'G0', title: 'First goal', status: 'active', description: 'First goal does things.' }, { id: 'G1', title: 'Second goal', status: 'done', description: null }, { id: 'GOAL-1', title: 'From the goal file', status: 'open', description: 'Goal file paragraph.' }]);
  assert.deepEqual(p.goals.botGoals, [{ title: 'Bot goal', status: 'open', done: false, note: null }]);
  assert.deepEqual(p.score, scoreRow);
  assert.deepEqual(p.routines, [{ name: 'Daily', schedule: '0 9 * * *', trigger: null, enabled: true, note: null, nextRun: null }]);
  assert.deepEqual(p.needsYou, [{ title: 'Approve deploy', kind: 'approval', detail: 'v1', since: null }]);
  assert.ok(p.updatedAt);
  assert.equal(called, 1);
  // a bot with no project: no project goals, the mapped row still comes from its id
  const boss = await svc.webhookPanel('grokbot-boss');
  assert.deepEqual(boss.goals.projectGoals, []);
  assert.equal(boss.score.id, 'boss');
  // scoring or repo read failing leaves the rest working (score null, no goals)
  const { svc: broken } = setup({ scoring: async () => { throw new Error('down'); }, projectRoot: async () => { throw new Error('no home'); } });
  const b = await broken.webhookPanel('grokbot-mycodebox');
  assert.equal(b.score, null); assert.deepEqual(b.goals.projectGoals, []);
});

test('panel POST: bearer auth, validation before any write, atomic panel.json, partial update and clear', async () => {
  let clock = Date.parse('2026-12-20T10:00:00Z');
  const { svc, state, changes } = setup({ now: () => clock });
  const auth = `Bearer ${TOKEN}`;
  const file = path.join(state, 'bots', 'grokbot-mycodebox', 'panel.json');
  assert.equal((() => { try { svc.webhookPanelSet('hermes', auth, {}); } catch (e) { return e.status; } })(), 404);
  assert.equal((() => { try { svc.webhookPanelSet('grokbot-mycodebox', '', {}); } catch (e) { return e.status; } })(), 401);
  assert.equal((() => { try { svc.webhookPanelSet('grokbot-mycodebox', 'Bearer nope-token-000', {}); } catch (e) { return e.status; } })(), 401);
  assert.equal((() => { try { svc.webhookPanelSet('grokbot-mycodebox', auth, {}); } catch (e) { return e.status; } })(), 400);
  assert.equal((() => { try { svc.webhookPanelSet('grokbot-mycodebox', auth, { routines: [{ name: '' }] }); } catch (e) { return e.status; } })(), 400);
  assert.equal(fs.existsSync(file), false);
  const n = changes.length;
  const r1 = svc.webhookPanelSet('grokbot-mycodebox', auth, { routines: [{ name: 'Morning', trigger: 'cron', enabled: false }], needsYou: [{ prompt: 'Question?', kind: 'question' }] });
  assert.deepEqual(r1, { updatedAt: '2026-12-20T10:00:00.000Z', routines: [{ name: 'Morning', schedule: null, trigger: 'cron', enabled: false, note: null, nextRun: null }], needsYou: [{ title: 'Question?', kind: 'question', detail: null, since: null }], goals: [] });
  assert.equal(changes.length, n + 1);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk, { version: 1, routines: r1.routines, needsYou: r1.needsYou, goals: [], updatedAt: r1.updatedAt });
  assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')).length, 0);   // atomic: no tmp left
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /fake-hook-1|test-signing|test-callback/);
  // partial update keeps the fields left out, and a new time
  clock += 60000;
  const r2 = svc.webhookPanelSet('grokbot-mycodebox', auth, { goals: [{ title: 'Ship it', done: false }] });
  assert.equal(r2.updatedAt, '2026-12-20T10:01:00.000Z');
  assert.deepEqual(r2.routines, r1.routines); assert.deepEqual(r2.needsYou, r1.needsYou);
  assert.deepEqual(r2.goals, [{ title: 'Ship it', status: null, done: false, note: null }]);
  // an empty array clears just that field
  const r3 = svc.webhookPanelSet('grokbot-mycodebox', auth, { needsYou: [] });
  assert.deepEqual(r3.needsYou, []); assert.deepEqual(r3.routines, r1.routines); assert.deepEqual(r3.goals, r2.goals);
  // a bad update is refused and leaves the stored panel untouched
  const before = fs.readFileSync(file, 'utf8');
  assert.equal((() => { try { svc.webhookPanelSet('grokbot-mycodebox', auth, { routines: [{ name: 'x', unknown: 1 }] }); } catch (e) { return e.status; } })(), 400);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('sync with panel fields saves both the thread and panel.json; sync without them is unchanged; bad panel writes nothing', async () => {
  let clock = Date.parse('2026-12-21T08:00:00Z');
  const { svc, state, changes } = setup({ now: () => clock });
  const auth = `Bearer ${TOKEN}`;
  const panelFile = path.join(state, 'bots', 'grokbot-mycodebox', 'panel.json');
  const msgs = [{ id: 'gb-1', role: 'user', text: 'hello', ts: 1765450000000 }];
  const body = { messages: msgs, routines: [{ name: 'Hourly', schedule: 'hourly' }], needsYou: [{ title: 'Review PR', kind: 'review' }], goals: ['Bot goal'] };
  const r = svc.webhookSync('grokbot-mycodebox', auth, body);
  assert.equal(r.threadId, 'grokbot-mirror'); assert.equal(r.added, 1);
  assert.deepEqual(r.panel.routines, [{ name: 'Hourly', schedule: 'hourly', trigger: null, enabled: true, note: null, nextRun: null }]);
  assert.deepEqual(r.panel.needsYou, [{ title: 'Review PR', kind: 'review', detail: null, since: null }]);
  assert.deepEqual(r.panel.goals, [{ title: 'Bot goal', status: null, done: false, note: null }]);
  assert.equal(r.panel.updatedAt, '2026-12-21T08:00:00.000Z');
  assert.equal(JSON.parse(fs.readFileSync(panelFile, 'utf8')).updatedAt, r.panel.updatedAt);
  const changesAfterFirst = changes.length;
  // the same sync again, even later: idempotent for the panel too (same updatedAt, same file, no broadcast)
  const before = fs.readFileSync(panelFile, 'utf8');
  clock += 60000;
  const again = svc.webhookSync('grokbot-mycodebox', auth, body);
  assert.deepEqual(again, { threadId: 'grokbot-mirror', added: 0, updated: 0, total: 1, panel: r.panel });
  assert.equal(fs.readFileSync(panelFile, 'utf8'), before);
  assert.equal(changes.length, changesAfterFirst);
  // messages only: exact old response shape, panel.json untouched
  const r2 = svc.webhookSync('grokbot-mycodebox', auth, { messages: [...msgs, { id: 'gb-2', role: 'assistant', text: 'hi', ts: 1765450001000 }] });
  assert.deepEqual(r2, { threadId: 'grokbot-mirror', added: 1, updated: 0, total: 2 });
  assert.equal(fs.readFileSync(panelFile, 'utf8'), before);
  // messages unchanged but panel fields new: the panel saves and broadcasts without touching the thread
  clock += 60000;
  const only = svc.webhookSync('grokbot-mycodebox', auth, { messages: msgs, goals: ['New goal'] });
  assert.deepEqual(only, { threadId: 'grokbot-mirror', added: 0, updated: 0, total: 2, panel: { version: 1, routines: r.panel.routines, needsYou: r.panel.needsYou, goals: [{ title: 'New goal', status: null, done: false, note: null }], updatedAt: '2026-12-21T08:02:00.000Z' } });
  // a bad panel field rejects the whole sync: no message, no panel change
  const beforeBad = fs.readFileSync(panelFile, 'utf8');
  const st = (fn) => { try { fn(); return 200; } catch (e) { return e.status; } };
  assert.equal(st(() => svc.webhookSync('grokbot-mycodebox', auth, { messages: [{ id: 'gb-3', role: 'user', text: 'nope', ts: 1765450002000 }], routines: 'bad' })), 400);
  assert.equal(fs.readFileSync(panelFile, 'utf8'), beforeBad);
  assert.deepEqual(svc.thread('grokbot-mycodebox', 'grokbot-mirror').map((m) => m.id), ['gb-1', 'gb-2']);
});

test('route GET/POST /api/bots/:id/panel: dashboard read, bearer write, 404 on Hermes and unknown', async () => {
  const repo = tmp('panel-route-repo-');
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'GOALS.md'), '## G0. Route goal\nStatus: active\n');
  const { call } = routes({ scoring: async () => ({ bots: [{ id: 'mycodebox', name: 'mycodebox', weekly: { score: 90, pillars: { delivery: 22, usage: 22, autonomy: 23, alignment: 23 }, delta: 3 } }] }), projectRoot: async () => repo });
  const auth = { authorization: `Bearer ${TOKEN}` };
  const empty = await call('GET', '/api/bots/grokbot-mycodebox/panel');
  assert.equal(empty.status, 200);
  assert.equal(empty.body.ok, true); assert.equal(empty.body.botId, 'grokbot-mycodebox');
  assert.deepEqual(empty.body.goals.projectGoals, [{ id: 'G0', title: 'Route goal', status: 'active', description: null }]);
  assert.equal(empty.body.score.id, 'mycodebox');
  assert.deepEqual(empty.body.routines, []); assert.deepEqual(empty.body.needsYou, []); assert.equal(empty.body.updatedAt, null);
  assert.equal((await call('GET', '/api/bots/hermes/panel')).status, 404);
  assert.equal((await call('GET', '/api/bots/nobody/panel')).status, 404);
  // the bot writes with its bearer token; no browser Origin needed, wrong/missing token 401, Hermes 404
  const body = { routines: [{ name: 'Nightly', trigger: 'nightly' }], needsYou: [{ title: 'Pick a branch', kind: 'input' }], goals: [{ title: 'Route goal 2' }] };
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/panel', { body })).status, 401);
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/panel', { headers: { authorization: 'Bearer wrong-token-000' }, body })).status, 401);
  assert.equal((await call('POST', '/api/bots/hermes/panel', { headers: auth, body })).status, 404);
  assert.equal((await call('POST', '/api/bots/nobody/panel', { headers: auth, body })).status, 404);
  assert.equal((await call('POST', '/api/bots/grokbot-mycodebox/panel', { headers: auth, body: { routines: [{ name: 5 }] } })).status, 400);
  const put = await call('POST', '/api/bots/grokbot-mycodebox/panel', { headers: auth, body });
  assert.equal(put.status, 200); assert.equal(put.body.ok, true);
  assert.deepEqual(put.body.routines, [{ name: 'Nightly', schedule: null, trigger: 'nightly', enabled: true, note: null, nextRun: null }]);
  const after = await call('GET', '/api/bots/grokbot-mycodebox/panel');
  assert.deepEqual(after.body.routines, put.body.routines);
  assert.deepEqual(after.body.needsYou, [{ title: 'Pick a branch', kind: 'input', detail: null, since: null }]);
  assert.deepEqual(after.body.goals.botGoals, [{ title: 'Route goal 2', status: null, done: false, note: null }]);
  // /sync through the route still returns the old body without panel fields, and adds panel when sent
  const syncPlain = await call('POST', '/api/bots/grokbot-mycodebox/sync', { headers: auth, body: { messages: [{ id: 'r-1', role: 'user', text: 'hi', ts: 1765450000000 }] } });
  assert.equal(syncPlain.status, 200); assert.deepEqual(syncPlain.body, { ok: true, threadId: 'grokbot-mirror', added: 1, updated: 0, total: 1 });
  const syncPanel = await call('POST', '/api/bots/grokbot-mycodebox/sync', { headers: auth, body: { messages: [{ id: 'r-2', role: 'assistant', text: 'yo', ts: 1765450001000 }], routines: [] } });
  assert.equal(syncPanel.status, 200); assert.equal(syncPanel.body.added, 1); assert.deepEqual(syncPanel.body.panel.routines, []);
  assert.equal((await call('GET', '/api/bots/grokbot-mycodebox/panel')).body.routines.length, 0);
});

test('attachments: the payload carries download URLs, and only this bot\'s own attached files are served, with the token', async () => {
  const { state } = setup();
  const uploadsDir = tmp('webhook-uploads-');
  const png = '1798393141475-873913-image.png', other = '1798393141476-873914-private.md', gone = '1798393141477-873915-gone.txt';
  fs.writeFileSync(path.join(uploadsDir, png), Buffer.from([0x89, 0x50, 0xff, 0x00]));
  fs.writeFileSync(path.join(uploadsDir, other), 'not attached');
  const posts = [];
  const r = createBoardsBotsRoutes({ stateDir: state, uploadsDir, publicUrl: 'https://dashboard.example.test', json: (res, status, body) => { res.status = status; res.body = body; },
    readJsonBody: async (req) => req.body, notify: () => {}, fetchImpl: async (u, o) => { posts.push(JSON.parse(o.body)); return { status: 200 }; } });
  const get = async (bot, name, token = TOKEN) => {
    const res = { setHeader() {}, writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.body = b; } };
    const url = `/api/bots/${bot}/upload/${name}`;
    await r.handle({ method: 'GET', url, headers: { host: 'dashboard.example.test', ...(token ? { authorization: `Bearer ${token}` } : {}) } }, res, url);
    return res;
  };
  const s = r.bots.send('grokbot-mycodebox', { text: `look @${uploadsDir}/${png}` });
  await settle(r.bots, 'grokbot-mycodebox');
  const url = `https://dashboard.example.test/api/bots/grokbot-mycodebox/upload/${png}`;
  assert.deepEqual(posts[0].attachments, [{ name: png, type: 'image/png', size: 4, url }]);
  assert.ok(posts[0].text.startsWith(`look [attachment: ${png}]`)); assert.ok(posts[0].text.includes(url));
  assert.ok(!posts[0].text.includes(uploadsDir)); assert.ok(!posts[0].text.includes(TOKEN));
  const ok = await get('grokbot-mycodebox', png);
  assert.equal(ok.status, 200); assert.equal(ok.headers['content-type'], 'image/png'); assert.deepEqual([...ok.body], [0x89, 0x50, 0xff, 0x00]);
  assert.equal((await get('grokbot-mycodebox', png, '')).status, 401);
  assert.equal((await get('grokbot-mycodebox', png, 'wrong-token-000')).status, 401);
  assert.equal((await get('grokbot-mycodebox', other)).status, 404);
  assert.equal((await get('grokbot-boss', png)).status, 404);
  assert.equal((await get('hermes', png)).status, 404);
  // a file that is gone fails the turn, nothing is posted
  r.bots.webhookReply('grokbot-mycodebox', `Bearer ${TOKEN}`, { replyTo: s.msg.id, text: 'ok' });
  r.bots.send('grokbot-mycodebox', { text: `@${uploadsDir}/${gone}`, thread: s.thread });
  await settle(r.bots, 'grokbot-mycodebox');
  assert.equal(posts.length, 1);
  assert.match(r.bots.thread('grokbot-mycodebox', s.thread).at(-1).text, /is gone from the codebox/);
});

test('attachments: a PDF is announced and served to the bot as application/pdf, byte for byte', async () => {
  const { state } = setup();
  const uploadsDir = tmp('webhook-pdf-');
  const pdf = '1798393141478-873916-Mon_rapport.pdf', bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff]);
  fs.writeFileSync(path.join(uploadsDir, pdf), bytes);
  const posts = [];
  const r = createBoardsBotsRoutes({ stateDir: state, uploadsDir, publicUrl: 'https://dashboard.example.test', json: (res, status, body) => { res.status = status; res.body = body; },
    readJsonBody: async (req) => req.body, notify: () => {}, fetchImpl: async (u, o) => { posts.push(JSON.parse(o.body)); return { status: 200 }; } });
  r.bots.send('grokbot-mycodebox', { text: `read @${uploadsDir}/${pdf}` });
  await settle(r.bots, 'grokbot-mycodebox');
  const url = `/api/bots/grokbot-mycodebox/upload/${pdf}`;
  assert.deepEqual(posts[0].attachments, [{ name: pdf, type: 'application/pdf', size: bytes.length, url: `https://dashboard.example.test${url}` }]);
  const res = { setHeader() {}, writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.body = b; } };
  await r.handle({ method: 'GET', url, headers: { host: 'dashboard.example.test', authorization: `Bearer ${TOKEN}` } }, res, url);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/pdf');
  assert.deepEqual([...res.body], [...bytes]);
});

// ---- zero-token watcher feed: partial batches, cross-id dedupe, lastSeenAt unread ----
test('sync: a partial batch appends and never wipes; cross-id duplicates (gb- vs gbx-) are stored once in either order', () => {
  const { svc } = setup();
  const id = 'grokbot-mycodebox', auth = `Bearer ${TOKEN}`, T = Date.parse('2026-12-20T10:00:00Z');
  const sync = (...messages) => svc.webhookSync(id, auth, { messages });
  // first full import
  assert.deepEqual(sync(
    { id: 'gb-proj-1', role: 'user', text: 'Hello there', ts: T },
    { id: 'gb-proj-2', role: 'assistant', text: 'Hi Joachim', ts: T + 2000 },
  ), { threadId: 'grokbot-mirror', added: 2, updated: 0, total: 2 });
  // gb- first, then gbx- with whitespace differences and a rounded timestamp within 10 minutes: already present
  assert.deepEqual(sync({ id: 'gbx-entry-11', role: 'assistant', text: '  Hi   Joachim\n', ts: T + 2000 }), { threadId: 'grokbot-mirror', added: 0, updated: 0, total: 2 });
  assert.deepEqual(sync({ id: 'gbx-entry-12', role: 'assistant', text: 'Hi Joachim', ts: T + 7 * 60 * 1000 }), { threadId: 'grokbot-mirror', added: 0, updated: 0, total: 2 });   // rounded / later copy still inside the window
  // gbx- first, then gb-: the same message under the other id is not added again
  assert.deepEqual(sync({ id: 'gbx-entry-13', role: 'assistant', text: 'Rounded copy', ts: T + 60 * 1000 }), { threadId: 'grokbot-mirror', added: 1, updated: 0, total: 3 });
  assert.deepEqual(sync({ id: 'gb-proj-3', role: 'assistant', text: 'Rounded   copy', ts: T + 30 * 1000 }), { threadId: 'grokbot-mirror', added: 0, updated: 0, total: 3 });
  // two ids in the same batch with the same message count once
  assert.deepEqual(sync(
    { id: 'gbx-entry-14', role: 'assistant', text: 'Batch dup', ts: T + 100 * 1000 },
    { id: 'gb-proj-4', role: 'assistant', text: 'Batch dup', ts: T + 110 * 1000 },
  ), { threadId: 'grokbot-mirror', added: 1, updated: 0, total: 4 });
  // identical short texts far apart in time stay separate ("Status" 20 min later)
  assert.deepEqual(sync({ id: 'gbx-entry-15', role: 'assistant', text: 'Status', ts: T + 120 * 1000 }), { threadId: 'grokbot-mirror', added: 1, updated: 0, total: 5 });
  assert.deepEqual(sync({ id: 'gbx-entry-16', role: 'assistant', text: 'Status', ts: T + 22 * 60 * 1000 }), { threadId: 'grokbot-mirror', added: 1, updated: 0, total: 6 });
  // same text and time under the other role is a different message
  assert.deepEqual(sync({ id: 'gbx-entry-17', role: 'user', text: 'Status', ts: T + 22 * 60 * 1000 }), { threadId: 'grokbot-mirror', added: 1, updated: 0, total: 7 });
  // two distinct replies with the same short text and no ts in one batch are both kept (no cross-id merge on sync time)
  assert.deepEqual(sync(
    { id: 'gbx-nots-1', role: 'assistant', text: 'Status' },
    { id: 'gbx-nots-2', role: 'assistant', text: 'Status' },
  ), { threadId: 'grokbot-mirror', added: 2, updated: 0, total: 9 });
  // a later partial batch keeps every earlier message
  const before = svc.thread(id, 'grokbot-mirror').map((m) => m.id);
  assert.deepEqual(sync({ id: 'gbx-entry-18', role: 'assistant', text: 'brand new', ts: T + 60 * 60 * 1000 }), { threadId: 'grokbot-mirror', added: 1, updated: 0, total: 10 });
  const after = svc.thread(id, 'grokbot-mirror');
  assert.equal(after.length, before.length + 1);
  for (const mid of before) assert.ok(after.some((m) => m.id === mid), `kept ${mid}`);
});

test('sync: new assistant messages after lastSeenAt raise unread, older/seen ones do not, /seen clears it', () => {
  let clock = Date.parse('2026-12-21T10:00:00Z');
  const { svc } = setup({ now: () => clock });
  const id = 'grokbot-mycodebox', auth = `Bearer ${TOKEN}`;
  const bot = () => svc.list().bots.find((b) => b.id === id);
  const neverSeen = clock + 3600000;
  svc.webhookSync(id, auth, { messages: [
    { id: 'hist-q', role: 'user', text: 'question', ts: neverSeen - 120000 },
    { id: 'hist-a', role: 'assistant', text: 'answer', ts: neverSeen - 115000 }] });
  assert.equal(bot().unread, 0);   // first import is history
  const seenAt = new Date(neverSeen).toISOString();
  clock = neverSeen;
  assert.equal(svc.seen(id).unread, 0);
  // an assistant message timestamped before the last seen mark (late history, newer than the thread's newest) is not unread
  svc.webhookSync(id, auth, { messages: [{ id: 'late-old', role: 'assistant', text: 'late old', ts: Date.parse(seenAt) - 10000 }] });
  assert.equal(bot().unread, 0);
  // a new assistant message after lastSeenAt raises the badge, same status grammar as a reply
  svc.webhookSync(id, auth, { messages: [{ id: 'new-a', role: 'assistant', text: 'fresh answer', ts: Date.parse(seenAt) + 5000 }] });
  assert.deepEqual([bot().unread, bot().status], [1, 'done']);
  // a duplicate of that message under another id raises nothing more
  svc.webhookSync(id, auth, { messages: [{ id: 'gbx-new-a', role: 'assistant', text: 'fresh  answer', ts: Date.parse(seenAt) + 20000 }] });
  assert.equal(bot().unread, 1);
  // a user message after the mark is not an alert
  svc.webhookSync(id, auth, { messages: [{ id: 'new-u', role: 'user', text: 'a new question', ts: Date.parse(seenAt) + 30000 }] });
  assert.equal(bot().unread, 1);
  // opening the thread clears the badge
  assert.equal(svc.seen(id).unread, 0);
  assert.equal(bot().unread, 0);
  assert.equal(bot().status, 'idle');
});

// ---- watcher heartbeat ----
test('watcher heartbeat: bearer auth without Origin, atomic store + receivedAt, read, never/stale; watcher is reserved', async () => {
  const clock = Date.parse('2026-12-21T10:00:00Z');
  const { call, state } = routes();
  const auth = { authorization: `Bearer ${TOKEN}` };
  const hb = path.join(state, 'bots', 'watcher-heartbeat.json');
  // never received: read says so, Grok Bot rows are marked stale, Hermes rows are untouched
  const empty = await call('GET', '/api/bots/watcher/heartbeat');
  assert.equal(empty.status, 200); assert.equal(empty.body.watcher, null); assert.equal(empty.body.stale, true);
  const list0 = await call('GET', '/api/bots');
  assert.equal(list0.status, 200); assert.equal(list0.body.watcher, null);
  assert.equal(list0.body.bots.find((b) => b.id === 'grokbot-mycodebox').watcherStale, true);
  assert.equal(list0.body.bots.find((b) => b.id === 'hermes').watcherStale, undefined);
  // auth: missing or wrong token 401, no Origin needed, bad bodies 400 and nothing written
  const body = { at: clock - 1000, lastSeq: 42, bots: { 'grokbot-mycodebox': { lastSeq: 42 } } };
  assert.equal((await call('POST', '/api/bots/watcher/heartbeat', { body })).status, 401);
  assert.equal((await call('POST', '/api/bots/watcher/heartbeat', { headers: { authorization: 'Bearer wrong-token-123' }, body })).status, 401);
  assert.equal((await call('POST', '/api/bots/watcher/heartbeat', { headers: auth, body: {} })).status, 400);
  assert.equal((await call('POST', '/api/bots/watcher/heartbeat', { headers: auth, body: { at: 'not a date' } })).status, 400);
  assert.equal((await call('POST', '/api/bots/watcher/heartbeat', { headers: auth, body: { at: clock, lastSeq: 'x' } })).status, 400);
  assert.equal((await call('POST', '/api/bots/watcher/heartbeat', { headers: auth, body: { at: clock, bots: 'x' } })).status, 400);
  assert.equal(fs.existsSync(hb), false);
  // accepted: ISO or unix ms, stored atomically with server receivedAt, echoed
  const ok = await call('POST', '/api/bots/watcher/heartbeat', { headers: auth, body });
  assert.equal(ok.status, 200); assert.equal(ok.body.at, new Date(clock - 1000).toISOString()); assert.ok(!Number.isNaN(Date.parse(ok.body.receivedAt)));   // server clock
  const stored = JSON.parse(fs.readFileSync(hb, 'utf8'));
  assert.deepEqual({ ...stored, receivedAt: undefined }, { at: new Date(clock - 1000).toISOString(), lastSeq: 42, bots: { 'grokbot-mycodebox': { lastSeq: 42 } }, receivedAt: undefined });
  assert.equal(stored.receivedAt, ok.body.receivedAt);
  assert.equal(fs.readdirSync(path.dirname(hb)).filter((f) => f.endsWith('.tmp')).length, 0);
  const unixMs = await call('POST', '/api/bots/watcher/heartbeat', { headers: auth, body: { at: clock, bots: [{ id: 'grokbot-mycodebox' }] } });
  assert.equal(unixMs.status, 200); assert.equal(unixMs.body.at, new Date(clock).toISOString()); assert.ok(Array.isArray(unixMs.body.bots));
  const got = await call('GET', '/api/bots/watcher/heartbeat');
  assert.equal(got.status, 200); assert.equal(got.body.stale, false); assert.ok(got.body.watcher.ageMs >= 0 && got.body.watcher.ageMs < W.WATCHER_STALE_MS);
  const list1 = await call('GET', '/api/bots');
  assert.equal(list1.body.watcher.stale, false);
  assert.equal(list1.body.bots.find((b) => b.id === 'grokbot-mycodebox').watcherStale, false);
  // fresh at exactly 5 minutes, stale one second later (server clock from receivedAt); the row follows
  const rec = Date.parse(stored.receivedAt);
  assert.equal(W.heartbeatView(stored, rec + W.WATCHER_STALE_MS).stale, false);
  assert.equal(W.heartbeatView(stored, rec + W.WATCHER_STALE_MS + 1000).stale, true);
  assert.equal(W.heartbeatView(stored, rec + W.WATCHER_STALE_MS + 1000).ageMs, W.WATCHER_STALE_MS + 1000);
  const old = { ...stored, receivedAt: new Date(rec - W.WATCHER_STALE_MS - 1000).toISOString() };
  fs.writeFileSync(hb, JSON.stringify(old));
  const stale = await call('GET', '/api/bots/watcher/heartbeat');
  assert.equal(stale.body.stale, true); assert.ok(stale.body.watcher.ageMs > W.WATCHER_STALE_MS);
  assert.equal((await call('GET', '/api/bots')).body.bots.find((b) => b.id === 'grokbot-mycodebox').watcherStale, true);
  // `watcher` is reserved: config validation refuses it for any bot type and slugOf never generates it
  assert.match(validateBots({ version: 1, bots: [{ id: 'watcher', label: 'Watcher', type: 'webhook', secretRef: 'grokbot-webhooks:w' }] }).join(), /reserved/);
  // an existing bots.json with that id still loads (read tolerates it); writes stay strict
  assert.deepEqual(validateBots({ version: 1, bots: [{ id: 'watcher', label: 'Watcher', type: 'webhook', secretRef: 'grokbot-webhooks:w' }] }, { allowReserved: true }), []);
  assert.deepEqual(validateBots({ version: 1, bots: [{ id: 'watcher', label: 'Watcher', type: 'hermes' }] }, { allowReserved: true }), []);
  assert.match(validateBots({ version: 1, bots: [{ id: 'watcher', label: 'Watcher', type: 'hermes' }] }).join(), /reserved/);
  assert.equal(M.slugOf('watcher', []), 'watcher-2');
  // the heartbeat route is never read as a bot route, and no bot can be addressed as `watcher`
  assert.equal((await call('GET', '/api/bots/watcher/threads')).status, 404);
  assert.equal((await call('DELETE', '/api/bots/watcher', { headers: { origin: 'https://dashboard.example.test' }, body: { confirm: 'watcher' } })).status, 404);
});

test('watcher health indicator: a subtle dot on stale Grok Bot rows only (Bots view, card head, sidebar, CSS)', async () => {
  const { listHtml, watcherDotHtml } = await import('../public/bots-view.js');
  assert.equal(watcherDotHtml({ type: 'webhook', watcherStale: false }), '');
  assert.equal(watcherDotHtml({ type: 'hermes', watcherStale: true }), '');
  assert.match(watcherDotHtml({ type: 'webhook', watcherStale: true }), /class="bt-watch stale"/);
  const bots = [
    { id: 'grokbot-x', label: 'X', type: 'webhook', status: 'idle', watcherStale: true },
    { id: 'grokbot-y', label: 'Y', type: 'webhook', status: 'idle', watcherStale: false },
  ];
  const h = listHtml(bots, null);
  const row = (id) => h.split('<button').find((s) => s.includes(`data-bot="${id}"`)) || '';
  assert.match(row('grokbot-x'), /bt-watch stale/);
  assert.doesNotMatch(row('grokbot-y'), /bt-watch/);
  assert.match(chatHeadHtml({ id: 'grokbot-x', label: 'X', type: 'webhook', status: 'idle', watcherStale: true }, [], { asCard: true }), /bt-watch stale/);
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(app, /class="bwatch"/); assert.match(app, /b\.watcherStale/);
  assert.match(css, /\.bt-watch\{/); assert.match(css, /\.session-list li\.bot-row\.webhook \.bwatch\{/);
});
