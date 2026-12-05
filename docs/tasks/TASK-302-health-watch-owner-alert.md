# TASK-302 — health-watch's wake line goes through the dashboard

Status: done 2026-12-05 (approved improvement suggestion 1 of `now-manager-stopped-all-sug3737`; Opus triage).

## Goal

`health-watch.js` appended its `kind: "health"` wake line straight to `manager-events.jsonl`, which only reaches the manager feed:
the rules executor never saw it, so while the manager is paused a disk/health alert sat in the file instead of reaching the owner.

## Done when

1. The health line is handed to the dashboard's `POST /api/manager/event` (loopback only), so the rules executor decides it.
2. A dashboard that is down or too old keeps the old behaviour: the line is appended to `manager-events.jsonl`.
3. No other timer line whose rule is `owner-notify` appends straight to the file (`bug-drain-cannot` was fixed in TASK-301).

## Notes

- `scripts/health-watch.js`: `recordManagerEvent()` (exported) posts `maskedJson(ev)` with a 5 s abort signal, then falls back to the
  append; `managerEventUrl()` reads `GHOSTY_URL` (default `http://127.0.0.1:$PORT|7777`). The report line says whether the line went
  through the dashboard or to the file.
- `test/health-watch.test.js`: posted / fell-back / dead-dashboard cases, and the URL default.
- No rule change: `health-alert` is still the `owner` action (listed in the rules digest, pushed at most every `rulesDigestHours`), so
  the owner hears of it within the digest window instead of never; routine `health` lines recorded by the server are unchanged.
