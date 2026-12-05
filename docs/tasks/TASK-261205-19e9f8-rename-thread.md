# TASK-261205-19e9f8 — Rename a thread

**Goal:** The owner can rename a thread in the Bots tab instead of living with the auto title taken from the first
message (owner, 2026-12-06 00:15 Paris: "we need to be able to rename a thread", with a screenshot of the thread bar).

**Done when:**
1. A visible control on a thread chip (the same pencil icon as the session rename) opens a one-line editor; Enter
   saves, Escape keeps the old name, the new name persists across reloads.
2. The server stores the title only: the thread id, Hermes `sessionId` and `lastAt` (list order) do not change.
3. An unknown thread is 404; an empty or over-80-character name is 422.
4. The chip repaints as soon as editing ends, and the poll never wipes an open editor.
5. The touched tests pass and REFERENCE / the bots-tab guide name the route and the control.

**Branch:** `feat/rename-thread` — merged into main at `ca55a0600e11` by the lane (integration
`int-1a24881782ec0b6b2`), deployed live. Follow-up repaint fix `832dace7` auto-shipped via
`int-1a24885634345daa7`, deployed `838b006f19ec`. Handover note:
`~/handovers/rename-thread-handover.md`.

## Why

A thread title is the first 40 characters of its first message (`titleOf`), which says little once the conversation
moves on. The owner wanted a name of their own, without starting a new Hermes session.

## What was built

**Model** (`bots-model.js`): `MAX_TITLE = 80`, `cleanTitle()` (one line, whitespace collapsed, sliced to the limit),
`renameThread(store, threadId, title)` returning a new store with only `title` changed.

**Service** (`bots-service.js`): `renameThread(id, threadId, title)` — `hermesBot` guard, 404 for an unknown thread,
422 for empty or over-long names, then one atomic write of `threads.json`; returns the public thread (with `resumable`).

**Route** (`boards-bots-routes.js`): `POST /api/bots/:id/thread {thread, title}` -> `{ok, thread}`, under the same
strict same-origin write gate as the other bots routes.

**View** (`public/bots-view.js`): a chip is `<span class="bt-th"><button class="bt-th-t" data-thread>…</button>
<button class="bt-th-e" data-th-edit>pencil icon</button></span>`; the pencil is `icon('pencil', 12)` from
`public/icons.js`, the same glyph as the session rename in the left panel. It replaces the chip with an input
(`.bt-th-in`), Enter saves, Escape cancels, an empty name reverts. `v.renaming` is set while the input is open:
`paintChat` skips the chips repaint under it and, once cleared before `paint()`, renders the new title immediately
after save or cancel.

**CSS** (`public/style.css`): the chip wrapper keeps the rounded border; the title truncates at 200 px; the pencil is
`--ink-3` and darkens on hover/focus.

## Verification

- `test/bots-model.test.js`: `cleanTitle` / `renameThread` — title normalized, `lastAt` and order untouched, unknown id
  leaves the store alone.
- `test/bots-service.test.js`: rename persists; order unchanged after renaming the older thread; 404 unknown; 422 for
  blank and 81 characters; the upload test merged from main still runs.
- `test/bots-view.test.js`: the chip renders both buttons, the pencil carries the escaped title in its label, and the
  "+ New thread" chip keeps its class.
- 26/26 across the three files with a temp `GHOSTY_STATE_DIR`.
- Headless Playwright on a seeded throwaway dashboard: pencil -> input -> Enter saved, Escape cancelled, API +
  `threads.json` + reload agreed. Screenshots `/tmp/rename-thread-chips.png`, `/tmp/rename-thread-editing.png`.

## Notes

- The rebase onto main conflicted with `bots-one-input` in `public/bots-view.js` (thread click now focuses the shared
  message bar via `focusInput()`) and in `test/bots-service.test.js` (the bot uploads test); both sides were kept.
- `bot-left-panel` also touches `public/bots-view.js` and started later: it should rebase on main, which now carries
  this work.
- No release note (mycodebox has none).
