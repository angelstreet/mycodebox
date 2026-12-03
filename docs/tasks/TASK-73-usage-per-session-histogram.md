# TASK-73 — Usage & cost: per-session token histogram

**Goal:** On the Usage & cost page, show, per session, where its tokens are spent, so a session that burns
124M on cache read and 375k on output is told apart from one that outputs a lot.

**Done when:**
1. The Overview and Sessions views show a "Per Sessions" section: one stacked bar per session on a single
   chart, each bar split into the token kinds (cache read / input / output / cache write), with a legend,
   an axis and the session names.
2. The Sessions details table shows the full token split (in / out / cache r / cache w), not just in / out.
3. `npm test -- test/usage-view.test.js test/opencode-provider-label.test.js` passes.
4. Headless check on a temp-state dashboard shows the single chart with one column per session.

**Reported by:** owner, 2026-12-03 (first "histogram vertical per session", then "one graphic for all with repartition").
**Branch:** `feat/usage-per-session-histogram-20261203` (original), `feat/usage-session-chart-20261203` (single-chart rework).

`sessionHistHtml` in `public/usage-view.js` renders up to 60 sessions as stacked bars on one chart (scaled to the
biggest session), horizontally scrollable, names rotated under each bar; `sessionsHtml` uses `tokLine` so the table
carries the cache split too.
