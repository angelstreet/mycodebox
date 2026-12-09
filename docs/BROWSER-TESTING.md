# Testing the dashboard in a browser on the codebox

The codebox has no screen: every browser test there is **headless Playwright**. This page is the how-to; the internals are in
[REFERENCE](REFERENCE.md) ("Browser checks that cannot write", "Throwaway dashboard for testers") and the scroll bench in
[SCROLL-DESIGN](SCROLL-DESIGN.md).

Pick the isolation level that matches what you must prove:

| You want to | Use | Writes reach |
|---|---|---|
| See the live service, after a deploy or to look at it | `scripts/lane_browser_check.py`, `scripts/live_check.py` | nothing (the gate answers every write) |
| Drive your checkout with a real server, fake sessions | `scripts/test-dashboard.js` | a temp state dir, never the live one |
| A PASS/FAIL script that starts the server and the browser itself | `scripts/ui-check-lib.js` and the `*-check.js` scripts | temp HOME/state, private tmux socket, free port |
| Reproduce one front-end bug with exact payloads | your own Playwright script with `page.route` (below) | whatever you mock; point it at a temp dashboard |

Never drive the live dashboard with a script that can write, and never let a test point `GHOSTY_STATE_DIR` at the live state.

## 1. Where Playwright is on the codebox

Playwright is **not** a dependency of this repo. There are two installs, used by different tools:

- **Node**: a directory containing `index.mjs` (a `playwright-core` or `playwright` package), passed as `PLAYWRIGHT_CORE`.
  Find one with:
  ```bash
  find "$HOME" -maxdepth 6 -path '*/node_modules/playwright-core/index.mjs' -print -quit
  ```
  Conventional spots on the codebox are `~/tools/*/node_modules/playwright-core` and
  `~/virtualpytest/tests/e2e/playwright/node_modules/playwright-core`.
- **Python**: used by `scripts/live_check.py` and `test/browser/*.py`. Check with
  `python3 -c "from playwright.sync_api import sync_playwright; print('ok')"`.

Browser binaries live under `${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}`; the check scripts use
`chromium_headless_shell-<revision>` and pick the revision the package's `browsers.json` asks for, else the newest. If only a full
`chromium-<revision>/chrome-linux/chrome` exists, pass that path as the second argument of `launchChromium(pwPath, executablePath)`.
Install the matching browser with `npx playwright install chromium` from the directory that owns the package.

All scripts and tests **skip cleanly** when Playwright is missing (they print `SKIPPED` or the test is skipped). That is not a pass
of the UI: say "not run here" in your report.

## 2. The live service, read-only

The fastest post-deploy proof: every view in `scripts/ui-pages.json` is opened once, must render its selector, may raise no page
error, and leaves one screenshot per view.

```bash
python3 scripts/lane_browser_check.py --out /tmp/lane-check --pages home,usage
# PASS/FAIL lines, then: screenshots in /tmp/lane-check
```

`--wait-sec` waits for the service to answer after a restart; `--url` defaults to `$GHOSTY_URL`, else the local dashboard.
It goes through `scripts/live_check.py`: every request that is not GET/HEAD/OPTIONS is answered inside the browser and listed in
`c.blocked`; only an exact `allow=["POST /api/..."]` reaches the server. Service workers are blocked (they would bypass the gate).

For a one-off look at one session, use the same gate directly:

```python
import sys
sys.path.insert(0, 'scripts')
from live_check import live_check

with live_check('http://127.0.0.1:7777') as c:      # or $GHOSTY_URL; the tailnet URL for the deployed instance
    c.goto('/?s=vpt-demo')                          # an ordinary dashboard URL
    c.page.set_viewport_size({'width': 1300, 'height': 733})
    c.page.wait_for_timeout(1500)                   # let the first status paint
    c.page.screenshot(path='/tmp/look.png')
    print('blocked writes:', c.blocked, 'page errors:', c.errors)
```

Do not add a `page.route()` next to `live_check`: a page route runs before its gate and can let a write through. Use `c.fake(path,
data)` for a GET, and `status={...}` / `c.play([...])` to push status changes through the socket. `page.request` bypasses the gate too.

