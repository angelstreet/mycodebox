// A manager or automatic send never lands in a box holding a person's text: parked, typed alone later; owner sends unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createDraftHold } from '../draft-hold.js';
import { createSendQueue } from '../send-queue.js';
import { senderOf } from '../api-extras.js';
import { BROWSER_UA } from './helpers/dashboard.js';
import { typedDraft } from '../send-journal.js';
import { tmp } from './helpers-tmp.js';

const RULE = '─'.repeat(60);
const setup = () => {
  const box = { draft: true };
  const queue = createSendQueue({ file: join(tmp('draft-hold-'), 'send-queue.json') });
  const events = [];
  return { box, queue, events, hold: createDraftHold({ hasDraft: async () => box.draft, queue, log: (e) => events.push(e) }) };
};

test('a manager send onto a draft is parked, then delivered alone, once, when the box is empty', async () => {
  const { box, queue, hold } = setup();
  const typed = [];
  const send = async (session, opts) => (await hold.text(session, opts)) || (typed.push(opts.keys), { ok: true });
  const out = await send('s', { by: 'manager-agent', keys: 'go on' });
  assert.equal(out.queued, true);
  assert.equal(out.held, 'draft');
  assert.deepEqual(typed, []);
  const tick = () => queue.tick({ status: () => ({ state: 'idle' }), hasDraft: () => box.draft,
    deliver: (s, e) => send(s, { by: e.by, keys: e.keys, enter: e.enter, queueId: e.id }) });
  await tick();
  assert.deepEqual(typed, []);
  box.draft = false;
  await tick(); await tick();
  assert.deepEqual(typed, ['go on']);
  assert.equal(queue.pending('s'), 0);
});

test('a send naming no one counts as automatic; the same text waits only once', async () => {
  const { queue, events, hold } = setup();
  await hold.text('s', { keys: 'wake' });
  await hold.text('s', { keys: 'wake' });
  assert.equal(queue.pending('s'), 1);
  assert.equal(queue.list('s')[0].by, 'automatic');
  assert.equal(events.filter((e) => e.type === 'send-queued').length, 1);
});

test('the sent record is skipped once for a parked send, never for a typed one', async () => {
  const { box, hold } = setup();
  await hold.text('s', { by: 'harness', keys: 'check' });
  assert.equal(hold.wasHeld('s', 'check'), true);
  assert.equal(hold.wasHeld('s', 'check'), false);
  await hold.text('s', { by: 'harness', keys: 'check' });
  box.draft = false;
  assert.equal(await hold.text('s', { by: 'harness', keys: 'check' }), null);
  assert.equal(hold.wasHeld('s', 'check'), false);
});

test('owner sends and sends into an empty box are typed now', async () => {
  const { box, queue, hold } = setup();
  assert.equal(await hold.text('s', { by: 'owner', keys: 'mine' }), null);
  assert.equal(await hold.text('s', { by: 'owner', keys: '' }), null);
  await hold.key('s', 'Enter', 'owner');
  box.draft = false;
  assert.equal(await hold.text('s', { by: 'manager-agent', keys: 'x' }), null);
  assert.equal(await hold.text('s', { by: 'manager-agent', keys: '' }), null);
  await hold.key('s', 'Enter', 'manager-agent');
  await hold.key('s', '1', 'manager-agent');
  assert.equal(queue.pending('s'), 0);
});

test('keys that submit or change a draft are refused, an empty send too; Escape and arrows pass', async () => {
  const { queue, hold } = setup();
  for (const k of ['Enter', '1', 'y', 'Space', 'BSpace']) await assert.rejects(hold.key('s', k, 'manager-agent'), { status: 409, reason: 'draft' });
  await assert.rejects(hold.text('s', { by: 'manager-agent', keys: '' }), { status: 409 });
  for (const k of ['Escape', 'Up', 'Down', 'C-c']) await hold.key('s', k, 'manager-agent');
  assert.equal(await hold.text('s', { by: 'manager-agent', keys: '', enter: false }), null);
  assert.equal(queue.pending('s'), 0);
});

test('a queued delivery that finds a draft stays queued; a full queue refuses', async () => {
  const { queue, hold } = setup();
  await assert.rejects(hold.text('s', { by: 'harness', keys: 'a', queueId: 'q1' }), { status: 409 });
  assert.equal(queue.pending('s'), 0);
  for (let i = 0; i < 5; i++) await hold.text('s', { by: 'harness', keys: `m${i}` });
  await assert.rejects(hold.text('s', { by: 'harness', keys: 'm5' }), /queue full/);
});

test('a menu cursor is not a draft', () => {
  assert.equal(typedDraft([RULE, ' Which one?', '', ' ❯ 1. Apples', '   2. Pears', '', ' Enter to select · Esc to cancel'].join('\n')), null);
  assert.equal(typedDraft([RULE, '❯ 1. buy milk', RULE].join('\n')), '1. buy milk');   // a typed numbered line in the box stays a draft
});

