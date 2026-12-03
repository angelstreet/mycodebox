# TASK-282 — Every Claude seat shows its 5-hour and weekly windows, and a window it did not report says why

**Goal:** The quota dialog gives every Claude seat the same window columns (5-hour and weekly); a window the seat did not
report says why, so two seats that look different are read for what they are.

**Done when:**

1. `npm test -- test/quota-sheet.test.js test/claude-accounts.test.js` passes, and the tests prove that every seat gets the
   same columns, that a window the reading left out says "not reported: no open 5-hour window", and that a confirmed
   limit stop on such a seat keeps its mark until the window it names resets.
2. `test/claude-reset-recovery.test.js`, `test/claude-quota-health.test.js`, `test/claude-rotation.test.js`,
   `test/quota-resume.test.js` and the other account tests still pass (a mark keeps its old meaning).
3. The deployed dashboard shows both seats with both columns, with the reason in the cell (a headless screenshot on the
   tailnet URL).
4. `docs/REFERENCE.md`, `docs/USAGE.md` and `docs/RELEASE-NOTES.md` carry the rule.

**Time box:** 2 h.

**Branch:** `fix/claude-seat-quota-windows`.

**Why:** owner 2026-12-03, from a screenshot of the quota dialog: "why team account are not same they should both show 5H
and weekly limit". The two team seats showed different windows: the first had a 5-hour row (42 %) and a weekly one (7 %),
the second only a weekly row (92 %).

## What the difference really was

The seats were not different in kind, and it was not a reading bug:

- The sheet shows what each seat's last status-line reading carried. `~/.local/state/ghosty/claude-rate-limits.team1.json`
  held `five_hour` (44 %) and `seven_day` (7 %); `claude-rate-limits.team2.json` held `seven_day` (92 %) only — the
  `five_hour` key was not in the payload at all.
- The weekly window is always reported; the 5-hour one only while it is open. It opens with the seat's usage and lives
  five hours: the first seat's window reset at 20:00 UTC and had opened at 15:00, the other seat's reset at 21:00 for a
  window that opened at 16:00. A seat that has not been used for five hours — idle, or refused — reports the weekly
  window alone, which is exactly what the second seat's reading was.
- That seat was also being refused all day: its API answers record a weekly-limit stop with an out-of-usage-credits
  reason (`rateLimitType: seven_day`, `overageStatus: rejected`, `overageDisabledReason: out_of_credits`), six times
  between 13:07 and 15:15 UTC. No usage means no open 5-hour window, so the two facts go together.
- The percentage does not tell the story: the refused seat sat at 92 % of its week, below the 99 % line, while every call
  on it was refused. The default seat (`~/.claude`, week 100 %) reads the same way — its window only.

## The change

- `claude-accounts.js`: `SEAT_WINDOWS` (`5h`, `week`) and `missingWindows()` name the windows a seat should have, and the
  account view carries `expected` beside them. A limit mark now keeps the window it names (`mark.window`), and
  `markStillStands()` keeps that mark while the seat still reports no open 5-hour window: a low-percentage reading can no
  longer wipe a confirmed stop. A reading that reports every window means the seat is in use again, and the mark goes.
- `public/quota-sheet.js`: every seat gets the same columns (`expected` union the reported windows), and a window the seat
  did not report says why ("not reported: no open 5-hour window"): the compact cell carries it as its tooltip, and the
  reason also stands as one line under the table (the owner reads on a phone).
- `public/style.css`: `.qst-status.crit` for a seat that is used up.

## What stays as it was

- A seat with **no reading at all** is a fresh seat and stays usable; it is not called limited.
- A seat whose windows are all below 99 % and that carries no mark stays usable, as before: the reading shape alone does
  not move the rotation. A confirmed limit stop does (that is what marks the seat), and it now lasts until the window it
  names resets.
- The old refill rules are untouched: a newer reading with headroom still clears a mark that does not name a window, and
  a recorded reset that has passed still clears an older fallback mark (`test/claude-reset-recovery.test.js`).

## Proof

- `npm test -- test/quota-sheet.test.js test/claude-accounts.test.js test/claude-reset-recovery.test.js
  test/claude-quota-health.test.js` — 64 tests, 64 pass.
- `npm test -- test/claude-rotation.test.js test/quota-resume.test.js test/topbar-accounts.test.js
  test/manager-accounts-used-up.test.js test/claude-opus-accounts.test.js test/quota-live.test.js test/usage-view.test.js` —
  89 tests, 89 pass.
- Headless screenshot of the deployed dialog (the URL in the closing text).