## 3. A throwaway dashboard of your checkout

`scripts/test-dashboard.js` starts *this checkout's* `server.js` with a temp state dir and HOME, a private tmux server, one stand-in
session per `--session`, and a free loopback port. Everything is removed on exit, Ctrl-C or SIGTERM.

```bash
node scripts/test-dashboard.js --no-model --session zz-demo
# test dashboard http://127.0.0.1:<port> · sessions box · model off · log <path>
```

Leave it running and point a browser script at the printed URL. `--no-model` avoids using a Claude login; without it the stand-in can
run model jobs that cost money. `--screen <name>=menu|plan|confirm <word>|ask <question>|end <text>|box` shows a specific terminal
state; `--stops` makes the cards read the stand-ins' stops; `--seed <dir>` copies prepared state files before start (refused if it
overlaps live state). With a command it sets `TEST_DASHBOARD_URL`, `TEST_DASHBOARD_STATE`, `_TMUX` and `_SCREENS` for it, e.g.:

```bash
PLAYWRIGHT_CORE=<playwright-core> node scripts/test-dashboard.js --no-model -- node my-repro.mjs
```

This is the level to use for a branch: the live service on port 7777 runs the *merged* code, not your worktree.

## 4. A PASS/FAIL check that owns the whole sandbox

For a repeatable check, copy the shape of `scripts/reader-width-check.js` (the shortest complete example). It uses
`scripts/ui-check-lib.js`:

- `freePort()` — a free loopback port;
- `sandbox(work, socketName)` — temp HOME/state and a tmux wrapper on a private socket;
- `serverEnv(box, port)` — a minimal environment for the server child;
- `startServer(root, env)` + `waitUp(url)` — the dashboard of `root` (`APP_ROOT` elsewhere in the tree);
- `launchChromium(pwPath)` — the headless browser, with the flags above;
- `createChecker()` — `PASS`/`FAIL` lines and a non-zero exit when something failed.

```bash
PLAYWRIGHT_CORE=<playwright-core> node scripts/reader-width-check.js /tmp/shots my-label
PLAYWRIGHT_CORE=<playwright-core> APP_ROOT=<worktree> node scripts/term-links-check.js /tmp/shots my-label
```

Existing checks, all with the same `PLAYWRIGHT_CORE` requirement: `reader-width-check`, `reader-copy-check` (needs a base URL),
`reader-audio-check` (base URL + session), `term-links-check`, `send-ui-check`, `ui-overflow-check` (390 px, also the daily
`ui-overflow` check) and `v2-ui-check`. Each prints its screenshot directory.

The Python browser tests in `test/browser/*.py` are run by a node test that names the file
(`test/helpers/browser-python.js`); they skip where Python Playwright is missing. Run one with, for example:

```bash
node --test test/needs-you-visibility.test.js
```

A new `test/browser/*.py` must be named by a node test, or the changed-only selector cannot reach it (`test/test-run.test.js`).

## 5. A one-off repro with exact payloads

For a view bug that is about what the server sends (a transcript, a status row, a suggestion), mock the API and keep the page real.
The template below is complete; it works against a throwaway dashboard's URL (`$TEST_DASHBOARD_URL`).