test('who sent a request: its name, else the owner only for the dashboard itself', () => {
  const host = 'dash.example:7443', own = { host, origin: `https://${host}`, 'user-agent': BROWSER_UA };
  assert.equal(senderOf(own, {}), 'owner');
  assert.equal(senderOf(own, undefined), 'owner');
  assert.equal(senderOf({ ...own, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' }, {}), 'owner', 'an installed phone app');
  for (const [what, headers] of [
    ['curl with the Origin header, as the watchdog sent it', { ...own, 'user-agent': 'curl/8.0' }],
    ['a browser user agent with no Origin', { host, 'user-agent': BROWSER_UA }],
    ['a sec-fetch-site header instead of an Origin', { host, 'user-agent': 'node', 'sec-fetch-site': 'same-origin' }],
    ['another site', { ...own, origin: 'https://elsewhere.example' }],
    ['an opaque origin', { ...own, origin: 'null' }],
    ['a headless browser', { ...own, 'user-agent': BROWSER_UA.replace('Chrome', 'HeadlessChrome') }],
    ['no headers', {}],
  ]) assert.equal(senderOf(headers, {}), 'unnamed', what);
  assert.equal(senderOf(own, { by: 'manager-agent' }), 'manager-agent', 'a name wins over the browser');
  assert.equal(senderOf({}, { by: 'owner' }), 'owner');
  assert.throws(() => senderOf(own, { by: '' }), { status: 400 });
});

test('server wiring: every route that types for a request names its sender with senderOf', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  for (const [route, re] of [
    ['checked sender', /async function whoSends\(req, body\) \{\n\s*const claimed = senderOf\(req\.headers, body\)/],   // senderOf, then the caller's pane (sender-verify.js)
    ['send', /p\.startsWith\('\/api\/send\/'\)\) \{[\s\S]{0,500}?const \{ by, sender \} = await whoSends\(req, payload\);/],
    ['send-many', /async function sendMany\([^\n]*\n\s*const \{ by, sender \} = await whoSends\(req, payload\);/],
    ['mockup objection', /mockups\.object\(mo\[1\], \{ by: \(await whoSends\(req, b\)\)\.by \}\)/],
    ['revert', /const \{ by, sender \} = await whoSends\(req, b\);\n\s*const item = await decidedItem/],
    ['revert menu', /await assertAgentPane\(item\.session, by\);[^\n]*\n\s*await guardPersonOnly\(req, item\.session, by/],
    ['scroll menu', /p\.startsWith\('\/api\/scroll\/'\)\) \{[\s\S]{0,700}?await guardPersonOnly\(req, session, by/],
    ['voice', /voice\.route\([^\n]*owner: fromOwnerScreen\(req\)/],
    ['direct connections need an approved device', /ownerPeer\([^\n]*approved: approvedDevices\(join\(STATE_DIR, 'owner-devices\.json'\)\)/],
    ['voice proof starts from the dashboard headers', /function fromOwnerScreen\(req\) \{[\s\S]{0,200}?if \(fromDashboard\(req\.headers\)\)/],
  ]) assert.match(src, re, route);
  assert.match(src, /if \(!owner && await liveDraft\(session\)\) throw httpError\(409/, 'a script answering by voice never types onto unsent text');
});

test('server wiring: both typing functions ask the hold, and every call names who types', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(src, /async function sendKeys[^\n]*\n(?:[^\n]*\/\/[^\n]*\n)*\s*const parked = await draftHold\.text\(/);
  assert.match(src, /async function sendKey\([^\n]*\n[^\n]*await draftHold\.key\(/);
  assert.equal((src.match(/sendKeys\(session, 'continue', true, \{ by: resumeBy \}\)/g) || []).length, 2);   // Resume is not the owner typing
  assert.match(src, /const resumeBy = by === 'owner' \? 'resume' : by;/);
  assert.match(src, /function logSend\([^\n]*\n[^\n]*draftHold\.wasHeld\(/);
});

// the repo's own scripts once posted without a name, and the server took them for the owner
test('every script that posts to the send API names itself, and the one that types with tmux looks for a draft first', () => {
  const dir = new URL('../scripts/', import.meta.url);
  const senders = readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => [f.name, readFileSync(new URL(f.name, dir), 'utf8')])
    .filter(([, t]) => /curl[^\n]*-X POST[^\n]*\/api\/send|api\(f'\/api\/send/.test(t));
  // session-guard-hook.js sends nothing: its refusal prints the command to use, which has to name the sender too
  assert.deepEqual(senders.map(([n]) => n).sort(), ['manager-fresh.sh', 'manager-watch.sh', 'mm-manager-wake.py', 'session-guard-hook.js']);
  for (const [name, text] of senders) {
    const posts = text.split('\n').filter((l) => /-X POST[^\n]*\/api\/send|api\(f'\/api\/send/.test(l));
    for (const l of posts) assert.match(l, /['"]by['"]\s*:/, `${name}: ${l.slice(0, 120)}`);
  }
  assert.match(readFileSync(new URL('orchestrator-failover', dir), 'utf8'), /say\(\) \{ if draft "\$1"; then/);
});

test('pane-draft.js: 0 only when the box holds typed text', () => {
  const run = (row) => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/pane-draft.js', import.meta.url))], { input: `${'─'.repeat(40)}\n${row}\n${'─'.repeat(40)}\n` }).status;
  assert.equal(run('❯\u00a0my half written note'), 0);
  assert.equal(run('❯\u00a0'), 1);
});

test("a manager send is held while Claude's command list is open under the box", async () => {
  const queue = createSendQueue({ file: join(tmp('draft-hold-'), 'send-queue.json') });
  const pane = [RULE, '❯ /m', RULE, ...Array.from({ length: 22 }, (_, i) => `    /sample-${i}   Example command`)].join('\n');
  const hold = createDraftHold({ hasDraft: async () => !!typedDraft(pane), queue });
  assert.equal((await hold.text('s', { by: 'manager-agent', keys: 'go on' })).held, 'draft');
  await assert.rejects(hold.key('s', 'Enter', 'manager-agent'), { status: 409, reason: 'draft' });
});
