# TASK-278 — A link opens in the browser, never in a second codebox window

**Goal:** Every http(s) link the desktop app opens goes to the computer's normal browser, as a new page; the app never
opens a second codebox window for a link.

**Done when:**

1. `npm test -- test/desktop-links.test.js` passes, and the test proves that a link from a terminal card, a page or
   file of the server and any other site all open in the system browser, and that no second app window is ever created.
2. The dashboard's own navigation (the dashboard, a sign-in page of the server, the setup page) still stays in the app
   window — the same test file covers it.
3. `docs/DESKTOP.md` and `docs/RELEASE-NOTES.md` carry the rule, and the desktop version is 0.1.3.
4. The branch is merged into main by the integration lane, and the 0.1.3 build exists as a GitHub Actions artifact
   (the rule is in the app, so the owner needs the new build).

**Time box:** 1 h.

**Branch:** `fix/desktop-links-browser-20261203`.

**Why:** owner 2026-12-03, from a screenshot of the app on the Mac: "http url link should be open in browser new page
not in codebox new windows — we need to enforce that". The link in the screenshot is a tailnet URL an agent printed in a
terminal card; clicking it opened a codebox window instead of the browser.

## The rule, and its history (the same rule, three times in five days)

| when | rule | version |
|---|---|---|
| 2026-11-29 | every clicked web link opens in the system browser | 0.1.1 |
| 2026-12-01 | a page or file of the server opens in a new app window; any other site in the browser | 0.1.2 |
| 2026-12-03 | every clicked web link opens in the system browser; the app opens no window for a link | 0.1.3 |

The 0.1.2 rule is the regression: a link to a page of the server (a shared page, a file, a picture) was sent to a new
window of the app instead of the browser. The owner reads those links on the Mac and wants them in the browser, like
every other link.

## The change

- `desktop/lib/links.cjs`: `newWindowRoute` returns `browser` for every http(s) URL, with no exception for the server's
  own pages. `navigationRoute` keeps the dashboard's own pages in the app (`app`) and sends every other http(s) URL to
  the browser (`browser`), a page or file of the server included.
- `desktop/main.cjs`: the app-window route is gone — the app creates no second window for a link; the URL goes to the
  system with `shell.openExternal`.
- `test/desktop-links.test.js`: the expectations of the 0.1.2 rule are replaced by the 0.1.3 rule, and a new test
  states that no link opens a second app window.
- `desktop/package.json`: 0.1.3.

## Notes

- The phone app is a Trusted Web Activity (`~/apk/twa-manifest.json`): a link there opens in a browser tab of the
  system browser already, so nothing changes there.
- The rule is in the app, not on the server: the owner gets it by installing the new build (quit the app, replace it in
  Applications; the server address is kept).

## Result

- Merged by the integration lane: `int-1a23c859187de09ec` → `71d1e12293a1`, deployed live (the dashboard runs the merged
  code).
- Tests: `npm test -- test/desktop-links.test.js test/desktop-config.test.js` → 10/10 pass; the lane's run after the deploy
  shows the 6 desktop-links tests green.
- The macOS build of 0.1.3: workflow *Desktop app (mac)*, run `47139202410`, artifact `mycodebox-desktop-dmg`
  (`mycodebox-0.1.3-universal.dmg`). The owner installs it: quit the app, replace it in Applications.
- The lane returned the request with "main is red … nothing to fix on your branch": the two failures (the client-scripts
  version, the opener test's tmux server) come from the 2026-12-03 wait-visibility change, which landed before this one.
  They are fixed on `fix/red-after-opener-20261203` by another live session, whose request waits for the manager's
  approval; filed as `bug-1bea25d8`.