```bash
PLAYWRIGHT_CORE=<playwright-core> node scripts/test-dashboard.js --no-model -- bash -c 'node --input-type=module - <<"JS"
import { launchChromium } from "./scripts/ui-check-lib.js";

const base = process.env.TEST_DASHBOARD_URL;
const S = "zz-demo";
const reply = Array.from({ length: 60 }, (_, i) => `Row ${i}: enough text to overflow the reader.`).join("\n\n");
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const browser = await launchChromium(process.env.PLAYWRIGHT_CORE);
const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 }, serviceWorkers: "block" });
await ctx.addInitScript(() => {
  localStorage.setItem("ghosty.mode", "card");     // the card grid, not the list
  localStorage.setItem("ghosty.reader", "1");      // start in reader mode
});
const page = await ctx.newPage();

await page.route("**/api/**", (r) => r.fulfill(json({ ok: true })));            // catch-all FIRST: the last route wins
await page.route("**/api/sessions**", (r) => r.fulfill(json({
  sessions: [{ name: S, attached: true, windows: 1, created: 1796814014, parent: null, lastActivitySec: 10 }],
  status: { [S]: { state: "done", agent: "claude", replyHash: "h" } }, links: {},
})));
await page.route("**/api/layout", (r) => r.fulfill(json(r.request().method() === "GET" ? {} : { ok: true })));
await page.route("**/api/reply/**", (r) => r.fulfill(json({ session: S, reply, replyHash: "h", summary: null, status: null })));
await page.route("**/api/transcript/**", (r) => r.fulfill(json({ session: S, text: reply, hash: "h", source: "session-file" })));
await page.routeWebSocket(/.*/, () => {});       // no upstream socket: no live status arrives

await page.goto(base, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".reader");
await page.waitForTimeout(1500);

const measure = () => page.evaluate(() => {
  const el = document.querySelector(".reader");
  return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
});
console.log("start", await measure());
await page.mouse.move(550, 350);
await page.mouse.wheel(0, -400);                  // up: the reader opens at the newest text
await page.waitForTimeout(300);
console.log("after wheel up", await measure());
await page.screenshot({ path: "/tmp/my-repro.png" });
await browser.close();
JS'
```

Why each line is there:

- **The catch-all route goes first.** In Playwright the *last* registered route wins, so registering `**/api/**` after the
  specific ones would answer everything with `{ok:true}` and the card would never render (a real hour lost, 2026-12-09).
- **`serviceWorkers: "block"`** — a service worker's requests bypass `page.route`.
- **`routeWebSocket`** — every websocket needs an answer, or the app's status socket stays empty. `() => {}` mocks it without an
  upstream connection; that is fine for a fixed repro, and deliberate for "what does the page do with no status".
- **`addInitScript`** runs before the app reads localStorage; `ghosty.reader=1` is the switch that starts in reader mode.
- **Wheel sign.** The reader opens at the newest text (`scrollTop == scrollHeight - clientHeight`), so the first useful gesture is
  `wheel(0, -400)` (up). A down gesture at the bottom looks dead and is not a bug.
- **Overflow first.** Only `scrollHeight > clientHeight` means there is something to scroll. If they are equal, the page got a
  short text — check what the server (or your mock) sent before blaming CSS or box-drawing characters.
- **Viewport width matters.** The reader is a centred column capped at 730 px; a short pane fragment fits it on a wide card. Set a
  realistic viewport and measure the element, do not assume the window size decides the card size.

## 6. Looking at the result

Screenshots are files on the codebox. Quote the path and a link; never commit a screenshot or captured session output (the repo is
public). The dashboard serves images under `$HOME` and `/tmp`:

```
<PUBLIC_URL of the service>/files/tmp/my-repro.png
<PUBLIC_URL of the service>/files/home/<you>/shots/my-repro.png
```

The owner reads tailnet links (`https://<machine>.<tailnet>.ts.net`), never `http://127.0.0.1:7777`. For an answer that must not
depend on someone looking, measure in the page (scroll positions, box sizes, `getComputedStyle`) or compare pixels; a screenshot is
evidence, the assertion is the proof.

## 7. Traps checklist

- A headless browser is refused `PUT /api/layout` with 403 `headless` by design; a temp-state test server sets
  `GHOSTY_HEADLESS_LAYOUT=1` to allow it. Do not try to "fix" a layout save on the live service.
- The live dashboard and a temp dashboard share nothing when `ui-check-lib`/`test-dashboard` made the temp one. A script you start
  yourself must point `GHOSTY_STATE_DIR` and `HOME` at temp dirs, or it will read and write the owner's state.
- Prefer `live_check` over a hand-rolled read-only gate on the live service: it answers writes instead of trusting the page.
- Close the browser and kill the server child in `finally`; `sandbox()`'s tmux server is killed with
  `<wrapper> kill-server`.
- Run only the tests you touched: `npm test -- test/<file>`. Browser checks are not part of `npm test`.
- The changed-only runner selects tests by the files they name (browser `.py` included); a misplaced browser file is invisible.
