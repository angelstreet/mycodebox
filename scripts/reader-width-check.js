#!/usr/bin/env node
// Dev-only real-browser check of the reader view: on a wide card the reply text column is at most 820px wide and centred; on a phone it keeps the full width.
// Not part of `npm test`; playwright-core is NOT a dependency (same recipe as v2-ui-check.js):
//   PLAYWRIGHT_CORE=/path/to/playwright-core [APP_ROOT=/checkout/to/test] node scripts/reader-width-check.js [outDir] [label]
// Isolation: server.js child on a free loopback port, temp HOME and GHOSTY_STATE_DIR, private tmux socket. Never touches live state.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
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
execFileSync(wrapper, ['new-session', '-d', '-s', 'rd-demo', '-x', '100', '-y', '30', 'cat']);
const { server, log } = startServer(ROOT, env);
const base = `http://127.0.0.1:${port}`;
try {
  if (!await waitUp(`${base}/api/sessions`)) throw new Error(`server did not start: ${log().slice(-400)}`);
  const browser = await launchChromium(pwPath);
  try {
    const ctx = await browser.newContext({ viewport: { width: Number(process.env.VW || 1280), height: 900 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForSelector('.xterm-screen');
    if (process.env.ONE_UP) await page.locator('#gridSizes button').first().click().catch(() => {});
    await page.waitForTimeout(2000);
    // CSS-only change: put the cell in reader mode and fill it with one long paragraph
    const m = await page.evaluate(() => {
      const cell = document.querySelector('.cell'); const rd = cell.querySelector('.reader');
      cell.classList.add('rd-on');
      rd.innerHTML = '<p>' + 'The quick brown fox jumps over the lazy dog and keeps running across the whole wide screen. '.repeat(40) + '</p>';
      const p = rd.querySelector('p').getBoundingClientRect(), r = rd.getBoundingClientRect();
      return { readerW: Math.round(r.width), textW: Math.round(p.width), left: Math.round(p.left - r.left), right: Math.round(r.right - p.right) };
    });
    console.log(JSON.stringify(m));
    await page.screenshot({ path: join(out, `${label}-reader.png`) });
    const wide = m.readerW > 900;
    if (wide) { check('wide card: text column is at most 820px', m.textW <= 820, `textW=${m.textW}`); check('wide card: column is centred', Math.abs(m.left - m.right) <= 20, `left=${m.left} right=${m.right}`); }
    else { check('narrow card: text keeps the full width (minus 14px padding)', m.textW >= m.readerW - 40, `textW=${m.textW} readerW=${m.readerW}`); }
  } finally { await browser.close(); }
} finally { server.kill('SIGTERM'); try { execFileSync(wrapper, ['kill-server']); } catch { /* gone */ } }
console.log(failed() ? `FAILED ${failed()}` : 'ALL PASS');
process.exit(failed() ? 1 : 0);
