#!/usr/bin/env node
// Dev-only real-browser check of clickable URLs in a card: a plain URL and a URL wrapped inside a table cell must open in a new tab on click.
// Not part of `npm test`; playwright-core is NOT a dependency (same recipe as v2-ui-check.js):
//   PLAYWRIGHT_CORE=/path/to/playwright-core [APP_ROOT=/checkout/to/test] node scripts/term-links-check.js [outDir] [label]
// Isolation: server.js child on a free loopback port, temp HOME and GHOSTY_STATE_DIR, private tmux socket. Never touches live state.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeTmp } from './tmp-mark.js';
import { createChecker, freePort, launchChromium, sandbox, serverEnv, startServer, waitUp } from './ui-check-lib.js';

const ROOT = process.env.APP_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
const pwPath = process.env.PLAYWRIGHT_CORE;
if (!pwPath) { console.log('SKIPPED: set PLAYWRIGHT_CORE to a playwright-core directory'); process.exit(0); }
const out = process.argv[2] || makeTmp('send-ui-shots-');
const label = process.argv[3] || 'run';
mkdirSync(out, { recursive: true });
const work = makeTmp('send-ui-work-');
const box = sandbox(work, `sendui-${randomBytes(4).toString('hex')}`);
const { wrapper } = box;

const { check, failed } = createChecker();

const port = await freePort();
const env = serverEnv(box, port);
const REPLAY = process.env.REPLAY_FILE || '';
const URL1 = 'https://example.test/plain/page?x=1';
const URLW = 'https://example.test/script-reports/av_check_07d41d76/report.html?X-Amz-Signature=3ae3e9675be7449acdf1fa54a8445af2';
const cut = (u, n) => [u.slice(0, n), u.slice(n, 2 * n), u.slice(2 * n)];
const [w1, w2, w3] = cut(URLW, 36);
const pad = (t) => t.padEnd(40);
const replayWidth = REPLAY ? Math.max(...readFileSync(REPLAY, 'utf8').split('\n').map((l) => [...l].length)) + 2 : 100;
if (REPLAY) execFileSync(wrapper, ['new-session', '-d', '-s', 'link-demo', '-x', String(replayWidth), '-y', '50', `cat ${REPLAY}; cat`]);
else execFileSync(wrapper, ['new-session', '-d', '-s', 'link-demo', '-x', '100', '-y', '30',
  `printf '%s\\n' 'plain: ${URL1} and more text' '' '| mobile | report |' '|        | (${w1} |' '|        | ${w2} |' '|        | ${w3}) - 07d41d76 |'; cat`]);
const { server, log } = startServer(ROOT, env);
const base = `http://127.0.0.1:${port}`;
try {
  if (!await waitUp(`${base}/api/sessions`)) throw new Error(`server did not start: ${log().slice(-400)}`);
  const browser = await launchChromium(pwPath);
  try {
    const ctx = await browser.newContext({ viewport: { width: Number(process.env.VW || 1280), height: 900 }, serviceWorkers: 'block' });
    const hits = [];
    await ctx.route(/^https:\/\/(example\.test|virtualpytest\.angelstreet\.io)\//, (r) => { hits.push(r.request().url()); r.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }); });
    const page = await ctx.newPage();
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForSelector('.xterm-screen');
    if (process.env.ONE_UP) { await page.locator('#gridSizes button').first().click().catch(() => {}); }
    await page.waitForTimeout(2500);
    const box = await page.locator('.xterm-screen').first().boundingBox();
    const rows = await page.locator('.xterm-rows > div').count();
    const rowH = box.height / rows;
    await page.screenshot({ path: join(out, `${label}-card.png`) });
    const text = await page.evaluate(() => [...document.querySelectorAll('.xterm-rows > div')].map((r) => r.textContent));
    if (process.env.DEBUG_ROWS) console.log(JSON.stringify(text.slice(0, 12)));
    const colsN = await page.evaluate(() => { const r = document.querySelector('.xterm-rows > div'); return Math.round(document.querySelector('.xterm-screen').clientWidth / (r.querySelector('span')?.getBoundingClientRect().width / Math.max(1, r.textContent.length) || 1)); });
    const findRow = (needle) => text.findIndex((t) => t.includes(needle));
    const pc = async (rowIdx, atText) => { const col = text[rowIdx].indexOf(atText) + 3; return { x: box.x + (col + 0.5) * (box.width / colsN), y: box.y + (rowIdx + 0.5) * rowH }; };
    const click = async (name, rowIdx, atText, want) => {
      if (rowIdx < 0) { check(`${name}: row found`, false); return; }
      const p = await pc(rowIdx, atText);
      await page.mouse.move(p.x, p.y); await page.waitForTimeout(250);
      const [popup] = await Promise.all([ctx.waitForEvent('page', { timeout: 2500 }).catch(() => null), page.mouse.click(p.x, p.y)]);
      await page.waitForTimeout(400);
      const opened = hits.at(-1) ?? null; hits.length = 0;
      check(`${name}: click opens the whole URL in a new tab`, want ? opened === want : !!opened, `opened=${opened}`);
      if (popup) await popup.close().catch(() => {});
    };
    if (!REPLAY) {
      await click('plain URL', findRow('plain:'), 'example.test', URL1);
      await click('label "report"', findRow('mobile'), 'report', URLW);
      await click('wrapped URL, first row', findRow('(https://example.test/script'), 'example.test', URLW);
      await click('wrapped URL, second row', findRow(w2.slice(0, 12)), w2.slice(2, 8), URLW);
      await click('wrapped URL, last row', findRow(w3.slice(0, 12)), w3.slice(2, 6), URLW);
    } else {
      // replay of a real captured pane (local file, never committed): every "report" cell and the URL fragment under it must open
      const labelRows = text.map((t, i) => (/[│|]\s+report\s+[│|]/.test(t) ? i : -1)).filter((i) => i >= 0);
      check('replay: found "report" cells', labelRows.length > 0, `n=${labelRows.length}`);
      for (const ri of labelRows) {
        await click(`replay row ${ri}: label "report"`, ri, 'report', null);
        await click(`replay row ${ri + 1}: URL fragment under it`, ri + 1, '(https', null);
      }
    }
    console.log('done');
  } finally { await browser.close(); }
} finally { server.kill('SIGTERM'); try { execFileSync(wrapper, ['kill-server']); } catch { /* gone */ } }
console.log(failed() ? `FAILED ${failed()}` : 'ALL PASS');
process.exit(failed() ? 1 : 0);
