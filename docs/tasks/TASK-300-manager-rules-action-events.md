# TASK-300 — Manager rules for the events that waited in the digest

Status: done 2026-12-05 (approved improvement suggestion of the session `now-manager-stopped-all`; Opus triage).

## Goal

Give rules to the four event kinds that still only reached the manager's digest but need action: failed deploys, quota holds,
approved suggestions with nobody to build them, and bugs filed by sessions.

## Done when

1. A failed deploy no longer waits for the digest: it already pushed an interrupt, and a host skipped for a lease or covered by a
   catch-up is dropped as not a failure.
2. A quota hold (and its resume) is dropped: the quota poll releases it and the owner's Resume overrides it.
3. An approved suggestion with nobody to build it starts one builder (the session's open items, tester's pane names the repo); a
   gone session or an unproven item is an owner notice.
4. A bug filed by a session is dropped while the bug drain is live and is an owner notice now while it is dry; a test report is dropped.
5. The suggestion marker keys (`suggestion-orphan:<session>:<n>`) classify with the real session and the item number.

## Notes

- `manager-events.js`: `SUGGESTION_MARKERS` in `classifyKey`; the item number is copied onto the line.
- `manager-rules.js`: rules `quota-hold`, `bug-drain` / `bug-test` / `bug-drain-dry`, `suggestion-orphan` / `suggestion-orphan-owner`,
  `deploy-failed` / `deploy-covered`; new fact `bugDrainLive`.
- `manager-rules-exec.js`: actions `owner-notify` (one owner push per reason and subject per 6 h) and `build-suggestion`
  (`startBuilder` dep; a refusal is an owner notice).
- `server.js`: `bugDrainLive()` reads `<state>/bug-drain/mode`; `startSuggestionBuilder` starts one builder per session through
  `startFreshForSuggestions` (reservation guard against a burst of items).
