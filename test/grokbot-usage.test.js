// Grok Bot usage: the store (validate + one latest snapshot), the two routes on the real server.js, and the card's HTML.
// A snapshot holds % shares of the Grok Bot included usage, not tokens or dollars; placeholders only (public repo).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { createGrokbotUsage, validateSnapshot, MAX_BYTES } from '../grokbot-usage.js';
import { grokbotHtml } from '../public/usage-view.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const snap = (o = {}) => ({
  updatedAt: '2026-12-11T09:15:00Z',
  plan: 'Premium',
  weeklyLimitUsedPct: 4.9,
  sharedWithOtherApps: true,
  resetsAt: '2026-12-18T07:44:00Z',
  additionalCreditsUsd: 0,
  onDemandNote: '<1% over last 30 days',
  pageUrl: 'https://example.invalid/grokbot-usage-page',
  windows: {
    thisWeek: [{ bot: 'bot-a', sharePct: 52, detail: 'optional string' }],
    last7Days: [{ bot: 'bot-a', sharePct: 65 }],
    last30Days: [{ bot: 'bot-a', sharePct: 38 }],
  },
  byDayLast30Days: [{ date: '2026-12-05', sharePct: 53 }],
  ...o,
});

test('store: validates, stamps receivedAt, keeps only the latest snapshot', async () => {
  const store = createGrokbotUsage({ file: path.join(tmp('grokbot-'), 'grokbot-usage.json'), now: () => Date.parse('2026-12-11T10:00:00Z') });
  assert.equal(await store.get(), null);
  const { receivedAt } = await store.put(snap());
  assert.equal(receivedAt, '2026-12-11T10:00:00.000Z');
  const got = await store.get();
  assert.equal(got.plan, 'Premium');
  assert.equal(got.weeklyLimitUsedPct, 4.9);
  assert.deepEqual(got.windows.last7Days, [{ bot: 'bot-a', sharePct: 65 }]);
  assert.equal(got.receivedAt, receivedAt);
  await store.put(snap({ plan: 'Basic' }));
  assert.equal((await store.get()).plan, 'Basic');
});

test('store: bad types, a non-https pageUrl and a >64 KB body are refused with 400', async () => {
  const store = createGrokbotUsage({ file: path.join(tmp('grokbot-'), 'grokbot-usage.json') });
  const base = snap();
  const withoutPlan = { ...base }; delete withoutPlan.plan;
  for (const body of [
    null,
    withoutPlan,
    snap({ pageUrl: 'http://example.invalid/x' }),
    snap({ weeklyLimitUsedPct: 120 }),
    snap({ sharedWithOtherApps: 'yes' }),
    snap({ windows: { ...base.windows, last7Days: [{ bot: 'bot-a', sharePct: 'a lot' }] } }),
    snap({ byDayLast30Days: [{ date: '05/12/2026', sharePct: 1 }] }),
    snap({ onDemandNote: 'x'.repeat(MAX_BYTES) }),
  ]) await assert.rejects(store.put(body), (e) => e.status === 400);
  assert.equal((await store.get()), null);
  // "<1" is a valid share
  assert.equal(validateSnapshot(snap({ windows: { ...base.windows, last7Days: [{ bot: 'bot-a', sharePct: '<1' }] } })).windows.last7Days[0].sharePct, '<1');
});

test('card: renders the % used, reset, top bots, updated time and the page link; nothing without a snapshot', () => {
  assert.equal(grokbotHtml(null), '');
  assert.equal(grokbotHtml(undefined), '');
  const at = new Date(Date.now() - 5 * 60000).toISOString();
  const html = grokbotHtml(snap({ updatedAt: at }));
  assert.match(html, /Grok Bot/);
  assert.match(html, /included-usage share, not tokens/);
  assert.match(html, /4\.9%/);
  assert.match(html, /resets /);
  assert.match(html, /bot-a/);
  assert.match(html, /65%/);                    // the 7 d window by default
  assert.match(html, /5 min ago/);
  assert.match(html, /href="https:\/\/example\.invalid\/grokbot-usage-page"/);
  assert.match(html, /target="_blank" rel="noopener"/);
  assert.match(html, /shared with other apps/);
  assert.match(html, /additional credits/);
  // the 30 d chip swaps the window; "<1" renders as &lt;1%; a non-https page is never linked
  const thirty = grokbotHtml(snap({ weeklyLimitUsedPct: 95, windows: { ...snap().windows, last30Days: [{ bot: 'bot-a', sharePct: '<1' }] } }), { gbWindow: 'last30Days' });
  assert.match(thirty, /&lt;1%/);
  assert.match(thirty, /class="crit"/);
  assert.doesNotMatch(grokbotHtml(snap({ pageUrl: 'http://example.invalid/x' })), /href=/);
});

const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const TMP = fs.realpathSync(tmp('grokbot-srv-'));
const SOCK = `grokbot-${randomBytes(4).toString('hex')}`;
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
let child = null;
after(() => {
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
});
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

test('routes: POST stores a snapshot, GET returns it, a bad body is 400', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort(), state = path.join(TMP, 'state'), home = path.join(TMP, 'home');
  fs.mkdirSync(state); fs.mkdirSync(home);
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
      TMUX_BIN: TMUX, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem') } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  await waitServer(base, () => log, { child });
  const post = (body) => fetch(`${base}/api/grokbot-usage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const none = await fetch(`${base}/api/grokbot-usage`);
  assert.equal(none.status, 404);
  assert.deepEqual(await none.json(), { ok: false, error: 'no snapshot yet' });

  const ok = await post(snap());
  assert.equal(ok.status, 200);
  const sent = await ok.json();
  assert.equal(sent.ok, true);
  assert.ok(Number.isFinite(Date.parse(sent.receivedAt)));

  const got = await (await fetch(`${base}/api/grokbot-usage`)).json();
  assert.equal(got.ok, true);
  assert.equal(got.snapshot.plan, 'Premium');
  assert.equal(got.snapshot.windows.last7Days[0].sharePct, 65);

  const bad = { ...snap() }; delete bad.plan;
  const refused = await post(bad);
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).ok, false);
});
