# TASK-73 — Usage & cost: per-session token histogram

**Goal:** On the Usage & cost page, show, per session, where its tokens are spent, so a session that burns
124M on cache read and 375k on output is told apart from one that outputs a lot.

**Done when:**
1. The Overview and Sessions views show a "Per Sessions" section: one small vertical histogram per session
   (cache read / input / output / cache write), with a legend and the session name and total.
2. The Sessions details table shows the full token split (in / out / cache r / cache w), not just in / out.
3. `npm test -- test/usage-view.test.js test/opencode-provider-label.test.js` passes.
4. Headless check on a temp-state dashboard shows the histogram cards.

**Reported by:** owner, 2026-12-03 (screenshot: "histogram vertical per session is enough").
**Branch:** `feat/usage-per-session-histogram-20261203`.

`sessionHistHtml` in `public/usage-view.js` renders up to 24 sessions (by tokens), four bars each scaled to
the busiest component on the page; `sessionsHtml` now uses `tokLine` so the table carries the cache split too.
