# Desktop app (macOS, Windows, Linux)

A thin Electron wrapper around the dashboard: it opens your mycodebox server in its own window, with a Dock icon,
remembered window size, and the usual Mac menu. It is not a second client; everything runs on the server.

The server address is not in the repository. You enter it on first run and it is stored on that Mac only
(`config.json` in the app's user-data folder).

## Windows and Linux (2026-12-19)

`.github/workflows/desktop-win-linux.yml` builds an unsigned Windows installer (`mycodebox-<version>-setup.exe`, NSIS)
and a Linux AppImage (`mycodebox-<version>.AppImage`) on GitHub runners, on the same pushes as the Mac build. The
dashboard pulls them into its state folder like the .dmg (`desktop-artifact.js`, artifacts `mycodebox-desktop-win` and
`mycodebox-desktop-linux`) and the ⋮ menu's *Download app* row links each build it has. By hand: `npm run dist:win` on
Windows, `npm run dist:linux` on Linux. Windows warns about an unsigned installer (SmartScreen: *More info* → *Run
anyway*); the AppImage needs `chmod +x` before it runs.

Any change under `desktop/` must raise `version` in `desktop/package.json`: an installed app only offers an update for a higher number.

## Get the .dmg

The app is built on a macOS runner, not on the Linux host.

- **Automatically (the normal path):** a push to `main` that changes `desktop/` (or the workflow itself) builds it,
  and keeps the .dmg as the run's `mycodebox-desktop-dmg` artifact. A running dashboard asks `gh` for the newest
  successful run on `main` every ten minutes (and just after it starts) and downloads that .dmg into its state
  folder (`desktop-artifact.js`). The desktop app then shows an update link to the build this checkout makes. This
  is on for the live service; set `GHOSTY_DESKTOP_SYNC=off` to switch it off, or `=on` when the service sets a
  custom `GHOSTY_STATE_DIR`. `node desktop-artifact.js --once` makes a manual catch-up.
- **From GitHub Actions by hand:** run the workflow *Desktop app (mac)* (`.github/workflows/desktop-mac.yml`,
  manual `workflow_dispatch`), then download the `mycodebox-desktop-dmg` artifact from the finished run.
- **On a Mac yourself** (Node 20+):

  ```sh
  cd desktop
  npm install
  npm run dist      # builds build/icon.icns from public/icon-512.png, then an unsigned universal .dmg in desktop/dist/
  ```

The build is unsigned and not notarized. There is no signing identity or secret anywhere in the repo.

## Install

1. Open the `.dmg` and drag **mycodebox** to Applications.
2. First launch: macOS blocks unsigned apps. **Right-click the app, choose Open, then Open** in the dialog. (If that
   is refused: System Settings > Privacy & Security > "Open Anyway".) You need to do this once.
3. Enter the dashboard address, for example `https://<tailscale-host>:7443`, and press Connect. Your Mac must be on the tailnet.

## Change the address

Menu **mycodebox > Change server address…** (Cmd+,). If the server cannot be reached, the app offers Retry or Change address.

## Behaviour

- **Menu bar and theme:** the Edit/View/Window menu bar is auto-hidden on Windows and Linux (press Alt to show it), and the app forces the dark native theme so the title bar, menu and dialogs match the dark dashboard. On Windows and Linux the native window controls are drawn over the dashboard's top bar (that top bar is the title bar, draggable, with the reload button right next to minimize).
- **Certificates:** a self-signed or tailnet certificate is accepted only for the stored server's origin (scheme, host, port). Any other host with a bad certificate is refused.
- **Links (since 0.1.3, owner 2026-12-03):** every link the app opens goes to your Mac's default browser, as a new
  page — a link printed in a terminal card, a shared page (`/p/<slug>/`), the Pages list, a file or a picture, "open
  page", "Open in a new tab", and any other site. The app never opens a second window of its own for a link (the 0.1.2
  rule did, and that was the regression). A link to your own server opens in the browser, so that browser must be on the
  tailnet (the app itself is on it, the browser may not be). The dashboard's own navigation, any other page of the
  server (a sign-in page) and the setup page stay in the main window. Only `http` and `https` are loaded or handed to
  the system. The rule is in the app, not on the server: an installed app gets it only from a new build (quit it,
  replace it in Applications; the server address is kept).
- **Reload:** Cmd+R; Cmd+Shift+R ignores the cache. In the Windows/Linux app the top bar has a reload button next to the minimize button; it forces a reload, cache ignored.
- **Notifications:** the notification permission is granted for the stored origin only. The dashboard's in-page
  notifications use the web Notification API, which Electron supports. Web Push (the phone path) does not work in
  Electron, so use the in-page "needs you" notifications here. Not yet verified on a real Mac.
- **Permissions:** only notifications, clipboard write, microphone/camera (voice) and fullscreen, and only for the stored origin.
- **Crash trace:** `desktop.log` and `Crashpad/` (minidumps, never uploaded) in the app data folder (Windows `%APPDATA%\mycodebox-desktop`). A page that crashes is reloaded; a second launch brings the open window back.

## Code

`desktop/main.cjs` (window, menu, certificate and permission scoping), `desktop/lib/config.cjs` (address validation,
config file; tested by `test/desktop-config.test.js` without Electron),
`desktop/lib/links.cjs` (where a link goes; `test/desktop-links.test.js` runs `main.cjs` against a stand-in Electron), `desktop/pages/setup.html` (first-run page),
`desktop/scripts/make-icns.mjs` (icon). The server keeps its single runtime dependency; Electron lives only in `desktop/package.json`.
