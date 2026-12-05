# TASK-303 — Btn net left project

Status: done 2026-12-05. Branch `feat/btn-net-left-project`, commit dccbb47f, pushed.

Superseded 2026-12-05: TASK-304 moved the + to the right of the project header.

## Goal

A "+" button left of a project group's fold arrow in the Sessions list opens New session with that project already selected (one click less).

## Done when

1. Project header shows + before the fold arrow.
2. Tapping it opens New session with the group's project preselected.
3. Non-project groups (Pinned, Other) show no +.
4. `test/group-order.test.js` passes.

## What was done

- `public/app.js`: `projectDirs` / `projectDirFor` helpers; `openNewSession(want)` preselects the named project (its checkout, else the folder named like the project); `openNewSessionForGroup`; `.gnew` button rendered before `.uch` and gated by `isProj`; click handled before fold.
- `public/style.css`: `.gnew` always visible (opacity .65), `[hidden]` wins, hover brightens.
- `public/sw.js`: shell cache v274 -> v275.
- `docs/USAGE.md`: documented the + on project headers.
- `test/group-order.test.js`: 3 new tests; 11/11 pass.

## Open items

None. Auto-ship applies (public/, docs/, test/ only); no `integrate request`. No browser run (optional for a UI feature).
