#!/usr/bin/env node
// Dev-only real-browser check of the reader's play button on a running dashboard (the deployed one after a deploy, or a worktree server):
// play asks what to read (reply, full session or summary, owner 2026-12-30).
// Not part of `npm test`; playwright-core is NOT a dependency (same recipe as reader-width-check.js):
//   PLAYWRIGHT_CORE=/path/to/playwright-core node scripts/reader-audio-check.js <baseUrl> <session> [outDir]
// Read-only on the dashboard: /api/tts (captured, never synthesised), /api/resize and every non-GET /api/layout are answered in the
// browser, so the check never resizes a live pane, never writes layout.json and never spends a TTS call. Desktop width only (a phone-width
// card resizes the real tmux pane). Exit 0 = PASS, 1 = FAIL.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { makeTmp } from './tmp-mark.js';
import { createChecker, launchChromium } from './ui-check-lib.js';

const [base, session, outArg] = process.argv.slice(2);
if (!base || !session) { console.error('usage: node scripts/reader-audio-check.js <baseUrl> <session> [outDir]'); process.exit(2); }
const pwPath = process.env.PLAYWRIGHT_CORE;
if (!pwPath) { console.log('SKIPPED: set PLAYWRIGHT_CORE to a playwright-core directory'); process.exit(0); }
const out = outArg || makeTmp('reader-audio-');
mkdirSync(out, { recursive: true });
const { spokenSummaryOf } = await import(pathToFileURL(join(fileURLToPath(new URL('..', import.meta.url)), 'public', 'reader-summary.js')));

const { check, failed } = createChecker();

const root = base.replace(/\/+$/, '');
const reply = await (await fetch(`${root}/api/reply/${encodeURIComponent(session)}`)).json();
const expected = spokenSummaryOf(reply.summary);
console.log(`session ${session}: summary ${reply.summary ? reply.summary.length + ' lines' : 'none'}, status ${reply.status?.kind || 'none'}`);

const browser = await launchChromium(pwPath);
const posts = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('ghosty.reader', '1'); } catch { /* private mode */ } });
  await ctx.route('**/api/tts/**', (route, req) => {
    if (req.method() === 'POST') { try { posts.push(JSON.parse(req.postData() || '{}').text || ''); } catch { posts.push(''); } }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"state":"pending"}' });
  });
  await ctx.route('**/api/resize/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await ctx.route('**/api/layout', (route, req) => req.method() === 'GET' ? route.continue() : route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const page = await ctx.newPage();
  const url = `${root}/?s=${encodeURIComponent(session)}`;
  await page.goto(url, { waitUntil: 'load' });
  const card = page.locator(`[data-session="${session}"] .reader .rd-actions`).first();
  await card.waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  const chip = card.locator('.audio-chip');
  check('the play chip is shown', await chip.count() === 1);
  await chip.locator('.ac-play').click();
  check('play offers reply, full session and summary', (await chip.locator('[data-play-kind]').allInnerTexts()).join('|') === 'Play reply|Play full session|Play summary');
  check('opening the menu sends no TTS request', posts.length === 0, `${posts.length}`);
  const summary = chip.locator('[data-play-kind="summary"]');
  check('summary is offered only when there is one', await summary.isDisabled() === !expected);
  await (expected ? summary : chip.locator('[data-play-kind="reply"]')).click();
  for (let i = 0; i < 50 && !posts.length; i++) await page.waitForTimeout(100);
  check('the pick sends one TTS request', posts.length === 1, `${posts.length}`);
  if (expected) check('the spoken text is the summary', expected.startsWith(posts[0] || '-'), `${(posts[0] || '').length} chars`);
  const shot = join(out, `reader-audio-${session}.png`);
  await page.screenshot({ path: shot });
  console.log(`url ${url}\nscreenshot ${shot}`);
} finally {
  await browser.close();
}
console.log(failed() ? `FAIL: ${failed()} check(s)` : 'PASS');
process.exit(failed() ? 1 : 0);
