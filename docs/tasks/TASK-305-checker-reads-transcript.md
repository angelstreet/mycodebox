# TASK-305 — Checker reads transcript

Status: done 2026-12-05, merged at `c30e23d07537` (integration `int-1a24858190a9c0693`).

**Goal:** the closing / plain-words checks do not read only the visible phone-size tmux screen (suggestion of
`gro-bot-review`, Opus triage approved).

## Done when

1. Built, tested, merged: a pane in the alternate screen (no scrollback), or one whose closing text lost the Summary
   a closing STATUS owes, is read from the Claude conversation file's last reply instead.

## What was done

- `closing-text.js`: `paneClosingIsCut()` (alternate screen, or a closing STATUS that owes a Summary with none on
  screen) and `closingTextFrom()` (transcript wins only when it carries the same STATUS kind; another agent, no
  transcript or a bare done line keeps the pane text).
- `server.js`: `doneText` in `pollOnce` goes through them, so `owner-stop-triage.js` `checkPlainAsk` and the other
  closing checks see the whole last reply.
- `test/closing-text.test.js`: 8 tests, including a 24-row alternate-screen capture where the Summary is cut.

## Handover

- 2026-12-05: `~/handovers/gro-bot-review-sug0162-handover.md` on codebox.

## Open for the owner

- Nothing.
