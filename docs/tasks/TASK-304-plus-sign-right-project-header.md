# TASK-304 — Plus sign right project header

Status: done 2026-12-05. Branch `feat/fix-plus-sign-alignment`.

## Goal

The "+" on a project group's header sits on the right side of the header, not on the left before the fold arrow (owner 2026-12-05).

## Done when

1. Project header renders the + after the title, count and grow spacer, so it is on the right side.
2. Tapping the + still opens New session with the group's project preselected.
3. Non-project groups (Pinned, Other) show no +.
4. `test/group-order.test.js` passes.

## What was done

- `public/app.js`: `${add}` moved after `<span class="grow"></span>`, before the move arrows; comments updated.
- `public/style.css`: comment now says the + is on the right of the header.
- `public/sw.js`: shell cache v275 -> v276.
- `docs/USAGE.md`: the + is described at the right of the header.
- `test/group-order.test.js`: position assertion checks the right-side order and rejects the old left placement.

## Open items

None. Auto-ship applies (public/, docs/, test/ only); no `integrate request`. No browser run (cosmetic/placement change).
