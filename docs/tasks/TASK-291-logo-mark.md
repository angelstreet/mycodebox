# TASK-291 — Logo mark

**Goal:** The app's logo is a terminal box with a `>_` prompt, not the gold star, in the topbar compact mark and in
every app icon (favicon, touch icon, PWA/desktop icon).

**Done when:**
1. The topbar compact logo (resources expanded) draws the box-prompt mark, from `public/icons.js`.
2. `public/icon.svg`, `icon-192.png` and `icon-512.png` show the same box-prompt mark on the dark rounded tile.
3. The service worker shell cache is bumped so installed PWAs pick up the new `app.js`/`icons.js`.
4. The icon/static test files pass.

**Reported by:** owner, 2026-12-04 ("i want to have the logo not this star"), with screenshots of the topbar and the
app icon; the owner picked the box-with-`>_` direction over a monogram, a wordmark or uploading an asset.
**Branch:** `feat/logo`.

## Why

The star was a placeholder: `public/app.js` drew a four-line asterisk in the topbar and `public/icon.svg` was a `*`
text glyph. It said nothing about the product ("mycodebox", a terminal dashboard).

## What was built

- `public/icons.js`: a `logo` entry (24-grid, stroked): rounded box, `>` chevron, `_` underscore.
- `public/app.js`: the compact title renders `icon('logo', 20)` instead of `icon('asterisk', 16)`.
- `public/icon.svg`: the dark rounded tile with the gold box-prompt mark (geometry matches the PNG master at scale 8).
- `public/icon-192.png`, `public/icon-512.png`: redrawn from the same geometry (8-bit sRGB, transparent corners).
- `public/sw.js`: `SHELL_CACHE` v266 → v267.

The star icon stays in `icons.js` (a generic glyph other code may use); only its use as the logo is gone.
