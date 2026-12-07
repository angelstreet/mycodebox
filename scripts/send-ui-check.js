#!/usr/bin/env node
// Dev-only real-browser check of the message dock: type, send three times, the box must empty and no "failed · retry" may show.
// Not part of `npm test`; playwright-core is NOT a dependency (same recipe as v2-ui-check.js):
//   PLAYWRIGHT_CORE=/path/to/playwright-core [APP_ROOT=/checkout/to/test] node scripts/send-ui-check.js [outDir] [label]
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
execFileSync(wrapper, ['new-session', '-d', '-s', 'send-demo', '-x', '100', '-y', '30', 'cat']);
// a second session stuck on a permission question: the "need you" popup gets an item for it, like on the live dashboard
const ASK = process.env.WITH_ASK === '1';
for (const nm of ASK ? ['send-ask', 'send-ask2'] : []) execFileSync(wrapper, ['new-session', '-d', '-s', nm, '-x', '100', '-y', '30',
  "printf 'Edit file src/app.js\\n\\n Do you want to make this edit?\\n  1. Yes\\n  2. Yes, allow all edits\\n  3. No, and tell Claude what to do differently (esc)\\n'; cat"]);
const { server, log } = startServer(ROOT, env);
const base = `http://127.0.0.1:${port}`;
try {
  if (!await waitUp(`${base}/api/sessions`)) throw new Error(`server did not start: ${log().slice(-400)}`);
  const browser = await launchChromium(pwPath);
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const consoleLines = [], pageErrors = [];
    page.on('console', (m) => { if (/\[send\]|error/i.test(m.text())) consoleLines.push(`${m.type()}: ${m.text()}`); });
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForSelector('#sendInput');
    await page.waitForTimeout(1500);
    if (ASK) { await page.waitForTimeout(6000); await page.screenshot({ path: join(out, `${label}-ask-state.png`) }); }
    const tgt = ASK ? 'send-ask' : 'send-demo';
    await page.locator(`[data-session="${tgt}"]`).first().tap().catch(() => {});
    await page.waitForTimeout(500);
    for (let i = 1; i <= 3; i++) {
      const text = `message number ${i}`;
      await page.locator('#sendInput').fill(text);
      await page.locator('#sendBtn').click();
      await page.waitForTimeout(700);
      const v = await page.locator('#sendInput').inputValue();
      const pill = (await page.locator('#dstat').textContent()).trim();
      await page.screenshot({ path: join(out, `${label}-send${i}.png`) });
      check(`send ${i}: box is empty after sending`, v === '', `value=${JSON.stringify(v)}`);
      check(`send ${i}: pill does not say failed`, !/failed/.test(pill), `pill=${JSON.stringify(pill)} title=${JSON.stringify(await page.locator('#dstat').getAttribute('title'))}`);
    }
    const pane = execFileSync(wrapper, ['capture-pane', '-p', '-t', `=${tgt}:`]).toString();
    check('the session received all three messages', [1, 2, 3].every((i) => pane.includes(`message number ${i}`)));
    check('no uncaught page errors', pageErrors.length === 0, pageErrors[0] || '');
    console.log('console:', JSON.stringify(consoleLines), 'pageerrors:', JSON.stringify(pageErrors));
  } finally { await browser.close(); }
} finally { server.kill('SIGTERM'); try { execFileSync(wrapper, ['kill-server']); } catch { /* gone */ } }
console.log(failed() ? `FAILED ${failed()}` : 'ALL PASS');
process.exit(failed() ? 1 : 0);
