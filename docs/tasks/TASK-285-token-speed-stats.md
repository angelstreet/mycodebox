# TASK-285 — Token speed per provider and per model: min, max, average, stored and logged

Status: implemented, 2026-12-03; metric replaced the same day by the per-call output speed (section 6). Owner request: "I need somewhere to have min max average token speed per provider models;
we need to store those data and log them".

## 1. Goal and completion contract

Goal: measure how fast tokens are burned, per provider (agent) and per model, and keep the figures where they can be read
back: stored in the usage summary, written to a log, and shown in the Usage view.

Done when:
1. The usage summary carries a `speed` block with min / max / average per provider and per model, reproducible from the
   usage ledger.
2. The tailer appends each snapshot to a bounded log file under the state directory.
3. The Usage view shows the figures per provider and per model (and the headline average), on the phone layout too.
4. The touched tests pass; the change is merged and deployed through the integration lane.

## 2. The metric

Token speed = tokens per second of **active** time. Active time is the 5-minute-slot active time the Usage view already
uses for "cost per active hour" (`usage/ingest.js`): the idle wait between two turns does not count, so a session left
open overnight is not reported as slow.

The unit of observation is a **(session, model) pair**: the tokens that model produced in that session, over the slots in
which that model was active. Per group (provider, model, or everything):

- `avg` = the mean speed of the group's pairs (the same population as `min` and `max`, so `min <= avg <= max` always);
- `min` / `max` / `median` = the spread over its (session, model) pairs;
- `throughput` = the pooled speed: the group's tokens over its active time (the union of its slots). Two sessions of
  the same model active in the same slot add their tokens but share the slot, so this can be higher than `max`;
- `sessions`, `pairs`, `tokens`, `activeMs` = what the group is made of.

A pair with no token has no speed and is left out (never a zero). A group with no active time has no speed.

## 3. What changed

| File | Change |
|---|---|
| `usage/speed.js` (new) | `buildSpeed` (pure): the speed block from the ledger rows; `appendSpeedLog`: the bounded log writer; `speedLogRecord` |
| `usage/ingest.js` | `buildSummary` carries `speed`; `summary()` writes the summary and appends the log line; `speedLogFile` in the defaults |
| `public/usage.js` | `speedRows`: the sheet rows (window / today) |
| `public/usage-view.js` | `speedHtml`: the "Token speed" section of the Usage page; the "Token speed (tok/s)" tile of the Overview |
| `public/app.js` | the same section in the classic sheet; the section opens with the page |
| `public/style.css` | the 6-column grid of the speed table, the sub-heading |
| `scripts/ui-overflow-check.js` | the synthetic summary carries a speed block, so the phone-width check covers the new section |
| `test/usage-speed.test.js` (new) | the metric, the log, the sheet rows, the page section |

## 4. Where to read the numbers

- **Stored**: `usage-summary.json` → `speed` (`overall`, `byAgent`, `byModel`, `today`).
- **Logged**: `$GHOSTY_STATE_DIR/usage-speed.jsonl`, one line per summary write, bounded to the latest 400 lines above 1 MiB.
- **Shown**: Usage view (the bar-chart icon, or `/?usage-page=1`) → the "Token speed" section, and the Overview tile.

The block is written by the `ghosty-usage` tailer: after the deploy the unit restarts (`restart-check.js`) and the numbers
appear within a minute. Before that the view says the tailer needs a restart.

## 5. Tests

`test/usage-speed.test.js` (the metric, the log writer, the sheet rows, the page section) plus the usage files it touches:
`test/usage.test.js`, `test/usageview.test.js`, `test/usage-memory.test.js`, `test/usage-waste.test.js`,
`test/usage-loops.test.js`, `test/usage-code-version.test.js`, `test/usage-attribution.test.js`, `test/history-ui.test.js`.
`scripts/ui-overflow-check.js` covers the new section at 390 px.

## 6. Replaced: per-call output speed (2026-12-03)

The first metric (all tokens over active time) was not a speed: about 98 % of the counted tokens were cache reads, so it
showed "2.8k avg, 24k max tok/s". Owner: "drop it i want speed". It is now the output tokens of one API call over that
call's time (request start to last token), per provider and per model: median, slow (p10), fast (p90), pooled average,
plus a per-day history. The full description, with how each agent's call ends are found, is in `docs/REFERENCE.md`
→ "Output speed". The ledger records gain `gen_start` / `gen_ms`; old records have none, so the figures start at the deploy.

Measured on the last day of transcripts (dry run): Claude median 107 tok/s (Opus 5.5 101, Sonnet 5.5 119), OpenCode 95,
MiniMax 76, Codex 33. Coverage: Claude, Codex and OpenCode > 99 % of calls; MiniMax ~57 % (a call that ends the turn, or
whose tool is still running at poll time, has no end).

Tests: `test/usage-speed.test.js` (rewritten), `test/usage-attribution.test.js` (the OpenCode `part` statement reads one
scalar, never text or a credential table); `scripts/ui-overflow-check.js` carries the new shape (13 views fit 390 px).

## 7. More MiniMax calls measured (2026-12-03, suggestion 2)

`minimaxEnds` falls back to the next event of the session file (the first tool result, except `task_output`, which waits) when no tool start is known. On the last two days of sessions: 90.9 % -> 92.7 % of MiniMax calls have a speed; the median stays 77 tok/s (no bias). The rest is turn-ending calls (the next event is the owner, minutes later: would read as a fake slow call), `task_output` waits and calls with no next event yet. Test: `test/usage-speed.test.js` `minimaxEnds`.

The speed-over-time chart reads `speed.perDay` (the new block, `speedByDay` in `public/usage.js`), not the old all-token block: already merged with `feat/speed-volume`.
