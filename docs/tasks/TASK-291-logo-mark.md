# TASK-291 — Logo mark

**Goal:** The app's own icon (the star in the browser tab, `public/icon.svg`) is the logo, shown in the topbar; the
topbar's separate thin asterisk glyph is gone.

**Done when:**
1. The topbar shows the app icon at its left, from `public/icon.svg`.
2. `icon.svg`, `icon-192.png` and `icon-512.png` keep their original star artwork (no redesign).
3. The service worker shell cache is bumped so installed PWAs pick up the new topbar.
4. The icon/static test files pass.

**Reported by:** owner, 2026-12-04. First ask ("i want to have the logo not this star") showed the topbar's thin
asterisk next to the browser icon; the owner then said the browser icon *is* the logo and the box-prompt mark built
in between is not theirs: "dont reinven one keep the ole just put it on the top left".
**Branch:** `feat/logo`.

## Why

The topbar drew its own four-line asterisk (`icon('asterisk')`), a different star from the icon the owner sees in the
browser tab and on the home screen. Two marks for one app, and the topbar one is not the brand.

## What was built

- `public/icon.svg`, `icon-192.png`, `icon-512.png`: unchanged — the original star on the dark rounded tile (the box
  mark built earlier the same day was reverted at the owner's request).
- `public/app.js`: the title slot renders `<img class="brand" src="/icon.svg?v=2">` (24 px) instead of the thin
  asterisk glyph; the name "mycodebox" sits beside it when the resources panel is collapsed (the topbar then has room),
  and the session name still replaces it on a phone card.
- `public/style.css`: `.brand` (24 px icon) and `.brand-name` (the wordmark beside it).
- `public/sw.js`: `SHELL_CACHE` v266 → v267 → v268 (v268 with this change).

The `asterisk` glyph stays in `icons.js` as a generic icon; only its use as the logo is gone.
