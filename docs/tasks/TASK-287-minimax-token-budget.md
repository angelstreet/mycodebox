# TASK-287 — Minimax token budget: a smaller working context, a budget that stops a runaway session, a checkpointed log

Status: implemented 2026-12-03. Owner + manager go: context window 200k, token budget 25M warn / 60M park through the existing
park path, the write-ahead log checkpointed (non-destructive), the history retention built as a dry run only.

## Goal

Stop a MiniMax session from burning 125M tokens in two hours, and stop the runtime's own log from eating the disk.

Done when:
1. A MiniMax session starts with a 200k working context, so the runtime compacts at ~142k instead of ~365k.
2. A session over 25M tokens in 24 h warns the manager, and over 60M it is parked through the existing park path.
3. The runtime's write-ahead log is checkpointed without deleting anything, and the history retention reports what it would
   reclaim without deleting it.
4. The touched tests pass and the change is merged and deployed through the integration lane.

Time box: 90 min.

## Why (the session-minimax review, 2026-12-03)

Measured on the two sessions of that day: intwait read 124.6M tokens over 648 calls (192k of context per call, 98.5% of it
cached reads) and lightupodebox 141.5M over 641. The context curve is a sawtooth: it climbs to 362k, drops to 48k, climbs
again.

- **Auto-compaction exists but fires late.** The runtime compacts at `floor((window - min(maxOutput, window/4)) * 0.95)`; at
  the model's own 512k limit that is 364,800 tokens — the measured ceiling. At a 200k window it is 142,500.
- **The cache is not the lever.** Caching is on (98.5% of the tokens are cached reads); a cache lowers the price, not the counted
  volume, and the dashboard counts what the model read. Volume is calls × context: only a smaller context or fewer calls moves it.
- **Nothing stopped a runaway session.** The waste detectors are advisories, token-watch is a report, quota.js watches plan
  windows and MiniMax runs on a flat login, so no money budget stops it either. Parking was manual.
- **The fat log file is a disk problem, not the token cause.** `runtime-state.sqlite` was 2.35 GB with a 1.89 GB write-ahead
  log that was never checkpointed; the disk was at 82%.

## What this change does

1. **`minimax-config.js` (new)** — owns the working context window in `~/.minimax/config.yaml`
   (`defaultModelContextWindow`). The runtime drops that key whenever the default model changes, so the window is re-asserted
   at every MiniMax start (`createSession`). One line of the file is edited, atomically, through `config-write.js`.
   manager.json `minimaxContextWindow` sets it; 0 or `off` leaves the runtime alone.
2. **`token-budget.js` (new)** — the budget. The tokens of one session over a rolling window (the ledger's rows, cached reads
   included, because that is what the plan and the dashboard count). Over the warn line: one manager event per hour. Over the
   park line: the session is parked through the existing path (the same one `POST /api/sessions/:name/park` calls) — the pane
   is closed, the worktree is kept, the session resumes with `mcode -c`. The park waives the board's
   "working" state (a runaway session is always mid-turn) and nothing else: a park refused for a device lease, an attached
   terminal, a pending question or a running child process stays refused, is reported to the owner and retried after the grace.
   manager.json `tokenBudget` sets it; MiniMax only by default (Claude and
   Codex have their own money budgets, and 23 Claude sessions passed 60M tokens in the 7 days to 2026-12-03).
3. **`scripts/disk-cleanup.js`** — two steps for the runtime's own SQLite: the write-ahead log checkpoint
   (`PRAGMA wal_checkpoint(TRUNCATE)`, deletes nothing, answers busy instead of waiting) and a history retention that counts
   the rows older than 30 days and reports what it would reclaim. The policy keeps the deletion off (`apply: false`) until the
   owner says yes.

4. **`usage/tool-round-trips.js` (new)** — the measurement for point 5: one tool call is one full-context round trip, so a turn
   that issues three calls in parallel reads the context once instead of three. The metric counts the assistant messages that
   carry tool calls per MiniMax session and reports the sessions where most turns issued a single call, with the calls a
   batched turn would have saved. It rides on the usage summary (`toolRoundTrips`) and shows in the Usage view under "Tool round
   trips". The AGENTS.md rule (batched calls) is the behaviour it measures.

5. **The cached share next to the counted volume** (`usage/waste.js`, `public/usage-view.js`) — the dashboard counts every token
   the model read, cached or not, because that is the volume the plan burns. The Waste tab's "By account" rows now say how much of
   that context was a cached read, so the owner can read the price behind the volume. The count itself does not change: a cache
   cannot skip the history.

## Not in this change

- Deleting the old history rows: the policy entry exists and the delete path is tested on a copy of the database, but the
  live deletion waits for the owner.
