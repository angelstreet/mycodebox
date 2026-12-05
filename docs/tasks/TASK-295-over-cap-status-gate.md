# TASK-295 — Over cap status gate

**Goal:** The over-cap (context) rule must not fire on a session whose agent already said `done`, nor on one that waits
on an integration: both are finished or handed to the lane, so a judge call and a wake on top of them are pure waste.

**Done when:**
1. `over-cap.js` reads the agent's last STATUS and skips a session that wrote `done`, or `waiting` on an integration
   (the STATUS line names an integration id, or the board row carries the lane request).
2. A session that waits on something else (a lease, the owner's go-ahead), or that is still working, is still judged.
3. The server feeds the watcher that status (the board row: the STATUS word, the text of the line, the lane request).
4. `npm test -- test/over-cap.test.js` passes; REFERENCE and MANAGER-RULES name the gate.

**Reported by:** owner, 2026-12-05 ("the ontext rule should not trigger when the agent says done or waiting integration").
**Branch:** `feat/ontext-rule-trigger-agent` — merged into main at `94d16605bb8a`, deployed live by the lane (integration
`int-1a2454f4a99f1c869`; the lane scheduled the service restart). Handover note:
`~/handovers/ontext-rule-trigger-agent-handover.md`.

## Why

The judge kept saying the same thing about finished sessions — "the task finished and was verified. Further turns only
re-read a large context and make no progress" (`context-low`, `take-ownership-session`, 2026-12-05) — and the message it
sent cost a wake, so the session re-read its whole context to learn it was over. A session that waits on an integration
is the lane's: the lane wakes it when the request merges, with its own message. Judging either one is a model call, a
wake and a message for nothing.

## What was built

**The gate** (`over-cap.js`): `skipsByStatus({ status, info, waitLane })` — pure, next to the watcher. `done` is skipped;
`waiting` is skipped when the STATUS line names an integration (`public/lane-note.js` `WAIT_INT_ID`) or the board row
carries the lane request it owns. The watcher checks it before it writes the event, so no event means no judge call,
no wake and no message.

**The wiring** (`server.js`): the watcher reads the board row of the session — the last turn's STATUS word and the text
of that line (`status` / `info` of the turn meter) and the lane request it names (`waitLane`). A session at work has no
finished turn, so it keeps the rule.

## Verification

`npm test -- test/over-cap.test.js` (10 tests, temp state dir): the pure gate (`done`, `waiting` on an integration,
`waiting` on something else, `needs-manager`, `running`, unknown) and the watcher (only the working session is judged).

## Notes

- The `context-advisory` (a `high-avg-context` finding from the usage window) is a separate rule and is untouched: it
  advises the manager, it does not message the agent.
- A session that says `done` and is later resumed by the owner is judged again on the next tick (the gate reads the
  current status, it does not remember the skip).
